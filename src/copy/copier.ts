import type { Config } from '../config.js';
import { logger } from '../logger.js';
import type { Store } from '../store.js';
import type { CopySignal } from './onchain.js';
import { type BookQuote, type ExitQuote, fetchBookQuote, fetchExitQuote } from './clob.js';
import type { PaperLedger } from './ledger.js';

const log = logger('copy');

/** Outcome of evaluating one signal, for logging and Telegram. */
export interface CopyDecision {
  action: 'filled' | 'skipped' | 'failed';
  reason: string;
  signal: CopySignal;
  /** Price we would pay / did pay. */
  fillPrice?: number;
  shares?: number;
  usd?: number;
  /** Booked on an exit. */
  realizedPnl?: number;
  latencyMs?: number;
}

/** How long fills of one order are summed together for the size gate. */
const SIZE_WINDOW_MS = 60_000;

/**
 * Running total of what a wallet has committed to one outcome recently.
 *
 * A single order is filled against every resting order it crosses, so it
 * reaches the watcher as a burst of separate logs - a $5,000 buy can arrive as
 * nine $550 fills. Testing MIN_COPY_USD against one fill would therefore
 * reject precisely the large orders it is meant to select for. Summing over a
 * short window fixes that without waiting: the copy fires on whichever fill
 * pushes the running total past the threshold.
 */
class RecentSize {
  private readonly seen = new Map<string, { usd: number; at: number }>();

  add(wallet: string, tokenId: string, usd: number, now = Date.now()): number {
    for (const [k, v] of this.seen) {
      if (now - v.at > SIZE_WINDOW_MS) this.seen.delete(k);
    }
    const key = `${wallet}|${tokenId}`;
    const prior = this.seen.get(key);
    const total = (prior && now - prior.at <= SIZE_WINDOW_MS ? prior.usd : 0) + usd;
    this.seen.set(key, { usd: total, at: now });
    return total;
  }
}

export interface MarketMeta {
  conditionId: string;
  outcome: string;
  title: string;
  eventSlug: string;
  isEsports: boolean;
}

/**
 * Decides whether to mirror a fill, and places the order when it should.
 *
 * Every gate here exists to bound a specific failure: entering the same market
 * twice, drifting past the price the signal was based on, or letting a busy day
 * spend more than intended. A signal that fails any gate is recorded with the
 * reason rather than dropped, so a quiet bot can be explained.
 */
export class Copier {
  private readonly recentSize = new RecentSize();

  constructor(
    private readonly cfg: Config,
    private readonly store: Store,
    private readonly ledger: PaperLedger,
    private readonly resolveMarket: (tokenId: string, conditionId?: string) => Promise<MarketMeta | null>,
    private readonly placeOrder: (tokenId: string, usd: number, maxPrice: number) => Promise<{ ok: boolean; orderId?: string; price?: number; shares?: number; detail: string }>,
    private readonly sellOrder: (tokenId: string, shares: number, minPrice: number) => Promise<{ ok: boolean; orderId?: string; price?: number; shares?: number; detail: string }> = async () => ({ ok: false, detail: 'live selling not configured' }),
  ) {}

  /**
   * Mirror an exit.
   *
   * The position is closed in FULL on any sell by the copied wallet, rather
   * than proportionally. At these sizes proportional is not achievable - a $1
   * entry is a handful of shares, and selling a fraction of that lands under
   * the exchange minimum. "They started getting out" is the signal; trying to
   * match their exact fraction would just leave dust that can never be closed.
   *
   * Slippage does NOT block an exit. On the way in, a worse price means a
   * worse trade and skipping is free; on the way out, refusing to sell leaves
   * you holding something you decided to leave. Only a completely empty bid
   * side stops it, because then there is nothing to sell into.
   */
  private async exit(signal: CopySignal, latencyMs: number): Promise<CopyDecision> {
    const position = this.store.findOpenPosition(signal.tokenId, this.cfg.copyPaper);
    if (!position) {
      return { action: 'skipped', reason: 'no open position in this outcome', signal, latencyMs };
    }

    let quote: ExitQuote | null = null;
    try {
      quote = await fetchExitQuote(signal.tokenId, position.shares);
    } catch (err) {
      log.warn('exit book lookup failed', err);
    }
    if (!quote || !(quote.avgPrice > 0)) {
      return {
        action: 'skipped',
        reason: 'no bids — the position cannot be sold right now',
        signal,
        latencyMs,
      };
    }

    const proceeds = quote.avgPrice * position.shares;
    const pnl = proceeds - position.cost;
    const pnlPct = position.cost > 0 ? (pnl / position.cost) * 100 : 0;
    const summary =
      `${cents(position.entryPrice)} → ${cents(quote.avgPrice)} · ` +
      `${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)} (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}%)`;

    if (this.cfg.copyPaper) {
      this.ledger.credit(proceeds, position.cost);
      this.recordExit(signal, position, quote.avgPrice, proceeds, true, 'filled', undefined, `paper · ${summary}`);
      return {
        action: 'filled',
        reason: `PAPER EXIT · ${summary}`,
        signal,
        fillPrice: quote.avgPrice,
        shares: position.shares,
        usd: proceeds,
        realizedPnl: pnl,
        latencyMs,
      };
    }

    // Floor the order a little under the book so a tick of movement between
    // quoting and signing does not reject the exit outright.
    const minPrice = Math.max(0.001, quote.avgPrice - this.cfg.copyMaxSlippageCents / 100);
    const result = await this.sellOrder(signal.tokenId, position.shares, minPrice);
    if (!result.ok) {
      this.recordExit(signal, position, 0, 0, false, 'failed', undefined, result.detail);
      return { action: 'failed', reason: `exit failed: ${result.detail}`, signal, latencyMs };
    }

    const filledPrice = result.price ?? quote.avgPrice;
    const realProceeds = filledPrice * (result.shares ?? position.shares);
    this.ledger.credit(realProceeds, position.cost);
    this.recordExit(signal, position, filledPrice, realProceeds, false, 'filled', result.orderId, summary);

    return {
      action: 'filled',
      reason: `EXIT · ${summary}`,
      signal,
      fillPrice: filledPrice,
      shares: result.shares ?? position.shares,
      usd: realProceeds,
      realizedPnl: realProceeds - position.cost,
      latencyMs,
    };
  }

  private recordExit(
    signal: CopySignal,
    position: { outcome: string; title: string; shares: number },
    price: number,
    proceeds: number,
    paper: boolean,
    status: string,
    orderId?: string,
    detail?: string,
  ): void {
    this.store.recordCopy({
      tokenId: signal.tokenId,
      conditionId: '',
      outcome: position.outcome,
      title: position.title,
      eventSlug: '',
      sourceWallet: signal.wallet,
      side: 'SELL',
      sourcePrice: signal.price,
      fillPrice: price,
      usd: proceeds,
      shares: position.shares,
      paper,
      status,
      orderId,
      detail,
    });
  }

  async handle(signal: CopySignal): Promise<CopyDecision> {
    const latencyMs = Date.now() - signal.seenAt;

    // Entries only unless exits are explicitly automated.
    if (signal.side === 'SELL' && this.cfg.copyExitMode === 'manual') {
      return { action: 'skipped', reason: 'sell ignored (COPY_EXIT_MODE=manual)', signal, latencyMs };
    }
    if (signal.side === 'SELL') {
      return this.exit(signal, latencyMs);
    }

    if (signal.price > this.cfg.maxBuyPrice) {
      return {
        action: 'skipped',
        reason: `their price ${cents(signal.price)} is above MAX_BUY_PRICE ${cents(this.cfg.maxBuyPrice)}`,
        signal,
        latencyMs,
      };
    }

    // Only mirror trades the wallet actually committed to. Measured on the
    // running total of their fills, not this one, so a large order split
    // across the book still qualifies.
    const committed = this.recentSize.add(signal.wallet, signal.tokenId, signal.usd);
    if (this.cfg.minCopyUsd > 0 && committed < this.cfg.minCopyUsd) {
      return {
        action: 'skipped',
        reason: `they committed $${committed.toFixed(2)}, below MIN_COPY_USD ($${this.cfg.minCopyUsd})`,
        signal,
        latencyMs,
      };
    }

    const market = await this.resolveMarket(signal.tokenId);
    if (!market) {
      return { action: 'skipped', reason: 'could not resolve the market for this token', signal, latencyMs };
    }
    if (this.cfg.esportsOnly && !market.isEsports) {
      return { action: 'skipped', reason: 'not an esports market', signal, latencyMs };
    }

    // Cheap checks before the claim, so a rejected signal leaves no trace.
    if (this.store.hasEnteredBefore(signal.tokenId)) {
      return { action: 'skipped', reason: 'already entered this outcome once (re-entry disabled)', signal, latencyMs };
    }
    const open = this.store.openCopyPositions();
    if (open >= this.cfg.copyMaxOpenPositions) {
      return { action: 'skipped', reason: `at COPY_MAX_OPEN_POSITIONS (${open})`, signal, latencyMs };
    }
    const spent = this.store.spentToday();
    if (spent + this.cfg.copySizeUsd > this.cfg.copyDailySpendLimitUsd) {
      return {
        action: 'skipped',
        reason: `daily limit reached ($${spent.toFixed(2)} of $${this.cfg.copyDailySpendLimitUsd})`,
        signal,
        latencyMs,
      };
    }

    // The virtual bankroll is a real constraint: a paper run that keeps buying
    // from an infinite wallet cannot tell you whether the strategy survives.
    if (this.cfg.copyPaper && !this.ledger.canAfford(this.cfg.copySizeUsd)) {
      return {
        action: 'skipped',
        reason: `paper balance exhausted ($${this.ledger.balance.toFixed(2)} left, need $${this.cfg.copySizeUsd})`,
        signal,
        latencyMs,
      };
    }

    // What the book actually offers now - the whole point of the slippage gate
    // is that their order is WHY the price moved.
    let quote: BookQuote | null = null;
    try {
      quote = await fetchBookQuote(signal.tokenId, this.cfg.copySizeUsd);
    } catch (err) {
      log.warn('order book lookup failed', err);
    }
    if (!quote || !(quote.avgPrice > 0)) {
      return { action: 'skipped', reason: 'no book liquidity to price against', signal, latencyMs };
    }

    const slipCents = (quote.avgPrice - signal.price) * 100;
    if (slipCents > this.cfg.copyMaxSlippageCents) {
      return {
        action: 'skipped',
        reason:
          `book moved ${slipCents.toFixed(1)}¢ past their ${cents(signal.price)} ` +
          `(limit ${this.cfg.copyMaxSlippageCents}¢)`,
        signal,
        fillPrice: quote.avgPrice,
        latencyMs,
      };
    }
    if (quote.avgPrice > this.cfg.maxBuyPrice) {
      return {
        action: 'skipped',
        reason: `book price ${cents(quote.avgPrice)} is above MAX_BUY_PRICE`,
        signal,
        fillPrice: quote.avgPrice,
        latencyMs,
      };
    }

    // Claim the outcome. The insert is atomic, so two signals racing in the
    // same tick cannot both proceed and double the position.
    if (!this.store.claimEntry(signal.tokenId, market.conditionId, market.outcome)) {
      return { action: 'skipped', reason: 'another signal claimed this outcome first', signal, latencyMs };
    }

    // Cap the order at their price plus the allowance, never at the raw book -
    // otherwise a thin book fills us far above the signal we are copying.
    const maxPrice = Math.min(signal.price + this.cfg.copyMaxSlippageCents / 100, this.cfg.maxBuyPrice);
    const shares = this.cfg.copySizeUsd / quote.avgPrice;

    if (this.cfg.copyPaper) {
      // Debit before recording, so the balance in the log line reflects the
      // trade that line describes.
      this.ledger.debit(this.cfg.copySizeUsd);
      this.store.recordCopy({
        tokenId: signal.tokenId,
        conditionId: market.conditionId,
        outcome: market.outcome,
        title: market.title,
        eventSlug: market.eventSlug,
        sourceWallet: signal.wallet,
        side: 'BUY',
        sourcePrice: signal.price,
        fillPrice: quote.avgPrice,
        usd: this.cfg.copySizeUsd,
        shares,
        paper: true,
        status: 'filled',
        detail: `paper · slip ${slipCents.toFixed(1)}¢`,
      });
      return {
        action: 'filled',
        reason: `PAPER · would buy at ${cents(quote.avgPrice)} (slip ${slipCents.toFixed(1)}¢)`,
        signal,
        fillPrice: quote.avgPrice,
        shares,
        usd: this.cfg.copySizeUsd,
        latencyMs,
      };
    }

    const result = await this.placeOrder(signal.tokenId, this.cfg.copySizeUsd, maxPrice);
    if (!result.ok) {
      // Free the outcome so a genuine later signal is not permanently blocked
      // by an order that never existed.
      this.store.releaseEntry(signal.tokenId);
      this.store.recordCopy({
        tokenId: signal.tokenId,
        conditionId: market.conditionId,
        outcome: market.outcome,
        title: market.title,
        eventSlug: market.eventSlug,
        sourceWallet: signal.wallet,
        side: 'BUY',
        sourcePrice: signal.price,
        fillPrice: 0,
        usd: 0,
        shares: 0,
        paper: false,
        status: 'failed',
        detail: result.detail,
      });
      return { action: 'failed', reason: result.detail, signal, latencyMs };
    }

    this.store.recordCopy({
      tokenId: signal.tokenId,
      conditionId: market.conditionId,
      outcome: market.outcome,
      title: market.title,
      eventSlug: market.eventSlug,
      sourceWallet: signal.wallet,
      side: 'BUY',
      sourcePrice: signal.price,
      fillPrice: result.price ?? quote.avgPrice,
      usd: this.cfg.copySizeUsd,
      shares: result.shares ?? shares,
      paper: false,
      status: 'filled',
      orderId: result.orderId,
      detail: `slip ${slipCents.toFixed(1)}¢`,
    });

    return {
      action: 'filled',
      reason: `bought at ${cents(result.price ?? quote.avgPrice)} (slip ${slipCents.toFixed(1)}¢)`,
      signal,
      fillPrice: result.price ?? quote.avgPrice,
      shares: result.shares ?? shares,
      usd: this.cfg.copySizeUsd,
      latencyMs,
    };
  }
}

function cents(price: number): string {
  return `${(price * 100).toFixed(1)}¢`;
}
