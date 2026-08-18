import { type Config, type CopyBotConfig, inScope } from '../config.js';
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

/**
 * A sell smaller than this share of their holding is noise, not an exit.
 *
 * Measured, not guessed: the wallet we track sold 1.3 shares of a 2,394-share
 * Team Liquid position - 0.06%, a rounding remainder - and a full-exit rule
 * read that as "they are getting out" and closed the whole copy. Anything
 * under this fraction is left alone.
 */
const EXIT_NOISE_FRACTION = 0.1;

/**
 * Below this many shares a residual position is dust: too small to sell into
 * the book, and not worth carrying. A proportional exit that would leave less
 * than this closes in full instead.
 */
const DUST_SHARES = 1;

/**
 * Skip the entry when the book cannot fill at least this share of the intended
 * size.
 *
 * A market order is fill-and-kill, so a thin book gives a partial fill rather
 * than nothing - taking what is there is the honest simulation. But a position
 * a fraction of the intended size is not the trade we set out to copy, and it
 * inherits the same exit problem in reverse, so below this it is not worth
 * opening.
 */
const MIN_FILL_FRACTION = 0.25;

/**
 * Running total of what a wallet has committed to one outcome recently.
 *
 * A single order is filled against every resting order it crosses, so it
 * reaches the watcher as a burst of separate logs - a $5,000 buy can arrive as
 * nine $550 fills. Testing MIN_COPY_USD against one fill would therefore
 * reject precisely the large orders it is meant to select for. Summing over a
 * window fixes that without waiting: the copy fires on whichever fill pushes
 * the running total past the threshold.
 */
class RecentSize {
  private readonly seen = new Map<string, { usd: number; at: number }>();

  constructor(private readonly windowMs: number) {}

  add(wallet: string, tokenId: string, usd: number, now = Date.now()): number {
    for (const [k, v] of this.seen) {
      if (now - v.at > this.windowMs) this.seen.delete(k);
    }
    const key = `${wallet}|${tokenId}`;
    const prior = this.seen.get(key);
    const total = (prior && now - prior.at <= this.windowMs ? prior.usd : 0) + usd;
    this.seen.set(key, { usd: total, at: now });
    return total;
  }
}

/**
 * Which of a bot's wallets have recently backed the same thing.
 *
 * The bet a consensus bot makes is not on any one wallet but on their
 * agreement, so what matters is the count of DISTINCT wallets - a single wallet
 * filling one order across nine logs is one opinion, not nine. Each wallet's
 * most recent buy refreshes its own timestamp, and stale ones fall out of the
 * window, so agreement has to be roughly contemporaneous rather than "these two
 * both liked it at some point this week".
 */
class ConsensusTracker {
  private readonly seen = new Map<string, Map<string, number>>();

  constructor(private readonly windowMs: number) {}

  /** Record a buy and return the wallets currently agreeing on `key`. */
  add(key: string, wallet: string, now = Date.now()): string[] {
    let group = this.seen.get(key);
    if (!group) {
      group = new Map();
      this.seen.set(key, group);
    }
    group.set(wallet, now);

    for (const [w, at] of group) if (now - at > this.windowMs) group.delete(w);
    // Drop empty groups so a long run does not accumulate a row per market.
    if (group.size === 0) this.seen.delete(key);
    return [...group.keys()];
  }
}

export interface MarketMeta {
  conditionId: string;
  outcome: string;
  title: string;
  eventSlug: string;
  isEsports: boolean;
  /** Traditional sport, exclusive of `isEsports`. */
  isSport: boolean;
  /** Unix ms kickoff, 0 when the market is not a scheduled fixture. */
  gameStartMs: number;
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
  private readonly recentSize: RecentSize;
  private readonly consensus: ConsensusTracker;

  constructor(
    private readonly cfg: Config,
    /** This bot's own sizing, thresholds and wallets. */
    readonly bot: CopyBotConfig,
    private readonly store: Store,
    private readonly ledger: PaperLedger,
    private readonly resolveMarket: (tokenId: string, conditionId?: string) => Promise<MarketMeta | null>,
    private readonly placeOrder: (tokenId: string, usd: number, maxPrice: number) => Promise<{ ok: boolean; orderId?: string; price?: number; shares?: number; detail: string }>,
    private readonly sellOrder: (tokenId: string, shares: number, minPrice: number) => Promise<{ ok: boolean; orderId?: string; price?: number; shares?: number; detail: string }> = async () => ({ ok: false, detail: 'live selling not configured' }),
  ) {
    this.recentSize = new RecentSize(bot.minCopyWindowMs);
    this.consensus = new ConsensusTracker(bot.consensusWindowMs);
  }

  /**
   * Mirror an exit, scaled to how much of their position they actually sold.
   *
   * `sourceHeld` is what they held when this sell landed, so the fraction is
   * the honest one. This used to close in full on any sell at all, which meant
   * a 0.06% rounding remainder read the same as a wallet closing out - and it
   * fired: a 1.3-share sell against 2,394 shares shut a copy of a position the
   * wallet still held in full, with re-entry disabled so it could never be
   * rebuilt.
   *
   * Two guards keep the result tradeable rather than merely proportional. A
   * sell under EXIT_NOISE_FRACTION is ignored outright, and a proportional
   * exit that would strand less than DUST_SHARES closes the rest too, since a
   * sub-dust remainder cannot be sold into the book later.
   *
   * Slippage does NOT block an exit. On the way in, a worse price means a
   * worse trade and skipping is free; on the way out, refusing to sell leaves
   * you holding something you decided to leave. Only a completely empty bid
   * side stops it, because then there is nothing to sell into.
   */
  private async exit(signal: CopySignal, latencyMs: number, sourceHeld: number): Promise<CopyDecision> {
    const position = this.store.findOpenPosition(this.bot.id, signal.tokenId, this.bot.paper);
    if (!position) {
      return { action: 'skipped', reason: 'no open position in this outcome', signal, latencyMs };
    }

    // No denominator means we never saw them build this position - the entry
    // predates the source book. Treat it as a full exit, the old behaviour,
    // rather than guessing a fraction.
    const fraction = sourceHeld > 0 ? Math.min(1, signal.shares / sourceHeld) : 1;
    if (sourceHeld > 0 && fraction < EXIT_NOISE_FRACTION) {
      return {
        action: 'skipped',
        reason:
          `they sold ${signal.shares.toFixed(1)} of ${sourceHeld.toFixed(0)} sh ` +
          `(${(fraction * 100).toFixed(1)}%) — under the ${(EXIT_NOISE_FRACTION * 100).toFixed(0)}% exit threshold`,
        signal,
        latencyMs,
      };
    }

    let sellShares = position.shares * fraction;
    if (position.shares - sellShares < DUST_SHARES) sellShares = position.shares;

    let quote: ExitQuote | null = null;
    try {
      quote = await fetchExitQuote(signal.tokenId, sellShares);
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

    // The bid side may not absorb the whole exit. Selling what it can and
    // leaving the rest open is what a fill-and-kill order does; crediting the
    // full size at the partial-fill price would book proceeds that no bid
    // existed for.
    const thin = quote.fillable < sellShares - 1e-9;
    if (thin) sellShares = quote.fillable;
    if (sellShares <= 0) {
      return { action: 'skipped', reason: 'no bid depth to exit into', signal, latencyMs };
    }

    // Cost basis travels with the shares, so a partial exit books only its own
    // slice of P&L and leaves the rest attributed to the open remainder.
    const costSold = position.cost * (sellShares / position.shares);
    const partial = sellShares < position.shares - 1e-9;

    const proceeds = quote.avgPrice * sellShares;
    const pnl = proceeds - costSold;
    const pnlPct = costSold > 0 ? (pnl / costSold) * 100 : 0;
    const scale = partial
      ? `${((sellShares / position.shares) * 100).toFixed(0)}% of position ` +
        `(they sold ${(fraction * 100).toFixed(0)}%${thin ? ', bid side thin' : ''}) · `
      : '';
    const summary =
      `${scale}${cents(position.entryPrice)} → ${cents(quote.avgPrice)} · ` +
      `${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)} (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}%)`;

    if (this.bot.paper) {
      this.ledger.credit(proceeds, costSold);
      this.recordExit(signal, position, quote.avgPrice, proceeds, sellShares, true, 'filled', undefined, `paper · ${summary}`);
      return {
        action: 'filled',
        reason: `PAPER EXIT · ${summary}`,
        signal,
        fillPrice: quote.avgPrice,
        shares: sellShares,
        usd: proceeds,
        realizedPnl: pnl,
        latencyMs,
      };
    }

    // Floor the order a little under the book so a tick of movement between
    // quoting and signing does not reject the exit outright.
    const minPrice = Math.max(0.001, quote.avgPrice - this.bot.maxSlippageCents / 100);
    const result = await this.sellOrder(signal.tokenId, sellShares, minPrice);
    if (!result.ok) {
      this.recordExit(signal, position, 0, 0, sellShares, false, 'failed', undefined, result.detail);
      return { action: 'failed', reason: `exit failed: ${result.detail}`, signal, latencyMs };
    }

    const filledPrice = result.price ?? quote.avgPrice;
    const filledShares = result.shares ?? sellShares;
    const realProceeds = filledPrice * filledShares;
    const realCost = position.cost * Math.min(1, filledShares / position.shares);
    this.ledger.credit(realProceeds, realCost);
    this.recordExit(signal, position, filledPrice, realProceeds, filledShares, false, 'filled', result.orderId, summary);

    return {
      action: 'filled',
      reason: `EXIT · ${summary}`,
      signal,
      fillPrice: filledPrice,
      shares: filledShares,
      usd: realProceeds,
      realizedPnl: realProceeds - realCost,
      latencyMs,
    };
  }

  private recordExit(
    signal: CopySignal,
    position: { outcome: string; title: string; eventSlug: string; conditionId: string },
    price: number,
    proceeds: number,
    shares: number,
    paper: boolean,
    status: string,
    orderId?: string,
    detail?: string,
  ): void {
    this.store.recordCopy({
      bot: this.bot.id,
      tokenId: signal.tokenId,
      conditionId: position.conditionId,
      outcome: position.outcome,
      title: position.title,
      // Carried through so a partially-closed position keeps a working market
      // link on its remainder.
      eventSlug: position.eventSlug,
      sourceWallet: signal.wallet,
      side: 'SELL',
      sourcePrice: signal.price,
      fillPrice: price,
      usd: proceeds,
      // The shares actually sold, not the whole holding - this row is what the
      // net-position query subtracts, so an inflated value would erase the
      // remainder we are still carrying.
      shares,
      paper,
      status,
      orderId,
      detail,
    });
  }

  /**
   * `sourceHeld` is what the copied wallet held when this fill landed, folded
   * in by the runner. It is passed in rather than computed here because the
   * copied wallet's book is shared across bots: one fill is one real-world
   * event, and updating it once per interested bot would inflate the very
   * denominator a proportional exit is measured against.
   */
  async handle(signal: CopySignal, sourceHeld: number): Promise<CopyDecision> {
    const latencyMs = Date.now() - signal.seenAt;

    // Entries only unless exits are explicitly automated. Positions still
    // close: settlement is swept on COPY_SETTLE_INTERVAL_MS regardless of mode.
    if (signal.side === 'SELL' && this.bot.exitMode === 'manual') {
      return { action: 'skipped', reason: 'sell ignored (COPY_EXIT_MODE=manual)', signal, latencyMs };
    }
    if (signal.side === 'SELL') {
      return this.exit(signal, latencyMs, sourceHeld);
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
    // running total of their fills over MIN_COPY_WINDOW_MS, not on this one,
    // so a large order split across the book - or built up over several
    // minutes - still qualifies on whichever fill crosses the threshold.
    const committed = this.recentSize.add(signal.wallet, signal.tokenId, signal.usd);
    if (this.bot.minCopyUsd > 0 && committed < this.bot.minCopyUsd) {
      return {
        action: 'skipped',
        reason:
          `they committed $${committed.toFixed(2)} in ${Math.round(this.bot.minCopyWindowMs / 60_000)}m, ` +
          `below its MIN_COPY_USD ($${this.bot.minCopyUsd})`,
        signal,
        latencyMs,
      };
    }

    // Deliberately AFTER the size gate, not before it. A passive fill is still
    // money they put behind the view, so it counts toward what they committed -
    // what it cannot do is be the fill we act on, because their resting order
    // was collecting the spread we would have to pay. So a position built
    // passively and finished with a taker fill is still copied, on that fill.
    if (this.bot.takerOnly && signal.isMaker) {
      return {
        action: 'skipped',
        reason: 'they were the maker on this fill (TAKER_ONLY) — waiting for one they cross on',
        signal,
        latencyMs,
      };
    }

    const market = await this.resolveMarket(signal.tokenId);
    if (!market) {
      return { action: 'skipped', reason: 'could not resolve the market for this token', signal, latencyMs };
    }
    if (!inScope(this.cfg.marketScope, market)) {
      return {
        action: 'skipped',
        reason: `outside MARKET_SCOPE=${this.cfg.marketScope}`,
        signal,
        latencyMs,
      };
    }

    // A market with no kickoff time cannot be in-play, so it is unaffected -
    // this gate exists for scheduled fixtures, where the price after the whistle
    // moves on the game rather than on the book.
    if (this.bot.preGameOnly && market.gameStartMs > 0 && Date.now() >= market.gameStartMs) {
      const mins = Math.round((Date.now() - market.gameStartMs) / 60_000);
      return {
        action: 'skipped',
        reason: `in-play — kicked off ${mins}m ago (PREGAME_ONLY)`,
        signal,
        latencyMs,
      };
    }

    // A consensus bot does not follow anyone in particular - it enters only
    // once several of its wallets have independently backed the same thing.
    // Deliberately AFTER the size gate: a wallet that did not commit enough to
    // qualify on its own does not get to count as one of the votes either.
    if (this.bot.mode === 'consensus') {
      const key =
        this.bot.consensusScope === 'event'
          ? // Named outcome across the whole match: one esports fixture is ~20
            // markets, so two wallets can hold the identical view and never
            // share a token id.
            `${market.eventSlug}|${market.outcome.toLowerCase()}`
          : signal.tokenId;
      const agreeing = this.consensus.add(key, signal.wallet);
      if (agreeing.length < this.bot.consensusCount) {
        return {
          action: 'skipped',
          reason:
            `${agreeing.length} of ${this.bot.consensusCount} wallets on ${market.outcome} ` +
            `within ${Math.round(this.bot.consensusWindowMs / 60_000)}m — waiting for agreement`,
          signal,
          latencyMs,
        };
      }
      log.info(
        `consensus: ${agreeing.length} wallets on ${market.outcome} (${this.bot.label}) — ${market.title}`,
      );
    }

    // Cheap checks before the claim, so a rejected signal leaves no trace.
    if (this.store.hasEnteredBefore(this.bot.id, signal.tokenId)) {
      return { action: 'skipped', reason: 'already entered this outcome once (re-entry disabled)', signal, latencyMs };
    }
    const open = this.store.openCopyPositions(this.bot.id, this.bot.paper);
    if (open >= this.bot.maxOpenPositions) {
      return { action: 'skipped', reason: `at MAX_OPEN_POSITIONS (${open})`, signal, latencyMs };
    }
    const spent = this.store.spentToday(this.bot.id);
    if (spent + this.bot.sizeUsd > this.bot.dailySpendLimitUsd) {
      return {
        action: 'skipped',
        reason: `daily limit reached ($${spent.toFixed(2)} of $${this.bot.dailySpendLimitUsd})`,
        signal,
        latencyMs,
      };
    }

    // The virtual bankroll is a real constraint: a paper run that keeps buying
    // from an infinite wallet cannot tell you whether the strategy survives.
    if (this.bot.paper && !this.ledger.canAfford(this.bot.sizeUsd)) {
      return {
        action: 'skipped',
        reason: `paper balance exhausted ($${this.ledger.balance.toFixed(2)} left, need $${this.bot.sizeUsd})`,
        signal,
        latencyMs,
      };
    }

    // What the book actually offers now - the whole point of the slippage gate
    // is that their order is WHY the price moved.
    let quote: BookQuote | null = null;
    try {
      quote = await fetchBookQuote(signal.tokenId, this.bot.sizeUsd);
    } catch (err) {
      log.warn('order book lookup failed', err);
    }
    if (!quote || !(quote.avgPrice > 0)) {
      return { action: 'skipped', reason: 'no book liquidity to price against', signal, latencyMs };
    }

    const slipCents = (quote.avgPrice - signal.price) * 100;
    if (slipCents > this.bot.maxSlippageCents) {
      return {
        action: 'skipped',
        reason:
          `book moved ${slipCents.toFixed(1)}¢ past their ${cents(signal.price)} ` +
          `(limit ${this.bot.maxSlippageCents}¢)`,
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

    // What the book can actually sell us, which on a thin esports market is
    // routinely less than we asked for. Sizing off the requested amount instead
    // was booking a whole dollar against twenty cents of asks - a paper result
    // flattered by liquidity that was never there.
    const spend = Math.min(this.bot.sizeUsd, quote.fillableUsd);
    if (spend < this.bot.sizeUsd * MIN_FILL_FRACTION) {
      return {
        action: 'skipped',
        reason:
          `book holds only $${quote.available.toFixed(2)} of asks — ` +
          `fills $${spend.toFixed(2)} of $${this.bot.sizeUsd}`,
        signal,
        fillPrice: quote.avgPrice,
        latencyMs,
      };
    }

    // Claim the outcome. The insert is atomic, so two signals racing in the
    // same tick cannot both proceed and double the position.
    if (!this.store.claimEntry(this.bot.id, signal.tokenId, market.conditionId, market.outcome)) {
      return { action: 'skipped', reason: 'another signal claimed this outcome first', signal, latencyMs };
    }

    // Cap the order at their price plus the allowance, never at the raw book -
    // otherwise a thin book fills us far above the signal we are copying.
    const maxPrice = Math.min(signal.price + this.bot.maxSlippageCents / 100, this.cfg.maxBuyPrice);
    const shares = spend / quote.avgPrice;
    const partial = spend < this.bot.sizeUsd - 1e-9;
    const partialNote = partial ? ` · partial: book held $${quote.available.toFixed(2)}` : '';

    if (this.bot.paper) {
      // Debit before recording, so the balance in the log line reflects the
      // trade that line describes.
      this.ledger.debit(spend);
      this.store.recordCopy({
        bot: this.bot.id,
        tokenId: signal.tokenId,
        conditionId: market.conditionId,
        outcome: market.outcome,
        title: market.title,
        eventSlug: market.eventSlug,
        sourceWallet: signal.wallet,
        side: 'BUY',
        sourcePrice: signal.price,
        fillPrice: quote.avgPrice,
        usd: spend,
        shares,
        paper: true,
        status: 'filled',
        detail: `paper · slip ${slipCents.toFixed(1)}¢${partialNote}`,
      });
      return {
        action: 'filled',
        reason: `PAPER · would buy at ${cents(quote.avgPrice)} (slip ${slipCents.toFixed(1)}¢)${partialNote}`,
        signal,
        fillPrice: quote.avgPrice,
        shares,
        usd: spend,
        latencyMs,
      };
    }

    const result = await this.placeOrder(signal.tokenId, spend, maxPrice);
    if (!result.ok) {
      // Free the outcome so a genuine later signal is not permanently blocked
      // by an order that never existed.
      this.store.releaseEntry(this.bot.id, signal.tokenId);
      this.store.recordCopy({
        bot: this.bot.id,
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

    // Prefer what the exchange says we got over what we expected to get. The
    // fallback is the quote, and it is a real fallback - some responses carry
    // no size at all - so the actual slippage is restated from the fill when
    // one is reported.
    const gotPrice = result.price ?? quote.avgPrice;
    // Derived from the price we actually got rather than the one we quoted, so
    // an unreported share count still yields a consistent position: we know
    // what we spent, and now we know what it bought.
    const gotShares = result.shares ?? spend / gotPrice;
    const gotUsd = result.shares !== undefined ? gotPrice * gotShares : spend;
    const realSlip = (gotPrice - signal.price) * 100;

    this.store.recordCopy({
      bot: this.bot.id,
      tokenId: signal.tokenId,
      conditionId: market.conditionId,
      outcome: market.outcome,
      title: market.title,
      eventSlug: market.eventSlug,
      sourceWallet: signal.wallet,
      side: 'BUY',
      sourcePrice: signal.price,
      fillPrice: gotPrice,
      usd: gotUsd,
      shares: gotShares,
      paper: false,
      status: 'filled',
      orderId: result.orderId,
      detail: `slip ${realSlip.toFixed(1)}¢${partialNote}`,
    });

    return {
      action: 'filled',
      reason: `bought at ${cents(gotPrice)} (slip ${realSlip.toFixed(1)}¢)${partialNote}`,
      signal,
      fillPrice: gotPrice,
      shares: gotShares,
      usd: gotUsd,
      latencyMs,
    };
  }
}

function cents(price: number): string {
  return `${(price * 100).toFixed(1)}¢`;
}
