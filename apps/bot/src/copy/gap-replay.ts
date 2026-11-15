/**
 * Decisions for replaying a downtime gap onto paper books.
 *
 * The chain feed does not backfill: a fill while the process is down is gone.
 * There is no historical order book, so the price is the one `analyze-targets`
 * measures — the first later taker trade on that outcome (a buy of it, or a
 * sell of the other side at 1 − p). These helpers are the part of that replay
 * the self-test can run without the network or the database.
 */

export interface TapeTrade {
  asset: string;
  side: string;
  price: number;
  /** Unix seconds. */
  timestamp: number;
}

/**
 * What a copier landing `latencyS` seconds after the fill would have paid.
 * Null when the tape has no such trade (the caller then uses a fallback).
 */
export function copyAsk(
  trades: TapeTrade[],
  tokenId: string,
  opposite: string | undefined,
  atSec: number,
  latencyS: number,
): number | null {
  const hit = trades
    .filter((t) => t.timestamp >= atSec + latencyS)
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((t) =>
      t.asset === tokenId && t.side === 'BUY'
        ? t.price
        : opposite && t.asset === opposite && t.side === 'SELL'
          ? 1 - t.price
          : null,
    )
    .find((p): p is number => p !== null && p > 0 && p < 1);
  return hit ?? null;
}

/**
 * Running dollars a wallet has committed to one outcome inside the window.
 * A fill older than the window does not carry — the copier's RecentSize rule.
 */
export function nextCommitted(
  prior: { usd: number; at: number } | undefined,
  at: number,
  usd: number,
  windowMs: number,
): number {
  return (prior && at - prior.at <= windowMs ? prior.usd : 0) + usd;
}

/** True when the book moved more than the cap. An exact cap still passes. */
export function slipRejects(slipCents: number, capCents: number): boolean {
  return slipCents > capCents + 1e-6;
}

/**
 * A claim from before the gap blocks a replayed entry. One the restarted bot
 * made after the feed came back does not: the gap fill was first, and that
 * later row is the duplicate.
 */
export function blocksGap(enteredBeforeGap: boolean, alreadyReplayed: boolean): boolean {
  return enteredBeforeGap || alreadyReplayed;
}

/** `--bots=1070,1071` → the ids; unset → null (every active paper bot). */
export function parseBotList(raw: string | undefined): Set<number> | null {
  if (raw === undefined) return null;
  const ids = raw.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
  if (ids.length === 0 || ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new Error(`bad --bots=${raw}`);
  return new Set(ids);
}

export type DeferFate = 'immediate' | 'buy' | 'queue' | 'drop';

/**
 * What a qualifying buy does when the bot holds entries until near kickoff.
 *
 * `downUntil` is when the feed came back. A kickoff that passed while the
 * process was down is dropped, the same as `restoreDeferred`. A window that
 * opened during the downtime is bought at that time even if the match has
 * since started — the bot would have bought it before the start.
 *
 * `feedUp`: the process and its feed ran through the gap and only the bots
 * replayed were switched off (the 2026-11-12 migration's 'true' module flag
 * froze 16 paper bots for 2.5 days). A running bot holds the entry and buys
 * it when the window opens, so a kickoff inside the gap is no reason to drop
 * it - over a gap that long, the outage rule would drop nearly every
 * pre-match entry.
 */
export function deferFate(args: {
  at: number;
  gameStartMs: number;
  deferMs: number;
  downUntil: number;
  now: number;
  graceMs: number;
  feedUp?: boolean;
}): { fate: DeferFate; readyAt: number } {
  if (!(args.deferMs > 0) || !(args.gameStartMs > 0)) return { fate: 'immediate', readyAt: args.at };
  const readyAt = args.gameStartMs - args.deferMs;
  if (args.at >= readyAt) return { fate: 'immediate', readyAt: args.at };
  if (!args.feedUp && args.downUntil > args.gameStartMs + args.graceMs) return { fate: 'drop', readyAt };
  if (readyAt < args.downUntil) return { fate: 'buy', readyAt };
  if (args.now >= args.gameStartMs) return { fate: 'drop', readyAt };
  if (readyAt <= args.now) return { fate: 'buy', readyAt };
  return { fate: 'queue', readyAt };
}
