/**
 * Live stats for a copied wallet, from Polymarket's public APIs.
 *
 * Read at page time rather than pushed by the bot: they describe the target,
 * not our book, and the bot has no reason to fetch them. Every source is
 * optional - one failing endpoint blanks its own figures, not the section.
 */

const DATA_API = 'https://data-api.polymarket.com';
const GAMMA_API = 'https://gamma-api.polymarket.com';
const TIMEOUT_MS = 8_000;
/** Closed positions read for the win rate, newest first. */
const WIN_RATE_SAMPLE = 500;
const PAGE = 50;
/** A page view re-reads at most this often per wallet (per warm instance). */
const CACHE_MS = 3 * 60_000;

export interface PeriodPnl {
  pnl: number;
  vol: number;
  rank: number | null;
}

export interface TargetStats {
  address: string;
  name: string | null;
  createdAt: string | null;
  takerTier: string | null;
  value: number | null;
  lastActiveMs: number | null;
  periods: { day: PeriodPnl | null; week: PeriodPnl | null; month: PeriodPnl | null; all: PeriodPnl | null };
  /** Last 30 days, from the daily P&L series. */
  last30: { realized: number; fees: number; rewards: number; volume: number; trades: number } | null;
  winRate: { wins: number; losses: number; sample: number } | null;
  /** UTC day (YYYY-MM-DD) → realised P&L that day. */
  daily: Map<string, number>;
  fetchedAt: number;
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function period(address: string, timePeriod: 'DAY' | 'WEEK' | 'MONTH' | 'ALL'): Promise<PeriodPnl | null> {
  const rows = await getJson<Array<{ pnl: number; vol: number; rank: string; userName?: string }>>(
    `${DATA_API}/v1/leaderboard?timePeriod=${timePeriod}&orderBy=PNL&limit=1&user=${address}`,
  );
  const r = rows?.[0];
  if (!r) return null;
  const rank = Number(r.rank);
  return { pnl: Number(r.pnl) || 0, vol: Number(r.vol) || 0, rank: Number.isFinite(rank) && rank > 0 ? rank : null };
}

interface PnlPoint {
  timestamp: number;
  realized_pnl: number;
  fees_paid: number;
  maker_rebate: number;
  taker_rebate: number;
  reward_income: number;
  volume: number;
  trade_count: number;
}

/** The cumulative series, one point per UTC day plus the latest. */
async function pnlSeries(address: string): Promise<PnlPoint[]> {
  const body = await getJson<{ data?: { points?: PnlPoint[] } }>(
    `${DATA_API}/v2/user-pnl?user=${address}&interval=all&fidelity=1d`,
  );
  return [...(body?.data?.points ?? [])].sort((a, b) => a.timestamp - b.timestamp);
}

/** The last point at or before `ms` - the cumulative figures as of then. */
function at(points: PnlPoint[], ms: number): PnlPoint | null {
  let hit: PnlPoint | null = null;
  for (const p of points) {
    if (p.timestamp * 1000 <= ms) hit = p;
    else break;
  }
  return hit;
}

const n = (v: unknown): number => Number(v) || 0;

function summarize(points: PnlPoint[]): Pick<TargetStats, 'last30' | 'daily'> {
  const daily = new Map<string, number>();
  if (points.length === 0) return { last30: null, daily };

  const last = points[points.length - 1]!;
  const firstDay = Date.UTC(
    new Date(points[0]!.timestamp * 1000).getUTCFullYear(),
    new Date(points[0]!.timestamp * 1000).getUTCMonth(),
    new Date(points[0]!.timestamp * 1000).getUTCDate(),
  );
  // Points are snapshots taken at 00:00 UTC, so a day closes on the NEXT
  // midnight's point (today: on the latest one).
  for (let day = firstDay; day <= last.timestamp * 1000; day += 86_400_000) {
    const open = at(points, day);
    const close = at(points, day + 86_400_000);
    if (!close) continue;
    daily.set(new Date(day).toISOString().slice(0, 10), n(close.realized_pnl) - n(open?.realized_pnl));
  }

  const base = at(points, last.timestamp * 1000 - 30 * 86_400_000) ?? points[0]!;
  const rewards = (p: PnlPoint) => n(p.maker_rebate) + n(p.taker_rebate) + n(p.reward_income);
  return {
    daily,
    last30: {
      realized: n(last.realized_pnl) - n(base.realized_pnl),
      // fees_paid accumulates as a negative number.
      fees: -(n(last.fees_paid) - n(base.fees_paid)),
      rewards: rewards(last) - rewards(base),
      volume: n(last.volume) - n(base.volume),
      trades: n(last.trade_count) - n(base.trade_count),
    },
  };
}

async function winRate(address: string): Promise<TargetStats['winRate']> {
  const pages = await Promise.all(
    Array.from({ length: WIN_RATE_SAMPLE / PAGE }, (_, i) =>
      getJson<Array<{ realizedPnl: number }>>(
        `${DATA_API}/closed-positions?user=${address}&limit=${PAGE}&offset=${i * PAGE}&sortBy=TIMESTAMP&sortDirection=DESC`,
      ),
    ),
  );
  if (pages.every((p) => p === null)) return null;
  let wins = 0;
  let losses = 0;
  for (const p of pages) {
    for (const r of p ?? []) {
      if (r.realizedPnl > 0) wins++;
      else if (r.realizedPnl < 0) losses++;
    }
  }
  return { wins, losses, sample: wins + losses };
}

async function load(address: string): Promise<TargetStats> {
  const [day, week, month, all, value, activity, profile, points, win] = await Promise.all([
    period(address, 'DAY'),
    period(address, 'WEEK'),
    period(address, 'MONTH'),
    period(address, 'ALL'),
    getJson<Array<{ value: number }>>(`${DATA_API}/value?user=${address}`),
    getJson<Array<{ timestamp: number }>>(`${DATA_API}/activity?user=${address}&limit=1`),
    getJson<{ name?: string; pseudonym?: string; createdAt?: string; takerTierName?: string }>(
      `${GAMMA_API}/public-profile?address=${address}`,
    ),
    pnlSeries(address),
    winRate(address),
  ]);
  return {
    address,
    name: profile?.name || profile?.pseudonym || null,
    createdAt: profile?.createdAt ?? null,
    takerTier: profile?.takerTierName ?? null,
    value: value?.[0] ? n(value[0].value) : null,
    lastActiveMs: activity?.[0]?.timestamp ? activity[0].timestamp * 1000 : null,
    periods: { day, week, month, all },
    winRate: win,
    ...summarize(points),
    fetchedAt: Date.now(),
  };
}

const cache = new Map<string, Promise<TargetStats>>();
const cachedAt = new Map<string, number>();

export function getTargetStats(address: string): Promise<TargetStats> {
  const key = address.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - (cachedAt.get(key) ?? 0) < CACHE_MS) return hit;
  const p = load(key);
  cache.set(key, p);
  cachedAt.set(key, Date.now());
  // A failed load is not worth keeping for three minutes.
  p.catch(() => cache.delete(key));
  return p;
}

export const futureNewsUrl = (address: string): string => `https://future.news/address/${address}`;

/** One operator day of the target: realised P&L and dollars traded. */
export type TargetDay = [day: string, realized: number, volume: number];

const JST_OFFSET_MS = 9 * 3_600_000;
const jstDay = (ms: number): string => new Date(ms + JST_OFFSET_MS).toISOString().slice(0, 10);

/**
 * The target's daily realised P&L and volume, cut on JST days so it lines up
 * with the bot's own daily series (which the bot keys in its operator zone).
 *
 * The last month comes from the hourly series, so its days are exact. Older
 * days only exist as 00:00 UTC snapshots, so before that each day is cut nine
 * hours late - close enough for a shape, not for a single day's figure.
 */
async function loadJstSeries(address: string): Promise<TargetDay[]> {
  const [hourlyBody, daily] = await Promise.all([
    getJson<{ data?: { points?: PnlPoint[] } }>(`${DATA_API}/v2/user-pnl?user=${address}&interval=1m&fidelity=1h`),
    pnlSeries(address),
  ]);
  const hourly = [...(hourlyBody?.data?.points ?? [])].sort((a, b) => a.timestamp - b.timestamp);
  if (daily.length === 0 && hourly.length === 0) return [];

  const hourlyFrom = hourly.length > 0 ? hourly[0]!.timestamp * 1000 : Infinity;
  const value = (ms: number): PnlPoint | null => (ms >= hourlyFrom ? at(hourly, ms) : at(daily, ms));
  const first = (daily[0] ?? hourly[0])!.timestamp * 1000;
  const now = Date.now();

  const out: TargetDay[] = [];
  // JST midnight of the first day, as a UTC instant.
  let start = Date.parse(`${jstDay(first)}T00:00:00Z`) - JST_OFFSET_MS;
  for (; start <= now; start += 86_400_000) {
    const open = value(start);
    const close = value(Math.min(start + 86_400_000, now));
    if (!close) continue;
    out.push([jstDay(start), n(close.realized_pnl) - n(open?.realized_pnl), n(close.volume) - n(open?.volume)]);
  }
  return out;
}

const seriesCache = new Map<string, { at: number; p: Promise<TargetDay[]> }>();

export function getTargetJstSeries(address: string): Promise<TargetDay[]> {
  const key = address.toLowerCase();
  const hit = seriesCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.p;
  const p = loadJstSeries(key);
  seriesCache.set(key, { at: Date.now(), p });
  p.catch(() => seriesCache.delete(key));
  return p;
}
