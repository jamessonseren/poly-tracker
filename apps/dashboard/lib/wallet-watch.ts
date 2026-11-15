/**
 * The Wallets page: any Polymarket wallets the user wants to keep an eye on,
 * with their P&L. Nothing here touches the bot - the list is the dashboard's
 * own (table watch_wallets, lib/wallet-watch-store.ts) and the figures are
 * read from Polymarket the way each wallet's profile page reads them.
 *
 * This file is the pure part (parsing what was typed, adding up the rows), so
 * lib/wallet-watch.check.ts can test it without a database.
 */

/** Polymarket's leaderboard windows, shortest first, as its profile page shows them. */
export const WATCH_PERIODS = ['day', 'week', 'month', 'all'] as const;
export type WatchPeriod = (typeof WATCH_PERIODS)[number];

export const PERIOD_LABEL: Record<WatchPeriod, string> = { day: '1D', week: '1W', month: '1M', all: 'All time' };

/** A list of a few hundred is already 4 requests × hundreds per page view. */
export const MAX_WATCHED = 200;
export const MAX_LABEL = 40;

export interface WatchEntry {
  address: string;
  /** '' = none given; the Polymarket name is shown instead. */
  label: string;
}

export interface WalletPnl {
  address: string;
  /** Polymarket username, null when the wallet has none or no record. */
  name: string | null;
  /**
   * P&L per window, as the wallet's Polymarket profile shows it (`trade_pnl`:
   * open positions at their price, before fees). Null means the read failed.
   */
  pnl: Record<WatchPeriod, number | null>;
  /** All-time trading fees paid (negative), null when unread. */
  fees: number | null;
  /** False when Polymarket has no record of the wallet in any window - most often an EOA typed instead of the profile's proxy address. */
  known: boolean;
  /** Set when at least one window could not be read. */
  error: string | null;
}

const ADDRESS = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g;

/**
 * Addresses from whatever was pasted: one per line, optionally followed (or
 * preceded) by a name - `0xabc… whale`, a profile URL, a comma list. A line
 * with one address takes the rest of the line as its name; a line with several
 * gives them none, since it cannot tell whose name is whose. Lower-cased and
 * deduplicated in the order given; a later line's name wins.
 */
export function parseWatchInput(text: string): WatchEntry[] {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    // A 64-hex tx hash would otherwise yield its first 40 characters.
    const found = [...line.matchAll(ADDRESS)].filter((m) => m.index === 0 || !/[0-9a-zA-Z]/.test(line[m.index! - 1]!));
    if (found.length === 0) continue;
    let label = '';
    if (found.length === 1) {
      label = cleanLabel(line.replace(found[0]![0], ' ').replace(/https?:\/\/\S*/g, ' '));
    }
    for (const m of found) {
      const address = m[0].toLowerCase();
      const prev = out.get(address);
      out.set(address, label || prev || '');
    }
  }
  return [...out].map(([address, label]) => ({ address, label }));
}

/** Separators and URL leftovers trimmed, whitespace collapsed, capped. */
export function cleanLabel(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:|/\-–—=]+|[\s,;:|/\-–—=]+$/g, '')
    .slice(0, MAX_LABEL)
    .trim();
}

/**
 * A window's P&L from a /v2/user-pnl series: its last `trade_pnl` minus its
 * first, as the profile's Profit/Loss box computes it. Fewer than two points
 * (a wallet that has not traded yet) is no change.
 */
export function windowChange(points: Array<{ trade_pnl?: number | null }>): number {
  const vals = points.map((p) => p.trade_pnl).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return vals.length < 2 ? 0 : vals[vals.length - 1]! - vals[0]!;
}

export interface WatchTotals {
  pnl: Record<WatchPeriod, number>;
  /** Wallets left out of a window's sum because their figure could not be read. */
  missing: Record<WatchPeriod, number>;
  /** All-time fees across the wallets read (negative). */
  fees: number;
}

export function watchTotals(rows: WalletPnl[]): WatchTotals {
  const pnl = { day: 0, week: 0, month: 0, all: 0 };
  const missing = { day: 0, week: 0, month: 0, all: 0 };
  let fees = 0;
  for (const r of rows) {
    fees += r.fees ?? 0;
    for (const p of WATCH_PERIODS) {
      const v = r.pnl[p];
      if (v === null) missing[p]++;
      else pnl[p] += v;
    }
  }
  return { pnl, missing, fees };
}

/** Best all-time first; unreadable rows last, then by address so the order is stable. */
export function sortByAllTime(rows: WalletPnl[]): WalletPnl[] {
  return [...rows].sort((a, b) => {
    const x = a.pnl.all;
    const y = b.pnl.all;
    if (x === null || y === null) return x === y ? a.address.localeCompare(b.address) : x === null ? 1 : -1;
    return y - x || a.address.localeCompare(b.address);
  });
}
