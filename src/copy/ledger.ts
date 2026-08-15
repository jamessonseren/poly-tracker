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
    private readonly startBalance: number,
    private readonly paper: boolean,
  ) {}

  get balance(): number {
    return this.store.getPaperBalance(this.startBalance);
  }

  canAfford(usd: number): boolean {
    return this.balance + 1e-9 >= usd;
  }

  /** Debit a purchase. Returns the new balance. */
  debit(usd: number): number {
    const next = this.balance - usd;
    this.store.setPaperBalance(next);
    return next;
  }

  /**
   * Credit a sale and book the realised P&L against its cost basis.
   */
  credit(proceeds: number, costBasis: number): { balance: number; realized: number } {
    const balance = this.balance + proceeds;
    this.store.setPaperBalance(balance);
    const realized = this.store.addRealizedPnl(proceeds - costBasis);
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
    const open = this.store.openPositions(this.paper);
    let unrealized = 0;
    let marketValue = 0;

    for (const pos of open) {
      const mark = await fetchMarkPrice(pos.tokenId);
      if (mark === null) {
        marketValue += pos.cost;
        continue;
      }
      const value = pos.shares * mark;
      marketValue += value;
      unrealized += value - pos.cost;
    }

    const balance = this.balance;
    const start = this.store.getPaperStart(this.startBalance);
    const equity = balance + marketValue;

    return {
      balance,
      equity,
      realized: this.store.getRealizedPnl(),
      unrealized,
      openPositions: open.length,
      totalPnl: equity - start,
      startBalance: start,
    };
  }

  /** Reset the run - new bankroll, no history. Used by /paper reset. */
  reset(to: number): void {
    this.store.setPaperBalance(to);
    this.store.setMeta('paper_start_balance', String(to));
    this.store.setMeta('paper_realized_pnl', '0');
    log.warn(`paper bankroll reset to $${to.toFixed(2)}`);
  }
}
