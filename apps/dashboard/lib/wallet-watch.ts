/**
 * The Wallets page: any Polymarket wallets the user wants to keep an eye on,
 * with their P&L. Nothing here touches the bot - the list is the dashboard's
 * own (table watch_wallets, lib/wallet-watch-store.ts) and the figures come
 * from the wallet's P&L history on Polymarket (/v2/user-pnl).
 *
 * The figure is `economic_pnl`: realised and open positions (at their current
 * price), NET of trading fees - the way this dashboard counts the bots
 * (2026-11-15, at the user's request). Polymarket's profile shows
 * `trade_pnl`, which is before fees: num1110's 15 Nov read -$67.76 there
 * against -$75.19 net, and slot 101's own dashboard row -$74.25.
 *
 * 1D / 1W / 1M are calendar periods in JST - since 00:00 today, since Monday
 * 00:00, since the 1st 00:00 - not Polymarket's rolling windows.
 *
 * This file is the pure part (parsing what was typed, the periods, adding up
 * the rows), so lib/wallet-watch.check.ts can test it without a database.
 */

export const WATCH_PERIODS = ['day', 'week', 'month', 'all'] as const;
export type WatchPeriod = (typeof WATCH_PERIODS)[number];

export const PERIOD_LABEL: Record<WatchPeriod, string> = { day: '1D', week: '1W', month: '1M', all: 'All time' };

export const PERIOD_HINT: Record<WatchPeriod, string> = {
  day: 'Today, since 00:00 JST',
  week: 'This week, since Monday 00:00 JST',
  month: 'This month, since the 1st 00:00 JST',
  all: 'Since the wallet first traded',
};

/** A list of a few hundred is already 2 requests × hundreds per page view. */
export const MAX_WATCHED = 200;
export const MAX_LABEL = 40;

export interface WatchEntry {
  address: string;
  /** '' = none given; the Polymarket name is shown instead. */
  label: string;
}

/** One point of /v2/user-pnl: cumulative figures since the wallet's first trade. */
export interface PnlPoint {
  timestamp: number;
  economic_pnl?: number | null;
  fees?: number | null;
}

export interface WalletPnl {
  address: string;
  /** Polymarket name (or its generated pseudonym), null without a profile. */
  name: string | null;
  /** P&L per period, net of fees. Null means the read failed. */
  pnl: Record<WatchPeriod, number | null>;
  /** All-time trading fees paid (negative; already inside the P&L), null when unread. */
  fees: number | null;
  /** P&L per JST day, oldest first, from the wallet's first day through today. */
  daily: Array<[day: string, pnl: number]>;
  /** False when Polymarket has no history for the wallet - most often an EOA typed instead of the profile's proxy address. */
  known: boolean;
  error: string | null;
  /** Where the figures come from: Polymarket's history, or the ledger of the live bot this wallet funds. */
  source: { kind: 'polymarket' } | { kind: 'bot'; bot: number; label: string };
  /** For a bot-linked wallet: the whole wallet's all-time on Polymarket (trades before the bot included), when read. */
  walletAll?: number | null;
}

// ── JST calendar ──────────────────────────────────────────────────────────

/** JST is UTC+9 all year (Japan keeps no daylight saving); DASHBOARD_TIMEZONE in lib/format.ts. */
const JST_OFFSET_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;

/** The JST wall clock as a UTC Date, so getUTC* read JST fields. */
const jstClock = (ms: number): Date => new Date(ms + JST_OFFSET_MS);
/** Epoch seconds of a JST wall-clock midnight given as UTC fields. */
const fromJst = (y: number, m: number, d: number): number => (Date.UTC(y, m, d) - JST_OFFSET_MS) / 1000;

/** 00:00 JST today (15:00 UTC the day before). */
export function jstDayStart(nowMs: number): number {
  const c = jstClock(nowMs);
  return fromJst(c.getUTCFullYear(), c.getUTCMonth(), c.getUTCDate());
}

/** Monday 00:00 JST of this week. */
export function jstWeekStart(nowMs: number): number {
  const c = jstClock(nowMs);
  const sinceMonday = (c.getUTCDay() + 6) % 7;
  return fromJst(c.getUTCFullYear(), c.getUTCMonth(), c.getUTCDate() - sinceMonday);
}

/** The 1st of this month, 00:00 JST. */
export function jstMonthStart(nowMs: number): number {
  const c = jstClock(nowMs);
  return fromJst(c.getUTCFullYear(), c.getUTCMonth(), 1);
}

/** YYYY-MM-DD of the JST day holding epoch second `t`. */
export function jstDayKey(t: number): string {
  return jstClock(t * 1000).toISOString().slice(0, 10);
}

/** Where each period starts, epoch seconds; `all` has no start. */
export function periodStarts(nowMs: number): Record<Exclude<WatchPeriod, 'all'>, number> {
  return { day: jstDayStart(nowMs), week: jstWeekStart(nowMs), month: jstMonthStart(nowMs) };
}

// ── the series ────────────────────────────────────────────────────────────

type Num = { timestamp: number; v: number };

function cumulative(points: PnlPoint[], key: 'economic_pnl' | 'fees'): Num[] {
  return points
    .map((p) => ({ timestamp: p.timestamp, v: p[key] }))
    .filter((p): p is Num => typeof p.v === 'number' && Number.isFinite(p.v) && Number.isFinite(p.timestamp))
    .sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * The cumulative figure at moment `t`: the last point at or before it. Before
 * the first point it is 0 - a history starts at the wallet's first trade
 * (checked 2026-11-15: 2-19 trades into its first 3 h step), and nothing was
 * made or lost before that.
 */
export function valueAt(series: Num[], t: number): number {
  let v = 0;
  for (const p of series) {
    if (p.timestamp > t) break;
    v = p.v;
  }
  return v;
}

/**
 * The change since `sinceSec`: the latest point minus the figure at that
 * moment. Nothing newer than `sinceSec` yet (just past midnight, before the
 * next snapshot) is no change.
 */
export function changeSince(series: Num[], sinceSec: number): number {
  const last = series[series.length - 1];
  if (!last || last.timestamp <= sinceSec) return 0;
  return last.v - valueAt(series, sinceSec);
}

/**
 * P&L per JST day from the wallet's first day through today; today runs to the
 * latest point. A point closes the step before it, so the first trades fell
 * just BEFORE the first point - the first day is the one holding that moment
 * (a first point at exactly 00:00 JST belongs to the day before), and the days
 * add up to the all-time figure.
 */
export function dailyPnl(series: Num[], nowMs: number): Array<[string, number]> {
  if (series.length === 0) return [];
  const out: Array<[string, number]> = [];
  const today = jstDayStart(nowMs);
  for (let start = jstDayStart((series[0]!.timestamp - 1) * 1000); start <= today; start += DAY_MS / 1000) {
    const end = start + DAY_MS / 1000;
    const close = end > series[series.length - 1]!.timestamp ? series[series.length - 1]!.v : valueAt(series, end);
    out.push([jstDayKey(start), close - valueAt(series, start)]);
  }
  return out;
}

/** Every figure the page shows for one wallet, from its /v2/user-pnl history. */
export function summarize(
  address: string,
  name: string | null,
  points: PnlPoint[],
  nowMs: number,
): Omit<WalletPnl, 'error' | 'source'> {
  const pnl = cumulative(points, 'economic_pnl');
  const fees = cumulative(points, 'fees');
  const starts = periodStarts(nowMs);
  const last = pnl[pnl.length - 1];
  return {
    address,
    name,
    pnl: {
      day: changeSince(pnl, starts.day),
      week: changeSince(pnl, starts.week),
      month: changeSince(pnl, starts.month),
      all: last ? last.v : 0,
    },
    fees: fees.length ? fees[fees.length - 1]!.v : 0,
    daily: dailyPnl(pnl, nowMs),
    known: pnl.length > 0,
  };
}

/** Every JST day from `first` through `last`, inclusive (YYYY-MM-DD). */
function dayRun(first: string, last: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${first}T12:00:00Z`); ; t += DAY_MS) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (d > last) break;
    out.push(d);
  }
  return out;
}

/**
 * A bot-linked wallet's figures from its bot, as the Overview shows them:
 * `days` is the realised P&L the bot reports per JST day (bot_daily; today's
 * is the Overview's Today), `total` its realised + open (bot_state.total_pnl,
 * the Overview's Total). 1D / 1W / 1M add up the days in the period; All time
 * is `total`. Days without a close are filled with 0 through today.
 *
 * Realised, not marked: a position counts on the day it settles, whole.
 * Polymarket's history marks open positions as prices move, so its days
 * differ (slot 101, 15 Nov: -$74.25 realised here, -$75.19 there).
 */
export function fromLedger(
  address: string,
  name: string | null,
  bot: { bot: number; label: string },
  days: Array<[string, number]>,
  total: number,
  nowMs: number,
): WalletPnl {
  const today = jstDayKey(nowMs / 1000);
  const starts = periodStarts(nowMs);
  const from = (t: number) => jstDayKey(t);
  const sorted = [...days].filter(([d]) => d <= today).sort(([x], [y]) => x.localeCompare(y));
  const own = new Map<string, number>();
  for (const [d, v] of sorted) own.set(d, (own.get(d) ?? 0) + v);
  const sumFrom = (day: string) => [...own].reduce((s, [d, v]) => (d >= day ? s + v : s), 0);
  const daily: Array<[string, number]> = sorted.length ? dayRun(sorted[0]![0], today).map((d) => [d, own.get(d) ?? 0]) : [];
  return {
    address,
    name,
    pnl: {
      day: sumFrom(from(starts.day)),
      week: sumFrom(from(starts.week)),
      month: sumFrom(from(starts.month)),
      all: total,
    },
    // Fees sit inside the bot's fill amounts (CLAUDE.md: Fees and simulation), not apart.
    fees: null,
    daily,
    known: true,
    error: null,
    source: { kind: 'bot', ...bot },
  };
}

/**
 * The wallets' daily series on one shared run of days (the earliest first day
 * through today, 0 where a wallet had not started), plus their sum.
 */
export function alignDaily(rows: Array<Pick<WalletPnl, 'address' | 'daily'>>): {
  total: Array<[string, number]>;
  byWallet: Map<string, Array<[string, number]>>;
} {
  const days = [...new Set(rows.flatMap((r) => r.daily.map(([d]) => d)))].sort();
  const byWallet = new Map<string, Array<[string, number]>>();
  const sum = new Map<string, number>(days.map((d) => [d, 0]));
  for (const r of rows) {
    const own = new Map(r.daily);
    byWallet.set(
      r.address,
      days.map((d) => [d, own.get(d) ?? 0]),
    );
    for (const [d, v] of r.daily) sum.set(d, sum.get(d)! + v);
  }
  return { total: days.map((d) => [d, sum.get(d)!]), byWallet };
}

// ── what was typed ────────────────────────────────────────────────────────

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

// ── adding up ─────────────────────────────────────────────────────────────

export interface WatchTotals {
  pnl: Record<WatchPeriod, number>;
  /** Wallets left out of a period's sum because their figure could not be read. */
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
