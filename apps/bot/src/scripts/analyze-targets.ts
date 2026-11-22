/**
 * Rank candidate copy-trade targets for THIS bot, not in the abstract.
 *
 * A wallet's headline win rate says almost nothing about whether copying it
 * makes money here, because this bot has two properties the wallet does not:
 *
 *   - it stakes a FLAT $1, so a wallet whose edge lives in bet sizing loses
 *     exactly that edge when it is mirrored;
 *   - it arrives seconds late, so it never gets their price.
 *
 * Both push in the same direction and both are brutal on favourites: at 92c a
 * 2c slip costs 2.3% of stake against a gross edge of 8.7%, while at 40c the
 * same 2c costs 0.5% against 150%. So this grades every wallet as a flat-stake,
 * slipped, hold-to-resolution book - which is what the bot actually is - and
 * sweeps the MIN_COPY_USD amount filter to find where each one is best.
 *
 * Faithful to src/copy/copier.ts, in its order:
 *   1. MAX_BUY_PRICE       (a rejected fill never counts toward the size gate)
 *   2. MIN_COPY_USD        summed per wallet+token over MIN_COPY_WINDOW_MS
 *   3. entered-before      one entry per token id, ever
 *
 * Optional:
 *   4. --pregame           mirrors COPY_PREGAME_ONLY: a buy at or after kickoff
 *                          is skipped, after the size gate
 *   4a. --inplay           mirrors timing:inplay / COPY_INPLAY_ONLY: a buy before
 *                          kickoff, or on a market with no kickoff, is skipped
 *   4b. --min-price=       mirrors COPY_MIN_BUY_PRICE (0 = off)
 *   4c. --markets= / --leagues=  mirror a portfolio's markets: / leagues: filters
 *   5. --defer=<ms>        mirrors COPY_DEFER_UNTIL_START_MS: an earlier entry is
 *                          bought <ms> before kickoff at the price then, cancelled
 *                          if they exited or it moved more than --max-slip cents
 *                          past theirs
 *
 * Not simulated: MAX_OPEN_POSITIONS, DAILY_SPEND_LIMIT_USD and book depth.
 * Those cap what a config spends without changing which signals qualify, so
 * entry counts here are an upper bound.
 *
 *   npx tsx src/scripts/analyze-targets.ts 0xaaa,0xbbb
 *   npx tsx src/scripts/analyze-targets.ts --days=90 --slip=2
 *   npx tsx src/scripts/analyze-targets.ts 0xaaa --pregame --defer=900000 --max-slip=5 --max-price=0.9
 *   npx tsx src/scripts/analyze-targets.ts --drift        (measures adverse drift, slow)
 *   npx tsx src/scripts/analyze-targets.ts 0xaaa --fee=0  (grades as before fees were modelled)
 *   npx tsx src/scripts/analyze-targets.ts 0xaaa --copy-slip --max-slip=99 --defer=900000
 *                                                         (measured copy price per entry + best slippage cap)
 *   npx tsx src/scripts/analyze-targets.ts 0xaaa --copy-slip --max-slip=99 --defer=900000 --max-price=0.9 \
 *     --scope=sports --fee=market --latency=1 --max-days-to-end=3
 *                                                         (a live sports slot on polynode, as configured)
 *   npx tsx src/scripts/analyze-targets.ts 0xaaa --copy-slip --max-slip=99 --defer=900000 --latency=3 --exits
 *                                                         (also graded with their sells copied: every sell,
 *                                                          full exits only, pre-kickoff only - evidence, not a bot setting)
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from '../fs-atomic.js';
import { DEFAULT_TIMEZONE, configureTimezone, formatDay } from '../time.js';
import { loadClassifier, type MarketClass } from './market-class.js';
import { reportProgress } from '../progress.js';
import { EXIT_RULES, exitProfit, theirSells, type ExitRule, type TheirSell } from '../exit-sim.js';
import { isStaleSnipe } from '../stale-snipe.js';
import { expectedEndMs } from '../market-end.js';
import { formatMarketFilter, inMarketFilter, type MarketFilter, parseMarketFilter } from '../market-filter.js';
import { type EntryTiming, entryTimingSkip } from '../entry-timing.js';
import { formatLeagueFilter, inLeagueFilter, type LeagueFilter, parseLeagueFilter } from '../league-filter.js';
import { fromV2Trade, v2Walk, type V2Trade } from '../dataapi.js';
import {
  freshHistory,
  historyPlan,
  historySpanDays,
  inWindow,
  isFinal,
  mergeHistory,
  topupStart,
  type WalletHistory,
} from '../history-cache.js';

configureTimezone(DEFAULT_TIMEZONE, 'JST');

// ── argv ──────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined =>
  argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const DAYS = Number(flag('days') ?? 90);
/** Headline slippage assumption, in cents. The full sweep is always printed. */
const SLIP_CENTS = Number(flag('slip') ?? 2);
const MAX_BUY_PRICE = Number(flag('max-price') ?? 0.95);
/** Mirrors COPY_MIN_BUY_PRICE: skip buys below this. 0 = off. */
const MIN_BUY_PRICE = Number(flag('min-price') ?? 0);
/** Mirrors MIN_COPY_WINDOW_MS: how long their fills on one outcome are summed. */
const MIN_WINDOW_MS = Number(flag('window') ?? 900_000);
const MEASURE_DRIFT = argv.includes('--drift');
/** Mirrors COPY_PREGAME_ONLY: a buy at or after kickoff is skipped. */
const PREGAME_ONLY = argv.includes('--pregame');
/** Mirrors timing:inplay (entry-timing.ts): a buy before kickoff, or with no kickoff, is skipped. */
const INPLAY_ONLY = argv.includes('--inplay');
if (PREGAME_ONLY && INPLAY_ONLY) throw new Error('--pregame and --inplay together copy nothing - pick one');
const TIMING: EntryTiming = PREGAME_ONLY ? 'pregame' : INPLAY_ONLY ? 'inplay' : 'any';
/** Mirrors COPY_DEFER_UNTIL_START_MS: early entries are bought this long before kickoff, at that price. */
const DEFER_MS = Number(flag('defer') ?? 0);
/** Mirrors MAX_SLIPPAGE_CENTS, applied to a deferred entry's move away from their price. */
const MAX_SLIP_CENTS = Number(flag('max-slip') ?? 5);
/** Mirrors the copier: a deferred entry is cancelled once they hold less than this. */
const DUST_SHARES = 1;
/**
 * Taker fee rate charged on every simulated entry. 0.05 is the sports_fees_v3
 * and weather_fees schedule (esports matches included); NFL/CFB games are 0.03.
 * --fee=0 reproduces grades made before fees were modelled.
 *
 * --fee=market charges each market its own Gamma feeSchedule, as the paper
 * ledger does (0 where feesEnabled is false) - a sports screen mixes 5% games,
 * 3% NFL/CFB and fee-free markets. A market with no schedule read pays 5%.
 */
const FEE_PER_MARKET = flag('fee') === 'market';
const FEE_RATE = FEE_PER_MARKET ? 0.05 : Number(flag('fee') ?? 0.05);
/**
 * Mirrors a bot's COPY<N>_SCOPE: only fills on these markets are replayed (by
 * slug, market-class.ts) - esports, sports, weather or a + list of them. Without
 * it every fill counts, which grades a sports wallet's politics bets the
 * sports bot would never copy.
 */
const SCOPE_ARG = flag('scope');
const SCOPE: MarketClass[] | undefined = SCOPE_ARG === undefined ? undefined : (SCOPE_ARG.toLowerCase().split(/[+,]/).map((p) => p.trim()) as MarketClass[]);
if (SCOPE && SCOPE.some((c) => c !== 'esports' && c !== 'sports' && c !== 'weather')) {
  console.error(`--scope must be esports, sports, weather or a + list of them, got "${SCOPE_ARG}"`);
  process.exit(1);
}
/**
 * Mirrors a portfolio's `markets:` (COPY<N>_MARKETS, market-filter.ts): only buys
 * of these market types are replayed, e.g. --markets=spreads+totals.under. So a
 * filtered target is graded on what is copied from it, not on every bet it makes.
 */
const MARKETS_ARG = flag('markets');
const MARKETS: MarketFilter | undefined = (() => {
  if (MARKETS_ARG === undefined || MARKETS_ARG.trim() === '') return undefined;
  const f = parseMarketFilter(MARKETS_ARG);
  if (typeof f === 'string') {
    console.error(`--${f}`);
    process.exit(1);
  }
  return f;
})();
/**
 * Mirrors a portfolio's `leagues:` (COPY<N>_LEAGUES, league-filter.ts): only buys
 * on events whose slug starts with one of these leagues are replayed, e.g.
 * --leagues=itf. eFMBS is graded on its ITF buys, not its ATP ones.
 */
const LEAGUE_FILTER_ARG = flag('leagues');
const LEAGUE_FILTER: LeagueFilter | undefined = (() => {
  if (LEAGUE_FILTER_ARG === undefined || LEAGUE_FILTER_ARG.trim() === '') return undefined;
  const f = parseLeagueFilter(LEAGUE_FILTER_ARG);
  if (typeof f === 'string') {
    console.error(`--${f}`);
    process.exit(1);
  }
  return f;
})();
/** Mirrors COPY<N>_MAX_DAYS_TO_END: a market ending further out than this is skipped. 0 = off. */
const MAX_DAYS_TO_END = Number(flag('max-days-to-end') ?? 0);
/** Write every entry of every MIN_COPY_USD row (price, copy slip, kickoff, result) into the report. */
const DUMP_ENTRIES = argv.includes('--dump-entries');
/**
 * With --copy-slip and --holdout-days: list each held-out entry of every
 * MIN_COPY_USD row with its modelled copy price and result, so the review can
 * show what the bot would have done that week (the dashboard's simulated
 * trades, beside the real paper ones). The cap is applied by the reader.
 */
const DUMP_HOLDOUT = argv.includes('--dump-holdout');
/**
 * With --copy-slip: leave out of the cap sweep any non-deferred entry that no
 * one traded after (nothing to measure its copy price on) - in-play and
 * pre-match alike (isStaleSnipe, src/stale-snipe.ts). Such an entry otherwise
 * takes the wallet's median slip and counts as filled, but that is a price the
 * grade never saw. Until 2026-11-19 only in-play ones were dropped; until
 * 2026-11-16 only those under 20c. The weekly review passes it for every grade
 * since 2026-11-18 (review.ts gradeFlags).
 */
const DROP_STALE_SNIPES = argv.includes('--drop-stale-snipes');
/**
 * Hold out the last N days of the window from gate picking and the letter
 * grade. Cap sweeps run on the earlier part; a parallel holdoutSweeps grades
 * the same (min, cap) cells on the held-out week. Weekly review: --days=37
 * --holdout-days=7 (PROJECT-REVIEW-2026-11-19 §5 items 5 and 9).
 */
const HOLDOUT_DAYS = Number(flag('holdout-days') ?? 0);
/** Seed for the match-cluster bootstrap so every run prints the same 95% range. */
const BOOTSTRAP_SEED = Number(flag('seed') ?? 7);
/**
 * Measure each entry's real copy price instead of assuming SLIP_CENTS: the
 * first buy-equivalent taker trade on that outcome at least --latency seconds
 * after their fill (the earliest block a copier can land in), within
 * --slip-window seconds. Then sweep MAX_SLIPPAGE_CENTS for the cap that
 * maximises expected profit. Run with --max-slip=99 so deferred entries reach
 * the sweep rather than being cut at the default cap first.
 *
 * --latency per feed, calibrated 2026-10-23 on the bots' real fills of 10-19..23
 * (model minus what they paid, same entries): polynode 1s (live slot 100,
 * n=28: bias -0.04c, MAE 0.54c; its paper twins n=43: +0.18c), the chain feed
 * 2s (esports n=39: +0.20c; thin weather books read best at 3s). The polynode
 * race puts it 1.4s (median) ahead of the chain on the same fills.
 */
const COPY_SLIP = argv.includes('--copy-slip');
/**
 * With --copy-slip: also grade each wallet with its SELLS copied, as
 * EXIT_MODE=auto would (copier.ts exit()), beside the hold-to-resolution grade
 * the bot runs. Each copied sell is priced at the first bid-equivalent taker
 * trade at least --latency seconds after theirs - the entry method, on the
 * other side of the book - and pays the taker fee. Three exit rules are graded:
 * every sell (`all`), only a sell that takes them out (`full`), and only a sell
 * before kickoff (`pregame`). Evidence for or against copying exits, nothing
 * the bot reads: on 2026-10-17 mirroring every sell lost to holding for most
 * wallets, and the discovery rule still asks for 30 positions held.
 */
const EXITS = argv.includes('--exits');
if (EXITS && !COPY_SLIP) {
  console.error('--exits needs --copy-slip: copied exits are priced the way measured entries are');
  process.exit(1);
}
const LATENCY_S = Number(flag('latency') ?? 2);
const SLIP_WINDOW_S = Number(flag('slip-window') ?? 60);
/**
 * Pages of 1,000 taker trades read back per market to reach an entry. A Worlds
 * BO3 series market was 3 pages (2,489 trades) for its whole life; 100 covers
 * the busiest markets, and an entry past it is left unmeasured.
 */
const SLIP_MARKET_PAGES = 100;
/** MAX_SLIPPAGE_CENTS values swept when --copy-slip is on. */
/** Float margin, as the copier: (0.78 - 0.77) * 100 > 1, so a 1-tick slip failed a 1c cap. */
const SLIP_EPS = 1e-6;
const CAP_GRID = [1, 2, 3, 4, 5, 6, 8, 10, 15, 25];
const CACHE_DIR = flag('cache') ?? join(process.cwd(), '.analyze-cache');
const OUT = flag('out') ?? join(process.cwd(), 'target-analysis.json');

const WALLET_ARG = argv.find((a) => !a.startsWith('--'));

/** The amount filters swept. $0 is the no-filter baseline every other must beat. */
const MIN_USD_GRID = [0, 100, 250, 500, 1000, 2000, 5000, 10_000];
/** Slippage assumptions swept, in cents of entry price. */
const SLIP_GRID = [0, 1, 2, 3, 5];
/** The user's floor: fewer entries than this a month is not a usable target. */
const MIN_ENTRIES_PER_MONTH = 30;
/** Mirrors review.ts MIN_RESOLVED / MIN_MATCHES (raised 2026-11-19). */
const MIN_RESOLVED = 200;
const MIN_MATCHES = 60;

// ── http ──────────────────────────────────────────────────────────────────

const GAMMA_API = 'https://gamma-api.polymarket.com';
const CLOB_API = 'https://clob.polymarket.com';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Eight tries, backing off to 20s: two screens running at once drew a burst of
 * 429s on 2026-10-23 that outlasted five tries (~6s) and killed a 21-wallet run.
 */
async function getJson<T>(url: string, attempts = 8): Promise<T> {
  let last: unknown;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json', 'user-agent': 'poly-bot/analyze' },
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) return (await res.json()) as T;
      if (res.status !== 429 && res.status < 500) throw new Error(`${res.status} ${url.slice(0, 120)}`);
      last = new Error(`${res.status}`);
    } catch (err) {
      last = err;
    }
    if (i < attempts) await sleep(Math.min(20_000, 400 * 2 ** (i - 1)) + Math.random() * 200);
  }
  throw last instanceof Error ? last : new Error('request failed');
}

/** Run `jobs` with bounded concurrency, preserving order. */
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

// ── disk cache ────────────────────────────────────────────────────────────
//
// Settled markets never change, so a re-run with different filters costs
// nothing. Only the fetch is cached; nothing derived is.
//
// A wallet's trade history grows: each wallet keeps one, and a run downloads
// only what is new since the last read (history-cache.ts). A read about a past
// moment - a kickoff price, the trades just after an entry - is kept only once
// that moment is over (`cacheReadFinal`).

function cacheRead<T>(key: string): T | null {
  const file = join(CACHE_DIR, `${key}.json`);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** When a cache file was written, unix ms; 0 when there is none. */
function cacheWrittenAt(key: string): number {
  try {
    return statSync(join(CACHE_DIR, `${key}.json`)).mtimeMs;
  } catch {
    return 0;
  }
}

function cacheWrite(key: string, value: unknown): void {
  if (!existsSync(CACHE_DIR)) mkdirSync(CACHE_DIR, { recursive: true });
  // Written aside and renamed, so a run stopped mid-write leaves the old file, not a torn one.
  // renameReplace retries Windows EPERM (AV lock) - sports review 2026-11-12 died on a bare rename.
  writeFileAtomic(join(CACHE_DIR, `${key}.json`), JSON.stringify(value));
}

/**
 * A cached read about the moment `momentMs`, only if it was written after that
 * moment was over. A review that ran before a deferred entry's kickoff priced
 * it at the market of the day and kept that as its kickoff price for good.
 */
function cacheReadFinal<T>(key: string, momentMs: number): T | null {
  return isFinal(cacheWrittenAt(key), momentMs) ? cacheRead<T>(key) : null;
}

/** Kept only once `momentMs` is over; until then every run reads it again. */
function cacheWriteFinal(key: string, value: unknown, momentMs: number): void {
  if (isFinal(Date.now(), momentMs)) cacheWrite(key, value);
}

// ── shapes ────────────────────────────────────────────────────────────────

/**
 * A trade row, stripped to the fields this needs.
 *
 * The API also returns the trader's avatar, optimised avatar, market icon, bio
 * and pseudonym on EVERY row. On a wallet doing 180,000 fills a quarter those
 * URLs are tens of megabytes of pure ballast, and keeping them ran the heap out
 * of memory mid-fetch. They are dropped as the page is read, before anything
 * accumulates.
 */
interface RawTrade {
  side: 'BUY' | 'SELL';
  asset: string;
  conditionId: string;
  size: number;
  price: number;
  timestamp: number;
  title: string;
  slug: string;
  eventSlug: string;
  outcome: string;
  transactionHash: string;
}

function slimTrade(r: V2Trade): RawTrade {
  const t = fromV2Trade(r);
  return {
    side: t.side,
    asset: t.asset,
    conditionId: t.conditionId,
    size: t.size,
    price: t.price,
    timestamp: t.timestamp,
    title: t.title,
    slug: t.slug,
    eventSlug: t.eventSlug,
    outcome: t.outcome,
    transactionHash: t.transactionHash,
  };
}

interface Fill {
  wallet: string;
  tokenId: string;
  conditionId: string;
  slug: string;
  eventSlug: string;
  outcome: string;
  title: string;
  side: 'BUY' | 'SELL';
  price: number;
  shares: number;
  usd: number;
  /** Unix ms. */
  at: number;
  /** Did they cross the spread? A maker fill is much harder to copy. */
  taker: boolean;
}

interface Market {
  conditionId: string;
  question: string;
  slug: string;
  eventSlug: string;
  /** tokenId -> settlement price. Empty while the market still trades. */
  settle: Record<string, number>;
  resolved: boolean;
  /** Unix ms kickoff, 0 when the market is not a scheduled fixture. */
  gameStartMs: number;
  /** Unix ms the market closed - used to order the equity curve. */
  endMs: number;
  sportsMarketType: string;
  /** The event's title (multi-day cricket, market-end.ts). Absent on rows cached before 2026-11-16. */
  eventTitle?: string;
  volume: number;
  /** Taker fee rate from Gamma's feeSchedule, 0 when fees are off. Absent on rows cached before it was read. */
  feeRate?: number;
}

interface Entry {
  wallet: string;
  tokenId: string;
  conditionId: string;
  outcome: string;
  title: string;
  slug: string;
  /** The price on the fill that crossed the amount filter - what we'd chase. */
  price: number;
  at: number;
  /** Their running total on this outcome when the entry fired. */
  committedUsd: number;
  /** Price impact of their own order: last fill of the burst minus the first. */
  burstImpact: number;
  taker: boolean;
  league: string;
  inPlay: boolean;
  /** Their fill price; `price` differs from it only when the entry was deferred. */
  signalPrice: number;
  /** Unix ms the copier would actually buy, when it deferred to near kickoff. */
  deferAt: number;
  /** --copy-slip: measured cents a copier would pay over their price. null = no trade to measure. */
  copySlip?: number | null;
}

// ── history ───────────────────────────────────────────────────────────────

const PAGE = 1000;
/** Hard stop, so a pathological wallet cannot spin forever (200k trades). */
const MAX_PAGES = 200;

/**
 * Every trade back to `sinceSec`, newest first, and when that history was read.
 *
 * Each wallet keeps one history per side (all fills / taker only), whatever
 * the window: a run uses it as it stands when read in the last 6 h, else
 * downloads only the trades since its newest one (history-cache.ts). Only a
 * wallet seen for the first time, or a window reaching further back than its
 * history, is read in full.
 *
 * v1 refused `offset` past 10,000 and this re-anchored on `end` to get past
 * it - one wallet hit the ceiling after FIVE DAYS, which would have had the
 * entries-per-month figure extrapolated from a single busy week. v2's cursor
 * has no ceiling and `start` bounds the read server-side.
 */
async function fetchHistory(
  wallet: string,
  sinceSec: number,
  takerOnly: boolean,
): Promise<{ trades: RawTrade[]; truncated: boolean; fetchedAt: number }> {
  const side = takerOnly ? 'taker' : 'all';
  const key = `hist-${wallet}-${side}`;
  const now = Date.now();
  const cached = cacheRead<WalletHistory<RawTrade>>(key) ?? legacyHistory(wallet, side);
  const walkFrom = (start: number) =>
    v2Walk<V2Trade, RawTrade>(
      (url) => getJson(url),
      'trades',
      { user: wallet, limit: PAGE, taker_only: takerOnly, start },
      { maxPages: MAX_PAGES, map: slimTrade },
    );

  const plan = historyPlan(cached, sinceSec, now);
  let history: WalletHistory<RawTrade> | null = plan === 'use' ? cached : null;
  if (plan === 'topup' && cached) {
    const walk = await walkFrom(topupStart(cached));
    // More new trades than the page cap leaves a gap: read the window afresh.
    if (walk.exhausted) {
      history = mergeHistory(cached, walk.rows, now);
      cacheWrite(key, history);
    }
  }
  let truncated = false;
  if (!history) {
    const walk = await walkFrom(sinceSec);
    truncated = !walk.exhausted;
    history = freshHistory(walk.rows, sinceSec, false, now);
    // A truncated read covers less than its window, so it is not kept as one.
    if (!truncated) cacheWrite(key, history);
  }
  return { trades: inWindow(history, sinceSec), truncated, fetchedAt: history.fetchedAt };
}

/**
 * The per-window file the cache kept before histories were shared, as a
 * history to top up: the first run after the change downloads only what is
 * new instead of every wallet in full. Its read time is the file's (v1 files
 * carry no fetchedAt; v1 and v2 rows are the same fills - 4,729 of 4,729 for
 * 9c56). A truncated one is not used.
 */
function legacyHistory(wallet: string, side: 'all' | 'taker'): WalletHistory<RawTrade> | null {
  const key = `trades-v2-${wallet}-${side}-${DAYS}`;
  const old = cacheRead<{ trades: RawTrade[]; truncated: boolean; fetchedAt?: number }>(key);
  if (!old || old.truncated || !Array.isArray(old.trades)) return null;
  const fetchedAt = old.fetchedAt ?? cacheWrittenAt(key);
  if (!fetchedAt) return null;
  // It covered its window back from (at the latest) the moment it was read.
  return { trades: old.trades, fetchedAt, fromSec: Math.floor(fetchedAt / 1000) - DAYS * 86_400, complete: false };
}

/**
 * Settled markets, in batches.
 *
 * `closed=true` is load-bearing: /markets defaults to OPEN markets and returns
 * nothing for a resolved one, so without it every graded position looks
 * unresolved forever. `outcomePrices` only means settlement behind that check.
 */
const BATCH = 20;

async function fetchMarkets(conditionIds: string[]): Promise<Map<string, Market>> {
  const out = new Map<string, Market>();
  const missing: string[] = [];

  for (const id of conditionIds) {
    const hit = cacheRead<Market>(`market-${id}`);
    // Rows cached before the fee was read carry none; --fee=market refetches them.
    // Only a resolved market is final: one read between closing and UMA's
    // report was cached unresolved and never graded again.
    if (hit && hit.resolved && (!FEE_PER_MARKET || hit.feeRate !== undefined)) out.set(id, hit);
    else missing.push(id);
  }
  if (missing.length === 0) return out;

  const batches: string[][] = [];
  for (let i = 0; i < missing.length; i += BATCH) batches.push(missing.slice(i, i + BATCH));

  let done = 0;
  await pool(batches, 5, async (batch) => {
    const qs = `${batch.map((c) => `condition_ids=${c}`).join('&')}&closed=true&limit=100`;
    let rows: Record<string, unknown>[] = [];
    try {
      rows = await getJson<Record<string, unknown>[]>(`${GAMMA_API}/markets?${qs}`);
    } catch {
      // A failed batch just leaves those markets ungraded.
    }

    const seen = new Set<string>();
    for (const row of Array.isArray(rows) ? rows : []) {
      const market = toMarket(row);
      if (!market) continue;
      seen.add(market.conditionId);
      out.set(market.conditionId, market);
      cacheWrite(`market-${market.conditionId}`, market);
    }
    // A market that came back empty is still trading. Cache the negative so a
    // re-run does not ask again - but only for markets old enough that they
    // are unlikely to resolve between runs.
    for (const id of batch) {
      if (seen.has(id)) continue;
      const stub: Market = {
        conditionId: id,
        question: '',
        slug: '',
        eventSlug: '',
        settle: {},
        resolved: false,
        gameStartMs: 0,
        endMs: 0,
        sportsMarketType: '',
        volume: 0,
      };
      out.set(id, stub);
    }

    done += batch.length;
    if (done % 200 < BATCH) process.stdout.write(`\r  markets ${done}/${missing.length}   `);
  });
  process.stdout.write(`\r  markets ${missing.length}/${missing.length}   \n`);
  return out;
}

function toMarket(row: Record<string, unknown>): Market | null {
  const conditionId = String(row.conditionId ?? '');
  if (!conditionId) return null;

  const settle: Record<string, number> = {};
  let resolved = false;
  try {
    const tokens = JSON.parse(String(row.clobTokenIds ?? '[]')) as string[];
    const prices = JSON.parse(String(row.outcomePrices ?? '[]')) as string[];
    // A market can close before UMA reports; settling then books a result that
    // has not happened yet.
    const uma = row.umaResolutionStatus;
    const umaOk = !uma || uma === 'resolved';
    if (row.closed === true && umaOk && tokens.length === prices.length && tokens.length > 0) {
      let sum = 0;
      tokens.forEach((token, i) => {
        const p = Number(prices[i]);
        if (Number.isFinite(p)) {
          settle[token] = p;
          sum += p;
        }
      });
      // A resolved binary market's prices sum to 1. Anything else is a market
      // still being priced, and grading against it would invent a result.
      resolved = Math.abs(sum - 1) < 0.02;
    }
  } catch {
    // Malformed arrays simply leave the market ungraded.
  }

  const events = (row.events ?? []) as { slug?: string; title?: string }[];
  return {
    conditionId,
    question: String(row.question ?? ''),
    slug: String(row.slug ?? ''),
    eventSlug: String(events[0]?.slug ?? ''),
    settle,
    resolved,
    gameStartMs: row.gameStartTime ? Date.parse(String(row.gameStartTime).replace(' ', 'T').replace('+00', 'Z')) : 0,
    endMs: row.endDate ? Date.parse(String(row.endDate)) : 0,
    sportsMarketType: String(row.sportsMarketType ?? ''),
    eventTitle: String(events[0]?.title ?? ''),
    volume: Number(row.volumeNum ?? row.volume ?? 0),
    // As polymarket.ts reads it for the paper ledger.
    feeRate: row.feesEnabled === true ? Number((row.feeSchedule as { rate?: unknown } | undefined)?.rate ?? 0) || 0 : 0,
  };
}

// ── classification ────────────────────────────────────────────────────────

/**
 * League from the market slug.
 *
 * Polymarket names sports markets `<league>-<away>-<home>-<date>-…`, so the
 * prefix IS the league. Reading it here costs nothing, where the event tags
 * would be one request per event.
 */
const LEAGUES = new Set([
  'mlb', 'nba', 'nfl', 'nhl', 'ncaab', 'ncaaf', 'cfb', 'wnba', 'ufc', 'mma', 'boxing',
  'epl', 'lal', 'laliga', 'ucl', 'uel', 'seriea', 'bundesliga', 'ligue1', 'mls', 'fifa',
  'atp', 'wta', 'itf', 'tennis', 'golf', 'pga', 'f1', 'nascar', 'cricket', 'ipl', 'rugby',
  'lol', 'cs2', 'csgo', 'dota2', 'valorant', 'kabaddi', 'afl', 'nrl', 'chess',
]);

function leagueOf(slug: string, eventSlug: string, title: string): string {
  for (const source of [slug, eventSlug]) {
    const head = source.split('-')[0]?.toLowerCase() ?? '';
    if (LEAGUES.has(head)) return head;
  }
  const t = title.toLowerCase();
  if (t.includes('ufc')) return 'ufc';
  if (/\bnba\b/.test(t)) return 'nba';
  if (/\bmlb\b/.test(t)) return 'mlb';
  return 'other';
}

// ── simulation ────────────────────────────────────────────────────────────

/**
 * Replay one wallet's fills through the copier's entry gates.
 *
 * The burst impact is recorded here rather than guessed later: a wallet's order
 * is filled against every resting order it crosses, so the spread between the
 * first and last fill of one burst is the price move their own order caused -
 * a hard floor on what a copier arriving after them pays.
 */
function simulate(fills: Fill[], minUsd: number, markets: Map<string, Market>): Entry[] {
  const recent = new Map<string, { usd: number; at: number }>();
  const entered = new Set<string>();
  const entries: Entry[] = [];

  // Bursts: consecutive fills by this wallet on one token within 60s. Used only
  // to measure their own impact, so the window is deliberately tight.
  const burst = new Map<string, { first: number; last: number; at: number }>();

  for (const fill of fills) {
    if (fill.side !== 'BUY') continue;
    // MAX_BUY_PRICE / MIN_BUY_PRICE are tested before the size gate in the
    // copier, so a fill outside them must not contribute to the running total.
    if (fill.price > MAX_BUY_PRICE) continue;
    if (MIN_BUY_PRICE > 0 && fill.price < MIN_BUY_PRICE) continue;

    const key = `${fill.wallet}|${fill.tokenId}`;

    const b = burst.get(key);
    if (b && fill.at - b.at <= 60_000) {
      b.last = fill.price;
      b.at = fill.at;
    } else {
      burst.set(key, { first: fill.price, last: fill.price, at: fill.at });
    }

    const prior = recent.get(key);
    const committed = (prior && fill.at - prior.at <= MIN_WINDOW_MS ? prior.usd : 0) + fill.usd;
    recent.set(key, { usd: committed, at: fill.at });
    if (minUsd > 0 && committed < minUsd) continue;

    // After the size gate, as in the copier: an in-play fill still counts
    // toward what they committed, it just cannot be the one we act on.
    const market = markets.get(fill.conditionId);
    // A market type outside the filter is never copied (copier: markets:). One
    // token is one market type and outcome, so every fill on it is out together.
    if (MARKETS && !inMarketFilter(MARKETS, { sportsMarketType: market?.sportsMarketType, outcome: fill.outcome })) continue;
    // Likewise a league outside leagues: (copier: by the event slug's first part).
    if (LEAGUE_FILTER && !inLeagueFilter(LEAGUE_FILTER, market?.eventSlug ?? '')) continue;
    const startMs = market?.gameStartMs ?? 0;
    // Judged by their fill, as the copier does (entry-timing.ts).
    if (entryTimingSkip(TIMING, fill.at, startMs)) continue;
    // When the copier would buy: at kickoff minus the defer for a fill before
    // that window, else at once.
    const deferAt = DEFER_MS > 0 && startMs > 0 && fill.at < startMs - DEFER_MS ? startMs - DEFER_MS : 0;
    // A skip, not an entry: a later fill on the outcome is asked again.
    // An unknown end is skipped too, as in the copier: those are outrights.
    // Counted from that buy, as the copier counts it since 2026-11-05, to the
    // same end (market-end.ts: a game market ends soon after kickoff, not at
    // the 7-day placeholder Gamma gives tennis and cricket).
    const endMs = market ? expectedEndMs(market) : 0;
    if (MAX_DAYS_TO_END > 0 && (!endMs || endMs - (deferAt || fill.at) > MAX_DAYS_TO_END * 86_400_000)) continue;

    if (entered.has(fill.tokenId)) continue;
    entered.add(fill.tokenId);

    const impact = burst.get(key);
    entries.push({
      wallet: fill.wallet,
      tokenId: fill.tokenId,
      conditionId: fill.conditionId,
      outcome: fill.outcome,
      title: fill.title,
      slug: fill.slug,
      price: fill.price,
      at: fill.at,
      committedUsd: committed,
      burstImpact: impact ? impact.last - impact.first : 0,
      taker: fill.taker,
      league: leagueOf(fill.slug || market?.slug || '', fill.eventSlug || market?.eventSlug || '', fill.title),
      inPlay: startMs > 0 && fill.at > startMs,
      signalPrice: fill.price,
      deferAt,
    });
  }

  return entries;
}

// ── deferral ──────────────────────────────────────────────────────────────

/**
 * The traded price at `atMs`, from the CLOB's 5-minute history.
 *
 * This is the last trade, not the ask the copier would pay, so the slippage
 * sweep is added on top exactly as it is to their own fill price.
 */
async function priceAt(tokenId: string, atMs: number): Promise<number | null> {
  const ts = Math.floor(atMs / 1000);
  const key = `defer-${tokenId}-${ts}`;
  const hit = cacheReadFinal<{ p: number | null }>(key, atMs);
  if (hit) return hit.p;
  try {
    const url = `${CLOB_API}/prices-history?market=${tokenId}&startTs=${ts - 6 * 3600}&endTs=${ts}&fidelity=5`;
    const res = await getJson<{ history?: { t: number; p: number }[] }>(url);
    const last = (res.history ?? []).filter((h) => h.t <= ts).at(-1);
    const p = last && Number.isFinite(last.p) ? last.p : null;
    // Read before the kickoff, this is today's price, not the kickoff's: not kept.
    cacheWriteFinal(key, { p }, atMs);
    return p;
  } catch {
    return null;
  }
}

interface DeferStats {
  deferred: number;
  cancelledExit: number;
  cancelledSlip: number;
  noPrice: number;
  /** Mean (deferred price − their price), in cents, over deferred entries that filled. */
  meanMoveCents: number;
}

/**
 * Re-price every deferred entry at its kickoff-minus-defer moment and apply the
 * gates the copier runs then: cancelled if they no longer hold, skipped if the
 * price moved more than MAX_SLIPPAGE_CENTS past theirs or above MAX_BUY_PRICE.
 *
 * Not simulated: a token freed by a cancellation can be re-entered by a later
 * fill inside the defer window, and COPY_DEFER_MAX_PENDING drops the farthest
 * kickoff when the queue is full. Both only remove entries.
 */
function applyDefer(
  entries: Entry[],
  prices: Map<string, number | null>,
  heldAt: (tokenId: string, atMs: number) => number,
): { entries: Entry[]; stats: DeferStats } {
  const stats: DeferStats = { deferred: 0, cancelledExit: 0, cancelledSlip: 0, noPrice: 0, meanMoveCents: 0 };
  const moves: number[] = [];
  const out: Entry[] = [];
  for (const e of entries) {
    if (!e.deferAt) {
      out.push(e);
      continue;
    }
    stats.deferred++;
    if (heldAt(e.tokenId, e.deferAt) < DUST_SHARES) {
      stats.cancelledExit++;
      continue;
    }
    const p = prices.get(`${e.tokenId}|${e.deferAt}`);
    if (p === null || p === undefined) {
      // No trade in the six hours before - the book was dead, and the copier
      // would have found no liquidity to price against.
      stats.noPrice++;
      continue;
    }
    if ((p - e.signalPrice) * 100 > MAX_SLIP_CENTS + SLIP_EPS || p > MAX_BUY_PRICE) {
      stats.cancelledSlip++;
      continue;
    }
    moves.push((p - e.signalPrice) * 100);
    out.push({ ...e, price: p });
  }
  stats.meanMoveCents = mean(moves);
  return { entries: out, stats };
}

/** Their net shares on a token at a moment, from their own fills. */
function holdingsIndex(fills: Fill[]): (tokenId: string, atMs: number) => number {
  const byToken = new Map<string, Fill[]>();
  for (const f of fills) {
    const list = byToken.get(f.tokenId) ?? [];
    list.push(f);
    byToken.set(f.tokenId, list);
  }
  return (tokenId, atMs) => {
    let held = 0;
    for (const f of byToken.get(tokenId) ?? []) {
      if (f.at > atMs) break;
      held += f.side === 'BUY' ? f.shares : -f.shares;
    }
    return held;
  };
}

// ── grading ───────────────────────────────────────────────────────────────

interface Graded {
  entry: Entry;
  settle: number;
  /** Unix ms the position was actually closed out, for the equity curve. */
  closedAt: number;
  /** Taker fee rate charged on this entry: the flat --fee, or its market's own with --fee=market. */
  fee: number;
}

function gradedSet(entries: Entry[], markets: Map<string, Market>): Graded[] {
  const out: Graded[] = [];
  for (const entry of entries) {
    const market = markets.get(entry.conditionId);
    if (!market?.resolved) continue;
    const settle = market.settle[entry.tokenId];
    if (settle === undefined) continue;
    out.push({ entry, settle, closedAt: market.endMs || entry.at, fee: FEE_PER_MARKET ? (market.feeRate ?? FEE_RATE) : FEE_RATE });
  }
  return out;
}

/**
 * Profit on a $1 flat stake at `slipCents` of adverse fill, after the taker fee.
 *
 * The fee comes out of the shares received - rate × (1 − p) of them - the way
 * the copier books a paper fill and the exchange books a live one. Before it
 * was charged here every grade read rate × (1 − p) of stake too good: ~2.5
 * points at 50c on a 5% market.
 */
function profit(g: Graded, slipCents: number): number {
  // A copier can never buy above $1, and the book thins out near the cap.
  const price = Math.min(0.995, g.entry.price + slipCents / 100);
  return (g.settle / price) * (1 - g.fee * (1 - price)) - 1;
}

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : (((s[m - 1] as number) + (s[m] as number)) / 2);
}

/** Deterministic PRNG so every grade prints the same 95% interval. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 95% CI on mean profit, resampling whole matches (eventSlug / conditionId).
 *
 * Copies of the same match by one wallet (several markets, map/game) win and
 * lose together and are not independent trades. An iid bootstrap treated 200
 * map bets on 40 matches as 200 independent samples and printed ranges that
 * were far too narrow (PROJECT-REVIEW-2026-11-19 §5 item 8).
 */
function bootstrapCI(
  items: { value: number; cluster: string }[] | number[],
  iterations = 2000,
  seed = BOOTSTRAP_SEED,
): [number, number] {
  const rows: { value: number; cluster: string }[] = Array.isArray(items) && typeof items[0] === 'number'
    ? (items as number[]).map((value, i) => ({ value, cluster: String(i) }))
    : (items as { value: number; cluster: string }[]);
  if (rows.length < 2) return [0, 0];
  const by = new Map<string, number[]>();
  for (const r of rows) {
    const a = by.get(r.cluster) ?? [];
    a.push(r.value);
    by.set(r.cluster, a);
  }
  const clusters = [...by.values()];
  if (clusters.length < 2) return [0, 0];
  const rand = rng(seed);
  const means: number[] = [];
  for (let i = 0; i < iterations; i++) {
    let sum = 0;
    let n = 0;
    for (let k = 0; k < clusters.length; k++) {
      const c = clusters[(rand() * clusters.length) | 0]!;
      for (const v of c) {
        sum += v;
        n++;
      }
    }
    means.push(n ? sum / n : 0);
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(iterations * 0.025)] as number, means[Math.floor(iterations * 0.975)] as number];
}

function clusterOf(g: Graded, markets: Map<string, Market>): string {
  const m = markets.get(g.entry.conditionId);
  return m?.eventSlug || g.entry.conditionId || g.entry.tokenId;
}

function matchCount(gs: Graded[], markets: Map<string, Market>): number {
  return new Set(gs.map((g) => clusterOf(g, markets))).size;
}

function tStatOf(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  let ss = 0;
  for (const x of xs) ss += (x - m) * (x - m);
  const sd = Math.sqrt(ss / (xs.length - 1));
  return sd > 0 ? m / (sd / Math.sqrt(xs.length)) : 0;
}

/**
 * How many cents of slippage this book survives.
 *
 * Profit is monotonically decreasing in slippage, so a bisection is exact
 * enough and needs no closed form across a mixed price distribution. This is
 * the single most useful number for a late bot: an edge that dies at 1.2c is
 * not an edge you can trade.
 */
function breakevenSlip(gs: Graded[]): number {
  if (!gs.length || mean(gs.map((g) => profit(g, 0))) <= 0) return 0;
  let lo = 0;
  let hi = 25;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (mean(gs.map((g) => profit(g, mid))) > 0) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Worst peak-to-trough of the $1-flat equity curve, ordered by settlement. */
function maxDrawdown(gs: Graded[], slipCents: number): { dd: number; longestLossStreak: number } {
  const ordered = [...gs].sort((a, b) => a.closedAt - b.closedAt);
  let equity = 0;
  let peak = 0;
  let dd = 0;
  let streak = 0;
  let longest = 0;
  for (const g of ordered) {
    const p = profit(g, slipCents);
    equity += p;
    peak = Math.max(peak, equity);
    dd = Math.max(dd, peak - equity);
    if (p < 0) {
      streak++;
      longest = Math.max(longest, streak);
    } else streak = 0;
  }
  return { dd, longestLossStreak: longest };
}

interface Row {
  minUsd: number;
  entries: number;
  resolved: number;
  perMonth: number;
  winRate: number;
  /** Mean profit per $1 staked, by slippage assumption. */
  roi: Record<number, number>;
  ci: [number, number];
  breakeven: number;
  medPrice: number;
  meanPrice: number;
  highPriceShare: number;
  takerShare: number;
  inPlayShare: number;
  meanBurstImpact: number;
  drawdown: number;
  longestLossStreak: number;
  /** Profit share carried by the single best trade - a concentration check. */
  topTradeShare: number;
  monthlyProfit: number;
  /** ROI at the headline slippage, split by entry price band. */
  byPrice: { band: string; n: number; win: number; roi: number }[];
  /** ROI in the most recent half of the window vs the older half. */
  firstHalfRoi: number;
  secondHalfRoi: number;
  /** t-statistic of headline-slip profits (long-record ranking). */
  tStat: number;
}

/**
 * ROI by entry price band.
 *
 * The single most actionable cut for a late bot. Slippage is a fixed number of
 * cents, so it is a rounding error on a 30c longshot and most of the edge on a
 * 90c favourite - a wallet can be strongly profitable in one band and hopeless
 * in the other, and a price filter is one line of config.
 */
const PRICE_BANDS: [string, number, number][] = [
  ['<20¢', 0, 0.2],
  ['20-40¢', 0.2, 0.4],
  ['40-60¢', 0.4, 0.6],
  ['60-80¢', 0.6, 0.8],
  ['80-90¢', 0.8, 0.9],
  ['≥90¢', 0.9, 1.01],
];

function priceBands(gs: Graded[], slipCents: number): { band: string; n: number; win: number; roi: number }[] {
  return PRICE_BANDS.map(([band, lo, hi]) => {
    const inBand = gs.filter((g) => g.entry.price >= lo && g.entry.price < hi);
    return {
      band,
      n: inBand.length,
      win: inBand.length ? inBand.filter((g) => g.settle > 0.5).length / inBand.length : 0,
      roi: mean(inBand.map((g) => profit(g, slipCents))),
    };
  }).filter((b) => b.n > 0);
}

function summarise(entries: Entry[], markets: Map<string, Market>, spanDays: number, minUsd: number): Row {
  const gs = gradedSet(entries, markets);
  const perMonth = (entries.length / spanDays) * 30.44;

  const roi: Record<number, number> = {};
  for (const s of SLIP_GRID) roi[s] = mean(gs.map((g) => profit(g, s)));

  const headline = gs.map((g) => ({ value: profit(g, SLIP_CENTS), cluster: clusterOf(g, markets) }));
  const headlineVals = headline.map((h) => h.value);
  const wins = gs.filter((g) => g.settle > 0.5).length;
  const prices = entries.map((e) => e.price);
  const { dd, longestLossStreak } = maxDrawdown(gs, SLIP_CENTS);

  // Concentration: if one trade carries the whole result, the "edge" is a
  // single lucky longshot rather than a repeatable process.
  const positives = headlineVals.filter((p) => p > 0);
  const totalWin = positives.reduce((a, b) => a + b, 0);
  const topTradeShare = totalWin > 0 ? Math.max(...positives, 0) / totalWin : 0;

  // The resolved sample is what the ROI is measured on; the monthly rate comes
  // from every entry. Scaling one by the other assumes the unresolved tail
  // behaves like the resolved one, which is the only assumption available.
  const roiHeadline = roi[SLIP_CENTS] ?? 0;

  // Stability. One hot month inside the window produces exactly the same
  // headline ROI as a steady edge, and only one of the two is worth copying.
  const byTime = [...gs].sort((a, b) => a.entry.at - b.entry.at);
  const half = Math.floor(byTime.length / 2);

  return {
    minUsd,
    entries: entries.length,
    resolved: gs.length,
    perMonth,
    winRate: gs.length ? wins / gs.length : 0,
    roi,
    ci: bootstrapCI(headline),
    breakeven: breakevenSlip(gs),
    medPrice: median(prices),
    meanPrice: mean(prices),
    highPriceShare: entries.length ? entries.filter((e) => e.price >= 0.9).length / entries.length : 0,
    takerShare: entries.length ? entries.filter((e) => e.taker).length / entries.length : 0,
    inPlayShare: entries.length ? entries.filter((e) => e.inPlay).length / entries.length : 0,
    meanBurstImpact: mean(entries.map((e) => e.burstImpact)),
    drawdown: dd,
    longestLossStreak,
    topTradeShare,
    monthlyProfit: roiHeadline * perMonth,
    byPrice: priceBands(gs, SLIP_CENTS),
    firstHalfRoi: mean(byTime.slice(0, half).map((g) => profit(g, SLIP_CENTS))),
    secondHalfRoi: mean(byTime.slice(half).map((g) => profit(g, SLIP_CENTS))),
    tStat: tStatOf(headlineVals),
  };
}

// ── adverse drift (optional) ──────────────────────────────────────────────

/**
 * Where the price actually went right after they bought.
 *
 * The bot's real slippage is the ask a few seconds later, which no historical
 * endpoint serves. The CLOB price history does serve 1-minute bars, and the
 * move from the bar containing their fill to the next one is a strict UPPER
 * bound on a few-seconds chase - useful precisely because a wallet whose price
 * has already run away a minute later is one whose signal decays fast.
 */
async function measureDrift(entries: Entry[], sampleSize = 60): Promise<{ median: number; mean: number; n: number }> {
  const step = Math.max(1, Math.floor(entries.length / sampleSize));
  const sample = entries.filter((_, i) => i % step === 0).slice(0, sampleSize);

  const moves = await pool(sample, 4, async (entry) => {
    const ts = Math.floor(entry.at / 1000);
    const key = `drift-${entry.tokenId}-${ts}`;
    // The window ends 180 s after their fill; read before then it is incomplete.
    const windowEnd = (ts + 180) * 1000;
    const hit = cacheReadFinal<number | null>(key, windowEnd);
    if (hit !== null) return hit;
    try {
      const url = `${CLOB_API}/prices-history?market=${entry.tokenId}&startTs=${ts - 120}&endTs=${ts + 180}&fidelity=1`;
      const res = await getJson<{ history?: { t: number; p: number }[] }>(url);
      const hist = res.history ?? [];
      const before = [...hist].reverse().find((p) => p.t <= ts);
      const after = hist.find((p) => p.t >= ts + 45);
      if (!before || !after) {
        cacheWriteFinal(key, null, windowEnd);
        return null;
      }
      const move = after.p - before.p;
      cacheWriteFinal(key, move, windowEnd);
      return move;
    } catch {
      return null;
    }
  });

  const clean = moves.filter((m): m is number => m !== null && Number.isFinite(m));
  return { median: median(clean) * 100, mean: mean(clean) * 100, n: clean.length };
}

// ── measured copy slippage (optional) ────────────────────────────────────

interface MarketTrade {
  asset: string;
  side: 'BUY' | 'SELL';
  price: number;
  timestamp: number;
}

/**
 * What a copier landing `LATENCY_S` seconds after their fill would have paid.
 *
 * No endpoint serves a historical order book, but the trades after their fill
 * show the prices other takers actually got. A taker BUY of this outcome paid
 * its ask; a taker SELL of the opposite outcome hit a bid there, which is the
 * same order seen from the other side - an ask on this outcome at 1 − p. The
 * first such trade at or after the copier's earliest block is the copy price.
 *
 * Calibrated against the bots' own paper fills, which are real book prices at
 * real latency - see docs for the comparison.
 */
/**
 * The market's taker trades from each moment `ts` (unix s) to LATENCY_S +
 * SLIP_WINDOW_S after it, keyed `${conditionId}|${ts}`. A moment whose market
 * could not be read back that far is absent: unmeasured, not "no trades".
 * Shared by entries (the ask after their buy) and --exits (the bid after their
 * sell): a window is the market's trades, whoever asks for it.
 */
async function tradeWindows(wantedMoments: { conditionId: string; ts: number }[]): Promise<Map<string, MarketTrade[]>> {
  const windows = new Map<string, MarketTrade[]>();
  const need = new Map<string, Array<{ ts: number; key: string }>>();
  for (const { conditionId, ts } of wantedMoments) {
    if (windows.has(`${conditionId}|${ts}`)) continue;
    const key = `cslip-${conditionId}-${ts}-${LATENCY_S}-${SLIP_WINDOW_S}`;
    const hit = cacheReadFinal<MarketTrade[]>(key, (ts + LATENCY_S + SLIP_WINDOW_S) * 1000);
    if (hit) windows.set(`${conditionId}|${ts}`, hit);
    else need.set(conditionId, [...(need.get(conditionId) ?? []), { ts, key }]);
  }

  // One walk per market, back to its earliest uncached moment: v2 ignores
  // `start`/`end` on a market-anchored read, so a window can only be cut from
  // the market's trades newest-first. Each window is then cached under the key
  // the v1 per-entry query used, so caches from before carry over.
  await pool([...need.entries()], 4, async ([conditionId, wanted]) => {
    const earliest = Math.min(...wanted.map((w) => w.ts));
    let trades: MarketTrade[];
    try {
      const walk = await v2Walk<V2Trade, MarketTrade>(
        (url) => getJson(url),
        'trades',
        { condition: conditionId, taker_only: true, limit: 1000 },
        {
          maxPages: SLIP_MARKET_PAGES,
          stop: (page) => (page[page.length - 1]?.timestamp ?? 0) < earliest,
          map: (r) => ({ asset: r.token_id, side: r.side, price: Number(r.price), timestamp: r.timestamp }),
        },
      );
      const oldest = walk.rows[walk.rows.length - 1]?.timestamp ?? Number.POSITIVE_INFINITY;
      // Ran out of pages before reaching the moment: unmeasured, not "no trades".
      if (!walk.exhausted && oldest >= earliest) throw new Error('market history past the page cap');
      trades = walk.rows;
    } catch {
      return;
    }
    for (const w of wanted) {
      const window = trades.filter((t) => t.timestamp >= w.ts && t.timestamp <= w.ts + LATENCY_S + SLIP_WINDOW_S);
      // A moment in the last minute has trades still to come in its window.
      cacheWriteFinal(w.key, window, (w.ts + LATENCY_S + SLIP_WINDOW_S) * 1000);
      windows.set(`${conditionId}|${w.ts}`, window);
    }
  });
  return windows;
}

async function measureCopySlip(entries: Entry[], markets: Map<string, Market>): Promise<void> {
  const immediate = entries.filter((e) => !e.deferAt && e.copySlip === undefined);
  const windows = await tradeWindows(immediate.map((e) => ({ conditionId: e.conditionId, ts: Math.floor(e.at / 1000) })));

  for (const e of immediate) {
    const ts = Math.floor(e.at / 1000);
    const trades = windows.get(`${e.conditionId}|${ts}`);
    if (!trades) {
      e.copySlip = null;
      continue;
    }
    const opposite = Object.keys(markets.get(e.conditionId)?.settle ?? {}).find((t) => t !== e.tokenId);
    const ask = trades
      .filter((t) => t.timestamp >= ts + LATENCY_S)
      .sort((a, b) => a.timestamp - b.timestamp)
      .map((t) =>
        t.asset === e.tokenId && t.side === 'BUY'
          ? t.price
          : opposite && t.asset === opposite && t.side === 'SELL'
            ? 1 - t.price
            : null,
      )
      .find((p): p is number => p !== null && p > 0 && p < 1);
    e.copySlip = ask === undefined ? null : (ask - e.signalPrice) * 100;
  }
}

interface CapRow {
  cap: number;
  filled: number;
  perMonth: number;
  resolved: number;
  matches: number;
  roi: number;
  ci: [number, number];
  monthlyProfit: number;
  winRate: number;
}

/**
 * Sweep MAX_SLIPPAGE_CENTS against each entry's own copy price.
 *
 * An entry whose measured slip exceeds the cap is skipped, as the copier skips
 * it; the rest are bought at their measured price (a negative slip - the price
 * fell back - is a cheaper fill). Deferred entries carry the move to their
 * kickoff-time price. An entry with nothing to measure takes the wallet's
 * median unless --drop-stale-snipes removed it first (the weekly review always does).
 */
/**
 * One line per entry. A screen's headline ROI on in-play longshots can be a
 * few stale-price snipes a copier seconds late never gets; only the trades
 * themselves show it.
 */
function dumpEntries(entries: Entry[], markets: Map<string, Market>): Record<string, unknown>[] {
  return entries.map((e) => {
    const m = markets.get(e.conditionId);
    return {
      tokenId: e.tokenId,
      slug: e.slug,
      outcome: e.outcome,
      at: new Date(e.at).toISOString(),
      kickoff: m?.gameStartMs ? new Date(m.gameStartMs).toISOString() : null,
      inPlay: e.inPlay,
      taker: e.taker,
      price: e.signalPrice,
      deferredPrice: e.deferAt ? e.price : null,
      copySlip: e.copySlip ?? null,
      usd: Math.round(e.committedUsd),
      settle: m?.resolved ? (m.settle[e.tokenId] ?? null) : null,
      fee: m?.feeRate ?? null,
    };
  });
}

/** One held-out entry as the review's simulated week reads it (review.ts HoldoutEntry). */
interface HoldoutEntryDump {
  /** When the copier would buy (kickoff minus defer for a deferred entry). */
  at: number;
  title: string;
  outcome: string;
  slug: string;
  tokenId: string;
  /** Their fill price. */
  theirPrice: number;
  /** Modelled copy slip in cents (measured, else the wallet's median for its role), as capSweep charges it. */
  slip: number;
  measured: boolean;
  /** What the copy pays a share: their price plus the slip. */
  cost: number;
  /** False when the cost is outside --max-price / --min-price: the copier skips it at any cap. */
  priceOk: boolean;
  /** 1 / 0 once resolved, null while open. */
  settle: number | null;
  fee: number;
  /** When the market resolved (its end), null while open. */
  closedAt: number | null;
  inPlay: boolean;
}

/** The held-out entries priced as capSweep prices them, cap left to the reader. */
function dumpHoldout(entries: Entry[], markets: Map<string, Market>): HoldoutEntryDump[] {
  const { slipOf } = slipModel(entries);
  return entries.map((e) => {
    const m = markets.get(e.conditionId);
    const slip = slipOf(e);
    const cost = copyCost(e, slipOf);
    const raw = e.signalPrice + slip / 100;
    const settle = m?.resolved ? (m.settle[e.tokenId] ?? null) : null;
    return {
      at: entryAt(e),
      title: e.title,
      outcome: e.outcome,
      slug: e.slug,
      tokenId: e.tokenId,
      theirPrice: e.signalPrice,
      slip: Math.round(slip * 100) / 100,
      measured: !e.deferAt && typeof e.copySlip === 'number',
      cost: Math.round(cost * 10_000) / 10_000,
      priceOk: raw <= MAX_BUY_PRICE && !(MIN_BUY_PRICE > 0 && raw < MIN_BUY_PRICE),
      settle,
      fee: FEE_PER_MARKET ? (m?.feeRate ?? FEE_RATE) : FEE_RATE,
      closedAt: settle === null ? null : m?.endMs || e.at,
      inPlay: e.inPlay,
    };
  });
}

/** Each entry's copy slip in cents, as capSweep charges it, and the measured ones it is built from. */
function slipModel(entries: Entry[]): { slipOf: (e: Entry) => number; slips: number[] } {
  const measuredOf = (taker: boolean) =>
    entries.filter((e) => !e.deferAt && e.taker === taker && typeof e.copySlip === 'number').map((e) => e.copySlip as number);
  const all = entries.filter((e) => !e.deferAt && typeof e.copySlip === 'number').map((e) => e.copySlip as number);
  const fallback = median(all);
  // An unmeasured maker entry (nothing crossed within the window - common
  // after a resting order fills: 6918 6 of 20 maker vs 1 of 60 taker) took the
  // all-entry median, 0.61c for 6918, where copying a resting order costs at
  // least the tick above it (measured median: exactly 1 tick). Per role, and
  // never under 1c for a maker fill.
  const makerFallback = Math.max(1, measuredOf(false).length ? median(measuredOf(false)) : fallback);
  const takerFallback = measuredOf(true).length ? median(measuredOf(true)) : fallback;
  // A deferred entry is priced at the last trade near kickoff, not the ask -
  // the crossing cost comes on top, as for any copy (measured median).
  const slipOf = (e: Entry): number =>
    e.deferAt
      ? (e.price - e.signalPrice) * 100 + Math.max(0, fallback)
      : typeof e.copySlip === 'number'
        ? e.copySlip
        : e.taker
          ? takerFallback
          : makerFallback;
  return { slipOf, slips: all };
}

/** The entries a MAX_SLIPPAGE_CENTS cap lets through, as the copier gates them. */
function filledAt(entries: Entry[], slipOf: (e: Entry) => number, cap: number): Entry[] {
  return entries.filter((e) => {
    const s = slipOf(e);
    const cost = e.signalPrice + s / 100;
    if (s > cap + SLIP_EPS || cost > MAX_BUY_PRICE) return false;
    if (MIN_BUY_PRICE > 0 && cost < MIN_BUY_PRICE) return false;
    return true;
  });
}

/** What a copy pays a share: their price plus its slip, inside the book's range. */
const copyCost = (e: Entry, slipOf: (e: Entry) => number): number =>
  Math.min(0.995, Math.max(0.001, e.signalPrice + slipOf(e) / 100));

/** Profit on $1 held to resolution at `cost` a share, the fee out of the shares. */
const holdProfit = (g: Graded, cost: number): number => (g.settle / cost) * (1 - g.fee * (1 - cost)) - 1;

/**
 * `profitOf` prices one graded copy at its cost; the default holds it to
 * resolution, which is the bot (EXIT_MODE=manual). --exits passes a copy of
 * their sells instead (exitProfit).
 */
function capSweep(
  entries: Entry[],
  markets: Map<string, Market>,
  spanDays: number,
  profitOf: (g: Graded, cost: number) => number = holdProfit,
): { rows: CapRow[]; slips: number[] } {
  const { slipOf, slips: all } = slipModel(entries);
  const days = Math.max(spanDays, 1);
  const rows = CAP_GRID.map((cap) => {
    const filled = filledAt(entries, slipOf, cap);
    const gs = gradedSet(filled, markets);
    const profits = gs.map((g) => ({
      value: profitOf(g, copyCost(g.entry, slipOf)),
      cluster: clusterOf(g, markets),
    }));
    const perMonth = (filled.length / days) * 30.44;
    const roi = mean(profits.map((p) => p.value));
    return {
      cap,
      filled: filled.length,
      perMonth,
      resolved: gs.length,
      matches: matchCount(gs, markets),
      roi,
      ci: bootstrapCI(profits),
      monthlyProfit: roi * perMonth,
      winRate: gs.length ? gs.filter((g) => g.settle > 0.5).length / gs.length : 0,
    };
  });
  return { rows, slips: all };
}

/** When the copier would act on an entry: defer-at for deferred ones, else fill time. */
const entryAt = (e: Entry): number => e.deferAt || e.at;

/** Split entries into train (earlier) and holdout (last HOLDOUT_DAYS). */
function splitHoldout(entries: Entry[], nowMs: number): { train: Entry[]; holdout: Entry[] } {
  if (!(HOLDOUT_DAYS > 0)) return { train: entries, holdout: [] };
  const cut = nowMs - HOLDOUT_DAYS * 86_400_000;
  const train: Entry[] = [];
  const holdout: Entry[] = [];
  for (const e of entries) (entryAt(e) >= cut ? holdout : train).push(e);
  return { train, holdout };
}

// ── exit behaviour ────────────────────────────────────────────────────────

/**
 * Do they hold to settlement, or trade out?
 *
 * The bot runs COPY_EXIT_MODE=manual, so every copy is held to resolution. If a
 * wallet routinely sells before the whistle, the graded result above is not the
 * trade they made - it is the trade the bot would make from their entry, and
 * the gap between the two is the cost of not mirroring their exits.
 */
function exitBehaviour(fills: Fill[]): { soldShare: number; medHoldHours: number } {
  const bought = new Map<string, { shares: number; firstAt: number }>();
  const sold = new Map<string, number>();
  for (const f of fills) {
    if (f.side === 'BUY') {
      const b = bought.get(f.tokenId) ?? { shares: 0, firstAt: f.at };
      b.shares += f.shares;
      b.firstAt = Math.min(b.firstAt, f.at);
      bought.set(f.tokenId, b);
    } else {
      sold.set(f.tokenId, (sold.get(f.tokenId) ?? 0) + f.shares);
    }
  }

  let closed = 0;
  const holds: number[] = [];
  for (const [token, b] of bought) {
    const s = sold.get(token) ?? 0;
    if (s >= b.shares * 0.5) closed++;
    const lastSell = fills.filter((f) => f.tokenId === token && f.side === 'SELL').at(-1);
    if (lastSell) holds.push((lastSell.at - b.firstAt) / 3_600_000);
  }
  return { soldShare: bought.size ? closed / bought.size : 0, medHoldHours: median(holds) };
}

// ── copied exits (--exits) ─────────────────────────────────────────────────

/**
 * What a copier selling LATENCY_S after them got: the first taker SELL of this
 * outcome (it hit a bid there) or taker BUY of the other one at q (the same
 * match from the other side: a bid here at 1 − q), as measureCopySlip reads
 * the ask. Positive = sold below their price.
 */
async function measureExitSlip(sells: TheirSell[], markets: Map<string, Market>): Promise<void> {
  const todo = sells.filter((s) => s.exitSlip === undefined);
  const windows = await tradeWindows(todo.map((s) => ({ conditionId: s.conditionId, ts: Math.floor(s.at / 1000) })));
  for (const s of todo) {
    const ts = Math.floor(s.at / 1000);
    const trades = windows.get(`${s.conditionId}|${ts}`);
    if (!trades) {
      s.exitSlip = null;
      continue;
    }
    const opposite = Object.keys(markets.get(s.conditionId)?.settle ?? {}).find((t) => t !== s.tokenId);
    const bid = trades
      .filter((t) => t.timestamp >= ts + LATENCY_S)
      .sort((a, b) => a.timestamp - b.timestamp)
      .map((t) =>
        t.asset === s.tokenId && t.side === 'SELL'
          ? t.price
          : opposite && t.asset === opposite && t.side === 'BUY'
            ? 1 - t.price
            : null,
      )
      .find((p): p is number => p !== null && p > 0 && p < 1);
    s.exitSlip = bid === undefined ? null : (s.price - bid) * 100;
  }
}

/**
 * The exit slip charged on each sell: measured, else the median of its role.
 * A resting (maker) sell is copied by hitting the bid under it, so never less
 * than 1c - the entry side's rule for a maker fill.
 */
function exitSlipModel(sells: TheirSell[]): (s: TheirSell) => number {
  const measured = (taker?: boolean) =>
    sells.filter((s) => typeof s.exitSlip === 'number' && (taker === undefined || s.taker === taker)).map((s) => s.exitSlip as number);
  const all = measured();
  const fallback = all.length ? median(all) : 1;
  const takerFallback = measured(true).length ? median(measured(true)) : fallback;
  const makerFallback = Math.max(1, measured(false).length ? median(measured(false)) : fallback);
  return (s) => (typeof s.exitSlip === 'number' ? s.exitSlip : s.taker ? takerFallback : makerFallback);
}

/** A graded copy as exitProfit reads it: bought at kickoff minus the defer when deferred. */
const copyOf = (g: Graded) => ({ settle: g.settle, fee: g.fee, boughtAt: g.entry.deferAt || g.entry.at });

interface ExitGrade {
  /** The best (MIN_COPY_USD, cap) cell under this rule, as copySlip.best for holding. */
  best: { minUsd: number; row: CapRow } | null;
  /**
   * At holding's best cell - the same entries, only the exits differ: the mean
   * per-copy profit of copying exits minus holding, its bootstrap 95% range,
   * and the share of copies that sold anything.
   */
  paired: { n: number; delta: number; ci: [number, number]; soldShare: number } | null;
}

// ── output ────────────────────────────────────────────────────────────────

const pct = (v: number, dp = 0): string => `${(v * 100).toFixed(dp)}%`;
const spct = (v: number, dp = 1): string => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(dp)}%`;
const money = (v: number): string => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;

async function main(): Promise<void> {
  const wallets = [
    ...new Set(
      (WALLET_ARG ? WALLET_ARG.split(',') : [])
        .map((w) => w.trim().toLowerCase())
        .filter((w) => w.startsWith('0x')),
    ),
  ];
  if (wallets.length === 0) {
    console.error('usage: npx tsx src/scripts/analyze-targets.ts 0xaaa,0xbbb [--days=90] [--slip=2] [--drift]');
    process.exit(1);
  }

  const sinceSec = Math.floor(Date.now() / 1000) - DAYS * 86_400;
  console.log(`\nTarget analysis — ${wallets.length} wallets · last ${DAYS} days`);
  console.log(
    `bot model: $1 flat · hold to resolution · MAX_BUY_PRICE=${MAX_BUY_PRICE} · ` +
      `MIN_COPY_WINDOW_MS=${MIN_WINDOW_MS} · headline slip ${SLIP_CENTS}¢ · ` +
      (FEE_PER_MARKET ? 'taker fee per market' : `taker fee ${FEE_RATE * 100}%`) +
      (SCOPE ? ` · scope ${SCOPE.join('+')}` : '') +
      (MARKETS ? ` · markets ${formatMarketFilter(MARKETS)}` : '') +
      (LEAGUE_FILTER ? ` · leagues ${formatLeagueFilter(LEAGUE_FILTER)}` : '') +
      (MAX_DAYS_TO_END > 0 ? ` · MAX_DAYS_TO_END=${MAX_DAYS_TO_END}` : '') +
      (COPY_SLIP ? ` · copy latency ${LATENCY_S}s` : '') +
      (COPY_SLIP && DROP_STALE_SNIPES ? ' · unmeasured in-play entries dropped (stale snipes)' : '') +
      (PREGAME_ONLY ? ' · PREGAME_ONLY' : '') +
      (INPLAY_ONLY ? ' · in-play only' : '') +
      (DEFER_MS > 0 ? ` · defer to ${DEFER_MS / 60_000}m before kickoff (max slip ${MAX_SLIP_CENTS}¢)` : '') +
      '\n',
  );

  // ── 1. history ────────────────────────────────────────────────────────
  const classifier = SCOPE ? await loadClassifier(CACHE_DIR) : null;
  const byWallet = new Map<string, { fills: Fill[]; truncated: boolean; spanDays: number }>();
  const conditionIds = new Set<string>();

  // Progress for the weekly review's bar: each wallet's history, then its sweep.
  let progress = 0;
  for (const wallet of wallets) {
    reportProgress(progress++, wallets.length * 2);
    process.stdout.write(`  ${wallet.slice(0, 10)}…  `);
    const [all, taker] = await Promise.all([
      fetchHistory(wallet, sinceSec, false),
      fetchHistory(wallet, sinceSec, true),
    ]);

    // takerOnly=true returns the subset the wallet crossed on. Matching on the
    // full tuple rather than the tx hash keeps a multi-fill transaction honest.
    const takerKeys = new Set(taker.trades.map((t) => `${t.transactionHash}|${t.asset}|${t.size}|${t.price}`));

    const fills: Fill[] = all.trades
      .map((t) => ({
        wallet,
        tokenId: t.asset,
        conditionId: t.conditionId,
        slug: t.slug ?? '',
        eventSlug: t.eventSlug ?? '',
        outcome: t.outcome ?? '',
        title: t.title ?? '',
        side: t.side,
        price: t.price,
        shares: t.size,
        usd: t.size * t.price,
        at: t.timestamp * 1000,
        taker: takerKeys.has(`${t.transactionHash}|${t.asset}|${t.size}|${t.price}`),
      }))
      .sort((a, b) => a.at - b.at)
      .filter((f) => !classifier || SCOPE!.includes(classifier.classify(f.slug, f.eventSlug)));

    for (const f of fills) conditionIds.add(f.conditionId);

    const oldest = fills[0]?.at ?? Date.now();
    const newest = fills[fills.length - 1]?.at ?? Date.now();
    // To the moment the history was read, not to now (historySpanDays).
    const spanDays = historySpanDays(oldest, Math.min(all.fetchedAt, taker.fetchedAt), DAYS);
    byWallet.set(wallet, { fills, truncated: all.truncated, spanDays });

    // A wallet whose history simply starts inside the window is a NEW account,
    // not a truncated read - and that is a first-class finding, because a
    // three-week track record cannot be told apart from luck.
    const short = spanDays < DAYS - 2;
    console.log(
      `${String(fills.length).padStart(6)} fills · ${String(new Set(fills.map((f) => f.conditionId)).size).padStart(4)} markets · ` +
        `${formatDay(oldest)} → ${formatDay(newest)} ` +
        `(${spanDays.toFixed(0)}d)${all.truncated ? ' ⚠TRUNCATED' : short ? ' ← full history: new account' : ''}`,
    );
  }

  // ── 2. resolutions ────────────────────────────────────────────────────
  console.log(`\nresolving ${conditionIds.size} markets…`);
  const markets = await fetchMarkets([...conditionIds]);

  // ── 3. per-wallet sweep ───────────────────────────────────────────────
  const report: Record<string, unknown> = {
    generatedAt: new Date().toISOString(),
    days: DAYS,
    slipCents: SLIP_CENTS,
    maxBuyPrice: MAX_BUY_PRICE,
    pregameOnly: PREGAME_ONLY,
    inplayOnly: INPLAY_ONLY,
    deferMs: DEFER_MS,
    maxSlipCents: MAX_SLIP_CENTS,
    fee: FEE_PER_MARKET ? 'market' : FEE_RATE,
    scope: SCOPE?.join('+') ?? 'all',
    markets: MARKETS ? formatMarketFilter(MARKETS) : 'all',
    leagues: LEAGUE_FILTER ? formatLeagueFilter(LEAGUE_FILTER) : 'all',
    dropStaleSnipes: DROP_STALE_SNIPES,
    maxDaysToEnd: MAX_DAYS_TO_END,
    latencyS: COPY_SLIP ? LATENCY_S : null,
    wallets: {},
  };

  for (const wallet of wallets) {
    reportProgress(progress++, wallets.length * 2);
    const data = byWallet.get(wallet);
    if (!data || data.fills.length === 0) {
      console.log(`\n${wallet} — no history`);
      continue;
    }

    const simulated = new Map(MIN_USD_GRID.map((minUsd) => [minUsd, simulate(data.fills, minUsd, markets)]));

    // Every filtered row's tokens are a subset of the unfiltered row's, and a
    // token's defer moment depends only on its kickoff, so one fetch covers all.
    const deferStats = new Map<number, DeferStats>();
    if (DEFER_MS > 0) {
      const due = [
        ...new Map(
          (simulated.get(0) as Entry[]).filter((e) => e.deferAt).map((e) => [`${e.tokenId}|${e.deferAt}`, e]),
        ).values(),
      ];
      process.stdout.write(`  pricing ${due.length} deferred entries for ${wallet.slice(0, 10)}…`);
      const prices = new Map<string, number | null>();
      await pool(due, 8, async (e) => {
        prices.set(`${e.tokenId}|${e.deferAt}`, await priceAt(e.tokenId, e.deferAt));
      });
      process.stdout.write(' done\n');
      const heldAt = holdingsIndex(data.fills);
      for (const minUsd of MIN_USD_GRID) {
        const applied = applyDefer(simulated.get(minUsd) as Entry[], prices, heldAt);
        simulated.set(minUsd, applied.entries);
        deferStats.set(minUsd, applied.stats);
      }
    }
    // Flat-slip rows / halves / style: on the train window when a holdout is
    // set, so the letter never peeks at the last week.
    const nowMs = Date.now();
    // The train part of the wallet's span: a 20-day-old account trained on 13
    // days, not 20 (its last 7 are the holdout), or its perMonth reads low.
    const trainSpanDays = HOLDOUT_DAYS > 0 ? Math.max(1, Math.min(data.spanDays, DAYS) - HOLDOUT_DAYS) : data.spanDays;
    const holdoutSpanDays = HOLDOUT_DAYS > 0 ? Math.min(HOLDOUT_DAYS, data.spanDays) : 0;
    const rows = MIN_USD_GRID.map((minUsd) => {
      const all = simulated.get(minUsd) as Entry[];
      const { train } = splitHoldout(all, nowMs);
      return summarise(HOLDOUT_DAYS > 0 ? train : all, markets, trainSpanDays, minUsd);
    });
    const exits = exitBehaviour(data.fills);

    const baseline = simulated.get(0) as Entry[];
    const leagues = new Map<string, number>();
    for (const e of baseline) leagues.set(e.league, (leagues.get(e.league) ?? 0) + 1);
    const leagueMix = [...leagues.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([l, n]) => `${l} ${Math.round((n / Math.max(1, baseline.length)) * 100)}%`)
      .join(' · ');

    const cellOk = (row: CapRow): boolean =>
      row.perMonth >= MIN_ENTRIES_PER_MONTH && row.resolved >= MIN_RESOLVED && row.matches >= MIN_MATCHES;

    let copySlip: Record<string, unknown> | null = null;
    if (COPY_SLIP) {
      process.stdout.write(`  measuring copy slippage for ${wallet.slice(0, 10)}…`);
      const sweeps = new Map<number, ReturnType<typeof capSweep>>();
      const holdoutSweeps = new Map<number, ReturnType<typeof capSweep>>();
      const sweptBy = new Map<number, Entry[]>();
      const holdoutDump = new Map<number, HoldoutEntryDump[]>();
      /** Entries --drop-stale-snipes took out of each row's sweep. */
      const staleDropped = new Map<number, number>();
      for (const minUsd of MIN_USD_GRID) {
        const entries = simulated.get(minUsd) as Entry[];
        await measureCopySlip(entries, markets);
        const swept = DROP_STALE_SNIPES ? entries.filter((e) => !isStaleSnipe(e)) : entries;
        if (DROP_STALE_SNIPES) staleDropped.set(minUsd, entries.length - swept.length);
        const { train, holdout } = splitHoldout(swept, nowMs);
        sweptBy.set(minUsd, train);
        sweeps.set(minUsd, capSweep(train, markets, trainSpanDays));
        if (HOLDOUT_DAYS > 0) holdoutSweeps.set(minUsd, capSweep(holdout, markets, Math.max(holdoutSpanDays, 1)));
        if (HOLDOUT_DAYS > 0 && DUMP_HOLDOUT) holdoutDump.set(minUsd, dumpHoldout(holdout, markets));
      }
      const all = (sweeps.get(0) as ReturnType<typeof capSweep>).slips;
      const immediate = (simulated.get(0) as Entry[]).filter((e) => !e.deferAt).length;
      const q = (p: number) => {
        const s = [...all].sort((a, b) => a - b);
        return s.length ? (s[Math.min(s.length - 1, Math.floor(p * s.length))] as number) : NaN;
      };
      // The (minimum size, cap) pair with the most expected profit that still
      // trades often enough and has a resolved sample to stand on. Gates are
      // chosen on the train window only when a holdout is set.
      let best: { minUsd: number; row: CapRow } | null = null;
      for (const [minUsd, sw] of sweeps) {
        for (const row of sw.rows) {
          if (!cellOk(row)) continue;
          if (!best || row.monthlyProfit > best.row.monthlyProfit) best = { minUsd, row };
        }
      }
      copySlip = {
        latencyS: LATENCY_S,
        measured: all.length,
        coverage: immediate ? all.length / immediate : 0,
        // --drop-stale-snipes: entries each MIN_COPY_USD row lost to it (isStaleSnipe).
        staleDropped: Object.fromEntries(staleDropped),
        holdoutDays: HOLDOUT_DAYS > 0 ? HOLDOUT_DAYS : undefined,
        p25: q(0.25),
        p50: q(0.5),
        p75: q(0.75),
        p90: q(0.9),
        sweeps: Object.fromEntries([...sweeps].map(([m, sw]) => [m, sw.rows])),
        holdoutSweeps: HOLDOUT_DAYS > 0
          ? Object.fromEntries([...holdoutSweeps].map(([m, sw]) => [m, sw.rows]))
          : undefined,
        holdoutEntries: holdoutDump.size ? Object.fromEntries(holdoutDump) : undefined,
        best,
      };
      process.stdout.write(
        ` median ${q(0.5).toFixed(1)}¢ · p75 ${q(0.75).toFixed(1)}¢ · p90 ${q(0.9).toFixed(1)}¢ (n=${all.length})` +
          (HOLDOUT_DAYS > 0 ? ` · holdout ${HOLDOUT_DAYS}d` : '') +
          `\n`,
      );

      if (EXITS) {
        // Their sells of every outcome a row copies, from the earliest buy any
        // row makes there - an earlier sell is never copied, so not measured.
        const firstBuy = new Map<string, number>();
        for (const swept of sweptBy.values()) {
          for (const e of swept) {
            const at = e.deferAt || e.at;
            firstBuy.set(e.tokenId, Math.min(firstBuy.get(e.tokenId) ?? Infinity, at));
          }
        }
        const sellsOf = theirSells(data.fills, new Set(firstBuy.keys()), (c) => markets.get(c)?.gameStartMs ?? 0);
        const relevant = [...sellsOf.values()].flat().filter((s) => s.at > (firstBuy.get(s.tokenId) ?? Infinity));
        process.stdout.write(`  measuring ${relevant.length} copied exits for ${wallet.slice(0, 10)}…`);
        await measureExitSlip(relevant, markets);
        const exitSlipOf = exitSlipModel(relevant);
        const xs = relevant.filter((s) => typeof s.exitSlip === 'number').map((s) => s.exitSlip as number);
        const sorted = [...xs].sort((a, b) => a - b);
        const xq = (p: number) => (sorted.length ? (sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] as number) : NaN);

        const grades: Record<string, ExitGrade> = {};
        for (const rule of EXIT_RULES) {
          const profitOf = (g: Graded, cost: number) => exitProfit(copyOf(g), cost, sellsOf.get(g.entry.tokenId) ?? [], rule, exitSlipOf).profit;
          let ruleBest: ExitGrade['best'] = null;
          for (const [minUsd, swept] of sweptBy) {
            for (const row of capSweep(swept, markets, trainSpanDays, profitOf).rows) {
              if (!cellOk(row)) continue;
              if (!ruleBest || row.monthlyProfit > ruleBest.row.monthlyProfit) ruleBest = { minUsd, row };
            }
          }
          let paired: ExitGrade['paired'] = null;
          if (best) {
            const swept = sweptBy.get(best.minUsd) as Entry[];
            const { slipOf } = slipModel(swept);
            const gs = gradedSet(filledAt(swept, slipOf, best.row.cap), markets);
            const diffs: number[] = [];
            let soldN = 0;
            for (const g of gs) {
              const cost = copyCost(g.entry, slipOf);
              const x = exitProfit(copyOf(g), cost, sellsOf.get(g.entry.tokenId) ?? [], rule, exitSlipOf);
              if (x.sold) soldN++;
              diffs.push(x.profit - holdProfit(g, cost));
            }
            paired = { n: gs.length, delta: mean(diffs), ci: bootstrapCI(diffs), soldShare: gs.length ? soldN / gs.length : 0 };
          }
          grades[rule] = { best: ruleBest, paired };
        }
        copySlip.exits = {
          sells: relevant.length,
          measured: xs.length,
          p50: xq(0.5),
          p75: xq(0.75),
          p90: xq(0.9),
          rules: grades,
        };
        process.stdout.write(` exit slip median ${xq(0.5).toFixed(1)}¢ · p90 ${xq(0.9).toFixed(1)}¢ (n=${xs.length})\n`);
      }
    }

    let drift: { median: number; mean: number; n: number } | null = null;
    if (MEASURE_DRIFT) {
      process.stdout.write(`  measuring drift for ${wallet.slice(0, 10)}…`);
      drift = await measureDrift(simulated.get(500) as Entry[]);
      process.stdout.write(` median ${drift.median.toFixed(2)}¢ (n=${drift.n})\n`);
    }

    console.log(`\n${'═'.repeat(118)}`);
    console.log(`${wallet}${data.truncated ? '   ⚠ history truncated at 10k fills' : ''}`);
    console.log(
      `  ${data.fills.length} fills · ${leagueMix} · sells ≥50% of a position ${pct(exits.soldShare)} of the time` +
        (exits.medHoldHours ? ` (median hold ${exits.medHoldHours.toFixed(1)}h)` : ''),
    );
    if (drift) console.log(`  price 1m after their fill: median ${drift.median >= 0 ? '+' : ''}${drift.median.toFixed(2)}¢ · mean ${drift.mean >= 0 ? '+' : ''}${drift.mean.toFixed(2)}¢ (n=${drift.n})`);
    console.log(`${'─'.repeat(118)}`);
    console.log(
      'min$'.padStart(7) +
        'ent'.padStart(6) +
        '/mo'.padStart(7) +
        'res'.padStart(6) +
        'win%'.padStart(7) +
        'ROI@0¢'.padStart(9) +
        'ROI@1¢'.padStart(9) +
        `ROI@${SLIP_CENTS}¢`.padStart(9) +
        'ROI@3¢'.padStart(9) +
        'ROI@5¢'.padStart(9) +
        'BE¢'.padStart(7) +
        '95% CI'.padStart(17) +
        '$/mo'.padStart(9) +
        'medP'.padStart(7),
    );

    for (const r of rows) {
      const ok = r.perMonth >= MIN_ENTRIES_PER_MONTH && r.resolved >= MIN_RESOLVED;
      const mark = ok && (r.roi[SLIP_CENTS] ?? 0) > 0 ? '✓' : ok ? ' ' : '·';
      console.log(
        `${mark}${String(r.minUsd).padStart(6)}` +
          String(r.entries).padStart(6) +
          r.perMonth.toFixed(0).padStart(7) +
          String(r.resolved).padStart(6) +
          pct(r.winRate).padStart(7) +
          spct(r.roi[0] ?? 0).padStart(9) +
          spct(r.roi[1] ?? 0).padStart(9) +
          spct(r.roi[SLIP_CENTS] ?? 0).padStart(9) +
          spct(r.roi[3] ?? 0).padStart(9) +
          spct(r.roi[5] ?? 0).padStart(9) +
          r.breakeven.toFixed(1).padStart(7) +
          `${spct(r.ci[0], 0)}..${spct(r.ci[1], 0)}`.padStart(17) +
          money(r.monthlyProfit).padStart(9) +
          `${(r.medPrice * 100).toFixed(0)}¢`.padStart(7),
      );
    }

    const base = rows[0] as Row;
    const ds = deferStats.get(0);
    if (ds) {
      console.log(
        `  deferral @0: ${ds.deferred} deferred · ${ds.cancelledExit} cancelled (they exited) · ` +
          `${ds.cancelledSlip} skipped (moved >${MAX_SLIP_CENTS}¢ or above max) · ${ds.noPrice} no price · ` +
          `filled ones moved ${ds.meanMoveCents >= 0 ? '+' : ''}${ds.meanMoveCents.toFixed(2)}¢ vs their price`,
      );
    }
    console.log(
      `  no-filter shape: ${pct(base.highPriceShare)} of entries ≥90¢ · ${pct(base.takerShare)} taker · ` +
        `${pct(base.inPlayShare)} in-play · own-order impact ${(base.meanBurstImpact * 100).toFixed(2)}¢ · ` +
        `worst drawdown $${base.drawdown.toFixed(2)} · ${base.longestLossStreak} straight losses`,
    );

    // The best row that still meets the entry-rate floor, then its price
    // breakdown - a price band is a second filter, and it is free to apply.
    const usable = rows.filter((r) => r.perMonth >= MIN_ENTRIES_PER_MONTH && r.resolved >= MIN_RESOLVED);
    const best = usable.sort((a, b) => b.monthlyProfit - a.monthlyProfit)[0];
    if (best) {
      console.log(
        `  best usable filter MIN_COPY_USD=${best.minUsd} → ${best.perMonth.toFixed(0)}/mo · ` +
          `${spct(best.roi[SLIP_CENTS] ?? 0)} ROI · ${money(best.monthlyProfit)}/mo · ` +
          `first half ${spct(best.firstHalfRoi)} vs second half ${spct(best.secondHalfRoi)} · ` +
          `top trade = ${pct(best.topTradeShare)} of gross profit`,
      );
      console.log(
        `  by price @${best.minUsd}: ` +
          best.byPrice.map((b) => `${b.band} n=${b.n} ${pct(b.win)}w ${spct(b.roi)}`).join(' | '),
      );
    }
    if (copySlip) {
      const cb = copySlip.best as { minUsd: number; row: CapRow } | null;
      console.log(
        `  measured copy slip (${LATENCY_S}s): median ${(copySlip.p50 as number).toFixed(1)}¢ · p75 ${(copySlip.p75 as number).toFixed(1)}¢ · ` +
          `p90 ${(copySlip.p90 as number).toFixed(1)}¢ · measured ${copySlip.measured} (${pct(copySlip.coverage as number)} of immediate entries)` +
          (DROP_STALE_SNIPES ? ` · ${(copySlip.staleDropped as Record<number, number>)[0] ?? 0} unmeasured dropped` : ''),
      );
      if (cb) {
        console.log(
          `  BEST at measured slip: MIN_COPY_USD=${cb.minUsd} · MAX_SLIPPAGE_CENTS=${cb.row.cap} → ${cb.row.perMonth.toFixed(0)}/mo · ` +
            `${spct(cb.row.roi)} ROI (${spct(cb.row.ci[0], 0)}..${spct(cb.row.ci[1], 0)}) · ${money(cb.row.monthlyProfit)}/mo`,
        );
        const sw = (copySlip.sweeps as Record<number, CapRow[]>)[cb.minUsd] ?? [];
        console.log(
          `  cap sweep @${cb.minUsd}: ` + sw.map((r) => `${r.cap}¢ ${r.perMonth.toFixed(0)}/mo ${spct(r.roi)}`).join(' | '),
        );
      } else {
        console.log('  BEST at measured slip: none profitable with enough trades');
      }
      const ex = copySlip.exits as
        | { sells: number; measured: number; p50: number; p90: number; rules: Record<ExitRule, ExitGrade> }
        | undefined;
      if (ex) {
        console.log(
          `  copied exits (${LATENCY_S}s): ${ex.sells} of their sells after our buy · exit slip median ${ex.p50.toFixed(1)}¢ · ` +
            `p90 ${ex.p90.toFixed(1)}¢ (measured ${ex.measured})`,
        );
        const cell = (b: ExitGrade['best']) =>
          b ? `min ${b.minUsd}/${b.row.cap}¢ ${b.row.perMonth.toFixed(0)}/mo ${spct(b.row.roi)} ${money(b.row.monthlyProfit)}/mo` : 'none usable';
        console.log(`    hold     ${cell(cb)}`);
        for (const rule of EXIT_RULES) {
          const g = ex.rules[rule];
          const p = g.paired;
          console.log(
            `    ${rule.padEnd(8)} ${cell(g.best)}` +
              (p ? ` · at hold's cell: ${spct(p.delta)} a copy (${spct(p.ci[0])}..${spct(p.ci[1])}), sold on ${pct(p.soldShare)} of ${p.n}` : ''),
          );
        }
      }
    }

    (report.wallets as Record<string, unknown>)[wallet] = {
      rows,
      exits,
      leagueMix,
      drift,
      copySlip,
      truncated: data.truncated,
      fills: data.fills.length,
      spanDays: data.spanDays,
      // A wallet that has stopped trading still grades well on its old record.
      firstFillAt: data.fills[0]?.at ?? 0,
      lastFillAt: data.fills.at(-1)?.at ?? 0,
      defer: Object.fromEntries(deferStats),
      // --dump-entries: every row's entries one by one, to audit what carries a result.
      entries: DUMP_ENTRIES
        ? Object.fromEntries(MIN_USD_GRID.map((m) => [m, dumpEntries(simulated.get(m) ?? [], markets)]))
        : undefined,
    };
  }

  writeFileSync(OUT, JSON.stringify(report, null, 2));
  reportProgress(wallets.length * 2, wallets.length * 2);
  console.log(`\n${'═'.repeat(118)}`);
  console.log(`full detail → ${OUT}`);
  console.log(
    `\n✓ = clears ${MIN_ENTRIES_PER_MONTH} entries/month with ≥${MIN_RESOLVED} resolved (≥${MIN_MATCHES} matches) AND is profitable at ${SLIP_CENTS}¢ slippage.` +
      `\nBE¢ = cents of slippage the edge survives. $/mo = expected profit at $1 flat, ${SLIP_CENTS}¢ slip.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
