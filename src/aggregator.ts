import { createHash } from 'node:crypto';
import { logger } from './logger.js';
import type { EventInfo, PositionEvent, RawTrade } from './types.js';

const log = logger('aggregator');

/**
 * Stable identity for a single fill row.
 *
 * The trades endpoint has no per-fill id, so the key is a digest of the fields
 * that together pin one fill down. Two byte-identical fills inside one
 * transaction would collapse into a single key - rare, and collapsing errs
 * toward under-reporting size rather than double-alerting the channel.
 */
export function tradeKey(t: RawTrade): string {
  return createHash('sha1')
    .update(
      [t.transactionHash, t.proxyWallet, t.asset, t.side, t.size, t.price, t.timestamp].join('|'),
    )
    .digest('hex');
}

/**
 * Identity of one fill, derived identically from either feed.
 *
 * Alerts now arrive from two places - the chain, ~3s after the block, and the
 * REST poller behind it as a safety net - and the same fill reaches both. They
 * describe it differently (REST has an exchange timestamp and a rounded price;
 * the chain has a log index and integer amounts), so a key built from either
 * one's incidentals cannot match the other and the fill would be counted twice:
 * once by each feed, doubling the size in the alert.
 *
 * Share counts are the anchor. Both sources carry the same 6-decimal integer,
 * so rounding to micro-units gives a value that is equal on both sides rather
 * than merely close.
 */
export function fillKey(
  txHash: string,
  wallet: string,
  tokenId: string,
  side: string,
  shares: number,
): string {
  return createHash('sha1')
    .update(
      [
        txHash.toLowerCase(),
        wallet.toLowerCase(),
        tokenId,
        side,
        Math.round(shares * 1_000_000),
      ].join('|'),
    )
    .digest('hex');
}

/** The canonical key for a REST trade row. */
export function restFillKey(t: RawTrade): string {
  return fillKey(t.transactionHash, t.proxyWallet, t.asset, t.side, t.size);
}

/**
 * `outcomeIndex` the data API uses when it has not resolved the outcome yet.
 * Such rows can still carry a correct `asset` and sometimes a correct outcome
 * name, and they resolve to the real index minutes later.
 */
export const UNKNOWN_OUTCOME_INDEX = 999;

/** Hard release after `AGGREGATION_WINDOW_MS` x this, however busy the order. */
const MAX_HOLD_MULTIPLIER = 3;

export function isKnownOutcomeIndex(index: number): boolean {
  return Number.isInteger(index) && index >= 0 && index !== UNKNOWN_OUTCOME_INDEX;
}

/**
 * Groups fills by the ERC-1155 token id rather than by outcome index.
 *
 * `asset` uniquely identifies (market, outcome) and is populated even on rows
 * the API has not finished resolving. Keying on `outcomeIndex` used to split a
 * single order in two whenever some of its fills came back as 999 and the rest
 * as the real index - the wallet got two alerts, each covering part of the buy.
 */
function groupKey(t: RawTrade): string {
  return `${t.proxyWallet.toLowerCase()}|${t.asset}|${t.side}`;
}

interface Pending extends PositionEvent {
  /** Running sum of size*price, divided out to get the weighted average. */
  notional: number;
}

/**
 * Debounces the burst of fill rows a single order produces into one alert.
 *
 * A group stays open while fills keep arriving and is released only once
 * `windowMs` passes with nothing new - so scaling into a position over a
 * minute yields one message with a blended price, not forty messages.
 */
export class FillAggregator {
  private readonly pending = new Map<string, Pending>();
  /**
   * Fills folded into an open group but not yet committed to sqlite. Without
   * this the next poll would re-read and double-count them, since trades are
   * only marked seen when their group flushes.
   */
  private readonly inFlight = new Set<string>();

  constructor(private readonly windowMs: number) {}

  isInFlight(key: string): boolean {
    return this.inFlight.has(key);
  }

  /**
   * Retire a second key alongside the one already folded in.
   *
   * A REST fill has both a legacy `tradeKey` and the canonical cross-feed key.
   * Only the canonical one groups the fill, but both must be written to
   * `seen_trades` when the group flushes, or the next poll re-reads the row
   * under its legacy identity and alerts on it a second time.
   */
  markAlias(key: string, alias: string): void {
    if (alias === key) return;
    for (const group of this.pending.values()) {
      if (!group.tradeKeys.includes(key)) continue;
      if (!group.tradeKeys.includes(alias)) group.tradeKeys.push(alias);
      return;
    }
  }

  /** Fold one fill into its group, opening the group if it is the first. */
  add(trade: RawTrade, key: string, info: EventInfo): void {
    const gk = groupKey(trade);
    const wallet = trade.proxyWallet.toLowerCase();
    const filledAtMs = trade.timestamp * 1000;
    const notional = trade.size * trade.price;

    this.inFlight.add(key);
    const existing = this.pending.get(gk);

    if (!existing) {
      this.pending.set(gk, {
        key: gk,
        wallet,
        side: trade.side,
        conditionId: trade.conditionId,
        asset: trade.asset,
        outcomeIndex: trade.outcomeIndex,
        outcome: trade.outcome || `Outcome ${trade.outcomeIndex}`,
        title: trade.title,
        eventSlug: info.slug || trade.eventSlug || '',
        eventTitle: info.title || trade.title,
        disciplines: info.disciplines,
        size: trade.size,
        avgPrice: trade.price,
        usd: notional,
        notional,
        firstFillAt: filledAtMs,
        lastFillAt: filledAtMs,
        fillCount: 1,
        txHashes: [trade.transactionHash],
        tradeKeys: [key],
      });
      return;
    }

    existing.size += trade.size;
    existing.notional += notional;
    existing.usd = existing.notional;
    existing.avgPrice = existing.size > 0 ? existing.notional / existing.size : trade.price;
    existing.firstFillAt = Math.min(existing.firstFillAt, filledAtMs);
    existing.lastFillAt = Math.max(existing.lastFillAt, filledAtMs);
    existing.fillCount += 1;
    existing.tradeKeys.push(key);
    if (!existing.txHashes.includes(trade.transactionHash)) {
      existing.txHashes.push(trade.transactionHash);
    }

    // Partially-resolved rows arrive alongside complete ones for the same
    // order. Whichever fill carries real values wins, so the group heals
    // itself rather than inheriting whatever the first fill happened to have.
    if (!isKnownOutcomeIndex(existing.outcomeIndex) && isKnownOutcomeIndex(trade.outcomeIndex)) {
      existing.outcomeIndex = trade.outcomeIndex;
    }
    if (trade.outcome && existing.outcome.startsWith('Outcome ')) {
      existing.outcome = trade.outcome;
    }
    if (!existing.eventSlug && trade.eventSlug) {
      existing.eventSlug = trade.eventSlug;
    }
    if (!existing.title && trade.title) {
      existing.title = trade.title;
    }
  }

  /**
   * Release every group that has been quiet for the full window.
   *
   * `now` is measured against the last fill's own exchange timestamp, so a
   * batch of trades that is already older than the window (a restart replaying
   * buffered fills, say) flushes immediately instead of waiting again.
   */
  flushReady(now = Date.now()): PositionEvent[] {
    const ready: PositionEvent[] = [];
    // A position built in a long steady drip keeps resetting the quiet timer,
    // so the debounce alone has no upper bound. Release it once it has been
    // open this long regardless; later fills simply become the next alert.
    const maxHoldMs = this.windowMs * MAX_HOLD_MULTIPLIER;

    for (const [gk, group] of this.pending) {
      const quiet = now - group.lastFillAt >= this.windowMs;
      const overdue = now - group.firstFillAt >= maxHoldMs;
      if (!quiet && !overdue) continue;
      this.pending.delete(gk);
      for (const key of group.tradeKeys) this.inFlight.delete(key);
      const { notional: _notional, ...event } = group;
      ready.push(event);
    }

    if (ready.length > 0) log.debug(`flushed ${ready.length} position event(s)`);
    return ready;
  }

  /**
   * Snapshot of the groups still filling, so an alert can go out before the
   * order has finished rather than after the debounce expires.
   *
   * Copies are returned: the caller renders from these while the live groups
   * keep absorbing fills.
   */
  pendingSnapshot(): PositionEvent[] {
    return [...this.pending.values()].map(({ notional: _notional, ...event }) => ({
      ...event,
      txHashes: [...event.txHashes],
      tradeKeys: [...event.tradeKeys],
    }));
  }

  /** Release everything regardless of age - used on graceful shutdown. */
  flushAll(): PositionEvent[] {
    return this.flushReady(Number.POSITIVE_INFINITY);
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
