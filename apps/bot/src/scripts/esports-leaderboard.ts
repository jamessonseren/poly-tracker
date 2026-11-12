/**
 * The top N wallets of a Polymarket leaderboard category, with the metrics
 * that say whether they PREDICT outcomes rather than just make money.
 *
 * future.news shows only its top 100 and refuses non-browser requests; the
 * Polymarket leaderboard API pages to any depth, so this reads it directly.
 *
 * Per wallet, over the last --days (default 90):
 *
 *   win rate               closed positions with positive realised P&L, early
 *                          sells included
 *   held to resolution     positions kept until the market settled - realised
 *                          P&L ≈ shares × (settlement − average entry). The
 *                          sample the two predictive metrics below are read on.
 *   resolution win rate    of those, the share that settled at 1
 *   prediction score       mean of (settlement − average entry) × 100 over
 *                          those: cents of value bought per share, -100..100.
 *                          0 = no better than the price; >0 = predictive.
 *   prediction SE          the score's standard error (each position settles
 *                          at 0 or 1, so ~3c at 200 held); the weekly review
 *                          grades a wallet whose score is ≥ 1 SE above 0.
 *   CLV                    market price just before kickoff minus the wallet's
 *                          average pre-kickoff buy price, in cents, per outcome
 *                          (from its most recent --clv-fills fills)
 *
 * Only positions in the --category count toward those, matched by market slug
 * (market-class.ts), so a wallet that also trades politics is graded on its
 * esports - or, with --category=SPORTS, on its sports.
 *
 *   npx tsx src/scripts/esports-leaderboard.ts                       top 500 ESPORTS by 30d P&L
 *   npx tsx src/scripts/esports-leaderboard.ts --top=100 --days=30
 *   npx tsx src/scripts/esports-leaderboard.ts --category=SPORTS --top=1000
 *   npx tsx src/scripts/esports-leaderboard.ts --out=../../docs/esports-top500.csv
 *
 * Every response is cached under .analyze-cache/lb, so a re-run resumes.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type MarketClassifier, loadClassifier } from './market-class.js';
import { fromV2Position, fromV2Trade, v2Rows, v2Url, type V2Position, type V2Trade } from '../dataapi.js';
import { reportProgress } from '../progress.js';
import { predictionScore } from '../review.js';

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const CATEGORY = (flag('category') ?? 'ESPORTS').toUpperCase();
const TOP = Number(flag('top') ?? 500);
const DAYS = Number(flag('days') ?? 90);
/** Most recent closed positions read per wallet. */
const MAX_POSITIONS = Number(flag('max-positions') ?? 1500);
/** Most recent fills read per wallet for CLV. */
const CLV_FILLS = Number(flag('clv-fills') ?? 1000);
const CONCURRENCY = Number(flag('concurrency') ?? 6);
/** The market class graded: esports, or sports for --category=SPORTS. */
const KIND = CATEGORY === 'SPORTS' ? 'sports' : 'esports';
const OUT =
  flag('out') ??
  join(process.cwd(), '..', '..', 'docs', `${KIND}-top${TOP}-${new Date().toISOString().slice(0, 10)}.csv`);
const CACHE = join(process.cwd(), '.analyze-cache', 'lb');
/** A cached response older than this is refetched (the leaderboard moves). */
const CACHE_MS = 12 * 3_600_000;

const GAMMA = 'https://gamma-api.polymarket.com';
const CLOB = 'https://clob.polymarket.com';

/** Category by slug prefix - one fetch per position would cost thousands of Gamma calls. */
let classifier: MarketClassifier;
const inCategory = (slug: string | undefined): boolean => classifier.classify(slug) === KIND;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson<T>(url: string, cacheKey?: string): Promise<T | null> {
  if (cacheKey) {
    const file = join(CACHE, `${cacheKey}.json`);
    if (existsSync(file)) {
      try {
        const hit = JSON.parse(readFileSync(file, 'utf8')) as { at: number; body: T };
        if (Date.now() - hit.at < CACHE_MS) return hit.body;
      } catch {
        // A torn cache file is refetched.
      }
    }
  }
  for (let i = 1; i <= 5; i++) {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
      if (res.ok) {
        const body = (await res.json()) as T;
        if (cacheKey) writeFileSync(join(CACHE, `${cacheKey}.json`), JSON.stringify({ at: Date.now(), body }));
        return body;
      }
      if (res.status !== 429 && res.status < 500) return null;
    } catch {
      // retried below
    }
    await sleep(400 * 2 ** (i - 1) + Math.random() * 300);
  }
  return null;
}

async function pool<T, R>(items: T[], width: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i] as T, i);
      }
    }),
  );
  return out;
}

// ── leaderboard ───────────────────────────────────────────────────────────

interface LbRow {
  rank: string;
  proxyWallet: string;
  userName?: string;
  pnl: number;
  /** Shares traded on both sides - v2's leaderboard volume is never USD. */
  vol: number;
}

/**
 * A v2 list walk, newest first, each page cached under `${key}-${n}`.
 * Null when the first page cannot be read; a later failure keeps what was read.
 */
async function walk<T>(
  route: string,
  params: Record<string, string | number | boolean | undefined>,
  key: string,
  maxRows: number,
  stop?: (page: T[]) => boolean,
): Promise<T[] | null> {
  const out: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; out.length < maxRows; page++) {
    const body: unknown = await getJson<unknown>(v2Url(route, cursor ? { ...params, cursor } : params), `${key}-${page}`);
    if (body === null) return page === 0 ? null : out;
    let got: { rows: T[]; next: string | null };
    try {
      got = v2Rows<T>(body, route);
    } catch {
      return page === 0 ? null : out;
    }
    out.push(...got.rows);
    if (!got.next || got.rows.length === 0 || stop?.(got.rows)) break;
    cursor = got.next;
  }
  return out;
}

async function leaderboard(): Promise<LbRow[]> {
  const rows = await walk<{ rank: number; user_id: string; user_name?: string; pnl: number; volume: number }>(
    'leaderboard',
    { category: CATEGORY.toLowerCase(), time_period: 'month', sort_by: 'PNL', limit: Math.min(TOP, 1000) },
    `lb2-${CATEGORY}-month`,
    TOP,
  );
  return (rows ?? [])
    .slice(0, TOP)
    .map((r) => ({ rank: String(r.rank), proxyWallet: r.user_id, userName: r.user_name, pnl: Number(r.pnl), vol: Number(r.volume) }));
}

async function periodPnl(wallet: string, period: 'week' | 'all'): Promise<number | null> {
  const r = await getJson<{ data?: { pnl?: number } | null }>(
    v2Url('leaderboard', { category: CATEGORY.toLowerCase(), time_period: period, sort_by: 'PNL', user: wallet }),
    `lbu2-${CATEGORY}-${period}-${wallet}`,
  );
  return r?.data?.pnl !== undefined ? Number(r.data.pnl) : null;
}

// ── closed positions → win rate, resolution, prediction score ────────────

interface ClosedPos {
  asset: string;
  conditionId: string;
  avgPrice: number;
  totalBought: number;
  realizedPnl: number;
  curPrice: number;
  slug?: string;
  eventSlug?: string;
  timestamp: number;
}

/** Exited positions, newest first: v2's `status=CLOSED`, which replaced `/closed-positions`. */
async function closedPositions(wallet: string, since: number): Promise<ClosedPos[]> {
  const rows = await walk<V2Position>(
    'positions',
    { user: wallet, status: 'CLOSED', sort_by: 'TIMESTAMP', sort_direction: 'DESC', limit: 500 },
    `cp2-${wallet}`,
    MAX_POSITIONS,
    (page) => (page[page.length - 1]?.last_event_at ?? 0) < since,
  );
  return (rows ?? [])
    .map(fromV2Position)
    .map((p) => ({
      asset: p.asset,
      conditionId: p.conditionId,
      avgPrice: p.avgPrice,
      totalBought: p.totalBought,
      realizedPnl: p.realizedPnl,
      curPrice: p.curPrice,
      slug: p.slug,
      eventSlug: p.eventSlug,
      timestamp: p.lastEventAt ?? 0,
    }))
    .filter((p) => p.timestamp >= since);
}

interface OpenPos {
  asset: string;
  size: number;
  avgPrice: number;
  totalBought: number;
  curPrice: number;
  redeemable: boolean;
  slug?: string;
  eventSlug?: string;
  endDate?: string;
}

/**
 * Settled positions still sitting in the wallet.
 *
 * `/closed-positions` lists a position only once it is redeemed or sold, and
 * a loser is worth nothing to redeem, so most never are: they stay here,
 * `redeemable` at a price of 0. Reading closed positions alone graded one
 * wallet 96% wins with 195 losing positions left out. v2 serves exactly these
 * as `status=REDEEMABLE` (row status REDEEMABLE, losers at a price of 0).
 */
async function settledUnredeemed(wallet: string, since: number): Promise<OpenPos[]> {
  const rows = await walk<V2Position>(
    'positions',
    { user: wallet, status: 'REDEEMABLE', filter_amount: 0, limit: 500 },
    `pos2-${wallet}`,
    2500,
  );
  const out: OpenPos[] = (rows ?? []).map(fromV2Position).map((p) => ({
    asset: p.asset,
    size: p.size,
    avgPrice: p.avgPrice,
    totalBought: p.totalBought,
    curPrice: p.curPrice,
    redeemable: p.redeemable,
    slug: p.slug,
    eventSlug: p.eventSlug,
    endDate: p.endDate,
  }));
  return out.filter(
    (p) => p.redeemable && (p.curPrice === 0 || p.curPrice === 1) && Date.parse(p.endDate ?? '') >= since * 1000 - 86_400_000,
  );
}

/**
 * Held to the end: settled at 0 or 1, and the realised P&L is what holding
 * every share to settlement pays - within the fee and rounding.
 */
function heldToResolution(p: ClosedPos): boolean {
  if (p.curPrice !== 0 && p.curPrice !== 1) return false;
  const cost = p.totalBought * p.avgPrice;
  const expected = p.totalBought * (p.curPrice - p.avgPrice);
  return Math.abs(p.realizedPnl - expected) <= Math.max(0.06 * cost, 0.05);
}

// ── CLV ───────────────────────────────────────────────────────────────────

interface Fill {
  side: 'BUY' | 'SELL';
  asset: string;
  conditionId: string;
  price: number;
  size: number;
  timestamp: number;
  slug?: string;
  eventSlug?: string;
}

async function recentFills(wallet: string): Promise<Fill[]> {
  const rows = await walk<V2Trade>(
    'trades',
    { user: wallet, taker_only: false, limit: Math.min(CLV_FILLS, 1000) },
    `tr2-${wallet}`,
    CLV_FILLS,
  );
  return (rows ?? []).slice(0, CLV_FILLS).map(fromV2Trade).map((t) => ({
    side: t.side,
    asset: t.asset,
    conditionId: t.conditionId,
    price: t.price,
    size: t.size,
    timestamp: t.timestamp,
    slug: t.slug,
    eventSlug: t.eventSlug,
  }));
}

const kickoff = new Map<string, number>(); // conditionId → ms, 0 = none
async function loadKickoffs(conditionIds: string[]): Promise<void> {
  const need = conditionIds.filter((c) => !kickoff.has(c));
  for (let i = 0; i < need.length; i += 50) {
    const batch = need.slice(i, i + 50);
    const qs = batch.map((c) => `condition_ids=${c}`).join('&');
    for (const closed of ['true', 'false']) {
      const rows = await getJson<Array<{ conditionId: string; gameStartTime?: string }>>(
        `${GAMMA}/markets?${qs}&closed=${closed}&limit=100`,
      );
      for (const m of rows ?? []) {
        const iso = m.gameStartTime?.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
        kickoff.set(m.conditionId, iso ? Date.parse(iso) || 0 : 0);
      }
    }
    for (const c of batch) if (!kickoff.has(c)) kickoff.set(c, 0);
  }
}

const closing = new Map<string, number | null>(); // tokenId → last price before kickoff
async function closingPrice(token: string, kickoffMs: number): Promise<number | null> {
  if (closing.has(token)) return closing.get(token)!;
  const end = Math.floor(kickoffMs / 1000);
  const body = await getJson<{ history?: Array<{ t: number; p: number }> }>(
    `${CLOB}/prices-history?market=${token}&startTs=${end - 6 * 3600}&endTs=${end}&fidelity=5`,
    `ph-${token}-${end}`,
  );
  const pts = (body?.history ?? []).filter((x) => x.t <= end);
  const p = pts.length ? pts[pts.length - 1]!.p : null;
  closing.set(token, p);
  return p;
}

async function clv(fills: Fill[], since: number): Promise<{ cents: number | null; n: number }> {
  const buys = fills.filter((f) => f.side === 'BUY' && f.timestamp * 1000 >= since && inCategory(f.eventSlug || f.slug));
  await loadKickoffs([...new Set(buys.map((b) => b.conditionId))]);
  // Average pre-kickoff buy price per outcome, size-weighted.
  const byToken = new Map<string, { cost: number; shares: number; cond: string }>();
  for (const b of buys) {
    const ko = kickoff.get(b.conditionId) ?? 0;
    if (!ko || b.timestamp * 1000 >= ko) continue;
    const t = byToken.get(b.asset) ?? { cost: 0, shares: 0, cond: b.conditionId };
    t.cost += b.price * b.size;
    t.shares += b.size;
    byToken.set(b.asset, t);
  }
  const diffs: number[] = [];
  await pool([...byToken], 4, async ([token, t]) => {
    const ko = kickoff.get(t.cond) ?? 0;
    if (ko > Date.now() || t.shares <= 0) return;
    const close = await closingPrice(token, ko);
    if (close === null) return;
    diffs.push((close - t.cost / t.shares) * 100);
  });
  return { cents: diffs.length ? diffs.reduce((a, d) => a + d, 0) / diffs.length : null, n: diffs.length };
}

// ── main ──────────────────────────────────────────────────────────────────

interface Result {
  rank: number;
  name: string;
  address: string;
  pnlAll: number | null;
  pnl30: number;
  pnl7: number | null;
  vol30: number;
  clv: number | null;
  clvN: number;
  closed: number;
  esportsShare: number;
  winRate: number | null;
  held: number;
  heldPct: number | null;
  resWinRate: number | null;
  predScore: number | null;
  /** The score's standard error (review.ts `predictionScore`): discovery wants score ≥ 1 SE. */
  predSe: number | null;
  lastActive: string;
}

async function analyse(row: LbRow): Promise<Result> {
  const wallet = row.proxyWallet.toLowerCase();
  const since = Date.now() - DAYS * 86_400_000;
  const [pnl7, pnlAll, positions, unredeemed, fills] = await Promise.all([
    periodPnl(wallet, 'week'),
    periodPnl(wallet, 'all'),
    closedPositions(wallet, Math.floor(since / 1000)),
    settledUnredeemed(wallet, Math.floor(since / 1000)),
    recentFills(wallet),
  ]);
  const es = positions.filter((p) => inCategory(p.eventSlug || p.slug));
  const esOpen = unredeemed.filter((p) => inCategory(p.eventSlug || p.slug));
  // Every settled esports position, as (entry, settlement, won, held in full).
  const settled = [
    ...es.map((p) => ({ avg: p.avgPrice, cur: p.curPrice, won: p.realizedPnl > 0, held: heldToResolution(p) })),
    // Still holding at settlement; held in full unless shares were sold first.
    ...esOpen.map((p) => ({ avg: p.avgPrice, cur: p.curPrice, won: p.curPrice === 1, held: p.size >= 0.94 * p.totalBought })),
  ];
  const held = settled.filter((p) => p.held);
  const pred = predictionScore(held);
  const allCount = positions.length + unredeemed.length;
  const c = await clv(fills, since);
  const last = fills.reduce((m, f) => Math.max(m, f.timestamp), 0);
  return {
    rank: Number(row.rank),
    name: row.userName || '',
    address: wallet,
    pnlAll,
    pnl30: Number(row.pnl),
    pnl7,
    vol30: Number(row.vol),
    clv: c.cents,
    clvN: c.n,
    closed: settled.length,
    esportsShare: allCount ? settled.length / allCount : 0,
    winRate: settled.length ? settled.filter((p) => p.won).length / settled.length : null,
    held: held.length,
    heldPct: settled.length ? held.length / settled.length : null,
    resWinRate: held.length ? held.filter((p) => p.cur === 1).length / held.length : null,
    predScore: pred?.score ?? null,
    predSe: pred?.se ?? null,
    lastActive: last ? new Date(last * 1000).toISOString() : '',
  };
}

const num = (v: number | null, d = 2): string => (v === null || !Number.isFinite(v) ? '' : v.toFixed(d));

async function main(): Promise<void> {
  mkdirSync(CACHE, { recursive: true });
  classifier = await loadClassifier(CACHE);
  const rows = await leaderboard();
  console.log(`${CATEGORY} leaderboard: ${rows.length} wallets · metrics over ${DAYS} days`);

  let done = 0;
  const results = await pool(rows, CONCURRENCY, async (row) => {
    const r = await analyse(row).catch((err) => {
      console.error(`  ${row.proxyWallet} failed: ${err}`);
      return null;
    });
    if (++done % 25 === 0) console.log(`  ${done}/${rows.length}`);
    reportProgress(done, rows.length);
    return r;
  });

  const header = [
    'rank', 'name', 'address', 'pnl_total', 'pnl_30d', 'pnl_7d', 'vol_30d_shares', 'clv_cents', 'clv_n',
    `${KIND}_settled_positions`, `${KIND}_share`, 'win_rate', 'held_to_resolution', 'held_pct',
    'resolution_win_rate', 'prediction_score', 'prediction_se', 'last_active', 'profile_url',
  ];
  const lines = [header.join(',')];
  for (const r of results) {
    if (!r) continue;
    lines.push(
      [
        r.rank, JSON.stringify(r.name), r.address, num(r.pnlAll), num(r.pnl30), num(r.pnl7), num(r.vol30),
        num(r.clv), r.clvN, r.closed, num(r.esportsShare, 3), num(r.winRate, 3), r.held, num(r.heldPct, 3),
        num(r.resWinRate, 3), num(r.predScore), num(r.predSe), r.lastActive, `https://future.news/address/${r.address}`,
      ].join(','),
    );
  }
  writeFileSync(OUT, `${lines.join('\n')}\n`);
  console.log(`\nwrote ${lines.length - 1} wallets → ${OUT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
