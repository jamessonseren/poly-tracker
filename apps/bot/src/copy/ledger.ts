import { mapLimit } from '../concurrency.js';
import { logger } from '../logger.js';
import type { Store } from '../store.js';
import { fetchMarkQuote } from './clob.js';
import type { CollateralReader } from './collateral.js';

const log = logger('ledger');

/**
 * Open positions marked at once when valuing a book.
 *
 * Wide enough that a full book is priced in well under a second, narrow enough
 * that fifteen bots marking together do not read as a burst to the exchange.
 */
const MARK_CONCURRENCY = 6;

export interface LedgerSnapshot {
  /** Cash available to spend. */
  balance: number;
  /** Cash + what the open positions are currently worth. */
  equity: number;
  /** Booked on closed positions. */
  realized: number;
  /** Mark-to-market on open positions. */
  unrealized: number;
  openPositions: number;
  /** equity - starting bankroll. */
  totalPnl: number;
  startBalance: number;
}

/** One open position, valued at the live mark (mid when both sides exist). */
export interface MarkedPosition {
  tokenId: string;
  outcome: string;
  title: string;
  eventSlug: string;
  shares: number;
  cost: number;
  entryPrice: number;
  /**
   * Mid (or bid alone), 0 when ask-only (unsellable → worthless), or null when
   * the book is empty on both sides / could not be read. null is flat at cost;
   * 0 is a real marked loss.
   */
  mark: number | null;
  /** Best bid; null when nobody bids. */
  bid: number | null;
  /** Best ask; null when nobody asks. */
  ask: number | null;
  /** shares x mark, falling back to cost when unmarked. */
  value: number;
  unrealized: number;
}

/**
 * Tracks a bot's bankroll and P&L.
 *
 * Paper: virtual balance that depletes on buys.
 *
 * Live, dedicated account (this bot alone on the funder): on-chain cash and an
 * on-chain baseline — PAPER_START_BALANCE is unused.
 *
 * Live, shared account (two+ live bots on the same funder): cash is attributed
 * from this bot's own book (PAPER_START_BALANCE + realised − open cost) so each
 * bot's P&L stays separate. On-chain wallet cash is read elsewhere (liveCash).
 */
export class PaperLedger {
  constructor(
    private readonly store: Store,
    /** Which bot this bankroll belongs to. Each has its own, so one bot
     *  running out of money cannot silently starve another. */
    private readonly bot: number,
    private readonly startBalance: number,
    private readonly paper: boolean,
    /**
     * On-chain reader for a LIVE bot that owns its funder alone.
     * Omit when paper, or when the funder is shared (use attributed cash).
     */
    private readonly collateral?: CollateralReader,
    /** True when another live bot uses the same funder. */
    private readonly sharedAccount = false,
  ) {}

  get balance(): number {
    return this.store.getPaperBalance(this.bot, this.startBalance);
  }

  /** Live shared-account cash: start + realised − cost still open. */
  private attributedCash(realized: number, openCost: number): number {
    const start = this.store.getPaperStart(this.bot, this.startBalance);
    return start + realized - openCost;
  }

  /**
   * Cash for a dedicated live bot: the funder's on-chain balance.
   *
   * A failed read falls back to the last value seen rather than to zero, so an
   * RPC blip shows as stale rather than as a wiped account.
   */
  private async onChainCash(): Promise<number> {
    if (!this.collateral) return 0;
    const live = await this.collateral.balance();
    const key = `live_balance_${this.bot}`;
    if (live !== null) {
      this.store.setMeta(key, String(live));
      return live;
    }
    const last = this.store.getMeta(key);
    return last === undefined ? 0 : Number(last);
  }

  /**
   * Baseline for a dedicated live bot: first non-zero on-chain look, once.
   * Zero is never recorded — that would be an unreadable chain masquerading as
   * a fresh account.
   */
  private async onChainStart(cash: number): Promise<number> {
    const key = `live_start_balance_${this.bot}`;
    const v = this.store.getMeta(key);
    if (v !== undefined) return Number(v);
    if (cash <= 0) return 0;
    this.store.setMeta(key, String(cash));
    this.store.ensureRunStartedAt(this.bot, false);
    log.info(`live baseline for bot ${this.bot} recorded at $${cash.toFixed(2)}`);
    return cash;
  }

  canAfford(usd: number): boolean {
    return this.balance + 1e-9 >= usd;
  }

  /**
   * Cash this bot can actually commit right now, whatever kind of book it is.
   *
   * The entry gate consulted the bankroll for PAPER bots only, so a live bot
   * had no cash check at all: its spending was bounded by the daily limit and
   * nothing else, and two live bots sharing one funder could each be told they
   * had a full bankroll while the money behind them was already gone. The
   * failure surfaced as an exchange rejection per signal.
   *
   * Async because a dedicated live bot's answer is on-chain. Open cost comes
   * straight from the trade rows rather than from marked positions - this sits
   * on the entry path, and pricing every holding to answer "can I afford one
   * more dollar" would cost a book request per open position.
   */
  async availableCash(): Promise<number> {
    if (this.paper) return this.balance;
    if (this.sharedAccount || !this.collateral) {
      const openCost = this.store.openPositions(this.bot, false).reduce((sum, p) => sum + p.cost, 0);
      return this.attributedCash(this.store.realizedPnl(this.bot, false), openCost);
    }
    return this.onChainCash();
  }

  /** Debit a purchase. Returns the new balance. */
  debit(usd: number): number {
    const next = this.balance - usd;
    this.store.setPaperBalance(this.bot, next);
    return next;
  }

  /**
   * Credit a sale's proceeds to the virtual bankroll.
   *
   * Realised P&L is NOT booked here any more. It is derived from the trade rows
   * by `Store.realizedPnl`, so the figure and the trades it describes can no
   * longer disagree - the running counter this replaced was keyed by bot alone
   * and summed the paper and live books together.
   *
   * The balance is credited for paper only: live dedicated cash is on-chain and
   * live shared cash is attributed from the rows. Crediting `paper_balance` on
   * live exits, without matching buy debits, was the old unbounded-growth bug.
   */
  credit(proceeds: number): number {
    if (!this.paper) return this.balance;

    const balance = this.balance + proceeds;
    this.store.setPaperBalance(this.bot, balance);
    return balance;
  }

  /**
   * Mark open positions to the live bid.
   *
   * One book request per open position, which is bounded by
   * COPY_MAX_OPEN_POSITIONS. A failed lookup falls back to cost, so a flaky
   * request shows as flat rather than as a fabricated loss.
   */
  async snapshot(): Promise<LedgerSnapshot> {
    return (await this.valuation()).snapshot;
  }

  /**
   * The snapshot AND the marked positions behind it, from one pass.
   *
   * Three callers wanted both and asked for them separately - `snapshot()` then
   * `positions()` - which priced the whole book twice. The 2.5s book cache hid
   * most of it, but a seventy-position book takes longer than that to walk, so
   * the second pass re-fetched whatever had already expired. One pass, one
   * answer.
   */
  async valuation(): Promise<{ snapshot: LedgerSnapshot; positions: MarkedPosition[] }> {
    const open = await this.positions();
    return { snapshot: await this.snapshotOf(open), positions: open };
  }

  /**
   * A snapshot built from positions that are already marked.
   *
   * Cash and realised P&L are re-read, so they reflect anything booked since
   * the marks were taken; only the marks themselves are reused. This is what
   * lets the settlement sweep report a running balance per settled position
   * without pricing the whole book once per settlement.
   */
  async snapshotFrom(open: MarkedPosition[]): Promise<LedgerSnapshot> {
    return this.snapshotOf(open);
  }

  private async snapshotOf(open: MarkedPosition[]): Promise<LedgerSnapshot> {
    const marketValue = open.reduce((sum, p) => sum + p.value, 0);
    const unrealized = open.reduce((sum, p) => sum + p.unrealized, 0);
    const openCost = open.reduce((sum, p) => sum + p.cost, 0);
    const realized = this.store.realizedPnl(this.bot, this.paper);

    let balance: number;
    let start: number;

    if (this.paper) {
      balance = this.balance;
      start = this.store.getPaperStart(this.bot, this.startBalance);
    } else if (this.sharedAccount || !this.collateral) {
      // Shared funder (or misconfigured live without a reader): attribute.
      start = this.store.getPaperStart(this.bot, this.startBalance);
      balance = this.attributedCash(realized, openCost);
    } else {
      // Dedicated account: real wallet cash.
      balance = await this.onChainCash();
      start = await this.onChainStart(balance);
    }

    const equity = balance + marketValue;

    // A dedicated account's cash moves with deposits and withdrawals too, so
    // equity minus a one-time baseline counted them as trading: slot 100's
    // $6.05 baseline plus a ~$10 top-up showed +$11 P&L on $5 of buys
    // (2026-10-21). Its P&L is its own trades, as for paper; the "start" is
    // whatever capital that leaves - the money put in, net.
    const dedicated = !this.paper && !this.sharedAccount && !!this.collateral;
    const totalPnl = dedicated ? realized + unrealized : equity - start;
    if (dedicated) start = equity - totalPnl;

    return {
      balance,
      equity,
      realized,
      unrealized,
      openPositions: open.length,
      totalPnl,
      startBalance: start,
    };
  }

  /**
   * Open positions valued at the live mark (mid when both sides exist).
   *
   * This used to walk the book one position at a time, to be gentle on the
   * exchange. That was affordable when it only rendered a balance command, but
   * `snapshot()` is called for every non-skip decision and runs INSIDE the
   * serialised signal queue - so at COPY_MAX_OPEN_POSITIONS=25 and a measured
   * 131ms book request, a single fill stalled every following signal for 3.3
   * seconds. The chain feed's whole advantage is ~2s detection; spending it
   * here to draw one log line was backwards.
   *
   * A small fixed width restores most of that without becoming a burst: the
   * same 25 positions now take about 0.7s, and the book already caches for
   * 2.5s so bots holding the same token pay once between them.
   */
  async positions(): Promise<MarkedPosition[]> {
    const open = this.store.openPositions(this.bot, this.paper);

    return mapLimit(open, MARK_CONCURRENCY, async (pos) => {
      const quote = await fetchMarkQuote(pos.tokenId);
      // A failed lookup or fully empty book falls back to cost (flat). Ask-only
      // marks at 0, so a dead side shows as a real loss, not "no bid".
      const mark = quote?.mark ?? null;
      const bid = quote?.bid ?? null;
      const ask = quote?.ask ?? null;
      const value = mark === null ? pos.cost : pos.shares * mark;
      return { ...pos, mark, bid, ask, value, unrealized: value - pos.cost };
    });
  }

  /**
   * Start a new paper run: new bankroll, and none of the old run's trades.
   *
   * Clearing the money without clearing the positions it bought would leave
   * equity counting holdings that had already been refunded, so both go.
   */
  reset(to: number): { positions: number; entries: number } {
    const cleared = this.store.resetPaperRun(this.bot);
    this.store.setPaperBalance(this.bot, to);
    this.store.setMeta(`paper_start_balance_${this.bot}`, String(to));
    // Realised P&L needs no zeroing: it is derived from the paper trade rows,
    // which resetPaperRun has just deleted.
    log.warn(
      `paper run reset to $${to.toFixed(2)} · discarded ${cleared.positions} position row(s), ` +
        `released ${cleared.entries} outcome(s) for re-entry`,
    );
    return cleared;
  }
}
