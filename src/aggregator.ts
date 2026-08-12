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

function groupKey(t: RawTrade): string {
  return `${t.proxyWallet.toLowerCase()}|${t.conditionId}|${t.outcomeIndex}|${t.side}`;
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

    for (const [gk, group] of this.pending) {
      if (now - group.lastFillAt < this.windowMs) continue;
      this.pending.delete(gk);
      for (const key of group.tradeKeys) this.inFlight.delete(key);
      const { notional: _notional, ...event } = group;
      ready.push(event);
    }

    if (ready.length > 0) log.debug(`flushed ${ready.length} position event(s)`);
    return ready;
  }

  /** Release everything regardless of age - used on graceful shutdown. */
  flushAll(): PositionEvent[] {
    return this.flushReady(Number.POSITIVE_INFINITY);
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
