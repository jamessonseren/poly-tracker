/**
 * The bot's API usage meters (apps/bot/src/apiusage.ts), as its last push left
 * them in meta `api_usage`. Read by /apis.
 *
 * Every figure is counted by the bot where its traffic leaves the process -
 * the providers are not asked, except Alchemy's own account summary when the
 * bot has an access key. Day keys are the bot's operator days (JST).
 */
import { getMeta } from './db';

export interface Counters {
  calls: number;
  errors: number;
  limited: number;
  ms: number;
  events: number;
  bytes: number;
}

export type ApiGroup = 'chain' | 'polymarket' | 'ops' | 'other';

export interface ApiService {
  id: string;
  name: string;
  provider: string;
  group: ApiGroup;
  purpose: string;
  transport: 'websocket' | 'https' | 'http polling';
  host: string;
  live: {
    connected: boolean | null;
    lastOkAt: number;
    lastEventAt: number;
    lastErrorAt: number;
    lastError: string;
    reconnects: number;
    wallets: number;
  };
  daily: Array<{ day: string } & Counters>;
  methods: Array<{ name: string; count: number }>;
}

export interface AlchemyAccount {
  fetchedAt: number;
  ok: boolean;
  error?: string;
  periodStart?: string;
  periodEnd?: string;
  monthToDate?: { cu: number; usd: number | null };
  last7Days?: { cu: number; usd: number | null };
  last30Days?: { cu: number; usd: number | null };
  limit?: { unit: string; limit: number; used: number; remaining: number | null; percentUsed: number | null } | null;
  dataThrough?: string;
}

export interface ApiUsage {
  at: number;
  today: string;
  since: string | null;
  services: ApiService[];
  accounts: {
    /** One per Alchemy account with an access key, naming the feeds it holds. */
    alchemy: {
      accounts: Array<{
        feeds: string[];
        summary: AlchemyAccount | null;
        /** The usage API's monthly request limit is spent until `until`; `summary` is then the last good read (from 2026-11-11). */
        limited?: { until: number; error: string } | null;
        /** Month-to-date CU at each UTC day's last read (absent from bots before 2026-11-03). */
        history?: Array<{ day: string; cu: number }>;
      }>;
      unlinked: string[];
      /** The allowance for accounts without a hard cap (ALCHEMY_MONTHLY_CU; free tier 30M). */
      allowanceCu?: number;
    };
    polynode: { configured: boolean; plan: string | null; allowanceBytes: number | null };
  };
}

export async function getApiUsage(): Promise<ApiUsage | null> {
  const v = await getMeta<ApiUsage>('api_usage');
  return v && Array.isArray(v.services) ? v : null;
}

export const GROUPS: Array<{ id: ApiGroup; title: string; note: string }> = [
  { id: 'chain', title: 'Chain feeds', note: 'How fills reach the bot: RPC subscriptions and the polynode stream' },
  { id: 'polymarket', title: 'Polymarket', note: 'Market data, wallet activity, order books and orders' },
  { id: 'ops', title: 'Messaging & operations', note: 'Telegram, this dashboard and account lookups' },
  { id: 'other', title: 'Other', note: 'Calls to hosts the bot does not classify' },
];

// ── windows ──────────────────────────────────────────────────────────

/** `n` day keys ending at `today`, oldest first. Keys are plain dates, so UTC arithmetic is exact. */
export function dayKeys(today: string, n: number): string[] {
  const end = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: n }, (_, i) => new Date(end - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10));
}

const zero = (): Counters => ({ calls: 0, errors: 0, limited: 0, ms: 0, events: 0, bytes: 0 });

export function sumDays(s: ApiService, keep: (day: string) => boolean): Counters {
  const out = zero();
  for (const d of s.daily) {
    if (!keep(d.day)) continue;
    out.calls += d.calls;
    out.errors += d.errors;
    out.limited += d.limited;
    out.ms += d.ms;
    out.events += d.events;
    out.bytes += d.bytes;
  }
  return out;
}

export interface Windows {
  today: Counters;
  yesterday: Counters;
  d7: Counters;
  d30: Counters;
  month: Counters;
  /** Dense 30-day series, oldest first. */
  series: Array<{ day: string } & Counters>;
}

export function windows(s: ApiService, today: string): Windows {
  const keys30 = dayKeys(today, 30);
  const keys7 = new Set(keys30.slice(-7));
  const all30 = new Set(keys30);
  const yesterday = keys30[keys30.length - 2];
  const month = today.slice(0, 7);
  const byDay = new Map(s.daily.map((d) => [d.day, d]));
  return {
    today: sumDays(s, (d) => d === today),
    yesterday: sumDays(s, (d) => d === yesterday),
    d7: sumDays(s, (d) => keys7.has(d)),
    d30: sumDays(s, (d) => all30.has(d)),
    month: sumDays(s, (d) => d.startsWith(month)),
    series: keys30.map((day) => ({ day, ...(byDay.get(day) ?? zero()) })),
  };
}

/** A stream's work is its deliveries; a REST service's is its requests. */
export const isStream = (s: ApiService): boolean => s.transport !== 'https';

// ── health ───────────────────────────────────────────────────────────

export type Health = 'ok' | 'warn' | 'down' | 'idle';

/** The probe runs every minute; three missed answers is a feed that went quiet. */
const STALE_MS = 3 * 60_000;
const RECENT_ERROR_MS = 15 * 60_000;

export function healthOf(s: ApiService, w: Windows, at: number): { state: Health; label: string } {
  if (s.live.connected === false) {
    return { state: 'down', label: s.live.wallets > 0 ? 'Disconnected' : 'Stopped' };
  }
  if (s.transport === 'websocket' && s.live.connected === null && s.live.wallets > 0 && at - s.live.lastOkAt > STALE_MS) {
    return { state: 'down', label: 'No answer' };
  }
  const recentError = s.live.lastErrorAt > 0 && at - s.live.lastErrorAt < RECENT_ERROR_MS;
  const rate = w.today.calls > 0 ? w.today.errors / w.today.calls : 0;
  if (recentError && (rate > 0.2 || s.live.lastErrorAt > s.live.lastOkAt)) {
    // Rate-limited only when 429s are the bulk of it: on 2026-11-03 the Data
    // API read "Rate-limited" on 4 429s among 58,669 errors that were all
    // 410 Gone (v1 retired), which pointed at the wrong problem.
    if (w.today.errors > 0 && w.today.limited / w.today.errors >= 0.5) return { state: 'warn', label: 'Rate-limited' };
    const kind = s.live.lastError.split(' · ').pop()?.trim();
    return { state: 'warn', label: kind ? `Errors · ${kind}` : 'Errors' };
  }
  if (rate > 0.05) return { state: 'warn', label: `${(rate * 100).toFixed(0)}% errors` };
  if (w.today.calls + w.today.events === 0 && at - s.live.lastOkAt > 86_400_000) return { state: 'idle', label: 'Idle' };
  return { state: 'ok', label: s.transport === 'websocket' ? 'Connected' : 'Healthy' };
}

// ── formatting ───────────────────────────────────────────────────────

/** 950 · 12.4k · 3.21M */
export function count(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
  if (a >= 1e4) return `${(n / 1e3).toFixed(a >= 1e5 ? 0 : 1)}k`;
  return Math.round(n).toLocaleString('en-US');
}

/** Decimal units, as polynode bills them (1 GB = 10^9 bytes). */
export function bytes(n: number): string {
  if (n >= 1e12) return `${(n / 1e12).toFixed(2)} TB`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)} kB`;
  return `${Math.round(n)} B`;
}

export function avgMs(c: Counters): string {
  return c.calls > 0 && c.ms > 0 ? `${Math.round(c.ms / c.calls)} ms` : '—';
}

export function errorRate(c: Counters): number {
  return c.calls > 0 ? c.errors / c.calls : 0;
}

// ── plan periods ─────────────────────────────────────────────────────

const DAY_MS = 86_400_000;

export interface Period {
  /** Day keys of the whole period, first to last. */
  days: string[];
  startMs: number;
  endMs: number;
  /** Days gone, fractional (2.4 = the third day, 40% through). */
  elapsed: number;
  /** Whole days until it resets. */
  left: number;
}

/** A period from its start to the start of the next (Alchemy: the UTC calendar month). */
export function periodOf(startMs: number, endMs: number, at: number): Period {
  const n = Math.max(1, Math.round((endMs - startMs) / DAY_MS));
  return {
    days: Array.from({ length: n }, (_, i) => new Date(startMs + i * DAY_MS).toISOString().slice(0, 10)),
    startMs,
    endMs,
    elapsed: Math.min(n, Math.max(0, (at - startMs) / DAY_MS)),
    left: Math.max(0, Math.ceil((endMs - at) / DAY_MS)),
  };
}

const HOUR_FMT = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });

/**
 * The operator's calendar month (JST, as the bot's day keys are), with how far
 * into it `at` is. polynode's own service period may start on another day.
 */
export function monthPeriod(today: string, at: number): Period {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const start = Date.UTC(y, m - 1, 1);
  const end = Date.UTC(y, m, 1);
  const parts = HOUR_FMT.formatToParts(at);
  const hours = Number(parts.find((p) => p.type === 'hour')?.value ?? 12) + Number(parts.find((p) => p.type === 'minute')?.value ?? 0) / 60;
  const p = periodOf(start, end, start);
  p.elapsed = d - 1 + hours / 24;
  p.left = p.days.length - d + 1;
  return p;
}

export interface Pace {
  used: number;
  allowance: number;
  remaining: number;
  /** 0-1+ of the allowance used. */
  share: number;
  perDay: number;
  /** Where the period ends at this pace. */
  projected: number;
  /** The day key the allowance runs out at this pace, if it does before the period ends. */
  runsOutOn: string | null;
}

/** Used against allowed, and where the period ends at today's pace. Too early (<6 h) to project = none. */
export function paceOf(used: number, allowance: number, p: Period): Pace {
  const perDay = p.elapsed >= 0.25 ? used / p.elapsed : 0;
  const projected = perDay > 0 ? perDay * p.days.length : used;
  let runsOutOn: string | null = null;
  if (perDay > 0 && allowance > 0 && projected > allowance) {
    runsOutOn = new Date(p.startMs + (allowance / perDay) * DAY_MS).toISOString().slice(0, 10);
  }
  return {
    used,
    allowance,
    remaining: Math.max(0, allowance - used),
    share: allowance > 0 ? used / allowance : 0,
    perDay,
    projected,
    runsOutOn,
  };
}

/**
 * Daily usage from month-to-date readings (one per day, the day's last): a day
 * counts only when the day before was read too, or it opens the period.
 */
export function dailyFromCumulative(points: Array<{ day: string; v: number }>, periodDays: string[]): Map<string, number> {
  const byDay = new Map(points.map((p) => [p.day, p.v]));
  const out = new Map<string, number>();
  periodDays.forEach((day, i) => {
    const v = byDay.get(day);
    if (v === undefined) return;
    if (i === 0) out.set(day, v);
    else {
      const prev = byDay.get(periodDays[i - 1]!);
      if (prev !== undefined) out.set(day, Math.max(0, v - prev));
    }
  });
  return out;
}
