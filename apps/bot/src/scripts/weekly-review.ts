/**
 * The weekly review: discover, grade, compare with paper, PROPOSE.
 *
 * Phase 1 of the automated workflow (docs/ref/Polymarket Esports Copy-Trading
 * Bot.md). It reads public data and the bot's database, and writes a report;
 * it never edits .env, restarts the bot or touches money. Each proposal says
 * why, and a person applies the ones they agree with. The decisions themselves
 * live in src/review.ts, where the selftest pins them.
 *
 *   1. discovery    esports-leaderboard.ts (top --top, 1000, by 30-day P&L),
 *                   every wallet passing R.discoverable (≥30 held to
 *                   resolution, prediction score ≥1 SE above 0, active in the last 7
 *                   days) that has no bot and never had one. All of them are
 *                   graded, every week: a reject is graded again next week
 *                   (its 30-day window has moved), and there is no cap
 *   2. grading      analyze-targets.ts --copy-slip at 3 s and 6 s, each bot at
 *                   its OWN filters (defer, max price, max days to end, scope)
 *   3. comparison   each paper bot's book against the grade at its gates;
 *                   each live target against its paper twin (promotion.ts)
 *   4. report       docs/reviews/<date>.md, plus <date>.json - an append-only
 *                   snapshot of every evaluation (the doc's §12.2)
 *
 *   npx tsx src/scripts/weekly-review.ts
 *   npx tsx src/scripts/weekly-review.ts --skip-discovery     (existing bots only)
 *   npx tsx src/scripts/weekly-review.ts --reuse              (re-read today's grades)
 *   npx tsx src/scripts/weekly-review.ts --telegram           (also post the summary)
 *   npx tsx src/scripts/weekly-review.ts --category=sports    (the sports run; esports by default)
 *
 * One category per run (since 2026-11-04): an esports run grades the esports
 * paper bots, live targets scoped to esports (not sports-only), and the
 * ESPORTS leaderboard's candidates; a sports run the sports paper bots
 * (71-99, S-4000+), live targets scoped to sports only, and the SPORTS
 * leaderboard's, adding its A's as S- bots. A sports report is <name>_sports.
 * The Monday schedule starts the esports run, which then starts the sports
 * one (the sports bots were graded inside the esports run until then; live
 * sports targets moved to the sports run on 2026-11-10).
 *
 * Runs from apps/bot. Safe while the bot runs: it opens no polynode socket.
 */
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  autoBotConfig,
  autoRange,
  botTiming,
  copyCategories,
  type CopyBotConfig,
  gatesFor,
  isLiveSlot,
  livePortfolios,
  loadConfig,
  type MarketCategory,
  type MarketScope,
  slotCategory,
  slotRange,
  SLOT_RANGES,
} from '../config.js';
import { checkLivePromotion, isRuleCohort, paperRecord, PROMOTION_RULE, promotionVerdict, twinCategory, type PaperRecord } from '../copy/promotion.js';
import { reportGradeLookup } from '../grade-pass.js';
import { DORMANCY_RULE, howItWent, isDormant, readWalletFunds, storedDormant } from '../copy/dormancy.js';
import { escapeHtml, walletLabel } from '../format.js';
import { actorName, botRef, categoryName, renderNotice } from '../notice.js';
import { readProgress } from '../progress.js';
import * as R from '../review.js';
import { formatMarketFilter, type MarketFilter } from '../market-filter.js';
import { formatLeagueFilter, type LeagueFilter } from '../league-filter.js';
import type { EntryTiming } from '../entry-timing.js';
import { applyLiveOverlay, clearReviewLock, reviewLock, setReviewLock, setReviewProgress } from '../registry.js';
import { Store } from '../store.js';
import { TelegramNotifier } from '../telegram.js';

const argv = process.argv.slice(2);
const flag = (n: string): string | undefined => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const SKIP_DISCOVERY = argv.includes('--skip-discovery');
/** Also set for the one automatic retry, so it redoes only the steps that did not finish. */
let REUSE = argv.includes('--reuse');
const TELEGRAM = argv.includes('--telegram');
/** For the schedule: pm2 runs a cron app once on start too, and that must not repeat a review. */
const SKIP_IF_DONE = argv.includes('--skip-if-done');
/**
 * Queue the paper actions (new paper bots, retirements, automatic bots'
 * re-gates) for the running bot instead of only reporting them. Live never.
 */
const APPLY = argv.includes('--apply');
/** Who the queued actions are from: the schedule, or a dashboard user's "run now". */
const ACTOR = `review ${new Date().toLocaleDateString('sv-SE')}${flag('actor') ? ` (${flag('actor')})` : ''}`;
const TOP = Number(flag('top') ?? 1000);
/** No cap by default: every wallet that passes is graded (~30 s each at both latencies). */
const MAX_CANDIDATES = Number(flag('candidates') ?? Infinity);
/** Train + holdout: last REVIEW_RULE.holdoutDays are held out (default 97 = 90+7, since 2026-11-19; 37 before). */
const DAYS = Number(flag('days') ?? R.REVIEW_RULE.gradeDays + R.REVIEW_RULE.holdoutDays);
const LATENCIES = [3, 6] as const;
const DAY_MS = 86_400_000;

const ROOT = process.cwd();
const REPO = join(ROOT, '..', '..');
/** Host-local date (the pm2 cron's clock, US Eastern on this host), so a run is filed under the day it started. */
const DATE = new Date().toLocaleDateString('sv-SE');
const STARTED = new Date();
/**
 * Which run this is. The schedule is the run started with --skip-if-done
 * (pm2's cron); anything else - "Run review now" on the dashboard, a hand run -
 * is manual. A scheduled report keeps the plain date name; a manual one adds
 * its start time, so no run overwrites another (a Monday-afternoon "run now"
 * used to replace that morning's scheduled report).
 */
const RUN_KIND: 'scheduled' | 'manual' = SKIP_IF_DONE ? 'scheduled' : 'manual';
const CATEGORY_ARG = flag('category') ?? 'esports';
if (CATEGORY_ARG !== 'esports' && CATEGORY_ARG !== 'sports') {
  console.error(`--category must be esports or sports, got "${CATEGORY_ARG}"`);
  process.exit(1);
}
/** What this run grades - one category per run. */
const CATEGORY: R.ReviewCategory = CATEGORY_ARG;
/** Esports keeps the names reports had before sports runs existed. */
const SUFFIX = CATEGORY === 'sports' ? '_sports' : '';
const RUN_ID = `${RUN_KIND === 'scheduled' ? DATE : `${DATE}_${STARTED.toTimeString().slice(0, 5).replace(':', '')}`}${SUFFIX}`;
const RUN_ACTOR = flag('actor') ?? (RUN_KIND === 'scheduled' ? 'schedule' : 'console');
/** "Scheduled weekly review" / "Manual review": only the schedule is weekly. */
const RUN_TITLE = R.reviewTitle(RUN_KIND);
const REPORTS = join(REPO, 'docs', 'reviews');
/** Per category: a same-day sports run (or its retry, --reuse) must never read the esports run's grades. */
const RAW = join(ROOT, '.analyze-cache', 'reviews', `${DATE}${SUFFIX}`);
const TSX = join(REPO, 'node_modules', 'tsx', 'dist', 'cli.mjs');
/** How often a running step's progress is read and put on the lock (the bot pushes it every minute or two). */
const PROGRESS_EVERY_MS = 5_000;

// ── progress, for the dashboard's bar ─────────────────────────────────────

/** The run's steps as far as they are known; the candidates' count is estimated until discovery. */
let plan: R.ReviewStep[] = [];
let planIndex = 0;
let lockStore: Store | null = null;

function showProgress(done: number, total: number): void {
  if (!lockStore) return;
  try {
    setReviewProgress(lockStore, R.reviewProgress(plan, planIndex, done, total, Date.now() - STARTED.getTime(), Date.now()));
  } catch (err) {
    console.error('could not record the progress', err);
  }
}

/**
 * Run one of the existing scripts under tsx, its output to a log next to the
 * raw results. Asynchronous so the step's own progress (REVIEW_PROGRESS_FILE,
 * src/progress.ts) can be read while it works.
 */
async function run(script: string, args: string[], name: string): Promise<void> {
  const log = join(RAW, `${name}.log`);
  const progressFile = join(RAW, `${name}.progress.json`);
  rmSync(progressFile, { force: true });
  const fd = openSync(log, 'a');
  const started = Date.now();
  process.stdout.write(`  ${name}…`);
  showProgress(0, 1);
  const child = spawn(process.execPath, [TSX, join('src', 'scripts', script), ...args], {
    cwd: ROOT,
    stdio: ['ignore', fd, fd],
    env: { ...process.env, REVIEW_PROGRESS_FILE: progressFile },
  });
  const timer = setInterval(() => {
    const p = readProgress(progressFile);
    if (p) showProgress(p.done, p.total);
  }, PROGRESS_EVERY_MS);
  const exit = await new Promise<number | string>((resolve) => {
    child.on('error', (err) => resolve(err.message));
    child.on('exit', (code, signal) => resolve(code ?? signal ?? 'unknown'));
  }).finally(() => {
    clearInterval(timer);
    closeSync(fd);
  });
  process.stdout.write(` ${Math.round((Date.now() - started) / 1000)}s\n`);
  if (exit !== 0) throw new Error(`${script} exited ${exit} - see ${log}`);
  showProgress(1, 1);
}

/** How many candidates the last run of this category graded - the estimate until discovery says. */
function lastCandidateCount(): number {
  try {
    const last = readdirSync(REPORTS)
      .filter((f) => f.endsWith('.json') && f.endsWith(`${SUFFIX}.json`) && (SUFFIX || !f.includes('_sports')))
      .sort()
      .at(-1);
    if (!last) return 200;
    const snap = JSON.parse(readFileSync(join(REPORTS, last), 'utf8')) as { subjects?: { kind: string }[] };
    return (snap.subjects ?? []).filter((s) => s.kind === 'candidate').length || 200;
  } catch {
    return 200;
  }
}

// ── grading profiles ───────────────────────────────────────────────────────

/** The analyzer flags that mirror one bot's filters, so the grade is of what it runs. */
function profile(
  scope: Scope,
  deferMs: number,
  maxPrice: number,
  maxDaysToEnd: number,
  markets?: MarketFilter,
  timing: EntryTiming = 'any',
  leagues?: LeagueFilter,
): string[] {
  return [
    '--copy-slip', '--max-slip=99', `--days=${DAYS}`, `--defer=${deferMs}`, `--max-price=${maxPrice}`,
    ...(maxDaysToEnd > 0 ? [`--max-days-to-end=${maxDaysToEnd}`] : []),
    `--scope=${scope.join('+')}`,
    // A market filter (markets:, market-filter.ts) is graded on the buys it lets
    // through: luckycat8888's spreads + Unders, not its Overs and moneylines.
    ...(markets?.length ? [`--markets=${formatMarketFilter(markets)}`] : []),
    // ...and a league filter (leagues:, league-filter.ts) likewise: eFMBS on its ITF buys.
    ...(leagues?.length ? [`--leagues=${formatLeagueFilter(leagues)}`] : []),
    // ...and its entry timing (timing:, entry-timing.ts): an in-play-only NBA
    // portfolio is graded on its in-play buys, not the pre-tip-off ones it skips.
    ...(timing === 'pregame' ? ['--pregame'] : timing === 'inplay' ? ['--inplay'] : []),
    // No credit for an in-play entry no one traded after, at any price, in any
    // category (since 2026-11-18; sports only before); sports also pays each
    // market's own fee (R.gradeFlags, src/stale-snipe.ts).
    ...R.gradeFlags(scope),
  ];
}
/**
 * The categories a grade counts - always named ones. Until 2026-11-04 a bot or
 * target scoped wider than one category (slot 100's MARKET_SCOPE=both, every
 * unscoped live target) was graded on every trade, politics and crypto included.
 */
type Scope = MarketCategory[];
/**
 * The markets a bot copies, so its grade counts only those. An automatic E-bot
 * copies esports only; graded on every trade, a wallet with a profitable
 * politics book would have passed for an esports edge it may not have.
 */
const scopeOf = (b: CopyBotConfig, market: MarketScope): Scope =>
  slotRange(b.id).category === 'sports' ? ['sports'] : copyCategories(b, market);
/** A target's own scope inside its bot's; the bot's when it has none. */
const targetScope = (own: readonly MarketCategory[] | undefined, bot: Scope): Scope => {
  const inside = (own ?? bot).filter((c) => bot.includes(c));
  return inside.length ? inside : bot;
};
/** Which run grades a paper bot: the sports one for the sports blocks or a sports-only scope, else the esports one. */
const runOf = (b: CopyBotConfig, market: MarketScope): R.ReviewCategory =>
  R.reviewCategoryOfScope(scopeOf(b, market));

interface Subject {
  kind: 'paper' | 'live' | 'candidate';
  wallet: string;
  /** A live portfolio's key and category (one wallet can be an esports and a sports portfolio). */
  key?: string;
  category?: MarketCategory;
  bot?: CopyBotConfig;
  gates: R.Gates;
  args: string[];
  name?: string;
}

const profiles = new Map<string, { args: string[]; wallets: Set<string> }>();
const grades = new Map<string, Map<number, R.WalletGrade>>(); // `${profileKey}|${wallet}` → latency → grade
const keyOf = (args: string[]): string => args.join(' ');
function want(s: Subject): void {
  const k = keyOf(s.args);
  const p = profiles.get(k) ?? { args: s.args, wallets: new Set<string>() };
  p.wallets.add(s.wallet);
  profiles.set(k, p);
}
function gradeOf(s: Subject, latency: number): R.WalletGrade | undefined {
  return grades.get(`${keyOf(s.args)}|${s.wallet}`)?.get(latency);
}

function readGrades(file: string, k: string, latency: number): void {
  const report = JSON.parse(readFileSync(file, 'utf8')) as { wallets: Record<string, Record<string, unknown>> };
  for (const [wallet, w] of Object.entries(report.wallets)) {
    const copySlip = w.copySlip as {
      sweeps?: Record<string, R.CapRow[]>;
      holdoutSweeps?: Record<string, R.CapRow[]>;
      holdoutEntries?: Record<string, R.HoldoutEntry[]>;
    } | null;
    const last = w.lastFillAt as number | string;
    const g: R.WalletGrade = {
      sweeps: copySlip?.sweeps ?? {},
      holdoutSweeps: copySlip?.holdoutSweeps,
      holdoutEntries: copySlip?.holdoutEntries,
      rows: (w.rows as R.WalletGrade['rows']) ?? [],
      leagueMix: String(w.leagueMix ?? ''),
      lastFillAt: typeof last === 'number' ? last : Date.parse(last),
      spanDays: typeof w.spanDays === 'number' ? w.spanDays : undefined,
    };
    const id = `${k}|${wallet.toLowerCase()}`;
    const m = grades.get(id) ?? new Map<number, R.WalletGrade>();
    m.set(latency, g);
    grades.set(id, m);
  }
}

// ── discovery ──────────────────────────────────────────────────────────────

/** Every address named in a file, in the category its slot says: retired and parked wallets are not re-discovered there. */
function historyWallets(file: string): R.KnownWallet[] {
  if (!existsSync(file)) return [];
  return R.historyWallets(readFileSync(file, 'utf8'), slotCategory);
}

/** Where this run's leaderboard went (the report's summary); null with --skip-discovery. */
let funnel: R.DiscoveryFunnel | null = null;

/**
 * The leaderboard discovery read: a past run's snapshot (R.pickDiscoverySnapshot),
 * or today's when none fits - then `leak` is set and its candidates get no
 * grade pass (the held-out week helped pick them).
 */
let discoverySource: { file: string; at: number; leak: boolean } | null = null;

/** Leaderboards earlier runs of this category saved (.analyze-cache/reviews/<date>[_sports]/leaderboard.csv). */
function leaderboardSnapshots(): R.LeaderboardSnapshot[] {
  const dir = join(ROOT, '.analyze-cache', 'reviews');
  if (!existsSync(dir)) return [];
  const re = CATEGORY === 'sports' ? /^\d{4}-\d{2}-\d{2}_sports$/ : /^\d{4}-\d{2}-\d{2}$/;
  const out: R.LeaderboardSnapshot[] = [];
  for (const d of readdirSync(dir)) {
    const file = join(dir, d, 'leaderboard.csv');
    if (!re.test(d) || file === join(RAW, 'leaderboard.csv') || !existsSync(file)) continue;
    // Written when its leaderboard read finished: the end of the 30 days it ranks.
    out.push({ file, at: statSync(file).mtimeMs });
  }
  return out;
}

async function discover(known: Set<string>): Promise<{ wallet: string; name: string; predScore: number }[]> {
  const csv = join(RAW, 'leaderboard.csv');
  // Today's leaderboard is still read: it is next week's snapshot.
  if (!(REUSE && existsSync(csv))) {
    await run('esports-leaderboard.ts', [`--category=${CATEGORY.toUpperCase()}`, `--top=${TOP}`, `--out=${csv}`], 'leaderboard');
  }
  const snap = R.pickDiscoverySnapshot(leaderboardSnapshots(), Date.now());
  discoverySource = snap ? { ...snap, leak: false } : { file: csv, at: Date.now(), leak: true };
  console.log(
    snap
      ? `  discovery on the leaderboard read ${new Date(snap.at).toISOString().slice(0, 16)} (${((Date.now() - snap.at) / DAY_MS).toFixed(1)} d ago): its P&L ends before the held-out week`
      : `  no leaderboard snapshot ${R.REVIEW_RULE.holdoutDays}-${R.REVIEW_RULE.holdoutDays + R.REVIEW_RULE.snapshotMaxExtraDays} days old: discovery uses today's, which includes the held-out week - candidates get no grade pass`,
  );
  // Idle is judged as of the snapshot: its last_active is that day's.
  const found = R.discoveryFunnel(R.parseCsv(readFileSync(discoverySource.file, 'utf8')), discoverySource.at, known, MAX_CANDIDATES);
  funnel = found.funnel;
  return found.picked.map((r) => ({ wallet: r.address!.toLowerCase(), name: r.name ?? '', predScore: Number(r.prediction_score) }));
}

/** "1000 discovered · 870 filtered (600 < 30 held, 200 score < 1 SE, 70 idle > 7 d) · 40 already covered · 90 graded". */
function funnelLine(f: R.DiscoveryFunnel): string {
  const nFiltered = f.filtered.fewHeld + f.filtered.lowScore + f.filtered.idle;
  return (
    `${f.leaderboard} discovered · ${nFiltered} filtered (${f.filtered.fewHeld} < ${f.rule.minHeld} held, ` +
    `${f.filtered.lowScore} score < ${f.rule.minPredictionSe} SE, ${f.filtered.idle} idle > ${f.rule.activeWithinDays} d) · ` +
    `${f.known} already covered${f.capped ? ` · ${f.capped} over --candidates` : ''} · ${f.candidates} graded`
  );
}

// ── report helpers ─────────────────────────────────────────────────────────

const pct = (x: number | undefined): string => (x === undefined || !Number.isFinite(x) ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`);
const cell = (r: R.CapRow | undefined): string =>
  r ? `${pct(r.roi)} (${pct(r.ci[0])}…${pct(r.ci[1])}) ${Math.round(r.perMonth)}/mo` : '—';
const gatesStr = (g: R.Gates | undefined): string => (g ? `min ${g.minUsd} / ${g.cap}¢` : '—');
const toPaper = (rec: PaperRecord | undefined): R.Paper | undefined =>
  rec && {
    closed: rec.closed,
    staked: rec.staked,
    pnl: rec.pnl,
    recentClosed: rec.recentClosed,
    recentPnl: rec.recentPnl,
    days: rec.startedAt === undefined ? 0 : (Date.now() - rec.startedAt) / DAY_MS,
  };
const paperStr = (p: R.Paper | undefined): string =>
  !p || p.closed === 0
    ? '—'
    : `${p.days.toFixed(0)}d · ${p.closed} closed · ${pct(p.pnl / p.staked)} ($${p.pnl.toFixed(2)}) · 7d $${p.recentPnl.toFixed(2)}`;

interface Evaluated {
  subject: Subject;
  slot?: number;
  label: string;
  r3: R.CapRow | undefined;
  r6: R.CapRow | undefined;
  letter: R.Letter;
  suggested: (R.Gates & { row: R.CapRow }) | null;
  suggestedLetter: R.Letter | null;
  paper?: R.Paper;
  gaps: string[];
  daysSinceFill: number;
  proposal: R.Proposal;
  leagueMix: string;
  /** For an ADD: the slot and label it would take. */
  newSlot?: number;
  newLabel?: string;
  /** With --apply: the control_queue id this proposal was queued as. */
  queued?: number;
  /**
   * This run's verdict on whether the grade can stand in for the paper wait on
   * the live bar (R.GradePass; read back by src/grade-pass.ts). null = none
   * this run: a live target, or a paper bot younger than the holdout.
   */
  gradePass: R.GradePass | null;
  /** Set when a grade pass, not the paper record, clears the bar. */
  clearedBy?: string;
  /** The held-out week replayed at the bot's gates (an ADD's suggested ones), for the dashboard's simulated trades. */
  holdout?: R.HoldoutSim;
}

/** The held-out week at `gates`, from the 3 s grade (the bot's measured copy speed). */
function holdoutSim(s: Subject, gates: R.Gates | null | undefined): R.HoldoutSim | undefined {
  if (!gates) return undefined;
  const entries = R.holdoutEntriesAt(gradeOf(s, 3), gates);
  if (!entries) return undefined;
  const to = STARTED.getTime();
  return { from: to - R.REVIEW_RULE.holdoutDays * DAY_MS, to, gates: { minUsd: gates.minUsd, cap: gates.cap }, trades: R.simulateHoldout(entries, gates) };
}

function evaluate(s: Subject): Omit<Evaluated, 'slot' | 'label' | 'paper' | 'gaps' | 'proposal' | 'gradePass'> {
  const g3 = gradeOf(s, 3);
  const g6 = gradeOf(s, 6);
  const r3 = R.rowAt(g3, s.gates);
  const r6 = R.rowAt(g6, s.gates);
  const suggested = R.pickGates(g3);
  const suggestedLetter = suggested
    ? R.gradeLetter(suggested.row, R.rowAt(g6, suggested), R.halvesAt(g3, suggested.minUsd))
    : g3
      ? 'REJECT'
      : null;
  return {
    subject: s,
    r3,
    r6,
    letter: R.gradeLetter(r3, r6, R.halvesAt(g3, s.gates.minUsd)),
    suggested,
    suggestedLetter,
    daysSinceFill: g3 ? (Date.now() - g3.lastFillAt) / DAY_MS : 999,
    leagueMix: g3?.leagueMix ?? '',
  };
}

// ── main ───────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (SKIP_IF_DONE && existsSync(join(REPORTS, `${RUN_ID}.json`))) {
    console.log(`${CATEGORY} review for ${DATE} already exists - skipping`);
    return;
  }
  mkdirSync(RAW, { recursive: true });
  mkdirSync(REPORTS, { recursive: true });
  const cfg = loadConfig();
  const store = new Store(cfg.dbPath);
  // One review at a time - the Monday schedule and a dashboard "run now" can meet.
  const running = reviewLock(store);
  if (running) {
    console.log(`a review is already running (pid ${running.pid}, started by ${running.actor}) - not starting another`);
    store.close();
    return;
  }
  setReviewLock(store, ACTOR, process.pid, Date.now(), CATEGORY);
  lockStore = store;
  // Live targets approved on the dashboard are in the registry, not .env: the
  // 2026-11-03 run graded 3 of slot 100's 4 targets and missed 8c0b (approved
  // 10-31). Paused targets are graded too - they may be resumed.
  for (const line of applyLiveOverlay(cfg, store.listLiveTargets())) console.log(`live (approved): ${line}`);
  const alias = (w: string): string => walletLabel(w, cfg);
  console.log(`\nweekly review ${DATE} · ${CATEGORY} · raw output → ${RAW}\n`);

  // Subjects: every enabled single-wallet paper mirror bot of this run's
  // category, live targets scoped to this category, then the discovered
  // candidates.
  const subjects: Subject[] = [];
  const skipped: string[] = [];
  /** Paper bots / live targets the other category's run grades - counted, not listed one by one. */
  let otherRun = 0;
  let otherLive = 0;
  // Enabled live slots only (R.reviewedLiveBots): a switched-off slot copies nothing.
  const liveBots = R.reviewedLiveBots(cfg.copyBots);
  for (const b of cfg.copyBots.filter((b) => !b.paper && !b.enabled)) skipped.push(`${b.id} ${b.label}: live slot disabled`);
  for (const b of cfg.copyBots.filter((b) => b.paper && !isLiveSlot(b.id))) {
    const cat = slotRange(b.id).category;
    if (cat === 'weather') skipped.push(`${b.id} ${b.label}: weather is graded by its own model, not this review`);
    else if (isRuleCohort(b.label)) skipped.push(`${b.id} ${b.label}: rule-test cohort - fixed gates, not graded by the review`);
    else if (runOf(b, cfg.marketScope) !== CATEGORY) otherRun++;
    else if (!b.enabled) skipped.push(`${b.id} ${b.label}: disabled`);
    else if (b.mode !== 'mirror' || b.wallets.length !== 1) skipped.push(`${b.id} ${b.label}: not a single-wallet mirror`);
    else {
      subjects.push({
        kind: 'paper',
        wallet: b.wallets[0]!,
        bot: b,
        gates: { minUsd: b.minCopyUsd, cap: b.maxSlippageCents },
        args: profile(scopeOf(b, cfg.marketScope), b.deferUntilStartMs, b.maxBuyPrice, b.maxDaysToEnd, b.markets, botTiming(b), b.leagues),
      });
    }
  }
  // The registry's automatic paper bots: active ones are reviewed like any
  // other; paused and retired ones are left alone.
  for (const row of store.listAutoBots()) {
    if (row.status !== 'active') continue;
    let b: CopyBotConfig;
    try {
      b = autoBotConfig(row);
    } catch (err) {
      skipped.push(`${row.id} ${row.label}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (slotRange(b.id).category === 'weather' || b.scope?.includes('weather')) {
      skipped.push(`${b.id} ${b.label}: weather is graded by its own model, not this review`);
      continue;
    }
    // In the config either way: promotion and live-target checks look up twins there.
    cfg.copyBots.push(b);
    if (isRuleCohort(b.label)) {
      skipped.push(`${b.id} ${b.label}: rule-test cohort - fixed gates, not graded by the review`);
      continue;
    }
    if (runOf(b, cfg.marketScope) !== CATEGORY) {
      otherRun++;
      continue;
    }
    subjects.push({
      kind: 'paper',
      wallet: b.wallets[0]!,
      bot: b,
      gates: { minUsd: b.minCopyUsd, cap: b.maxSlippageCents },
      args: profile(scopeOf(b, cfg.marketScope), b.deferUntilStartMs, b.maxBuyPrice, b.maxDaysToEnd, b.markets, botTiming(b), b.leagues),
    });
  }
  if (otherRun) skipped.push(`${otherRun} paper bot(s) of the ${CATEGORY === 'esports' ? 'sports' : 'esports'} blocks: graded by the ${CATEGORY === 'esports' ? 'sports' : 'esports'} run`);
  // Live targets follow their own scope: sports-only on the sports run, everything
  // else on the esports run (same split as paper). Until 2026-11-10 every live
  // target was graded only in the esports run, so sports portfolios missed the
  // sports report.
  // Per PORTFOLIO (config.ts targetKey): a wallet live in esports and sports
  // is graded in each run on that category's trades, at that portfolio's gates.
  for (const live of liveBots) {
    for (const p of livePortfolios(live, cfg.marketScope)) {
      const g = gatesFor(live, p.key);
      const scope = targetScope(p.scope, scopeOf(live, cfg.marketScope));
      if (R.reviewCategoryOfScope(scope) !== CATEGORY) {
        otherLive++;
        continue;
      }
      subjects.push({
        kind: 'live',
        wallet: p.wallet,
        key: p.key,
        category: p.category ?? undefined,
        bot: live,
        gates: { minUsd: g.minCopyUsd, cap: g.maxSlippageCents },
        // A target's own scope: gate narrows what it is graded on, as it narrows what is copied.
        args: profile(scope, live.deferUntilStartMs, g.maxBuyPrice, live.maxDaysToEnd, g.markets, g.timing, g.leagues),
      });
    }
  }
  if (otherLive) {
    skipped.push(
      `${otherLive} live target(s) scoped to ${CATEGORY === 'esports' ? 'sports' : 'esports'}: graded by the ${CATEGORY === 'esports' ? 'sports' : 'esports'} run`,
    );
  }

  // The plan for the bar. Until discovery has run, the candidates' grading is
  // estimated at the last run's count.
  const grading = (cands: number): R.ReviewStep[] => {
    const steps: R.ReviewStep[] = [];
    const byKey = new Map<string, { wallets: Set<string>; candidates: number }>();
    for (const s of subjects) {
      const k = keyOf(s.args);
      const e = byKey.get(k) ?? { wallets: new Set<string>(), candidates: 0 };
      if (!e.wallets.has(s.wallet)) {
        e.wallets.add(s.wallet);
        if (s.kind === 'candidate') e.candidates++;
      }
      byKey.set(k, e);
    }
    const groups = [...byKey.values()].map((e) => ({ bots: e.wallets.size - e.candidates, candidates: e.candidates }));
    if (cands > 0) groups.push({ bots: 0, candidates: cands });
    for (const [i, g] of groups.entries()) {
      for (const latency of LATENCIES) {
        steps.push({
          label: `grading ${g.candidates ? `${g.candidates + g.bots} candidate(s)` : `${g.bots} bot(s)`} at ${latency} s (${i + 1}/${groups.length})`,
          units: g.bots + g.candidates,
          secPerUnit: (g.bots * R.STEP_SECONDS.bot + g.candidates * R.STEP_SECONDS.candidate) / Math.max(1, g.bots + g.candidates),
        });
      }
    }
    return steps;
  };
  const discoveryStep: R.ReviewStep[] = SKIP_DISCOVERY ? [] : [{ label: `${CATEGORY} leaderboard, top ${TOP}`, units: TOP, secPerUnit: R.STEP_SECONDS.leaderboard }];
  plan = [...discoveryStep, ...grading(SKIP_DISCOVERY ? 0 : lastCandidateCount())];
  planIndex = 0;

  let candidates: { wallet: string; name: string; predScore: number }[] = [];
  if (!SKIP_DISCOVERY) {
    console.log('discovery');
    // Only wallets already covered in THIS category are left out (R.knownIn):
    // a wallet with an E- bot is still graded here on its sports trades, and
    // the reverse, so one strong at both is not missed.
    const covered: R.KnownWallet[] = [
      // Every automatic bot, retired ones too: one bot per wallet and category,
      // and a retired wallet is not re-added in its category by the next grade.
      ...store.listAutoBots().map((b) => ({ wallet: b.wallet, category: b.category })),
      // .env paper bots by the run that grades them; live portfolios by theirs.
      ...cfg.copyBots
        .filter((b) => b.paper && !isLiveSlot(b.id))
        .flatMap((b) => b.wallets.map((wallet) => ({ wallet, category: slotCategory(b.id) === 'weather' ? 'weather' : runOf(b, cfg.marketScope) }))),
      // A live portfolio of no category covers every category its bot copies.
      ...liveBots.flatMap((b) => livePortfolios(b, cfg.marketScope).flatMap((p) => (p.category ? [p.category] : p.scope).map((category) => ({ wallet: p.wallet, category })))),
      ...historyWallets(join(REPO, 'docs', 'SLOT-HISTORY.md')),
      ...historyWallets(join(ROOT, 'saved-bots.md')),
    ];
    const withBot = new Set(covered.map((k) => k.wallet.toLowerCase()));
    // A watched wallet with no bot at all (parked, or alerts only) stays out of both, as before.
    for (const w of cfg.targetWallets) if (!withBot.has(w.toLowerCase())) covered.push({ wallet: w, category: 'any' });
    candidates = await discover(R.knownIn(CATEGORY, covered));
    planIndex++;
    console.log(`  ${funnel ? funnelLine(funnel) : `${candidates.length} new candidate(s) pass the filters`}\n`);
    // Graded as the live bots run: that is where an A would eventually go.
    // A sports candidate is graded on its sports trades only, with each
    // market's fee, as its S- bot (scope sports) would copy it.
    const live = liveBots[0];
    for (const c of candidates) {
      subjects.push({
        kind: 'candidate',
        wallet: c.wallet,
        name: c.name,
        gates: { minUsd: 0, cap: 99 },
        args: profile([CATEGORY], live?.deferUntilStartMs ?? 900_000, live?.maxBuyPrice ?? 0.9, 3),
      });
    }
  }

  console.log('grading');
  for (const s of subjects) want(s);
  // The real plan now that the candidates are known.
  plan = [...discoveryStep, ...grading(0)];
  let i = 0;
  for (const [k, p] of profiles) {
    i++;
    for (const latency of LATENCIES) {
      const out = join(RAW, `grade-${i}-L${latency}.json`);
      if (!(REUSE && existsSync(out))) {
        await run('analyze-targets.ts', [[...p.wallets].join(','), ...p.args, `--latency=${latency}`, `--out=${out}`], `grade-${i}-L${latency}`);
      }
      readGrades(out, k, latency);
      planIndex++;
    }
  }

  // Comparison.
  // Wallets the running bot has marked dormant (its daily check, copy/dormancy.ts).
  const dormantStore = storedDormant(store);
  const promo = checkLivePromotion(cfg, store);
  const evaluated: Evaluated[] = [];
  for (const s of subjects) {
    const e = evaluate(s);
    if (s.kind === 'paper') {
      const rec = paperRecord(store, s.bot!);
      const paper = toPaper(rec);
      // This run's verdict on the bot (A at its gates, holdout not against it),
      // else - for a bot younger than the holdout - the newest earlier one, its ADD's.
      const gradePass = R.paperGradePass(e.letter, e.r3, R.rowAt(gradeOf(s, 3), s.gates, 'holdout'), paper?.days);
      const twinCat = slotCategory(s.bot!.id);
      const prior = reportGradeLookup(s.wallet, twinCategory(s.bot!));
      const grade = gradePass ? { ...gradePass, runId: RUN_ID, at: STARTED.getTime() } : prior;
      const { gaps, clearedBy } = promotionVerdict(rec, Date.now(), PROMOTION_RULE, grade);
      // A twin of a live portfolio in ITS category: a wallet live in esports
      // only does not make its S- bot a live target's twin.
      const isLiveTarget = liveBots.some(
        (b) => livePortfolios(b, cfg.marketScope).some((p) => p.wallet === s.wallet && p.scope.includes(twinCat as MarketCategory)),
      );
      const proposal = R.proposePaper({ ...e, gates: s.gates, paper, gaps, clearedBy, isLiveTarget });
      // The analyzer grades hold-to-resolution; a flip bot sells on a target's flip.
      if (s.bot!.exitMode === 'flip') proposal.reasons.push('graded as hold-to-resolution - its EXIT_MODE=flip is not modelled');
      const dz = dormantStore[s.wallet.toLowerCase()];
      if (dz) proposal.reasons.push(`wallet dormant since ${new Date(dz.since).toISOString().slice(0, 10)} ($${dz.funds.toFixed(2)} left)`);
      evaluated.push({ ...e, slot: s.bot!.id, label: s.bot!.label, paper, gaps, clearedBy, proposal, gradePass, holdout: holdoutSim(s, s.gates) });
    } else if (s.kind === 'live') {
      const c = promo.find((c) => c.liveBot.id === s.bot!.id && c.key === s.key);
      const paper = toPaper(c?.twin);
      const gaps = c?.gaps ?? [];
      const proposal = R.proposeLive({ ...e, gates: s.gates, paper, gaps, hasTwin: !!c?.twin });
      const dz = dormantStore[s.wallet.toLowerCase()];
      if (dz) proposal.reasons.push(`wallet dormant since ${new Date(dz.since).toISOString().slice(0, 10)} ($${dz.funds.toFixed(2)} left) - the bot pauses a dormant wallet's live portfolios`);
      const label = `${s.bot!.label} · ${alias(s.wallet)}${s.category ? ` (${s.category})` : ''}`;
      evaluated.push({ ...e, slot: s.bot!.id, label, paper, gaps, clearedBy: c?.clearedBy, proposal, gradePass: null });
    } else {
      const g3 = gradeOf(s, 3);
      const holdout = e.suggested ? R.rowAt(g3, e.suggested, 'holdout') : undefined;
      let proposal = R.proposeCandidate(e.suggestedLetter ?? 'WATCH', e.suggested, g3?.spanDays, R.REVIEW_RULE, holdout);
      // A wallet with no money left is not added (copy/dormancy.ts). Read only
      // for an ADD: a read per graded candidate is ~200 calls for nothing.
      if (proposal.action === 'ADD') {
        const funds = dormantStore[s.wallet.toLowerCase()] ? null : await readWalletFunds(cfg.polygonRpcUrl, s.wallet);
        const known = dormantStore[s.wallet.toLowerCase()];
        if (known || (funds && isDormant(funds, Date.now()))) {
          const left = known ? known.funds : funds!.cash + funds!.positions;
          proposal = {
            action: 'WATCH',
            reasons: [
              `grade A, but the wallet is dormant: $${left.toFixed(2)} left (< $${DORMANCY_RULE.maxFundsUsd}), ` +
                `no trade for ${DORMANCY_RULE.idleDays}+ days${funds ? ` - ${howItWent(funds.weekPnl)}` : ''}`,
            ],
          };
        }
      }
      const gradePass = R.candidateGradePass(proposal, discoverySource?.leak ?? true);
      // An ADD's week at the gates its new bot will run.
      const sim = proposal.action === 'ADD' ? holdoutSim(s, proposal.gates) : undefined;
      evaluated.push({ ...e, label: s.name || s.wallet.slice(0, 10), gaps: [], proposal, gradePass, holdout: sim });
    }
  }

  // Among ADD candidates, prefer long measured edges and pre-match takers
  // (PROJECT-REVIEW §5 item 12). Slot assignment follows this order.
  const adds = evaluated
    .filter((e) => e.proposal.action === 'ADD')
    .sort((a, b) => {
      const ga = gradeOf(a.subject, 3);
      const gb = gradeOf(b.subject, 3);
      return (
        R.candidateRank(R.styleAt(gb, b.suggested?.minUsd), b.suggested?.row) -
        R.candidateRank(R.styleAt(ga, a.suggested?.minUsd), a.suggested?.row)
      );
    });
  if (adds.length) {
    const block = SLOT_RANGES.find((r) => r.category === CATEGORY)!;
    const taken = new Set(cfg.copyBots.map((b) => b.id));
    for (let id = block.first; id <= block.last; id++) {
      const st = store.copyStats(id);
      if (st.filled + st.skipped + st.failed + st.unconfirmed > 0) taken.add(id);
    }
    const free = R.lowestFreeSlots(block.first, block.last, taken, adds.length);
    // m01, m02 for runs started by hand; a01, a02 for the scheduled Monday run.
    // One count for both categories: the S-/E- code already says which.
    const prefix = R.runPrefix(RUN_KIND, store.listAutoBots().map((b) => b.label));
    adds.forEach((e, j) => {
      // With --apply the registry numbers it (AUTO_RANGES); without, an .env slot is suggested.
      if (!APPLY) e.newSlot = free[j];
      e.newLabel = R.labelFor(prefix, e.leagueMix, e.subject.name ?? '', e.subject.wallet, CATEGORY);
    });
  }

  // --apply: queue the paper actions for the running bot, which validates and
  // applies them within a minute (src/registry.ts). Live stays a proposal - real
  // money needs the user's approval. Nothing is queued on a wallet the grade
  // could not read: missing data is never a reason to act.
  if (APPLY) {
    const actor = ACTOR;
    for (const e of evaluated) {
      const why = e.proposal.reasons.join('; ');
      if (!gradeOf(e.subject, 3)) continue;
      if (e.subject.kind === 'candidate' && e.proposal.action === 'ADD' && e.newLabel) {
        e.queued = store.enqueueControl(actor, 'add_paper', {
          category: CATEGORY, wallet: e.subject.wallet, label: e.newLabel,
          minCopyUsd: e.proposal.gates!.minUsd, maxSlippageCents: e.proposal.gates!.cap, reason: why,
        });
      } else if (e.subject.kind === 'paper' && e.proposal.action === 'RETIRE') {
        e.queued = store.enqueueControl(actor, 'set_status', { bot: e.slot, status: 'retired', reason: why });
      } else if (e.subject.kind === 'paper' && e.proposal.action === 'REGATE' && autoRange(e.slot ?? 0)) {
        e.queued = store.enqueueControl(actor, 'regate', {
          bot: e.slot, minCopyUsd: e.proposal.gates!.minUsd, maxSlippageCents: e.proposal.gates!.cap, reason: why,
        });
      }
    }
    const n = evaluated.filter((e) => e.queued !== undefined).length;
    console.log(`queued ${n} paper action(s) for the running bot`);
  }
  // Forecast scorecard: each past ADD's predicted ROI vs what that paper bot
  // then did (PROJECT-REVIEW §5 item 7). Built before the store closes.
  const scorecard = R.forecastScorecard(loadScorecardBots(store, CATEGORY));
  for (const line of scorecard.lines) console.log(line);

  lockStore = null;
  clearReviewLock(store);
  store.close();

  // ── report ──
  const md = renderMarkdown(evaluated, skipped, candidates.length, scorecard);
  writeFileSync(join(REPORTS, `${RUN_ID}.md`), md);
  writeFileSync(
    join(REPORTS, `${RUN_ID}.json`),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        run: { id: RUN_ID, kind: RUN_KIND, actor: RUN_ACTOR, startedAt: STARTED.toISOString(), category: CATEGORY },
        rule: R.REVIEW_RULE,
        promotionRule: PROMOTION_RULE,
        days: DAYS,
        holdoutDays: R.REVIEW_RULE.holdoutDays,
        latencies: LATENCIES,
        profiles: [...profiles.keys()],
        discovery: funnel,
        // The leaderboard discovery ranked on; leak = today's (it saw the held-out week).
        discoverySource: discoverySource && {
          file: discoverySource.file,
          readAt: new Date(discoverySource.at).toISOString(),
          leak: discoverySource.leak,
        },
        scorecard: {
          bots: scorecard.bots,
          judged: scorecard.judged,
          meanPredictedRoi: scorecard.meanPredictedRoi,
          pooledRealisedRoi: scorecard.pooledRealisedRoi,
          belowRange: scorecard.belowRange,
          profitable: scorecard.profitable,
          lines: scorecard.lines,
        },
        subjects: evaluated.map((e) => ({
          kind: e.subject.kind,
          wallet: e.subject.wallet,
          // A live portfolio's category: one wallet can be graded as two.
          ...(e.subject.category ? { category: e.subject.category } : {}),
          slot: e.slot ?? null,
          label: e.label,
          gates: e.subject.kind === 'candidate' ? null : e.subject.gates,
          args: e.subject.args.join(' '),
          letter: e.subject.kind === 'candidate' ? e.suggestedLetter : e.letter,
          r3: e.r3 ?? null,
          r6: e.r6 ?? null,
          suggested: e.suggested,
          suggestedLetter: e.suggestedLetter,
          paper: e.paper ?? null,
          gaps: e.gaps,
          clearedBy: e.clearedBy ?? null,
          // Read back by the bot for the live bar (src/grade-pass.ts).
          gradePass: e.gradePass,
          // The dashboard draws it as simulated trades beside the bot's real paper ones.
          holdout: e.holdout ?? null,
          daysSinceFill: Number.isFinite(e.daysSinceFill) ? Math.round(e.daysSinceFill * 10) / 10 : null,
          leagueMix: e.leagueMix,
          proposal: e.proposal,
          newSlot: e.newSlot ?? null,
          newLabel: e.newLabel ?? null,
          queued: e.queued ?? null,
        })),
      },
      null,
      2,
    ),
  );
  const actionable = evaluated.filter((e) => ['RETIRE', 'REGATE', 'PROMOTE', 'DROP', 'ADD'].includes(e.proposal.action));
  console.log(`\nreport → ${join(REPORTS, `${RUN_ID}.md`)}\n${actionable.length} proposal(s)`);
  for (const e of actionable) console.log(`  ${e.proposal.action.padEnd(7)} ${e.slot ?? e.newSlot ?? ''} ${e.newLabel ?? e.label}: ${e.proposal.reasons.join('; ')}`);

  if (TELEGRAM) {
    const tg = new TelegramNotifier(cfg.telegramBotToken, cfg.telegramChatId, cfg.dryRun);
    const ACTION_ICON: Record<string, string> = { ADD: '🆕', REGATE: '🔧', PROMOTE: '⬆️', RETIRE: '🗄', DROP: '⚠️' };
    const count = (k: string) => evaluated.filter((e) => e.subject.kind === k).length;
    const name = (e: (typeof actionable)[number]) => {
      const slot = e.slot ?? e.newSlot ?? null;
      const label = e.newLabel ?? e.label;
      return slot !== null && slot !== undefined ? botRef({ id: Number(slot), label }) : label;
    };
    const byAction = new Map<string, typeof actionable>();
    for (const e of actionable) byAction.set(e.proposal.action, [...(byAction.get(e.proposal.action) ?? []), e]);
    const sections = [...byAction].map(([action, rows]) =>
      [
        `${ACTION_ICON[action] ?? '•'} <b>${escapeHtml(action)}</b> (${rows.length})`,
        ...rows.map((e) => `<b>${escapeHtml(name(e))}</b>\n    ${escapeHtml(e.proposal.reasons.join('; '))}`),
      ].join('\n'),
    );
    const head = [
      `🔎 <b>${escapeHtml(RUN_TITLE)} · ${categoryName(CATEGORY)}</b>`,
      `<i>${DATE}${RUN_KIND === 'manual' ? ` · started by ${escapeHtml(actorName(RUN_ACTOR))}` : ''}</i>`,
    ].join('\n');
    const graded = [
      ...(funnel ? [`<b>Discovery:</b> ${escapeHtml(funnelLine(funnel))}`] : []),
      `<b>Graded:</b> ${count('paper')} paper bots · ${count('live')} live targets · ${candidates.length} candidates`,
      `<b>Proposals:</b> ${actionable.length ? [...byAction].map(([a, r]) => `${r.length} ${a.toLowerCase()}`).join(' · ') : 'none'}`,
    ].join('\n');
    const foot = `<i>Report: docs/reviews/${RUN_ID}.md · Pipeline → Review on the dashboard</i>`;
    await tg.sendLong([head, graded, ...sections, foot].join('\n\n'));
  }
}

/**
 * Past ADD forecasts from saved review JSON, joined to each automatic bot's
 * current paper book. One row per (wallet, category) - the latest ADD wins.
 */
function loadScorecardBots(store: Store, category: R.ReviewCategory): R.ScorecardBot[] {
  const byWallet = new Map<string, R.ScorecardBot & { at: number }>();
  if (!existsSync(REPORTS)) return [];
  for (const name of readdirSync(REPORTS).filter((n) => n.endsWith('.json')).sort()) {
    let j: {
      run?: { id?: string; category?: string; startedAt?: string };
      subjects?: { kind?: string; wallet?: string; label?: string; newLabel?: string; proposal?: { action?: string; reasons?: string[] } }[];
    };
    try {
      j = JSON.parse(readFileSync(join(REPORTS, name), 'utf8'));
    } catch {
      continue;
    }
    if ((j.run?.category ?? 'esports') !== category) continue;
    const at = Date.parse(j.run?.startedAt ?? '') || 0;
    for (const s of j.subjects ?? []) {
      if (s.kind !== 'candidate' || s.proposal?.action !== 'ADD' || !s.wallet) continue;
      const reason = (s.proposal.reasons ?? []).join('; ');
      const forecast = R.parseGradeForecast(reason);
      if (!forecast) continue;
      const key = s.wallet.toLowerCase();
      const prev = byWallet.get(key);
      if (prev && prev.at >= at) continue;
      byWallet.set(key, {
        runId: j.run?.id ?? name.replace(/\.json$/, ''),
        label: s.newLabel || s.label || key.slice(0, 10),
        wallet: key,
        ...forecast,
        closed: 0,
        staked: 0,
        pnl: 0,
        realisedRoi: NaN,
        at,
      });
    }
  }
  const autos = store.listAutoBots().filter((b) => b.category === category);
  const out: R.ScorecardBot[] = [];
  for (const row of byWallet.values()) {
    const bot = autos.find((b) => b.wallet.toLowerCase() === row.wallet);
    if (!bot) continue;
    const rec = paperRecord(store, autoBotConfig(bot));
    out.push({
      runId: row.runId,
      label: bot.label,
      wallet: row.wallet,
      predictedRoi: row.predictedRoi,
      predictedLo: row.predictedLo,
      predictedHi: row.predictedHi,
      predictedPerMonth: row.predictedPerMonth,
      predictedUsdMonth: row.predictedUsdMonth,
      closed: rec.closed,
      staked: rec.staked,
      pnl: rec.pnl,
      realisedRoi: rec.staked > 0 ? rec.pnl / rec.staked : NaN,
    });
  }
  return out;
}

function renderMarkdown(ev: Evaluated[], skipped: string[], nCandidates: number, scorecard: R.ScorecardSummary): string {
  const by = (k: Subject['kind']) => ev.filter((e) => e.subject.kind === k);
  const actionable = ev.filter((e) => ['RETIRE', 'REGATE', 'PROMOTE', 'DROP', 'ADD'].includes(e.proposal.action));
  const out: string[] = [];
  out.push(`# ${RUN_TITLE} ${DATE} · ${CATEGORY}${RUN_KIND === 'manual' ? ` (${STARTED.toTimeString().slice(0, 5)}, started by ${RUN_ACTOR})` : ''}`, '');
  out.push(
    `${by('paper').length} paper bots, ${by('live').length} live targets and ${nCandidates} new candidates graded over ${DAYS} days ` +
      `(last ${R.REVIEW_RULE.holdoutDays} held out; \`analyze-targets --copy-slip\` at ${LATENCIES.join(' s and ')} s, each at its own bot's filters). ` +
      (APPLY
        ? 'Paper actions marked *queued* went to the running bot, which applies them within a minute (new paper bots, retirements, re-gates of automatic bots); everything else - live above all - needs your decision.'
        : 'Nothing here has been applied: each proposal needs your decision.'),
    '',
  );
  if (funnel) out.push(`**Discovery:** ${funnelLine(funnel)}.`, '');
  if (discoverySource) {
    out.push(
      discoverySource.leak
        ? `**Discovery source:** today's leaderboard - no snapshot ${R.REVIEW_RULE.holdoutDays}-${R.REVIEW_RULE.holdoutDays + R.REVIEW_RULE.snapshotMaxExtraDays} days old, so the held-out week helped pick these candidates; their ADDs carry no grade pass and go live only on the paper bar.`
        : `**Discovery source:** the leaderboard read ${new Date(discoverySource.at).toISOString().slice(0, 16).replace('T', ' ')} UTC, whose 30-day P&L ends before the held-out week.`,
      '',
    );
  }
  const passes = ev.filter((e) => e.gradePass?.ok);
  if (passes.length) {
    out.push(
      `**Grade passes:** ${passes.length} (${passes.map((e) => e.newLabel ?? e.label).join(', ')}) - each clears the live bar while its paper twin is younger than ${PROMOTION_RULE.minDays} days or ${PROMOTION_RULE.minClosed} closed.`,
      '',
    );
  }

  out.push('## Forecast scorecard', '');
  for (const line of scorecard.lines) out.push(`- ${line}`);
  out.push('');

  out.push('## Proposals', '');
  if (!actionable.length) out.push('None in this run.', '');
  else {
    out.push('| Action | Slot | Bot / wallet | Why | Status |', '|---|---|---|---|---|');
    for (const e of actionable) {
      const status = e.queued !== undefined ? `queued #${e.queued}` : 'your decision';
      out.push(`| **${e.proposal.action}** | ${e.slot ?? e.newSlot ?? '—'} | ${e.newLabel ?? e.label} | ${e.proposal.reasons.join('; ')} | ${status} |`);
    }
    out.push('');
    for (const e of actionable.filter((e) => e.proposal.action === 'REGATE' && e.queued === undefined)) {
      const g = e.proposal.gates!;
      out.push(
        `Re-gate ${e.label}:`,
        '```',
        e.subject.kind === 'live'
          ? `COPY${e.slot}_TARGET_${e.subject.wallet}${e.subject.category ? `_${e.subject.category.toUpperCase()}` : ''}=min:${g.minUsd},slip:${g.cap}   # review ${DATE}`
          : `COPY${e.slot}_MIN_COPY_USD=${g.minUsd}   # review ${DATE}\nCOPY${e.slot}_MAX_SLIPPAGE_CENTS=${g.cap}   # review ${DATE}`,
        '```',
        '',
      );
    }
    for (const e of actionable.filter((e) => e.proposal.action === 'ADD' && e.queued === undefined && !APPLY)) {
      const g = e.proposal.gates!;
      const n = e.newSlot;
      if (n === undefined) {
        out.push(`No free ${CATEGORY} slot for ${e.newLabel} - clean one with \`slot-admin.ts clean\` first.`, '');
        continue;
      }
      const s = e.suggested!.row;
      out.push(
        `Add ${e.newLabel} (also add \`${e.subject.wallet}\` to \`TARGET_WALLETS\`, and \`${e.subject.wallet}=${e.newLabel}\` to \`WALLET_ALIASES\`):`,
        '```',
        `# ${n} — ${e.subject.name || 'anon'} · ${e.leagueMix} · ${pct(s.roi)} at ${g.cap}c (95% ${pct(s.ci[0])}..${pct(s.ci[1])}) · ${Math.round(s.perMonth)}/mo · review ${DATE}`,
        `COPY${n}_LABEL=${e.newLabel}`,
        `COPY${n}_WALLETS=${e.subject.wallet}`,
        `COPY${n}_MODE=mirror`,
        `COPY${n}_PAPER=true`,
        `COPY${n}_MIN_COPY_USD=${g.minUsd}`,
        `COPY${n}_MAX_SLIPPAGE_CENTS=${g.cap}`,
        `COPY${n}_MAX_OPEN_POSITIONS=1000   # paper: no position cap, bankroll is the limit`,
        `COPY${n}_PAPER_START_BALANCE=100`,
        `COPY${n}_ENABLED=true`,
        `COPY${n}_MAX_DAYS_TO_END=3`,
        '```',
        '',
      );
    }
  }

  out.push('## Live targets', '');
  out.push('| Slot | Target | Gates | Paper twin | 3 s at its gates | 6 s | Grade | Proposal |', '|---|---|---|---|---|---|---|---|');
  for (const e of by('live')) {
    out.push(
      `| ${e.slot} | ${e.label} | ${gatesStr(e.subject.gates)} | ${paperStr(e.paper)} | ${cell(e.r3)} | ${cell(e.r6)} | ${e.letter} | ${e.proposal.action}: ${e.proposal.reasons.join('; ')} |`,
    );
  }
  out.push('');

  out.push('## Paper bots', '');
  out.push(
    '| Slot | Bot | Gates | Paper | 3 s at its gates | 6 s | Grade | Suggested (90% rule) | Proposal |',
    '|---|---|---|---|---|---|---|---|---|',
  );
  for (const e of by('paper').sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))) {
    const sug = e.suggested ? `${gatesStr(e.suggested)} ${cell(e.suggested.row)} (${e.suggestedLetter})` : '—';
    out.push(
      `| ${e.slot} | ${e.label} | ${gatesStr(e.subject.gates)} | ${paperStr(e.paper)} | ${cell(e.r3)} | ${cell(e.r6)} | ${e.letter} | ${sug} | ${e.proposal.action}: ${e.proposal.reasons.join('; ')} |`,
    );
  }
  out.push('');

  if (by('candidate').length) {
    out.push('## New candidates', '');
    out.push(
      '| Wallet | Name | Mix | Suggested gates, 3 s | Top trade | Grade | Proposal |',
      '|---|---|---|---|---|---|---|',
    );
    const order: R.Action[] = ['ADD', 'WATCH', 'REJECT'];
    for (const e of by('candidate').sort((a, b) => order.indexOf(a.proposal.action) - order.indexOf(b.proposal.action))) {
      // Share of gross profit from the single best trade, at the suggested
      // MIN_COPY_USD (flat 2¢): a lucky longshot shows here before it shows in paper.
      const flat = e.suggested ? (gradeOf(e.subject, 3)?.rows ?? []).find((r) => r.minUsd === e.suggested!.minUsd) : undefined;
      const top = flat?.topTradeShare === undefined ? '—' : `${Math.round(flat.topTradeShare * 100)}%`;
      out.push(
        `| \`${e.subject.wallet}\` | ${(e.subject.name || '—').slice(0, 24)} | ${e.leagueMix || '—'} | ${e.suggested ? `${gatesStr(e.suggested)} ${cell(e.suggested.row)}` : '—'} | ${top} | ${e.suggestedLetter ?? '—'} | ${e.proposal.action}: ${e.proposal.reasons.join('; ')} |`,
      );
    }
    out.push(
      '',
      'Before adding a candidate, audit its entries (`analyze-targets <wallet> --copy-slip --dump-entries`, as CLAUDE.md asks): ' +
        'an in-play entry that no one else traded after is a stale snipe a copier never gets (the sports grade drops them at any price since 2026-11-16).',
      '',
    );
  }

  if (skipped.length) out.push('## Not reviewed', '', ...skipped.map((s) => `- ${s}`), '');

  out.push(
    '## How to read this',
    '',
    `- Grade A: the 95% range (match-cluster bootstrap) is above zero at 3 s and 6 s, and both halves of the train window made money. B: profitable at both, not A. WATCH: fewer than ${R.MIN_PER_MONTH} entries a month, ${R.MIN_RESOLVED} resolved or ${R.MIN_MATCHES} matches. REJECT: not profitable.`,
    `- Gates and the letter are fit on days ${DAYS}–${R.REVIEW_RULE.holdoutDays + 1}; the last ${R.REVIEW_RULE.holdoutDays} days are held out, and discovery ranks on a leaderboard read before them. The holdout week is a veto: ADD needs ≥${R.REVIEW_RULE.holdoutMinResolved} resolved copies in it and its 95% upper end at or above the train ROI, at the same gates. It shows a shrunk ROI toward the fleet prior (${(R.REVIEW_RULE.shrinkPrior * 100).toFixed(0)}% ± ${(R.REVIEW_RULE.shrinkTau * 100).toFixed(0)} pts).`,
    `- Paper is judged against the grade's 95% range once it has ${R.REVIEW_RULE.minJudged} closed trades; a paper bot is proposed for retirement below that range only with ${R.REVIEW_RULE.minRetire}+ closed and a loss. A losing week alone proposes nothing.`,
    `- A re-gate is proposed only when the current gates earn under ${R.REVIEW_RULE.regateMargin * 100}% of the 90%-rule gates, because the best cap moves between overlapping windows.`,
    `- PROMOTE also needs the paper bar (≥${PROMOTION_RULE.minDays} days, ≥${PROMOTION_RULE.minClosed} closed, profitable overall and over the last ${PROMOTION_RULE.recentDays} days). A twin short of that sample clears it instead on a grade pass from the last ${R.REVIEW_RULE.gradePassMaxAgeDays} days (an ADD with an untouched holdout, or grade A at its gates with the holdout agreeing); once it has the sample, paper judges it.`,
    `- Rules: ${R.REVIEW_RULE.version}. Raw grades: \`apps/bot/.analyze-cache/reviews/${DATE}${SUFFIX}/\`. Snapshot: \`docs/reviews/${RUN_ID}.json\`.`,
    '',
  );
  return out.join('\n');
}

/**
 * A failed run is said, and retried once. The run takes about two hours at
 * top 1000; one that died on a network error was otherwise silent - no
 * report, nothing queued - until the next Monday.
 */
const RETRY_AFTER_MS = 15 * 60_000;

/** Scheduled and dashboard runs (--apply / --telegram) tell the channel; a hand run at the console does not. */
async function alertFailure(text: string): Promise<void> {
  if (!(TELEGRAM || APPLY)) return;
  try {
    const cfg = loadConfig();
    await new TelegramNotifier(cfg.telegramBotToken, cfg.telegramChatId, cfg.dryRun).send(text);
  } catch (err) {
    console.error('could not send the failure alert', err);
  }
}

/** The failed attempt's lock, so the retry (same pid) is not refused as "already running". */
function releaseOwnLock(): void {
  try {
    const store = new Store(loadConfig().dbPath);
    try {
      if (reviewLock(store)?.pid === process.pid) clearReviewLock(store);
    } finally {
      store.close();
    }
  } catch (err) {
    console.error('could not release the review lock', err);
  }
}

const why = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 400);
/** The run, as the failure alerts name it. */
const runName = (): string => `${RUN_TITLE} · ${categoryName(CATEGORY)} · ${DATE}`;

async function runWithRetry(): Promise<void> {
  try {
    await main();
    return;
  } catch (err) {
    console.error(err);
    releaseOwnLock();
    await alertFailure(
      renderNotice({
        icon: '⚠️',
        title: 'Review failed - retrying',
        bot: runName(),
        changes: [{ label: 'Status', from: 'Running', to: `Retry in ${RETRY_AFTER_MS / 60_000} min` }],
        fields: [{ label: 'Error', value: why(err) }],
        notes: ['The steps that finished are reused.'],
      }),
    );
  }
  await new Promise((r) => setTimeout(r, RETRY_AFTER_MS));
  REUSE = true;
  console.log('\nretrying the review');
  try {
    await main();
    await alertFailure(renderNotice({ icon: '✅', title: 'Review finished on the retry', bot: runName(), changes: [{ label: 'Status', from: 'Retrying', to: 'Done' }] }));
  } catch (err) {
    releaseOwnLock();
    await alertFailure(
      renderNotice({
        icon: '🛑',
        title: 'Review failed again',
        bot: runName(),
        changes: [{ label: 'Status', from: 'Retrying', to: 'Failed' }],
        fields: [
          { label: 'Error', value: why(err) },
          { label: 'Log', value: 'apps/bot/logs/review-error.log' },
        ],
        notes: [`Nothing more was queued. Run it from Pipeline → Review (Run ${CATEGORY} review) once the cause is fixed.`],
      }),
    );
    throw err;
  }
}

/**
 * The schedule's sports run, after its esports run - finished, failed or
 * skipped as done, since the two are independent. In this process's lifetime
 * so pm2 (one cron app, autorestart off) logs both, and one at a time, so the
 * review lock never turns the second away.
 */
function scheduledSportsRun(): number {
  if (!(RUN_KIND === 'scheduled' && CATEGORY === 'esports')) return 0;
  console.log('\nscheduled sports review');
  const node = process.execArgv.filter((a) => a === '--use-system-ca');
  const args = [...argv.filter((a) => !a.startsWith('--category=')), '--category=sports'];
  const r = spawnSync(process.execPath, [...node, TSX, join('src', 'scripts', 'weekly-review.ts'), ...args], { cwd: ROOT, stdio: 'inherit' });
  return r.status ?? 1;
}

runWithRetry()
  .then(
    () => 0,
    (err: unknown) => {
      console.error(err);
      return 1;
    },
  )
  .then((code) => process.exit(Math.max(code, scheduledSportsRun())));
