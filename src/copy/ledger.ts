import { logger } from '../logger.js';
import type { Store } from '../store.js';
import { fetchMarkPrice } from './clob.js';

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
 * Tracks a virtual bankroll for paper runs.
 *
 * The point of a paper run is to find out whether copying these wallets makes
 * money after slippage, and that question is meaningless without a balance
 * that actually depletes. Buys are debited, so the run can run out - which is
 * itself a result worth seeing.
 *
 * Balance and realised P&L live in the database, so a restart resumes the run
 * rather than quietly refilling the account.
 */
export class PaperLedger {
  constructor(
    private readonly store: Store,
    /** Which bot this bankroll belongs to. Each has its own, so one bot
     *  running out of money cannot silently starve another. */
    private readonly bot: number,
    private readonly startBalance: number,
    private readonly paper: boolean,
  ) {}

  get balance(): number {
    return this.store.getPaperBalance(this.bot, this.startBalance);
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
   */
  credit(proceeds: number, costBasis: number): { balance: number; realized: number } {
    const balance = this.balance + proceeds;
    this.store.setPaperBalance(this.bot, balance);
    const realized = this.store.addRealizedPnl(this.bot, proceeds - costBasis);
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

    const balance = this.balance;
    const start = this.store.getPaperStart(this.bot, this.startBalance);
    const equity = balance + marketValue;

    return {
      balance,
      equity,
      realized: this.store.getRealizedPnl(this.bot),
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
