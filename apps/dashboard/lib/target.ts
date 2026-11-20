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
/** Closed positions read for the win rate, newest first (one v2 page). */
const WIN_RATE_SAMPLE = 500;
/**
 * A page view re-reads at most this often per wallet (per warm instance).
 * 10 min since 2026-11-17 (was 3): the history no longer comes from here
 * (lib/target-pnl.ts), and what does - value, cash, period P&L - is a glance.
 */
const CACHE_MS = 10 * 60_000;

export interface PeriodPnl {
  pnl: number;
  /** Shares traded, both sides: Data API v2's leaderboard volume is never USD. */
  volShares: number;
  rank: number | null;
}

/** The wallet as a whole: who it is and what it holds. Category-free by nature. */
export interface TargetStats {
  address: string;
  name: string | null;
  createdAt: string | null;
  takerTier: string | null;
  /** Open positions at current prices (`/value` - which counts no cash). */
  positionsValue: number | null;
  /** Collateral sitting in the wallet, read on-chain. */
  cash: number | null;
  /** Positions + cash. A wallet holding only cash reads $0 on `/value` alone. */
  value: number | null;
  lastActiveMs: number | null;
  /** Payouts from the activity feed: liquidity rewards, and maker rebates apart. */
  rewards: { last30: number; today: number; rebates30: number } | null;
  fetchedAt: number;
}

/** The leaderboard's P&L over each period, for one category or the whole wallet. */
export type TargetPeriods = { day: PeriodPnl | null; week: PeriodPnl | null; month: PeriodPnl | null; all: PeriodPnl | null };

/**
 * The whole-wallet history read live from Polymarket: what a card shows
 * until the bot has delivered the wallet's own (lib/target-pnl.ts).
 */
export interface TargetLiveHistory {
  /** UTC day (YYYY-MM-DD) → realised P&L that day, net of fees. */
  daily: Map<string, number>;
  /** UTC day → taker fees paid that day (already inside `daily`). */
  dailyFees: Map<string, number>;
  winRate: { wins: number; losses: number; sample: number } | null;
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

/**
 * Data API v2 (v1 was retired on 2026-11-02 and answers 410 Gone): every body
 * is `{ data, pagination? }` with snake_case rows, and a miss is `data: null`.
 */
type V2<T> = { data?: T | null };
const v2List = <T,>(body: V2<T[]> | null): T[] | null => (body ? (Array.isArray(body.data) ? body.data : []) : null);

/**
 * One period's P&L and rank. With a category, on that category's leaderboard
 * only (`esports`, `sports`, `weather` - checked 2026-11-17; an unknown one
 * answers `data: null`).
 */
async function period(address: string, timePeriod: 'day' | 'week' | 'month' | 'all', category: string | null): Promise<PeriodPnl | null> {
  const body = await getJson<V2<{ pnl: number; volume: number; rank_pnl: number }>>(
    `${DATA_API}/v2/leaderboard?time_period=${timePeriod}&sort_by=PNL&user=${address}${category ? `&category=${encodeURIComponent(category)}` : ''}`,
  );
  const r = body?.data;
  if (!r) return null;
  const rank = Number(r.rank_pnl);
  return { pnl: n(r.pnl), volShares: n(r.volume), rank: Number.isFinite(rank) && rank > 0 ? rank : null };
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

/**
 * Daily and 30-day figures from the cumulative series.
 *
 * `realized_pnl` is already net of fees: Polymarket books it as trade P&L plus
 * `fees_paid` (a negative running total) less the change in open positions.
 * Fees are reported beside it for the record, never subtracted again.
 */
function summarize(points: PnlPoint[]): Pick<TargetLiveHistory, 'daily' | 'dailyFees'> {
  const daily = new Map<string, number>();
  const dailyFees = new Map<string, number>();
  if (points.length === 0) return { daily, dailyFees };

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
    const key = new Date(day).toISOString().slice(0, 10);
    daily.set(key, n(close.realized_pnl) - n(open?.realized_pnl));
    // fees_paid accumulates as a negative number.
    dailyFees.set(key, -(n(close.fees_paid) - n(open?.fees_paid)));
  }
  return { daily, dailyFees };
}

/**
 * Liquidity rewards and maker rebates, as paid into the wallet.
 *
 * Not from the P&L series: its reward fields read 0 for wallets the activity
 * feed shows being paid, and the activity figure is the one Polymarket and
 * future.news display.
 */
async function rewardPayouts(address: string): Promise<TargetStats['rewards']> {
  const [rewards, rebates] = await Promise.all(
    ['REWARD', 'MAKER_REBATE'].map(async (type) =>
      v2List(
        await getJson<V2<Array<{ timestamp: number; usdc_size: number }>>>(
          `${DATA_API}/v2/activity?user=${address}&type=${type}&limit=500`,
        ),
      ),
    ),
  );
  if (rewards === null && rebates === null) return null;
  const since = Date.now() - 30 * 86_400_000;
  const todayStart = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  const sum = (rows: Array<{ timestamp: number; usdc_size: number }> | null, from: number) =>
    (rows ?? []).filter((r) => r.timestamp * 1000 >= from).reduce((a, r) => a + n(r.usdc_size), 0);
  return { last30: sum(rewards, since), today: sum(rewards, todayStart), rebates30: sum(rebates, since) };
}

/** Polymarket's collateral: pUSD since the CLOB V2 migration, USDC.e before it. */
const COLLATERAL_TOKENS = ['0xc011a7e12a19f7b1f670d46f03b03f3342e82dfb', '0x2791bca1f2de4661ed88a30c99a7a9449aa84174'];
const RPC_URL = process.env.POLYGON_RPC_URL || 'https://polygon-bor-rpc.publicnode.com';

/** Cash in the wallet: `balanceOf` on each collateral token, 6 decimals. */
async function cashBalance(address: string): Promise<number | null> {
  const data = `0x70a08231${address.slice(2).padStart(64, '0')}`;
  const balances = await Promise.all(
    COLLATERAL_TOKENS.map(async (to) => {
      try {
        const res = await fetch(RPC_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }),
          cache: 'no-store',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const body = (await res.json()) as { result?: string };
        return body.result && body.result !== '0x' ? Number(BigInt(body.result)) / 1e6 : null;
      } catch {
        return null;
      }
    }),
  );
  if (balances.every((b) => b === null)) return null;
  return balances.reduce<number>((a, b) => a + (b ?? 0), 0);
}

/**
 * The last closed positions (v2's `status=CLOSED`, which replaced
 * `/closed-positions`), plus the settled losers the wallet still holds.
 *
 * A loser pays nothing to redeem, so most are never redeemed and never show as
 * closed: wallet 9c56 read 46W / 0L on closed positions alone, with 22 losing
 * positions sitting unredeemed. `REDEEMABLE_LOST` serves exactly those; the
 * ones older than the closed sample are left out so both cover the same span.
 */
async function winRate(address: string): Promise<TargetLiveHistory['winRate']> {
  type Row = { realized_pnl: number; last_event_at: number };
  const [closed, heldLost] = await Promise.all([
    getJson<V2<Row[]>>(
      `${DATA_API}/v2/positions?user=${address}&status=CLOSED&sort_by=TIMESTAMP&sort_direction=DESC&limit=${WIN_RATE_SAMPLE}`,
    ).then(v2List),
    getJson<V2<Row[]>>(
      `${DATA_API}/v2/positions?user=${address}&status=REDEEMABLE_LOST&sort_by=TIMESTAMP&sort_direction=DESC&limit=${WIN_RATE_SAMPLE}`,
    ).then(v2List),
  ]);
  if (closed === null) return null;
  // A full page is a sample, not the whole record: start where it starts.
  const from = closed.length >= WIN_RATE_SAMPLE ? Math.min(...closed.map((r) => n(r.last_event_at))) : 0;
  let wins = 0;
  let losses = (heldLost ?? []).filter((r) => n(r.last_event_at) >= from).length;
  for (const r of closed) {
    if (r.realized_pnl > 0) wins++;
    else if (r.realized_pnl < 0) losses++;
  }
  return { wins, losses, sample: wins + losses };
}

async function load(address: string): Promise<TargetStats> {
  const [value, activity, profile, cash, rewards] = await Promise.all([
    getJson<V2<{ value: number }>>(`${DATA_API}/v2/value?user=${address}`),
    getJson<V2<Array<{ timestamp: number }>>>(`${DATA_API}/v2/activity?user=${address}&limit=1`).then(v2List),
    getJson<{ name?: string; pseudonym?: string; createdAt?: string; takerTierName?: string }>(
      `${GAMMA_API}/public-profile?address=${address}`,
    ),
    cashBalance(address),
    rewardPayouts(address),
  ]);
  const positionsValue = value?.data ? n(value.data.value) : null;
  return {
    address,
    name: profile?.name || profile?.pseudonym || null,
    createdAt: profile?.createdAt ?? null,
    takerTier: profile?.takerTierName ?? null,
    positionsValue,
    cash,
    value: positionsValue === null && cash === null ? null : (positionsValue ?? 0) + (cash ?? 0),
    lastActiveMs: activity?.[0]?.timestamp ? activity[0].timestamp * 1000 : null,
    rewards,
    fetchedAt: Date.now(),
  };
}

/** A per-key promise cache: a page with two cards on one wallet reads it once. A failure is not kept. */
function cached<T>(store: Map<string, { at: number; p: Promise<T> }>, key: string, loader: () => Promise<T>): Promise<T> {
  const hit = store.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.p;
  const p = loader();
  store.set(key, { at: Date.now(), p });
  p.catch(() => store.delete(key));
  return p;
}

const statsCache = new Map<string, { at: number; p: Promise<TargetStats> }>();
const periodsCache = new Map<string, { at: number; p: Promise<TargetPeriods> }>();
const historyCache = new Map<string, { at: number; p: Promise<TargetLiveHistory> }>();

export function getTargetStats(address: string): Promise<TargetStats> {
  const key = address.toLowerCase();
  return cached(statsCache, key, () => load(key));
}

/** Cash + open positions only - what the Wallets page shows as Balance. */
export interface WalletBalance {
  cash: number | null;
  positions: number | null;
  /** positions + cash; null only when both reads failed. */
  value: number | null;
}

const balanceCache = new Map<string, { at: number; p: Promise<WalletBalance> }>();

/**
 * Portfolio balance for a watched wallet: on-chain collateral plus `/v2/value`
 * positions. Lighter than `getTargetStats` (no profile / rewards / activity),
 * so the Wallets list can load many addresses without the full target card.
 */
export function getWalletBalance(address: string): Promise<WalletBalance> {
  const key = address.toLowerCase();
  return cached(balanceCache, key, async () => {
    const [value, cash] = await Promise.all([
      getJson<V2<{ value: number }>>(`${DATA_API}/v2/value?user=${key}`),
      cashBalance(key),
    ]);
    const positions = value?.data ? n(value.data.value) : null;
    return {
      cash,
      positions,
      value: positions === null && cash === null ? null : (positions ?? 0) + (cash ?? 0),
    };
  });
}

/** 1D / 7D / 30D / all-time P&L: of one category for a portfolio that has one, else of the whole wallet. */
export function getTargetPeriods(address: string, category: string | null): Promise<TargetPeriods> {
  const a = address.toLowerCase();
  return cached(periodsCache, `${a}:${category ?? ''}`, async () => {
    const [day, week, month, all] = await Promise.all(
      (['day', 'week', 'month', 'all'] as const).map((p) => period(a, p, category)),
    );
    return { day, week, month, all };
  });
}

/**
 * The whole-wallet daily series and win rate, read live - only for a wallet
 * whose history the bot has not delivered yet (or with its sync off).
 */
export function getTargetLiveHistory(address: string): Promise<TargetLiveHistory> {
  const a = address.toLowerCase();
  return cached(historyCache, a, async () => {
    const [points, win] = await Promise.all([pnlSeries(a), winRate(a)]);
    return { ...summarize(points), winRate: win };
  });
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
