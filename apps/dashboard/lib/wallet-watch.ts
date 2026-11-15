/**
 * The Wallets page: any Polymarket wallets the user wants to keep an eye on,
 * with their P&L. Nothing here touches the bot - the list is the dashboard's
 * own (table watch_wallets, lib/wallet-watch-store.ts) and the figures are
 * read from Polymarket the way each wallet's profile page reads them.
 *
 * This file is the pure part (parsing what was typed, adding up the rows), so
 * lib/wallet-watch.check.ts can test it without a database.
 */

/**
 * The columns, shortest first. `today` is the calendar day since 00:00 JST
 * (added 2026-11-15 at the user's request); day / week / month are the
 * profile's rolling 1D / 1W / 1M, which start wherever "now minus a day"
 * falls, so they never match a calendar day.
 */
export const WATCH_PERIODS = ['today', 'day', 'week', 'month', 'all'] as const;
export type WatchPeriod = (typeof WATCH_PERIODS)[number];

export const PERIOD_LABEL: Record<WatchPeriod, string> = { today: 'Today', day: '1D', week: '1W', month: '1M', all: 'All time' };

export const PERIOD_HINT: Record<WatchPeriod, string> = {
  today: 'Since 00:00 JST today, to the latest hourly snapshot',
  day: "Rolling ~24h, as the Polymarket profile's 1D",
  week: "Rolling ~7 days, as the profile's 1W",
  month: "Rolling ~30 days, as the profile's 1M",
  all: "The profile's Total PnL",
};

/** JST is UTC+9 all year (Japan keeps no daylight saving); DASHBOARD_TIMEZONE in lib/format.ts. */
const JST_OFFSET_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;

/** Epoch seconds of the latest 00:00 JST at or before `nowMs` (15:00 UTC the day before). */
export function jstMidnight(nowMs: number): number {
  return (Math.floor((nowMs + JST_OFFSET_MS) / DAY_MS) * DAY_MS - JST_OFFSET_MS) / 1000;
}

/** A list of a few hundred is already 5 requests × hundreds per page view. */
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

/**
 * The change in `trade_pnl` since `sinceSec`, from an hourly series: the latest
 * point minus the last point at or before `sinceSec` (the snapshot taken at
 * midnight itself, when there is one). A series that starts after `sinceSec`
 * is measured from its first point; one with nothing after `sinceSec` yet
 * (just past midnight, before the next snapshot) is no change.
 */
export function changeSince(points: Array<{ timestamp: number; trade_pnl?: number | null }>, sinceSec: number): number {
  const pts = points
    .filter((p): p is { timestamp: number; trade_pnl: number } => typeof p.trade_pnl === 'number' && Number.isFinite(p.trade_pnl))
    .sort((a, b) => a.timestamp - b.timestamp);
  const last = pts[pts.length - 1];
  if (!last || last.timestamp <= sinceSec) return 0;
  let base = pts[0]!;
  for (const p of pts) {
    if (p.timestamp > sinceSec) break;
    base = p;
  }
  return last.trade_pnl - base.trade_pnl;
}

export interface WatchTotals {
  pnl: Record<WatchPeriod, number>;
  /** Wallets left out of a window's sum because their figure could not be read. */
  missing: Record<WatchPeriod, number>;
  /** All-time fees across the wallets read (negative). */
  fees: number;
}

export function watchTotals(rows: WalletPnl[]): WatchTotals {
  const pnl = { today: 0, day: 0, week: 0, month: 0, all: 0 };
  const missing = { today: 0, day: 0, week: 0, month: 0, all: 0 };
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
