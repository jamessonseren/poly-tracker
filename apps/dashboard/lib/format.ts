/** Shared formatting. Money and percentages appear on every page, so they get one definition. */
import { rangeDays, rangeLabel, type PnlRange } from './range';

export type { PnlRange } from './range';

export const money = (v: number): string =>
  `${v < 0 ? '−' : ''}$${Math.abs(v).toFixed(2)}`;

/** Always carries its sign — a P&L of "0.42" reads very differently from "+0.42". */
export const signed = (v: number): string => {
  const n = Math.abs(v) < 0.005 ? 0 : v;
  return `${n >= 0 ? '+' : '−'}$${Math.abs(n).toFixed(2)}`;
};

/**
 * $47.7K, +$2.57K, −$83.9 - for a copied wallet's figures, which run to five
 * and six digits where ours run to cents.
 */
export function compactUsd(v: number, withSign = false): string {
  const a = Math.abs(v);
  const body =
    a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(a >= 1e5 ? 0 : a >= 1e4 ? 1 : 2)}K` : a.toFixed(a >= 100 ? 0 : 1);
  const sign = v < 0 ? '−' : withSign ? '+' : '';
  return `${sign}$${body}`;
}

export const pct = (v: number, digits = 1): string =>
  `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(digits)}%`;

/**
 * Realised return on dollars put into markets (filled BUY notional).
 * Null when nothing has been staked yet.
 */
export function roiPct(realized: number, staked: number): number | null {
  if (!(staked > 0) || !Number.isFinite(realized)) return null;
  return realized / staked;
}

export function roiLabel(realized: number, staked: number, digits = 1): string {
  const r = roiPct(realized, staked);
  return r === null ? '—' : pct(r, digits);
}

/**
 * Max drawdown as a fraction of start bankroll. Null when bankroll is unknown
 * or nothing has drawn down.
 */
export function maxDdPct(maxDrawdown: number, startBalance: number): number | null {
  if (!(startBalance > 0) || !Number.isFinite(maxDrawdown) || maxDrawdown <= 0) return null;
  return maxDrawdown / startBalance;
}

/** Always a magnitude (no sign) — drawdown is a drop from peak. */
export function maxDdLabel(maxDrawdown: number, startBalance: number): string {
  if (!(maxDrawdown > 0.005)) return '—';
  const ofBank = maxDdPct(maxDrawdown, startBalance);
  const dollars = `$${maxDrawdown.toFixed(2)}`;
  return ofBank === null ? dollars : `${dollars} (${(ofBank * 100).toFixed(0)}%)`;
}

/**
 * Win rate on decided closes. A scratch (P&L of exactly $0) is neither a win
 * nor a loss, matching the bot's own record. Null when nothing has settled.
 */
export function winRatePct(wins: number, losses: number): number | null {
  const decided = wins + losses;
  if (decided === 0) return null;
  return (wins / decided) * 100;
}

export function winRateLabel(wins: number, losses: number): string {
  const rate = winRatePct(wins, losses);
  return rate === null ? '—' : `${rate.toFixed(0)}%`;
}

export function recordLabel(wins: number, losses: number): string {
  if (wins + losses === 0) return 'nothing closed';
  return `${wins}W ${losses}L`;
}

export const cents = (v: number): string => `${(v * 100).toFixed(1)}¢`;

/** Leaderboard-scale dollars: +$853.9k, −$1.2M. */
export const compactMoney = (v: number): string => {
  const a = Math.abs(v);
  const body = a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(1)}k` : a.toFixed(0);
  return `${v >= 0 ? '+' : '−'}$${body}`;
};

/** Positive / negative / flat, for colouring. Zero is not "good". */
export const tone = (v: number): 'up' | 'down' | 'flat' =>
  v > 0.0001 ? 'up' : v < -0.0001 ? 'down' : 'flat';

export function ago(iso: string | number): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '—';
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/**
 * Process health inferred from the last dashboard snapshot.
 *
 * The bot posts about every 2 minutes. Fresh = running; a gap means the host
 * stopped pushing (crash, PM2 down, network). Not a substitute for PM2 itself,
 * but the only signal the dashboard can see.
 */
export type FeedState = 'online' | 'stale' | 'offline';

/** Online under 5m; stale under 15m; offline after that (or never). */
export function feedHealth(
  updatedAt: string | number | null | undefined,
  now = Date.now(),
): { state: FeedState; ageMs: number | null; label: string } {
  if (updatedAt == null || updatedAt === '') {
    return { state: 'offline', ageMs: null, label: 'no snapshot' };
  }
  const ageMs = now - new Date(updatedAt).getTime();
  if (!Number.isFinite(ageMs) || ageMs < 0) {
    return { state: 'offline', ageMs: null, label: 'unknown' };
  }
  if (ageMs < 5 * 60_000) return { state: 'online', ageMs, label: 'online' };
  if (ageMs < 15 * 60_000) return { state: 'stale', ageMs, label: 'stale' };
  return { state: 'offline', ageMs, label: 'offline' };
}

const KEYCAPS = ['0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣'];

/** Slot number as keycap emoji, matching Telegram: 7 → 7️⃣, 10 → 🔟, 13 → 1️⃣3️⃣. */
export function slotEmoji(slot: number): string {
  if (slot === 10) return '🔟';
  return String(slot)
    .split('')
    .map((d) => KEYCAPS[Number(d)] ?? d)
    .join('');
}

/** A bot as every page names it: its slot, then its label. */
export const botName = (slot: number, label: string): string => `${slotEmoji(slot)} ${label}`;

export function shortAddress(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

export const dayLabel = (day: string): string => day.slice(5).replace('-', '/');

/** Project timezone — must match the bot's `TIMEZONE` (Asia/Tokyo / JST). */
export const DASHBOARD_TIMEZONE = 'Asia/Tokyo';
export const DASHBOARD_TIMEZONE_LABEL = 'JST';

const dayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: DASHBOARD_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const stampFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: DASHBOARD_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function stampPart(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((p) => p.type === type)?.value ?? '';
}

/** Calendar day in JST as YYYY-MM-DD (matches bot_daily / ingest keys). */
export function calendarDay(ms = Date.now()): string {
  // en-CA yields YYYY-MM-DD. Do not use Date#toISOString — local midnight in
  // Tokyo is still the previous UTC day, which would shift every evening.
  return dayFmt.format(new Date(ms));
}

/** Wall-clock stamp in JST: `2026-10-14 01:25 JST`. Never use the browser locale. */
export function formatStamp(ms: number): string {
  const parts = stampFmt.formatToParts(new Date(ms));
  const date = `${stampPart(parts, 'year')}-${stampPart(parts, 'month')}-${stampPart(parts, 'day')}`;
  const time = `${stampPart(parts, 'hour')}:${stampPart(parts, 'minute')}`;
  return `${date} ${time} ${DASHBOARD_TIMEZONE_LABEL}`;
}

/** @deprecated Prefer {@link calendarDay}; kept as an alias for older call sites. */
export const utcDayKey = calendarDay;

/**
 * Pad a sparse daily P&L series so every calendar day in the window is present.
 * Days with no activity (bot stopped, no closes) show as 0 instead of vanishing.
 */
export function fillDailyGaps(
  days: Array<[string, number]>,
  windowDays = 30,
  endMs = Date.now(),
): Array<[string, number]> {
  const byDay = new Map(days);
  const end = calendarDay(endMs);
  // Walk backwards from end. Keys are JST dates (same as the bot's day buckets).
  const endUtc = Date.UTC(
    Number(end.slice(0, 4)),
    Number(end.slice(5, 7)) - 1,
    Number(end.slice(8, 10)),
  );
  const out: Array<[string, number]> = [];
  for (let i = windowDays - 1; i >= 0; i--) {
    // Adding whole UTC days to a JST YYYY-MM-DD that we re-parse as UTC noon
    // keeps the calendar stepping correct (Tokyo has no DST).
    const key = calendarDay(endUtc + 12 * 3_600_000 - i * 86_400_000);
    out.push([key, byDay.get(key) ?? 0]);
  }
  return out;
}

/**
 * Pad from the earliest day in `days` through today (JST). Empty input → [].
 * Used for the chart's "all" range so we do not invent months of leading zeros.
 */
export function fillDailySpan(
  days: Array<[string, number]>,
  endMs = Date.now(),
): Array<[string, number]> {
  if (days.length === 0) return [];
  const byDay = new Map(days);
  const start = [...byDay.keys()].sort()[0]!;
  const end = calendarDay(endMs);
  const startUtc = Date.UTC(
    Number(start.slice(0, 4)),
    Number(start.slice(5, 7)) - 1,
    Number(start.slice(8, 10)),
  );
  const endUtc = Date.UTC(
    Number(end.slice(0, 4)),
    Number(end.slice(5, 7)) - 1,
    Number(end.slice(8, 10)),
  );
  const out: Array<[string, number]> = [];
  for (let t = startUtc; t <= endUtc; t += 86_400_000) {
    const key = calendarDay(t + 12 * 3_600_000);
    out.push([key, byDay.get(key) ?? 0]);
  }
  return out;
}

/** One chart day: realised P&L, entries bought, dollars spent. */
export type ChartDay = { day: string; realized: number; entries: number; spent: number };

/** Gap-fill a chart series from its first day through today (JST), zero on quiet days. */
export function fillChartDays(days: ChartDay[], endMs = Date.now()): ChartDay[] {
  if (days.length === 0) return [];
  const byDay = new Map(days.map((d) => [d.day, d]));
  const start = [...byDay.keys()].sort()[0]!;
  const end = calendarDay(endMs);
  const startUtc = Date.UTC(
    Number(start.slice(0, 4)),
    Number(start.slice(5, 7)) - 1,
    Number(start.slice(8, 10)),
  );
  const endUtc = Date.UTC(
    Number(end.slice(0, 4)),
    Number(end.slice(5, 7)) - 1,
    Number(end.slice(8, 10)),
  );
  const out: ChartDay[] = [];
  for (let t = startUtc; t <= endUtc; t += 86_400_000) {
    const key = calendarDay(t + 12 * 3_600_000);
    out.push(byDay.get(key) ?? { day: key, realized: 0, entries: 0, spent: 0 });
  }
  return out;
}

export function sliceChartDays(days: ChartDay[], range: PnlRange): ChartDay[] {
  const n = rangeDays(range);
  if (n === null || days.length === 0) return days;
  return days.length <= n ? days : days.slice(-n);
}

/** Take the last N calendar days of a filled series; `all` returns the series as-is. */
export function slicePnlRange(
  days: Array<[string, number]>,
  range: PnlRange,
): Array<[string, number]> {
  const n = rangeDays(range);
  if (n === null || days.length === 0) return days;
  return days.length <= n ? days : days.slice(-n);
}

export function pnlRangeStamp(range: PnlRange, dayCount: number): string {
  if (range === 'all') return dayCount <= 1 ? 'all time' : `all · ${dayCount} days`;
  return rangeLabel(range);
}

/**
 * Who a copy row came from, as a person reads it: the target's alias, or the
 * bookkeeping source a sell carries (a settlement, a manual sale).
 */
export function sourceLabel(wallet: string, names: Map<string, string>): string {
  const w = (wallet ?? '').toLowerCase();
  if (w === 'resolution') return 'settlement';
  if (w === 'manual') return 'manual sale';
  if (!w) return '—';
  return names.get(w) ?? (w.startsWith('0x') ? shortAddress(w) : w);
}

/** Whole days since a run started. Returns null when unknown. */
export function runningDays(
  startedAt: string | Date | null | undefined,
  now = Date.now(),
): number | null {
  if (!startedAt) return null;
  const ms = now - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.floor(ms / 86_400_000);
}

export function runningDaysLabel(startedAt: string | Date | null | undefined): string {
  const d = runningDays(startedAt);
  if (d === null) return '—';
  return `${d}d`;
}

/**
 * Time left until kickoff. `0` / missing → unknown; past kickoff → "live".
 */
export function untilKickoff(gameStartMs: number | null | undefined, now = Date.now()): string {
  if (!gameStartMs || !Number.isFinite(gameStartMs)) return '—';
  const ms = gameStartMs - now;
  if (ms <= 0) return 'live';
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h < 48) return rem === 0 ? `${h}h` : `${h}h ${rem}m`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return rh === 0 ? `${d}d` : `${d}d ${rh}h`;
}

/** YYYY-MM-DD in JST from a Postgres timestamp — Neon may return Date objects. */
export function isoDay(iso: string | Date | null | undefined): string | null {
  if (!iso) return null;
  const d = iso instanceof Date ? iso : new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  return calendarDay(d.getTime());
}

/** polymarket.com link for an event, or null when the slug is missing. */
export const eventUrl = (slug: string): string | null =>
  slug ? `https://polymarket.com/event/${slug}` : null;
