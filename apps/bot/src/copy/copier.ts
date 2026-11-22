import {
  type Config,
  type CopyBotConfig,
  type CopySizeMode,
  botUsesExitMode,
  copyScopeOf,
  type ExitMode,
  formatCopyScope,
  formatTargetScope,
  gatesFor,
  inCopyScope,
  isTargetPaused,
  marketCategoryOf,
  parseTargetKey,
  portfolioFor,
  walletExitMode,
  walletPortfolios,
} from '../config.js';
import { logger } from '../logger.js';
import { takerFee, type MarketState } from '../polymarket.js';
import { expectedEndMs } from '../market-end.js';
import { formatMarketFilter, inMarketFilter } from '../market-filter.js';
import { entryTimingSkip } from '../entry-timing.js';
import { formatLeagueFilter, inLeagueFilter, leagueOfSlug } from '../league-filter.js';
import type { Store } from '../store.js';
import type { CopySignal } from './onchain.js';
import {
  type BookQuote,
  type ExitQuote,
  fetchBookQuote,
  fetchExitQuote,
  fetchMarketLimits,
  type MarketLimits,
  type OrderOutcome,
} from './clob.js';
import type { PaperLedger } from './ledger.js';

const log = logger('copy');

/** Outcome of evaluating one signal, for logging and Telegram. */
export interface CopyDecision {
  /** pending = a live buy accepted as delayed, being confirmed in the background. */
  action: 'filled' | 'skipped' | 'failed' | 'deferred' | 'pending';
  reason: string;
  signal: CopySignal;
  /** Price we would pay / did pay. */
  fillPrice?: number;
  shares?: number;
  usd?: number;
  /** Booked on an exit. */
  realizedPnl?: number;
  latencyMs?: number;
  /** The exchange order, for a pending buy - how its outcome finds its way back. */
  orderId?: string;
  /** Set on a deferred entry's buy: how long it waited in the queue on purpose. */
  deferredMs?: number;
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
/** A restored deferred entry this long past its kickoff is dropped, not bought in-play. */
const DEFER_RESTORE_GRACE_MS = 10 * 60_000;
/** Float margin on cent comparisons: a slip of exactly the cap is within it. */
export const SLIP_EPSILON_CENTS = 1e-6;
/**
 * How far below their price a DEFERRED buy may find the book. The slippage cap
 * only bounds paying more; an outcome whose game was decided against it while
 * the entry waited trades near 0.1c and passed (25 fills to 10-31, every one
 * lost). Hours after their fill, a book this far down means the game moved,
 * not that we found a bargain. Live signals keep their small negative slips.
 */
export const DEFER_MAX_DROP_CENTS = 10;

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

/** Round a dollar figure UP to the cent, so a budget never lands a hair short. */
function ceilCents(usd: number): number {
  return Math.ceil(usd * 100 - 1e-9) / 100;
}

/**
 * Polymarket's floor for a MARKET order, in dollars.
 *
 * The two order types take different minimums, and confusing them is expensive:
 *
 *   market (FOK/FAK) — denominated in DOLLARS, minimum $1
 *   limit  (GTC/GTD) — denominated in SHARES,  minimum `minimum_order_size` (5)
 *
 * A market's `minimum_order_size: 5` is therefore NOT a constraint on the
 * copies this bot places. Measured against 1,000 recent taker trades: 20% of
 * taker buys are between one and five shares, and they cluster at exactly
 * $1.00 across prices from 59c to 98c - $1 market orders, filling at one or two
 * shares apiece.
 */
const MARKET_ORDER_MIN_USD = 1;

/** How an entry will actually be sent, once the mode and the minimums are applied. */
export interface EntryPlan {
  /** FAK market order priced in dollars, or GTC limit order priced in shares. */
  kind: 'market' | 'limit';
  /** Worst-case dollars this entry can cost — what the budget gates check. */
  cost: number;
  /** Dollar amount for a market order. */
  usd?: number;
  /** Share count for a limit order. */
  shares?: number;
  /** Limit price for a limit order, already on the market's tick. */
  limitPrice?: number;
}

/**
 * How to express one entry, given the mode and the two different minimums.
 *
 * The order types are not interchangeable and neither is strictly better:
 *
 *   market (FAK) — dollars, $1 minimum. Cheapest instrument ABOVE 20c.
 *   limit  (GTC) — shares,  5-share minimum. Cheapest BELOW 20c, where five
 *                  shares of a nickel outcome is 25c and no market order can
 *                  go under a dollar.
 *
 * `usd` spends the configured size as a market order. `share` buys the share
 * minimum as a limit order, which is the only way to enter a cheap outcome for
 * less than a dollar.
 *
 * The limit is priced at `maxPrice` — the slippage cap — so the order CROSSES
 * the book and takes liquidity immediately instead of resting. Rounded DOWN to
 * the tick, because rounding up would pay past the cap the caller set.
 */
export function planEntry(
  sizeUsd: number,
  mode: CopySizeMode,
  maxPrice: number,
  limits: MarketLimits | null,
): EntryPlan {
  if (mode === 'share' && limits !== null) {
    const limitPrice = floorToTick(maxPrice, limits.tickSize);
    // Enough shares to spend the configured size, but never under the minimum.
    const shares = Math.max(limits.minOrderSize, sizeUsd / limitPrice);
    return { kind: 'limit', shares, limitPrice, cost: ceilCents(shares * limitPrice) };
  }
  const usd = Math.max(sizeUsd, MARKET_ORDER_MIN_USD);
  return { kind: 'market', usd, cost: usd };
}

/**
 * Round a price DOWN onto the market's tick.
 *
 * The epsilon and the re-rounding are not cosmetic: `0.2 / 0.001` is
 * 199.99999999999997 in binary, and a price of 0.19999999999999998 is rejected
 * outright as off the tick.
 */
export function floorToTick(price: number, tickSize: number): number {
  const ticks = Math.floor(price / tickSize + 1e-9);
  const decimals = Math.max(0, Math.ceil(-Math.log10(tickSize)));
  return Number((ticks * tickSize).toFixed(decimals));
}

/**
 * Running total of what a wallet has committed to one outcome recently.
 *
 * A taker order arrives as ONE signal for its whole size (its own log; both
 * feeds), but a position is often built from several: a resting order hit by
 * a trickle of takers, or several orders over a few minutes. Testing
 * MIN_COPY_USD against one fill would reject exactly those. Summing over a
 * window fixes that without waiting: the copy fires on whichever fill pushes
 * the running total past the threshold. (Until 2026-10-23 the chain feed also
 * emitted every counterparty's log, which counted a taker order about twice.)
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
  /** A WEATHER_TAG_SLUGS market, exclusive of the two above. */
  isWeather: boolean;
  /** Unix ms kickoff, 0 when the market is not a scheduled fixture. */
  gameStartMs: number;
  /** Unix ms the market is scheduled to end; 0 or absent = unknown, skipped when MAX_DAYS_TO_END is on. */
  endMs?: number;
  /** Gamma sportsMarketType: a game market's end is measured from its kickoff (market-end.ts). */
  sportsMarketType?: string;
  /** The event's title - names a multi-day cricket format (market-end.ts). */
  eventTitle?: string;
  /** Taker fee schedule, charged on paper fills. Absent = no fee. */
  takerFeeRate?: number;
  takerFeeExponent?: number;
}

/**
 * The taker fee on a fill in this market, in dollars.
 *
 * Paper takes it out of the shares bought. The exchange takes it in USDC - on
 * top of a live buy, out of a live sell's proceeds - so a live row books
 * price × shares + fee on a buy and − fee on a sell. Booking price × shares
 * alone left it out: slot 100's first 75 buys and 5 sells paid $2.09 its book
 * never saw (2026-10-25, against the account's activity: 2.04 sh at 49c cost
 * $1.0255, not $1.00).
 */
export function feeOn(market: MarketMeta | null, shares: number, price: number): number {
  return takerFee(shares, price, market?.takerFeeRate ?? 0, market?.takerFeeExponent ?? 1);
}

/** A buy that cleared every gate except time-to-kickoff. */
interface DeferredEntry {
  signal: CopySignal;
  market: MarketMeta;
  queuedAt: number;
  readyAt: number;
}

/** Public view of one deferred entry for status / dashboard. */
export interface DeferredSnapshot {
  tokenId: string;
  outcome: string;
  title: string;
  eventSlug: string;
  sourcePrice: number;
  sourceWallet: string;
  queuedAt: number;
  readyAt: number;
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
  /**
   * deferKey (target|tokenId) → deferred buy waiting for the pre-kickoff window.
   * Per target, like the entry claim: keyed by token alone, a second target's
   * buy of an outcome another target had queued was answered "already deferred"
   * and never bought - the skip CLAUDE.md forbids for portfolio bots.
   */
  private readonly deferred = new Map<string, DeferredEntry>();
  private readonly deferTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Runner wakes the serial queue when a deferred entry becomes due. */
  private wake: (() => void) | null = null;

  constructor(
    private readonly cfg: Config,
    /** This bot's own sizing, thresholds and wallets. */
    readonly bot: CopyBotConfig,
    private readonly store: Store,
    private readonly ledger: PaperLedger,
    private readonly resolveMarket: (tokenId: string, conditionId?: string) => Promise<MarketMeta | null>,
    private readonly placeOrder: (tokenId: string, usd: number, maxPrice: number) => Promise<OrderOutcome>,
    private readonly sellOrder: (tokenId: string, shares: number, minPrice: number) => Promise<OrderOutcome> = async () => ({
      ok: false,
      detail: 'live selling not configured',
    }),
    /** GTC limit buy, for COPY_SIZE_MODE=share. Shares, not dollars. */
    private readonly placeLimitOrder: (
      tokenId: string,
      shares: number,
      limitPrice: number,
    ) => Promise<OrderOutcome> = async () => ({ ok: false, detail: 'limit orders not configured' }),
    /**
     * What a wallet holds of an outcome on chain right now (OutcomeBalances),
     * null when unreadable. Asked before a flip sells and before a deferred
     * entry is bought - the decisions that turn on whether the TARGET is out.
     */
    private readonly targetShares: (wallet: string, tokenId: string) => Promise<number | null> = async () => null,
    /**
     * The market's state read fresh, past every cache - asked of each deferred
     * entry on the 5-minute sweep and again when it comes due, since Gamma
     * moves kickoffs after we cached them and closes called-off matches. Null
     * (or a throw) when unreadable; the entry then goes on what it saved.
     */
    private readonly marketState: (tokenId: string) => Promise<MarketState | null> = async () => null,
  ) {
    this.recentSize = new RecentSize(bot.minCopyWindowMs);
    this.consensus = new ConsensusTracker(bot.consensusWindowMs);
  }

  /** Wire a callback that re-enters the runner's serial queue to flush due entries. */
  setWakeHandler(wake: () => void): void {
    this.wake = wake;
  }

  /** How many deferred entries are waiting (for status / tests). */
  get deferredCount(): number {
    return this.deferred.size;
  }

  /** Snapshot of the pending-until-kickoff queue, soonest first. */
  listDeferred(): DeferredSnapshot[] {
    return [...this.deferred.values()]
      .map((e) => ({
        tokenId: e.signal.tokenId,
        outcome: e.market.outcome,
        title: e.market.title,
        eventSlug: e.market.eventSlug,
        sourcePrice: e.signal.price,
        sourceWallet: e.signal.wallet,
        queuedAt: e.queuedAt,
        readyAt: e.readyAt,
        gameStartMs: e.market.gameStartMs,
      }))
      .sort((a, b) => a.readyAt - b.readyAt || a.gameStartMs - b.gameStartMs);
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
    return this.closeShares(signal, position, sellShares, latencyMs, `they sold ${(fraction * 100).toFixed(0)}%`);
  }

  /**
   * When a target flips - sells out of one outcome, then buys the other side of
   * the same market - sell what this bot holds of the first outcome FROM THAT
   * TARGET, before the new buy is handled. Only for a portfolio whose sell mode
   * is flip (its own exit:, else the bot's EXIT_MODE).
   *
   * "Sold out" is the target's own book reaching zero (its fills since we began
   * watching), so a target that trims or holds both sides on purpose - a hedge,
   * a weather ladder - is not a flip and keeps the old position: over 146
   * settled both-sides markets, 118 were that, and holding was the faithful copy
   * there. Over the 28 real flips (d3b0 2026-10-23: Team Liquid sold, 1win bought
   * a minute later) holding both lost the spread and fees twice and left a
   * position the target never had; mirroring them was ~$7-10 better.
   *
   * The entry claim on the old outcome stays: a target flipping back is not
   * re-entered, the same one-entry-per-outcome rule as everywhere else.
   */
  async flipExits(signal: CopySignal): Promise<CopyDecision[]> {
    if (!botUsesExitMode(this.bot, 'flip') || signal.side !== 'BUY' || this.bot.mode === 'consensus') return [];
    const market = await this.resolveMarket(signal.tokenId);
    if (!market?.conditionId) return [];
    // Both outcomes are one market, so the buy's portfolio is the old side's too.
    if (gatesFor(this.bot, this.portfolioOf(signal.wallet, market) ?? signal.wallet).exitMode !== 'flip') return [];
    const out: CopyDecision[] = [];
    for (const held of this.store.sharesFromTarget(this.bot.id, this.bot.paper, market.conditionId, signal.wallet)) {
      if (held.tokenId === signal.tokenId || held.shares < DUST_SHARES) continue;
      // What they hold ON CHAIN, not our fill-folded book: a book misses MERGEs
      // and anything bought before it existed, and reads a first-seen sell as
      // "out". Still holding it is a hedge or a ladder, not a flip; unreadable
      // is not "out" either.
      const theirs = await this.targetShares(signal.wallet, held.tokenId);
      if (theirs === null || theirs >= DUST_SHARES) continue;
      const position = this.store.findOpenPosition(this.bot.id, held.tokenId, this.bot.paper);
      if (!position) continue;
      // The sell this mirrors, as a signal on the old outcome: the old side is
      // worth about 1 - what they paid for the new one.
      const exitSignal: CopySignal = {
        ...signal,
        side: 'SELL',
        tokenId: held.tokenId,
        price: Math.max(0.001, 1 - signal.price),
        usd: Math.max(0.001, 1 - signal.price) * held.shares,
        shares: held.shares,
      };
      const sell = Math.min(held.shares, position.shares);
      out.push(
        await this.closeShares(exitSignal, position, sell, Date.now() - signal.seenAt, 'flip', `FLIP · they left ${position.outcome} for ${market.outcome} (their exit est. ~${cents(exitSignal.price)})`),
      );
    }
    return out;
  }

  /**
   * Sell `sellShares` of an open position at the bid - paper or live - and book
   * it. Shared by mirrored exits and flip exits. `why` explains a partial sale;
   * `headline` (a flip) leads the summary.
   */
  private async closeShares(
    signal: CopySignal,
    position: NonNullable<ReturnType<Store['findOpenPosition']>>,
    sellShares: number,
    latencyMs: number,
    why: string,
    headline = '',
  ): Promise<CopyDecision> {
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

    // Charged to proceeds on paper. A live exit's fee is taken by the exchange,
    // so there it is only recorded - see the live branch below.
    const market = await this.resolveMarket(signal.tokenId);
    const fee = this.bot.paper ? feeOn(market, sellShares, quote.avgPrice) : 0;
    const proceeds = quote.avgPrice * sellShares - fee;
    const pnl = proceeds - costSold;
    const pnlPct = costSold > 0 ? (pnl / costSold) * 100 : 0;
    const scale = partial
      ? `${((sellShares / position.shares) * 100).toFixed(0)}% of position ` +
        `(${why}${thin ? ', bid side thin' : ''}) · `
      : '';
    const summary =
      `${headline ? `${headline} · ` : ''}${scale}${cents(position.entryPrice)} → ${cents(quote.avgPrice)} · ` +
      `${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)} (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}%)` +
      `${fee > 0 ? ` · fee $${fee.toFixed(3)}` : ''}`;

    if (this.bot.paper) {
      this.ledger.credit(proceeds);
      this.recordExit(signal, position, quote.avgPrice, proceeds, sellShares, true, 'filled', undefined, `paper · ${summary}`, fee);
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
    // Not under 1c: 0.001 is off a 0.01 market's tick and the client rejects the
    // whole order as an invalid price (1c is on every tick size).
    const minPrice = Math.max(
      0.01,
      quote.avgPrice - gatesFor(this.bot, this.portfolioOf(signal.wallet, market) ?? signal.wallet).maxSlippageCents / 100,
    );
    const result = await this.sellOrder(signal.tokenId, sellShares, minPrice);
    if (!result.ok) {
      this.recordExit(signal, position, 0, 0, sellShares, false, 'failed', undefined, result.detail);
      return { action: 'failed', reason: `exit failed: ${result.detail}`, signal, latencyMs };
    }

    const filledPrice = result.price ?? quote.avgPrice;
    const filledShares = result.shares ?? sellShares;
    // The exchange keeps the fee out of the proceeds (see feeOn).
    const liveFee = feeOn(market, filledShares, filledPrice);
    const realProceeds = filledPrice * filledShares - liveFee;
    const realCost = position.cost * Math.min(1, filledShares / position.shares);
    this.ledger.credit(realProceeds);
    this.recordExit(signal, position, filledPrice, realProceeds, filledShares, false, 'filled', result.orderId, summary, liveFee);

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
    fee = 0,
  ): void {
    this.store.recordCopy({
      fee,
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
   * The sell mode a fill of this target follows. A wallet whose portfolios here
   * agree (every target before 2026-11-18) needs no market read for it.
   */
  private async exitModeOf(signal: CopySignal): Promise<ExitMode> {
    const same = walletExitMode(this.bot, signal.wallet);
    if (same) return same;
    const market = await this.resolveMarket(signal.tokenId);
    const key = this.portfolioOf(signal.wallet, market);
    return key ? gatesFor(this.bot, key).exitMode : this.bot.exitMode;
  }

  /** The portfolio (config.ts targetKey) a fill of `wallet` in this market belongs to; undefined = none here covers its category. */
  private portfolioOf(wallet: string, market: MarketMeta | null): string | undefined {
    return portfolioFor(this.bot, wallet, market ? marketCategoryOf(market) : null);
  }

  private noPortfolio(wallet: string, market: MarketMeta | null): string {
    const has = walletPortfolios(this.bot, wallet)
      .map((k) => parseTargetKey(k).category)
      .filter(Boolean)
      .join(' + ');
    const cat = market ? (marketCategoryOf(market) ?? 'another category') : 'an unknown category';
    return `a ${cat} market - this target is copied here for ${has || 'other categories'} only`;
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

    // A source exit invalidates any deferred copy of that outcome — even under
    // manual exit mode, where we would not mirror the sell into our book.
    // `sourceHeld` is the size BEFORE this fill (exit math); the book already
    // reflects AFTER, which is what tells us they are flat.
    if (signal.side === 'SELL') {
      if (this.store.getSourceShares(signal.tokenId) < DUST_SHARES) {
        this.cancelDeferred(signal.tokenId, 'source exited');
      } else if ((this.store.getSourceWalletShares(signal.wallet, signal.tokenId) ?? Infinity) < DUST_SHARES) {
        // This target is out though others still hold it: drop its own entry.
        this.cancelDeferredOf(signal, 'source exited');
      }
    }

    // Entries only unless exits are explicitly automated. Positions still
    // close: settlement is swept on COPY_SETTLE_INTERVAL_MS regardless of mode.
    // Under `flip` a sell is still not mirrored on its own: only the buy of the
    // other side that completes a flip closes the old one (flipExits).
    // Each portfolio's own sell mode (exit:), else the bot's.
    if (signal.side === 'SELL') {
      const exitMode = await this.exitModeOf(signal);
      if (exitMode !== 'auto') {
        return { action: 'skipped', reason: `sell ignored (sell mode ${exitMode})`, signal, latencyMs };
      }
      return this.exit(signal, latencyMs, sourceHeld);
    }

    // Which portfolio this fill belongs to. A wallet with one portfolio here
    // (every target before 2026-11-16, every paper bot) needs no market for
    // that, so the checks below run in the order they always did; a wallet
    // that is an esports AND a sports portfolio needs the market's category
    // first - each portfolio has its own gates.
    let early: MarketMeta | null = null;
    let key = walletPortfolios(this.bot, signal.wallet)[0]!;
    if (walletPortfolios(this.bot, signal.wallet).length > 1) {
      early = await this.resolveMarket(signal.tokenId);
      if (!early) return { action: 'skipped', reason: 'could not resolve the market for this token', signal, latencyMs };
      const found = this.portfolioOf(signal.wallet, early);
      if (!found) return { action: 'skipped', reason: this.noPortfolio(signal.wallet, early), signal, latencyMs };
      key = found;
    }

    // A target paused on its own (live_pause): no new buys, nothing deferred.
    // Its sells were handled above, so a flip still closes what it holds.
    if (isTargetPaused(this.bot, key)) {
      return { action: 'skipped', reason: 'this target is paused - no new buys from it', signal, latencyMs };
    }

    // This target's own gates where the bot has per-target settings.
    const gates = gatesFor(this.bot, key);
    if (signal.price > gates.maxBuyPrice) {
      return {
        action: 'skipped',
        reason: `their price ${cents(signal.price)} is above MAX_BUY_PRICE ${cents(gates.maxBuyPrice)}`,
        signal,
        latencyMs,
      };
    }
    // 0 = off. Paper rule B/C: a floor on entry price (PROJECT-REVIEW Step 3).
    if (gates.minBuyPrice > 0 && signal.price < gates.minBuyPrice) {
      return {
        action: 'skipped',
        reason: `their price ${cents(signal.price)} is below MIN_BUY_PRICE ${cents(gates.minBuyPrice)}`,
        signal,
        latencyMs,
      };
    }

    // Only mirror trades the wallet actually committed to. Measured on the
    // running total of their fills over MIN_COPY_WINDOW_MS, not on this one,
    // so a position built from several orders or maker fills over a few
    // minutes still qualifies on whichever fill crosses the threshold.
    const committed = this.recentSize.add(signal.wallet, signal.tokenId, signal.usd);
    if (gates.minCopyUsd > 0 && committed < gates.minCopyUsd) {
      return {
        action: 'skipped',
        reason:
          `they committed $${committed.toFixed(2)} in ${Math.round(this.bot.minCopyWindowMs / 60_000)}m, ` +
          `below its MIN_COPY_USD (${gates.minCopyUsd})`,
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

    const market = early ?? (await this.resolveMarket(signal.tokenId));
    if (!market) {
      return { action: 'skipped', reason: 'could not resolve the market for this token', signal, latencyMs };
    }
    if (!inCopyScope(this.bot.scope ?? copyScopeOf(this.cfg.marketScope), market)) {
      return {
        action: 'skipped',
        reason: this.bot.scope
          ? `outside its SCOPE=${formatCopyScope(this.bot.scope)}`
          : `outside MARKET_SCOPE=${this.cfg.marketScope}`,
        signal,
        latencyMs,
      };
    }
    // The portfolio's entry timing (entry-timing.ts): `pregame` is paper rule A
    // (analyze-targets --pregame), `inplay` its mirror (--inplay). Judged by the
    // TARGET's fill - block time when the feed has it, else when we saw it - so
    // a pre-game fill is skipped before it is ever deferred to kickoff.
    const fillAt = signal.blockTimeMs ?? signal.seenAt;
    const offTiming = entryTimingSkip(gates.timing, fillAt, market.gameStartMs);
    if (offTiming) return { action: 'skipped', reason: offTiming, signal, latencyMs };
    // Inside the bot's scope, a target can be narrowed to what it was graded on.
    if (gates.scope && !inCopyScope(gates.scope, market)) {
      return { action: 'skipped', reason: `outside this target's scope:${formatTargetScope(gates.scope)}`, signal, latencyMs };
    }
    // ...and to the market types it is copied on (market-filter.ts). Buys only:
    // a sell or flip exit of a position already held still follows the target.
    if (gates.markets && !inMarketFilter(gates.markets, market)) {
      const kind = market.sportsMarketType ? `${market.sportsMarketType} ${market.outcome}`.trim() : 'no market type';
      return { action: 'skipped', reason: `${kind} is outside markets:${formatMarketFilter(gates.markets)}`, signal, latencyMs };
    }
    // ...and to the leagues it is copied on (league-filter.ts), by the event
    // slug's first part. Buys only, like markets:.
    if (gates.leagues && !inLeagueFilter(gates.leagues, market.eventSlug)) {
      const league = leagueOfSlug(market.eventSlug) || 'no league';
      return { action: 'skipped', reason: `${league} is outside leagues:${formatLeagueFilter(gates.leagues)}`, signal, latencyMs };
    }
    // An unknown end is skipped, not waved through: of 55,541 markets the
    // screener cached by 2026-10-28, the 108 with no Gamma endDate were all
    // tournament outrights ("win the CS2 EWC 2026") - the very bets this
    // filter exists to keep out.
    // A game market ends soon after its kickoff, whatever placeholder endDate
    // Gamma gives it (market-end.ts: tennis, cricket and KBL end "7 days" out).
    const endMs = expectedEndMs({
      endMs: market.endMs ?? 0,
      gameStartMs: market.gameStartMs,
      sportsMarketType: market.sportsMarketType,
      eventTitle: market.eventTitle,
    });
    if (this.bot.maxDaysToEnd > 0 && !endMs) {
      return {
        action: 'skipped',
        reason: `market has no end date, so its MAX_DAYS_TO_END (${this.bot.maxDaysToEnd}) cannot be checked`,
        signal,
        latencyMs,
      };
    }
    // Counted from when the copy would be bought: a match the target backs days
    // ahead is deferred to near its kickoff and then holds cash for hours, not
    // days. Until 2026-11-05 it was counted from the target's fill, which
    // skipped 6918's Worlds playoff buys 3-4 days out (DK vs BLG, KC vs T1)
    // that the defer would have bought hours before they ended. An outright
    // has no kickoff, or ends far past it, and is still skipped.
    const buyAt = this.deferredBuyAt(market) ?? Date.now();
    if (this.bot.maxDaysToEnd > 0 && endMs && endMs - buyAt > this.bot.maxDaysToEnd * 86_400_000) {
      return {
        action: 'skipped',
        reason:
          `market ends ${((endMs - buyAt) / 86_400_000).toFixed(1)} days after the copy would be bought, ` +
          `beyond its MAX_DAYS_TO_END (${this.bot.maxDaysToEnd})`,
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

    // Hold the entry until near kickoff so cash is not locked for hours when
    // the source wallet loads early and the book is usually flat until then.
    // Size / consensus already cleared — flushDeferred re-enters at placeBuy
    // so those windows do not have to still be warm hours later.
    const readyAt = this.deferredBuyAt(market);
    if (readyAt !== null) return this.queueDeferred(signal, market, readyAt, latencyMs);

    return this.placeBuy(signal, market, latencyMs);
  }

  /** When a deferred entry on this market would be bought; null when it is bought now. */
  private deferredBuyAt(market: { gameStartMs: number }, now = Date.now()): number | null {
    if (!(this.bot.deferUntilStartMs > 0 && market.gameStartMs > 0)) return null;
    const readyAt = market.gameStartMs - this.bot.deferUntilStartMs;
    return now < readyAt ? readyAt : null;
  }

  /**
   * Buy every deferred entry whose pre-kickoff window has opened.
   *
   * Called from the runner's serial queue (timer wake + maintain tick). Entries
   * whose source has exited are cancelled rather than filled.
   */
  async flushDeferred(now = Date.now()): Promise<CopyDecision[]> {
    const due = [...this.deferred.values()]
      .filter((e) => now >= e.readyAt)
      .sort((a, b) => a.readyAt - b.readyAt);
    const out: CopyDecision[] = [];
    for (const entry of due) {
      const key = this.deferKey(entry.signal);
      this.clearDeferTimer(key);
      this.dropDeferred(key);
      out.push(await this.executeDeferred(entry, now));
    }
    return out;
  }

  private async executeDeferred(entry: DeferredEntry, now: number): Promise<CopyDecision> {
    const { signal } = entry;
    const latencyMs = now - signal.seenAt;
    // The target that queued it, on chain: summed over every tracked wallet, one
    // target's exit was missed while any other held the token, and a MERGE out
    // was never seen at all. Unreadable falls back to that target's own book,
    // then to the shared one.
    const held =
      (await this.targetShares(signal.wallet, signal.tokenId)) ??
      this.store.getSourceWalletShares(signal.wallet, signal.tokenId) ??
      this.store.getSourceShares(signal.tokenId);
    if (held < DUST_SHARES) {
      return {
        action: 'skipped',
        reason: 'deferred entry cancelled — source no longer holds',
        signal,
        latencyMs,
      };
    }

    // The kickoff it was queued on can be stale: Gamma moved starts ~1h earlier
    // after we cached them, and 15 deferred buys (slots 5, 9, 11 and live 100
    // among them, 09-30 to 10-31) landed 45 minutes into play - HLE-BLG Game 1
    // at 0.1c, already lost. The sweep re-reads it every 5 minutes; once more
    // here, since a kickoff can move inside that gap.
    const check = this.recheck(entry, await this.readState(signal.tokenId), now);
    if (!check.ok) {
      return { action: 'skipped', reason: `deferred entry cancelled — ${check.cancel}`, signal, latencyMs };
    }
    const { market } = check;
    // Moved later: wait for the new window rather than buying an hour early.
    const readyAt = market.gameStartMs > 0 ? market.gameStartMs - this.bot.deferUntilStartMs : 0;
    if (this.bot.deferUntilStartMs > 0 && now < readyAt) {
      return this.queueDeferred(signal, market, readyAt, latencyMs, entry.queuedAt);
    }
    // Marked, so its alert does not present the deliberate wait as copy delay
    // ("Detected: 5665896ms after the block" for a 94-minute deferral, 10-24).
    return { ...(await this.placeBuy(signal, market, latencyMs, true)), deferredMs: now - entry.queuedAt };
  }

  /**
   * Re-read every queued entry's market (the 5-minute sweep). A closed market,
   * one no longer taking orders, or a game already started is cancelled; a
   * moved kickoff moves the entry's window with it, earlier as well as later,
   * so a start brought forward is still bought before it rather than lost.
   * Returns the cancels, for the runner to record like any other skip.
   */
  async recheckDeferred(now = Date.now()): Promise<CopyDecision[]> {
    const out: CopyDecision[] = [];
    for (const [key, entry] of [...this.deferred]) {
      const check = this.recheck(entry, await this.readState(entry.signal.tokenId), now);
      if (!check.ok) {
        this.clearDeferTimer(key);
        this.dropDeferred(key);
        out.push({
          action: 'skipped',
          reason: `deferred entry cancelled — ${check.cancel}`,
          signal: entry.signal,
          latencyMs: now - entry.signal.seenAt,
        });
        continue;
      }
      if (check.market.gameStartMs === entry.market.gameStartMs || !(check.market.gameStartMs > 0)) continue;
      const readyAt = check.market.gameStartMs - this.bot.deferUntilStartMs;
      log.info(
        `[${this.bot.label}] kickoff moved ${Math.round((check.market.gameStartMs - entry.market.gameStartMs) / 60_000)}m ` +
          `for ${entry.market.title} (${entry.market.outcome}) — deferred entry re-armed`,
      );
      this.keepDeferred(key, { ...entry, market: check.market, readyAt });
      this.armDeferTimer(key, readyAt);
    }
    return out;
  }

  /** Fresh state, or null when Gamma cannot be read - the entry then keeps what it saved. */
  private async readState(tokenId: string): Promise<MarketState | null> {
    try {
      return await this.marketState(tokenId);
    } catch (err) {
      log.warn(`market state lookup failed for token ${tokenId.slice(0, 14)}…`, err);
      return null;
    }
  }

  /** What a fresh read says about a queued entry: why to drop it, or its market with the kickoff as it is now. */
  private recheck(
    entry: DeferredEntry,
    state: MarketState | null,
    now: number,
  ): { ok: false; cancel: string } | { ok: true; market: MarketMeta } {
    if (state?.closed) return { ok: false, cancel: 'the market has closed' };
    if (state && !state.acceptingOrders) return { ok: false, cancel: 'the market no longer takes orders' };
    const market = state && state.gameStartMs > 0 ? { ...entry.market, gameStartMs: state.gameStartMs } : entry.market;
    if (market.gameStartMs > 0 && now >= market.gameStartMs) {
      const earlier = Math.round((entry.market.gameStartMs - market.gameStartMs) / 60_000);
      return { ok: false, cancel: `the game has started${earlier > 0 ? ` (kickoff moved ${earlier}m earlier)` : ''}` };
    }
    return { ok: true, market };
  }

  private queueDeferred(
    signal: CopySignal,
    market: MarketMeta,
    readyAt: number,
    latencyMs: number,
    queuedAt = Date.now(),
  ): CopyDecision {
    const key = this.deferKey(signal);
    const existing = this.deferred.get(key);
    if (existing) {
      const mins = Math.max(0, Math.round((existing.readyAt - Date.now()) / 60_000));
      return {
        action: 'deferred',
        reason: `already deferred until ~${mins}m before kickoff`,
        signal,
        latencyMs,
      };
    }

    if (this.deferred.size >= this.bot.deferMaxPending) {
      let farthest: DeferredEntry | null = null;
      for (const e of this.deferred.values()) {
        if (!farthest || e.market.gameStartMs > farthest.market.gameStartMs) farthest = e;
      }
      if (farthest && market.gameStartMs < farthest.market.gameStartMs) {
        const dropped = this.deferKey(farthest.signal);
        this.clearDeferTimer(dropped);
        this.dropDeferred(dropped);
      } else {
        return {
          action: 'skipped',
          reason: `defer queue full (${this.bot.deferMaxPending}) — sooner kickoffs preferred`,
          signal,
          latencyMs,
        };
      }
    }

    this.keepDeferred(key, { signal, market, queuedAt, readyAt });
    this.armDeferTimer(key, readyAt);
    const mins = Math.max(0, Math.round((readyAt - Date.now()) / 60_000));
    const windowMins = Math.round(this.bot.deferUntilStartMs / 60_000);
    return {
      action: 'deferred',
      reason:
        `deferred until ${windowMins}m before kickoff (~${mins}m from now) — ` +
        `frees cash until near start`,
      signal,
      latencyMs,
    };
  }

  /**
   * The queue's key: the same per-target key as the entry claim, so each target
   * of a portfolio bot gets its own deferred entry and a consensus bot one.
   */
  private deferKey(signal: CopySignal): string {
    return `${this.bot.mode === 'consensus' ? '' : signal.wallet.toLowerCase()}|${signal.tokenId}`;
  }

  /** Queue an entry - in memory and in the database, so a restart keeps it. */
  private keepDeferred(key: string, entry: DeferredEntry): void {
    this.deferred.set(key, entry);
    this.store.putDeferred(
      this.bot.id,
      key,
      JSON.stringify(entry, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
      entry.readyAt,
    );
  }

  private dropDeferred(key: string): void {
    this.deferred.delete(key);
    this.store.deleteDeferred(this.bot.id, key);
  }

  /**
   * Re-arm the entries queued before a restart. One whose kickoff passed while
   * the bot was down is dropped, not bought into a running game at whatever
   * the price has become: the deferral's whole premise is buying just before
   * the start. Called by the runner once the wake handler is set.
   */
  restoreDeferred(now = Date.now()): { restored: number; expired: number } {
    let restored = 0;
    let expired = 0;
    for (const row of this.store.listDeferredRows(this.bot.id)) {
      let entry: DeferredEntry;
      try {
        entry = JSON.parse(row.entry) as DeferredEntry;
        entry.signal.blockNumber = BigInt(entry.signal.blockNumber as unknown as string);
      } catch {
        this.store.deleteDeferred(this.bot.id, row.key);
        continue;
      }
      if (entry.market.gameStartMs > 0 && now > entry.market.gameStartMs + DEFER_RESTORE_GRACE_MS) {
        this.store.deleteDeferred(this.bot.id, row.key);
        expired++;
        continue;
      }
      this.deferred.set(row.key, entry);
      this.armDeferTimer(row.key, entry.readyAt);
      restored++;
    }
    return { restored, expired };
  }

  /**
   * Drop every queued entry on a token, whichever target queued it. The source
   * book behind "source exited" is per token, not per wallet, so that is the
   * granularity a cancel can be decided at. Returns true when something went.
   */
  cancelDeferred(tokenId: string, _why: string): boolean {
    let cancelled = false;
    for (const [key, e] of this.deferred) {
      if (e.signal.tokenId !== tokenId) continue;
      this.clearDeferTimer(key);
      this.dropDeferred(key);
      cancelled = true;
    }
    return cancelled;
  }

  /** Drop the one queued entry `signal`'s target made on its token. */
  cancelDeferredOf(signal: CopySignal, _why: string): boolean {
    const key = this.deferKey(signal);
    this.clearDeferTimer(key);
    const had = this.deferred.has(key);
    this.dropDeferred(key);
    return had;
  }

  private armDeferTimer(key: string, readyAt: number): void {
    this.clearDeferTimer(key);
    const delay = Math.max(0, readyAt - Date.now());
    const timer = setTimeout(() => {
      this.deferTimers.delete(key);
      this.wake?.();
    }, delay);
    timer.unref?.();
    this.deferTimers.set(key, timer);
  }

  private clearDeferTimer(key: string): void {
    const timer = this.deferTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.deferTimers.delete(key);
    }
  }

  /**
   * Cash / book / claim / place — shared by live signals already in the window
   * and by deferred flushes that cleared gates hours earlier.
   */
  private async placeBuy(
    signal: CopySignal,
    market: MarketMeta,
    latencyMs: number,
    deferred = false,
  ): Promise<CopyDecision> {
    // Again here: an entry deferred before the pause is flushed through this path.
    const key = this.portfolioOf(signal.wallet, market);
    if (!key) return { action: 'skipped', reason: this.noPortfolio(signal.wallet, market), signal, latencyMs };
    if (isTargetPaused(this.bot, key)) {
      return { action: 'skipped', reason: 'this target is paused - no new buys from it', signal, latencyMs };
    }
    const gates = gatesFor(this.bot, key);
    const portfolioCategory = parseTargetKey(key).category ?? undefined;
    // One entry per outcome PER TARGET: a second target backing the same
    // outcome is its own copy on its own book. A consensus bot enters once,
    // whoever voted.
    const entryKey = this.bot.mode === 'consensus' ? '' : signal.wallet;

    // Cheap checks before the claim, so a rejected signal leaves no trace.
    if (this.store.hasEnteredBefore(this.bot.id, signal.tokenId, this.bot.paper, entryKey)) {
      return { action: 'skipped', reason: 'already entered this outcome once (re-entry disabled)', signal, latencyMs };
    }
    const open = this.store.openCopyPositions(this.bot.id, this.bot.paper);
    if (open >= this.bot.maxOpenPositions) {
      return { action: 'skipped', reason: `at MAX_OPEN_POSITIONS (${open})`, signal, latencyMs };
    }
    // Cap the order at their price plus the allowance, never at the raw book -
    // otherwise a thin book fills us far above the signal we are copying.
    // Rounded to 1e-6 before the client floors it to the tick: 0.77 + 0.01 can
    // land at 0.7799999..., which floors to 0.77 and loses the whole allowance.
    const maxPrice = Math.min(Math.round((signal.price + gates.maxSlippageCents / 100) * 1e6) / 1e6, gates.maxBuyPrice);

    // Which instrument this entry is, and what it can cost. Known HERE, before
    // the daily limit and the bankroll are checked, because in `share` mode the
    // cost is not the configured size.
    const limits = await fetchMarketLimits(market.conditionId);
    const plan = planEntry(gates.sizeUsd, gates.sizeMode, maxPrice, limits);
    const budget = plan.cost;

    const spent = this.store.spentToday(this.bot.id, this.bot.paper);
    if (spent + budget > this.bot.dailySpendLimitUsd) {
      return {
        action: 'skipped',
        reason:
          `daily limit reached ($${spent.toFixed(2)} of $${this.bot.dailySpendLimitUsd}` +
          `${budget > gates.sizeUsd ? `, this entry needs ${budget.toFixed(2)}` : ''})`,
        signal,
        latencyMs,
      };
    }

    if (gates.targetDailyLimitUsd > 0) {
      const spentByTarget = this.store.spentToday(this.bot.id, this.bot.paper, signal.wallet, portfolioCategory);
      if (spentByTarget + budget > gates.targetDailyLimitUsd) {
        return {
          action: 'skipped',
          reason: `this target's daily limit reached (${spentByTarget.toFixed(2)} of ${gates.targetDailyLimitUsd})`,
          signal,
          latencyMs,
        };
      }
    }

    // Several targets on one outcome are each copied - up to this rail, which
    // is off unless set, and says so when it bites.
    if (this.bot.maxUsdPerOutcome > 0) {
      const held =
        (this.store.findOpenPosition(this.bot.id, signal.tokenId, this.bot.paper)?.cost ?? 0) +
        this.store.pendingUsd(this.bot.id, signal.tokenId, this.bot.paper);
      if (held + budget > this.bot.maxUsdPerOutcome + 1e-9) {
        return {
          action: 'skipped',
          reason: `capped: ${held.toFixed(2)} already on this outcome (MAX_USD_PER_OUTCOME ${this.bot.maxUsdPerOutcome})`,
          signal,
          latencyMs,
        };
      }
    }

    // The bankroll is a real constraint in BOTH books. A paper run that keeps
    // buying from an infinite wallet cannot tell you whether the strategy
    // survives; a live bot with no cash check simply sends orders the account
    // cannot pay for, and learns that one exchange rejection at a time - which
    // is how two live bots sharing a funder starve each other silently.
    const cash = await this.ledger.availableCash();
    if (cash + 1e-9 < budget) {
      return {
        action: 'skipped',
        reason:
          `${this.bot.paper ? 'paper balance' : 'account cash'} exhausted ` +
          `($${cash.toFixed(2)} left, need $${budget.toFixed(2)})`,
        signal,
        latencyMs,
      };
    }

    // What the book actually offers now - the whole point of the slippage gate
    // is that their order is WHY the price moved.
    let quote: BookQuote | null = null;
    try {
      quote = await fetchBookQuote(signal.tokenId, budget);
    } catch (err) {
      log.warn('order book lookup failed', err);
    }
    if (!quote || !(quote.avgPrice > 0)) {
      return { action: 'skipped', reason: 'no book liquidity to price against', signal, latencyMs };
    }

    const slipCents = (quote.avgPrice - signal.price) * 100;
    // With a float margin: (0.78 - 0.77) * 100 is 1.0000000000000009, so a move
    // of exactly the cap was refused at most prices - 18 of slot 100's 48
    // slippage skips (2026-10-23) moved exactly 1 tick against a 1c cap, the
    // usual cost of copying a maker fill.
    if (slipCents > gates.maxSlippageCents + SLIP_EPSILON_CENTS) {
      return {
        action: 'skipped',
        reason:
          `book moved ${slipCents.toFixed(1)}¢ past their ${cents(signal.price)} ` +
          `(limit ${gates.maxSlippageCents}¢)`,
        signal,
        fillPrice: quote.avgPrice,
        latencyMs,
      };
    }
    if (deferred && -slipCents > DEFER_MAX_DROP_CENTS + SLIP_EPSILON_CENTS) {
      return {
        action: 'skipped',
        reason:
          `book fell ${(-slipCents).toFixed(1)}¢ below their ${cents(signal.price)} while it waited ` +
          `(limit ${DEFER_MAX_DROP_CENTS}¢) — the game has likely moved`,
        signal,
        fillPrice: quote.avgPrice,
        latencyMs,
      };
    }
    if (quote.avgPrice > gates.maxBuyPrice) {
      return {
        action: 'skipped',
        reason: `book price ${cents(quote.avgPrice)} is above MAX_BUY_PRICE`,
        signal,
        fillPrice: quote.avgPrice,
        latencyMs,
      };
    }
    if (gates.minBuyPrice > 0 && quote.avgPrice < gates.minBuyPrice) {
      return {
        action: 'skipped',
        reason: `book price ${cents(quote.avgPrice)} is below MIN_BUY_PRICE`,
        signal,
        fillPrice: quote.avgPrice,
        latencyMs,
      };
    }

    // What the book can actually sell us, which on a thin esports market is
    // routinely less than we asked for. Sizing off the requested amount instead
    // was booking a whole dollar against twenty cents of asks - a paper result
    // flattered by liquidity that was never there.
    const spend = Math.min(budget, quote.fillableUsd);
    if (spend < budget * MIN_FILL_FRACTION) {
      return {
        action: 'skipped',
        reason:
          `book holds only $${quote.available.toFixed(2)} of asks — ` +
          `fills $${spend.toFixed(2)} of $${budget.toFixed(2)}`,
        signal,
        fillPrice: quote.avgPrice,
        latencyMs,
      };
    }

    // Whichever instrument this is, the book has to support its own minimum.
    //
    // A thin book is what breaks this: `spend` is capped by what the asks can
    // absorb, so a $1 market order against 80c of liquidity sends 80c and is
    // refused, and a 5-share limit order against 3 shares of asks cannot be
    // shrunk to fit. Caught here rather than at the exchange.
    if (plan.kind === 'market' && spend < MARKET_ORDER_MIN_USD) {
      return {
        action: 'failed',
        reason:
          `$${spend.toFixed(2)} is below Polymarket's $${MARKET_ORDER_MIN_USD.toFixed(2)} market-order minimum ` +
          `(the book held only $${quote.available.toFixed(2)} of asks at or under ${cents(maxPrice)})`,
        signal,
        fillPrice: quote.avgPrice,
        latencyMs,
      };
    }
    if (plan.kind === 'limit' && limits !== null && spend < limits.minOrderSize * plan.limitPrice! - 1e-9) {
      return {
        action: 'failed',
        reason:
          `the book cannot fill this market's ${limits.minOrderSize}-share limit-order minimum: ` +
          `$${quote.available.toFixed(2)} of asks at or under ${cents(plan.limitPrice!)}, ` +
          `and ${limits.minOrderSize} shares there costs $${(limits.minOrderSize * plan.limitPrice!).toFixed(2)}`,
        signal,
        fillPrice: quote.avgPrice,
        latencyMs,
      };
    }

    // Claim the outcome. The insert is atomic, so two signals racing in the
    // same tick cannot both proceed and double the position.
    if (!this.store.claimEntry(this.bot.id, signal.tokenId, market.conditionId, market.outcome, this.bot.paper, entryKey)) {
      return { action: 'skipped', reason: 'another signal claimed this outcome first', signal, latencyMs };
    }

    // A limit order buys a SHARE COUNT, so the simulated fill has to be that
    // count at the book price - not the dollar budget divided by it, which
    // would quietly hand paper more shares than the live order asks for and
    // make the two modes incomparable. Live trading is geoblocked from this
    // host, so paper is the only place `share` mode can be evaluated at all;
    // it has to be the same trade.
    const shares =
      plan.kind === 'limit'
        ? Math.min(plan.shares!, spend / quote.avgPrice)
        : spend / quote.avgPrice;
    const cost = plan.kind === 'limit' ? shares * quote.avgPrice : spend;
    const partial = plan.kind === 'limit' ? shares < plan.shares! - 1e-9 : spend < budget - 1e-9;
    const partialNote = partial ? ` · partial: book held $${quote.available.toFixed(2)}` : '';

    if (this.bot.paper) {
      // The taker fee, taken out of the shares received: the same dollars
      // leave the wallet and buy fewer shares, so the entry price on the book
      // (cost / shares) carries the fee into every P&L figure downstream.
      const fee = feeOn(market, shares, quote.avgPrice);
      const netShares = shares - fee / quote.avgPrice;
      const feeNote = fee > 0 ? ` · fee $${fee.toFixed(3)}` : '';
      // Debit before recording, so the balance in the log line reflects the
      // trade that line describes.
      this.ledger.debit(cost);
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
        usd: cost,
        shares: netShares,
        paper: true,
        status: 'filled',
        detail: `paper ${plan.kind} · slip ${slipCents.toFixed(1)}¢${feeNote}${partialNote}`,
        fee,
      });
      return {
        action: 'filled',
        reason:
          `PAPER · would ${plan.kind === 'limit' ? `bid ${cents(plan.limitPrice!)} for ${plan.shares!.toFixed(2)} sh` : 'buy'}` +
          ` at ${cents(quote.avgPrice)} (slip ${slipCents.toFixed(1)}¢)${feeNote}${partialNote}`,
        signal,
        fillPrice: quote.avgPrice,
        shares: netShares,
        usd: cost,
        latencyMs: Date.now() - signal.seenAt,
      };
    }

    // The two instruments take their size in different units, which is the
    // whole distinction COPY_SIZE_MODE selects between: dollars for a market
    // order, shares for a limit order. `spend` is capped by the book, so the
    // limit order's share count is re-derived from what the book can actually
    // fill rather than from the plan's optimistic figure.
    const result =
      plan.kind === 'limit'
        ? await this.placeLimitOrder(
            signal.tokenId,
            Math.max(limits?.minOrderSize ?? 0, spend / plan.limitPrice!),
            plan.limitPrice!,
          )
        : await this.placeOrder(signal.tokenId, spend, maxPrice);
    if (!result.ok) {
      const pending = result.unconfirmed === true;
      // A delayed accept may still fill on the exchange; keep the entry claim
      // until reconciliation confirms a miss.
      if (!pending) {
        this.store.releaseEntry(this.bot.id, signal.tokenId, this.bot.paper, entryKey);
      }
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
        fillPrice: result.capPrice ?? maxPrice,
        usd: pending ? spend : 0,
        shares: 0,
        paper: false,
        status: pending ? 'unconfirmed' : 'failed',
        orderId: result.orderId,
        detail: pending
          ? result.detail
          : result.detail + limitNote(this.bot, this.portfolioOf(signal.wallet, market) ?? signal.wallet, result.capPrice ?? maxPrice, signal.price),
      });
      if (result.pending) {
        return { action: 'pending', reason: result.detail, signal, usd: spend, orderId: result.orderId, latencyMs: Date.now() - signal.seenAt };
      }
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
    // Charged in USDC on top of what the order spent (see feeOn).
    const fee = feeOn(market, gotShares, gotPrice);
    const gotUsd = (result.shares !== undefined ? gotPrice * gotShares : spend) + fee;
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
      detail: `slip ${realSlip.toFixed(1)}¢${fee > 0 ? ` · fee $${fee.toFixed(3)}` : ''}${partialNote}`,
      fee,
    });

    return {
      action: 'filled',
      reason: `bought at ${cents(gotPrice)} (slip ${realSlip.toFixed(1)}¢)${partialNote}`,
      signal,
      fillPrice: gotPrice,
      shares: gotShares,
      usd: gotUsd,
      // Detection to booked, measured now: the stamp taken as handle() began
      // left out the lookups, the book, the order build and the POST.
      latencyMs: Date.now() - signal.seenAt,
    };
  }
}

function cents(price: number): string {
  return `${(price * 100).toFixed(1)}¢`;
}

/**
 * Why a buy that found no fill had the limit it had - appended to its detail,
 * which the dashboard reads for the failure's badge. A failed delayed order
 * said only "expired unmatched" (2026-10-24, Donstu at 89.98c: the limit was
 * the 90c MAX_BUY_PRICE, 0.02c of room, and the in-play price moved past it).
 */
export function limitNote(bot: CopyBotConfig, target: string, limit: number, theirPrice: number): string {
  if (!(limit > 0)) return '';
  const g = gatesFor(bot, target);
  const capped = Math.abs(limit - g.maxBuyPrice) < 1e-6 && theirPrice + g.maxSlippageCents / 100 > g.maxBuyPrice + 1e-9;
  return (
    ` · limit ${cents(limit)} vs their ${cents(theirPrice)}` +
    (capped ? ` (capped by MAX_BUY_PRICE ${cents(g.maxBuyPrice)})` : ` (+${g.maxSlippageCents}¢ slippage allowance)`)
  );
}
