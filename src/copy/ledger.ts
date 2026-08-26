import { logger } from '../logger.js';
import type { Store } from '../store.js';
import { fetchMarkPrice } from './clob.js';
import type { CollateralReader } from './collateral.js';

const log = logger('ledger');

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

/** One open position, valued at the live bid. */
export interface MarkedPosition {
  tokenId: string;
  outcome: string;
  title: string;
  eventSlug: string;
  shares: number;
  cost: number;
  entryPrice: number;
  /** Live bid, or null when the book could not be read. */
  mark: number | null;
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
    log.info(`live baseline for bot ${this.bot} recorded at $${cash.toFixed(2)}`);
    return cash;
  }

  canAfford(usd: number): boolean {
    return this.balance + 1e-9 >= usd;
  }

  /** Debit a purchase. Returns the new balance. */
  debit(usd: number): number {
    const next = this.balance - usd;
    this.store.setPaperBalance(this.bot, next);
    return next;
  }

  /**
   * Credit a sale and book the realised P&L against its cost basis.
   *
   * Realised P&L is booked either way. The virtual balance is only credited
   * for paper — live dedicated cash is on-chain; live shared cash is derived
   * from start + realised − open cost. Crediting the paper_balance row on
   * live exits (without matching buy debits) was the old unbounded-growth bug.
   */
  credit(proceeds: number, costBasis: number): { balance: number; realized: number } {
    const realized = this.store.addRealizedPnl(this.bot, proceeds - costBasis);
    if (!this.paper) return { balance: this.balance, realized };

    const balance = this.balance + proceeds;
    this.store.setPaperBalance(this.bot, balance);
    return { balance, realized };
  }

  /**
   * Mark open positions to the live bid.
   *
   * One book request per open position, which is bounded by
   * COPY_MAX_OPEN_POSITIONS. A failed lookup falls back to cost, so a flaky
   * request shows as flat rather than as a fabricated loss.
   */
  async snapshot(): Promise<LedgerSnapshot> {
    const open = await this.positions();
    const marketValue = open.reduce((sum, p) => sum + p.value, 0);
    const unrealized = open.reduce((sum, p) => sum + p.unrealized, 0);
    const openCost = open.reduce((sum, p) => sum + p.cost, 0);
    const realized = this.store.getRealizedPnl(this.bot);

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

    return {
      balance,
      equity,
      realized,
      unrealized,
      openPositions: open.length,
      totalPnl: equity - start,
      startBalance: start,
    };
  }

  /**
   * Open positions valued at the live bid.
   *
   * Sequential on purpose: one book request per position, bounded by
   * COPY_MAX_OPEN_POSITIONS, which can be set to 100 - firing those at the
   * exchange at once to render a balance line is not worth the rate limit.
   */
  async positions(): Promise<MarkedPosition[]> {
    const out: MarkedPosition[] = [];
    for (const pos of this.store.openPositions(this.bot, this.paper)) {
      const mark = await fetchMarkPrice(pos.tokenId);
      // A failed lookup falls back to cost, so a flaky request shows as flat
      // rather than as a fabricated loss.
      const value = mark === null ? pos.cost : pos.shares * mark;
      out.push({ ...pos, mark, value, unrealized: value - pos.cost });
    }
    return out;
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
    this.store.setMeta(`paper_realized_pnl_${this.bot}`, '0');
    log.warn(
      `paper run reset to $${to.toFixed(2)} · discarded ${cleared.positions} position row(s), ` +
        `released ${cleared.entries} outcome(s) for re-entry`,
    );
    return cleared;
  }
}
