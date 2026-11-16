/**
 * The Wallets page: any Polymarket wallets the user wants to keep an eye on,
 * with their P&L. Nothing here touches the bot - the list is the dashboard's
 * own (table watch_wallets, lib/wallet-watch-store.ts) and the figures are
 * worked out from the wallet's own trade history on Polymarket.
 *
 * Worked out the way the bot books its own ledger (apps/bot/src/store.ts
 * `activitySince` / `realizedPnl`), so a wallet reads the same here as its bot
 * does on the bot pages - and a wallet traded from another instance, which
 * this dashboard never hears about, is measured by the same rule:
 *
 *  - buys cost what was paid, fee included; sells and redemptions bring in
 *    what was received, net of fee (Polymarket's activity `usdc_size` is
 *    exactly that - checked 2026-11-15);
 *  - every sell books `proceeds - shares x average buy cost of that outcome`,
 *    on the JST day it happened - a settlement on the day the market resolved
 *    (Gamma `closedTime`), not the day it was redeemed: losers are often
 *    redeemed days later in a batch (num1110's 13 Nov losers on 15 Nov);
 *  - a settled outcome still held is booked at its payout on that day;
 *  - All time adds the outcomes still open, at their current price;
 *  - a wallet can be given a start ("Count from"): nothing before it counts,
 *    as a bot's ledger holds only its own run - an outcome bought before the
 *    start has no cost on record, so its later sale or redemption books
 *    nothing (the bot's `b.shares > 0` join). num1955 from 2026-10-20 16:29
 *    JST and num1110 from 2026-11-12 20:36 JST, their bots' run starts.
 *
 * Fees are inside every figure - in what each buy cost and each sell fetched -
 * so no figure adds or subtracts them again.
 *
 * What is read from Polymarket is kept in the dashboard's database (since
 * 2026-11-16, lib/wallet-watch-store.ts), so a page view asks Polymarket only
 * for what is new, and at most every few minutes.
 *
 * Checked 2026-11-15 against the bots' own ledgers: num1110 (slot 101)
 * 13-15 Nov +26.28 / -0.27 / -74.24 against +26.28 / -0.27 / -74.25, and
 * num1955 (slot 100) equal to the cent on every day 4-10 Nov.
 *
 * Only trades and redemptions count, as in the bot's ledger: splits, merges,
 * conversions and rewards (which the bot never does) are left out.
 *
 * This file is the pure part (parsing what was typed, the ledger, the periods,
 * adding up the rows), so lib/wallet-watch.check.ts can test it without a
 * database or the network.
 */

export const WATCH_PERIODS = ['day', 'week', 'month', 'all'] as const;
export type WatchPeriod = (typeof WATCH_PERIODS)[number];

export const PERIOD_LABEL: Record<WatchPeriod, string> = { day: '1D', week: '1W', month: '1M', all: 'All time' };

export const PERIOD_HINT: Record<WatchPeriod, string> = {
  day: 'Realised today, since 00:00 JST',
  week: 'Realised this week, since Monday 00:00 JST',
  month: 'Realised this month, since the 1st 00:00 JST',
  all: 'Everything realised since the start, plus open positions at their current price',
};

/** A list of a few hundred is already a few requests × hundreds per page view. */
export const MAX_WATCHED = 200;
export const MAX_LABEL = 40;

export interface WatchEntry {
  address: string;
  /** '' = none given; the Polymarket name is shown instead. */
  label: string;
}

/** One row of /v2/activity, the fields the ledger reads. */
export interface ActivityRow {
  type: string;
  side?: string;
  token_id: string;
  condition_id: string;
  size: number;
  usdc_size: number;
  price?: number;
  timestamp: number;
}

/** What /v2/positions says about an outcome still held. */
export interface HeldPrice {
  current_price: number;
  /** The market has resolved: the holding is worth its payout (current_price 0, 0.5 or 1). */
  redeemable: boolean;
}

export interface WalletPnl {
  address: string;
  /** Polymarket name (or its generated pseudonym), null without a profile. */
  name: string | null;
  /** Realised in each period, fees in; All time adds open positions. Null means the read failed. */
  pnl: Record<WatchPeriod, number | null>;
  /** Realised P&L per JST day, oldest first, from the first trade (or the start) through today. */
  daily: Array<[day: string, pnl: number]>;
  /** False when Polymarket has no trades for the wallet - most often an EOA typed instead of the profile's proxy address. */
  known: boolean;
  error: string | null;
  /** Only the newest part of a very long history was read. */
  truncated?: boolean;
  /**
   * Set when Polymarket did not answer the top-up but the database held the
   * wallet's trades: the figures are from `syncedAt` (epoch ms), not now.
   */
  stale?: string | null;
  syncedAt?: number | null;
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

// ── the ledger ────────────────────────────────────────────────────────────

const isBuy = (r: ActivityRow) => r.type === 'TRADE' && r.side === 'BUY';
const isSell = (r: ActivityRow) => r.type === 'TRADE' && r.side === 'SELL';
const isRedeem = (r: ActivityRow) => r.type === 'REDEEM';
/** Shares left below this are dust, as in the dashboard's close rule (lib/db.ts, 0.01). */
const DUST = 0.01;

interface Outcome {
  condition: string;
  buyUsd: number;
  buyShares: number;
  soldShares: number;
}

function outcomes(rows: ActivityRow[]): Map<string, Outcome> {
  const out = new Map<string, Outcome>();
  for (const r of rows) {
    if (!isBuy(r) && !isSell(r) && !isRedeem(r)) continue;
    let o = out.get(r.token_id);
    if (!o) out.set(r.token_id, (o = { condition: r.condition_id.toLowerCase(), buyUsd: 0, buyShares: 0, soldShares: 0 }));
    if (isBuy(r)) {
      o.buyUsd += r.usdc_size;
      o.buyShares += r.size;
    } else o.soldShares += r.size;
  }
  return out;
}

/** Markets whose resolution time the ledger needs: every one redeemed, and every resolved one still held. */
export function conditionsToResolve(rows: ActivityRow[], held: Map<string, HeldPrice>): string[] {
  const out = new Set<string>();
  for (const r of rows) if (isRedeem(r)) out.add(r.condition_id.toLowerCase());
  for (const [token, o] of outcomes(rows)) {
    if (o.buyShares - o.soldShares > DUST && held.get(token)?.redeemable) out.add(o.condition);
  }
  return [...out];
}

/**
 * Whether any outcome bought is still held by the activity's count. Without
 * one, the positions list has nothing the ledger reads (no open price, no
 * unredeemed payout), so it is not asked for at all.
 */
export function holdsAny(rows: ActivityRow[]): boolean {
  for (const o of outcomes(rows).values()) if (o.buyShares > 0 && o.buyShares - o.soldShares > DUST) return true;
  return false;
}

/** The rows from the wallet's start on (epoch seconds; null = all of them). */
export function fromStart(rows: ActivityRow[], sinceSec: number | null): ActivityRow[] {
  return sinceSec === null ? rows : rows.filter((r) => r.timestamp >= sinceSec);
}

export interface Ledger {
  /** Every booked close: [epoch seconds, realised P&L]. */
  closes: Array<[number, number]>;
  realized: number;
  unrealized: number;
  /** The first trade, epoch seconds; null with no trades. */
  firstAt: number | null;
}

/**
 * The bot's ledger rule on a wallet's Polymarket activity (see the file
 * header). `resolvedAt` maps a market (condition id, lower case) to its
 * resolution time; a redemption without one falls back to its own time, a
 * settled holding without one to `nowSec`.
 */
export function walletLedger(
  rows: ActivityRow[],
  held: Map<string, HeldPrice>,
  resolvedAt: Map<string, number>,
  nowSec: number,
): Ledger {
  const book = outcomes(rows);
  const avg = (o: Outcome) => o.buyUsd / o.buyShares;
  const closes: Array<[number, number]> = [];
  let firstAt: number | null = null;
  for (const r of rows) {
    if (!isBuy(r) && !isSell(r) && !isRedeem(r)) continue;
    if (isBuy(r) || isSell(r)) firstAt = firstAt === null ? r.timestamp : Math.min(firstAt, r.timestamp);
    if (isBuy(r)) continue;
    const o = book.get(r.token_id)!;
    // Shares that never came from a buy (a split, a transfer) have no cost to
    // book against; the bot's ledger skips them too (its `b.shares > 0` join).
    if (!(o.buyShares > 0)) continue;
    const when = isRedeem(r) ? (resolvedAt.get(o.condition) ?? r.timestamp) : r.timestamp;
    closes.push([when, r.usdc_size - avg(o) * r.size]);
  }
  let unrealized = 0;
  for (const [token, o] of book) {
    const left = o.buyShares - o.soldShares;
    const p = held.get(token);
    if (left <= DUST || !p || !(o.buyShares > 0)) continue;
    // Counted from the activity, not the positions list, which can still show
    // an outcome for a while after it was redeemed.
    if (p.redeemable) closes.push([resolvedAt.get(o.condition) ?? nowSec, left * p.current_price - avg(o) * left]);
    else unrealized += left * p.current_price - avg(o) * left;
  }
  closes.sort((x, y) => x[0] - y[0]);
  const realized = closes.reduce((s, [, v]) => s + v, 0);
  return { closes, realized, unrealized, firstAt };
}

/** Every figure the page shows for one wallet, from its ledger. */
export function summarize(address: string, name: string | null, ledger: Ledger, nowMs: number): Omit<WalletPnl, 'error'> {
  const nowSec = nowMs / 1000;
  const starts = periodStarts(nowMs);
  const since = (t: number) => ledger.closes.reduce((s, [at, v]) => (at >= t && at <= nowSec ? s + v : s), 0);
  const byDay = new Map<string, number>();
  for (const [at, v] of ledger.closes) {
    if (at > nowSec) continue;
    const d = jstDayKey(at);
    byDay.set(d, (byDay.get(d) ?? 0) + v);
  }
  const first = [ledger.firstAt, ...ledger.closes.map(([at]) => at)].filter((t): t is number => t !== null);
  const today = jstDayKey(nowSec);
  const daily: Array<[string, number]> = first.length
    ? dayRun(jstDayKey(Math.min(...first)), today).map((d) => [d, byDay.get(d) ?? 0])
    : [];
  return {
    address,
    name,
    pnl: {
      day: since(starts.day),
      week: since(starts.week),
      month: since(starts.month),
      all: ledger.realized + ledger.unrealized,
    },
    daily,
    known: ledger.firstAt !== null,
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
}

export function watchTotals(rows: WalletPnl[]): WatchTotals {
  const pnl = { day: 0, week: 0, month: 0, all: 0 };
  const missing = { day: 0, week: 0, month: 0, all: 0 };
  for (const r of rows) {
    for (const p of WATCH_PERIODS) {
      const v = r.pnl[p];
      if (v === null) missing[p]++;
      else pnl[p] += v;
    }
  }
  return { pnl, missing };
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
