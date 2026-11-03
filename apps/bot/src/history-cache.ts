/**
 * The screening scripts' disk cache rules (analyze-targets).
 *
 * A wallet's trade history only grows: old fills never change, new ones are
 * added. So each wallet keeps ONE history, whatever window it is graded over,
 * and a run downloads only what is new since the last download - the first
 * read of a wallet is the only full one. A history read in the last
 * HISTORY_MAX_AGE_MS is used as it stands: 6 h is under 1% of a 30-day window.
 *
 * Why: the history used to be cached per window with no expiry, so a wallet
 * was graded on whatever its FIRST review fetched - the 2026-11-02 review graded
 * 217 of 231 wallets on history 4.2 days old (median, up to 5.0), bot 1005's
 * (9c56) on its trades to 10-28.
 *
 * Other cached reads describe a moment in the past (a kickoff price, the trades
 * just after an entry). They are final only once that moment is safely over;
 * read before it, they would be kept forever with the wrong answer.
 */

/** A history read this recently is used as it stands. */
export const HISTORY_MAX_AGE_MS = 6 * 3_600_000;

/**
 * A top-up starts this far before the newest trade on record. A fill can reach
 * the API a little after its timestamp; starting exactly at the newest trade
 * would miss one that arrived late. The overlap is removed by `historyKey`.
 */
export const TOPUP_OVERLAP_S = 3600;

/** Fills older than this are dropped from a history, which bounds the file. */
export const HISTORY_KEEP_DAYS = 120;

/** A past moment's data is final this long after it: the API's own indexing lag. */
export const SETTLE_MS = 10 * 60_000;

/** The fields a history row needs for its identity and its age. */
export interface HistoryRow {
  transactionHash: string;
  asset: string;
  side: string;
  size: number;
  price: number;
  timestamp: number;
}

export interface WalletHistory<T extends HistoryRow> {
  /** Newest first. */
  trades: T[];
  /** When it was last brought up to date, unix ms. */
  fetchedAt: number;
  /** Every fill from this second on is in `trades` (unix seconds). */
  fromSec: number;
  /** The wallet's whole life is in `trades`, so it covers any window. */
  complete: boolean;
}

export type HistoryPlan = 'use' | 'topup' | 'full';

/**
 * What a run does with a wallet's cached history for a window from `sinceSec`:
 * use it, download only what is newer, or read the window in full (no history
 * yet, or one that does not reach back far enough).
 */
export function historyPlan<T extends HistoryRow>(
  cache: WalletHistory<T> | null | undefined,
  sinceSec: number,
  now: number,
  maxAgeMs = HISTORY_MAX_AGE_MS,
): HistoryPlan {
  if (!cache) return 'full';
  if (!cache.complete && cache.fromSec > sinceSec) return 'full';
  return now - cache.fetchedAt < maxAgeMs ? 'use' : 'topup';
}

/** Where a top-up starts reading (unix seconds). */
export function topupStart<T extends HistoryRow>(cache: WalletHistory<T>): number {
  const newest = cache.trades[0]?.timestamp ?? Math.floor(cache.fetchedAt / 1000);
  return Math.max(0, newest - TOPUP_OVERLAP_S);
}

/**
 * One fill's identity, the same however it was downloaded. Price and size are
 * rounded so a float written two ways (0.447 / 0.4469999873) is still one
 * fill: the overlap of a top-up must never be counted twice.
 */
export function historyKey(t: HistoryRow): string {
  return [t.transactionHash.toLowerCase(), t.asset, t.side, Math.round(t.size * 1e6), Math.round(t.price * 1e4), t.timestamp].join('|');
}

/**
 * A cached history brought up to date with `fresh` (rows from `topupStart` on):
 * merged, deduplicated, newest first, and trimmed to HISTORY_KEEP_DAYS.
 */
export function mergeHistory<T extends HistoryRow>(cache: WalletHistory<T>, fresh: T[], now: number): WalletHistory<T> {
  const byKey = new Map<string, T>();
  // Fresh rows win: they are the API's current view of the same fill.
  for (const t of [...cache.trades, ...fresh]) byKey.set(historyKey(t), t);
  return trimHistory({ trades: [...byKey.values()], fetchedAt: now, fromSec: cache.fromSec, complete: cache.complete }, now);
}

/** A history read in full: everything from `sinceSec`, or the wallet's whole life when `complete`. */
export function freshHistory<T extends HistoryRow>(rows: T[], sinceSec: number, complete: boolean, now: number): WalletHistory<T> {
  const byKey = new Map<string, T>();
  for (const t of rows) byKey.set(historyKey(t), t);
  return trimHistory({ trades: [...byKey.values()], fetchedAt: now, fromSec: sinceSec, complete }, now);
}

function trimHistory<T extends HistoryRow>(h: WalletHistory<T>, now: number): WalletHistory<T> {
  const keepFrom = Math.floor(now / 1000) - HISTORY_KEEP_DAYS * 86_400;
  const trades = h.trades.filter((t) => t.timestamp >= keepFrom).sort((a, b) => b.timestamp - a.timestamp);
  const trimmed = trades.length < h.trades.length;
  return {
    trades,
    fetchedAt: h.fetchedAt,
    fromSec: trimmed ? Math.max(h.fromSec, keepFrom) : h.fromSec,
    complete: h.complete && !trimmed,
  };
}

/** The part of a history inside a window, newest first. */
export function inWindow<T extends HistoryRow>(h: WalletHistory<T>, sinceSec: number): T[] {
  return h.trades.filter((t) => t.timestamp >= sinceSec);
}

/**
 * Days a history covers, for entries per month: from its oldest fill to the
 * moment it was read, at most the window. Measured to `now` instead, a wallet
 * whose history started inside the window (a new account) had every day since
 * the read counted with no trades in it: bot 1005's wallet read 51 entries a
 * month on 2026-11-02 from 21 entries that covered 10-21..10-28.
 */
export function historySpanDays(oldestMs: number, dataEndMs: number, days: number): number {
  return Math.max(1, Math.min(days, (dataEndMs - oldestMs) / 86_400_000));
}

/** Whether data about a past moment, written at `writtenAtMs`, can be trusted for good. */
export function isFinal(writtenAtMs: number, momentMs: number): boolean {
  return writtenAtMs >= momentMs + SETTLE_MS;
}
