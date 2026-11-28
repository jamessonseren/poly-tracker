/**
 * The registry: automatic paper bots, and the queue of changes to them.
 *
 * The weekly review (and later the dashboard) never changes a bot directly. It
 * queues a request in `control_queue`; the running bot - the registry's only
 * writer - validates and applies it within a minute (CopyRunner.syncRegistry),
 * logs it in `registry_events` and says so in Telegram. A request that would
 * break a rule is rejected with the reason, never half-applied.
 *
 * What the queue may do, and what it may not:
 *   add_paper   a new automatic PAPER bot in its category's block (AUTO_RANGES)
 *   add_candidate  the same, for a candidate of a review report the dashboard
 *               names (run + wallet): gates and label come from the report on
 *               disk, never from the request
 *   set_status  active / paused / retired - for automatic bots, and on/off for
 *               .env paper bots (their runtime switch, as /copy<N> off)
 *   regate      MIN_COPY_USD / MAX_SLIPPAGE_CENTS of an automatic bot
 *
 * Live bots (100-110) change only through the approval flow below: the
 * dashboard asks (live_set: add a target or change its gates; live_resume),
 * the bot DMs every admin in TELEGRAM_ADMIN_IDS, and nothing happens until one
 * of them presses Confirm. Stopping and removing (live_stop, live_remove) only
 * reduce exposure, so they apply at once. The weekly review never queues live.
 *
 * A confirmed live_set also copies min / slip onto that wallet's paper twin
 * (size stays $1 on paper). The twin is the baseline for the live target, so
 * the two must grade the same strategy; size alone differs so paper bots stay
 * comparable to each other.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  AUTO_RANGES,
  autoBlock,
  autoRange,
  botTiming,
  type Config,
  type CopyBotConfig,
  type CopySizeMode,
  copyCategories,
  formatTargetScope,
  isLiveSlot,
  isTargetPaused,
  livePortfolios,
  MARKET_CATEGORIES,
  type MarketCategory,
  type MarketScope,
  parseTargetKey,
  parseTargetScope,
  parseTargetSizeMode,
  parseTargetExitMode,
  EXIT_MODES,
  exitLabel,
  type ExitMode,
  SIZE_MODES,
  slotCategory,
  TARGET_FIELDS,
  targetKey,
  type TargetSettings,
  walletPortfolios,
} from './config.js';
import { isRuleCohort, liveTargetScope, type PaperRecord, twinCategory, twinOf } from './copy/promotion.js';
import { formatMarketFilter, type MarketFilter, parseMarketFilter, sameMarketFilter } from './market-filter.js';
import { ENTRY_TIMINGS, type EntryTiming, entryTimingLabel, parseEntryTiming } from './entry-timing.js';
import { formatLeagueFilter, type LeagueFilter, parseLeagueFilter, sameLeagueFilter } from './league-filter.js';
import { botRef, categoryName, type Notice, noticeCents, noticeUsd, portfolioRef, requestFooter } from './notice.js';
import { clampFav, formatMark } from './portfolio-meta.js';
import { type DiscoveryFunnel, type HoldoutSim, labelFor, type ReviewCategory, type ReviewProgress, runPrefix, type SimTrade } from './review.js';
import type { AutoBotRow, ControlItem, LiveTargetRow, RegistryEvent, Store } from './store.js';

/** What the dashboard's /pipeline page shows, sent with every snapshot. */
export interface RegistrySnapshot {
  autoBots: (AutoBotRow & { code: string })[];
  events: RegistryEvent[];
  controls: ControlItem[];
  review: ReviewSummary | null;
  /** A weekly review in progress, scheduled or started from the dashboard. */
  reviewRunning: ReviewLock | null;
  /** Each live bot, its targets and where their settings came from. */
  live: LiveBotView[];
  /** Paper mirror bots whose wallet no live bot follows yet, with their record against the bar. */
  candidates: CandidateView[];
  /** Live requests waiting for a Telegram confirmation. */
  approvals: Array<{ control: number; kind: string; actor: string; expiresAt: number }>;
}

export interface LiveBotView {
  bot: number;
  label: string;
  enabled: boolean;
  /** One per PORTFOLIO (a wallet in one category): a wallet can be listed twice. */
  targets: Array<{
    wallet: string;
    /** config.ts targetKey: `<wallet>:<category>`, or the wallet for a portfolio with no category. */
    key: string;
    category: MarketCategory | null;
    label: string;
    /** The target's own gates (fields absent fall back to the bot's). */
    gates: TargetSettings;
    source: 'env' | 'approved';
    actor: string;
    since: number | null;
    twin: PaperRecord | null;
    /** Paused on its own (live_pause): no new buys until a confirmed resume. */
    paused: boolean;
    gaps: string[];
    /** Set when the review's grade pass, not the paper record, clears the bar (promotion.ts promotionVerdict). */
    clearedBy: string | null;
    /** Per-bot portfolio mark (1 → "001"); assigned once, never reused. */
    mark: number;
    /** Operator fav 0..13 (half stars then big★1–3); display + sort only. */
    fav: number;
  }>;
  /** The bot's own gates, for the fields a target leaves unset. */
  defaults: {
    minCopyUsd: number;
    maxSlippageCents: number;
    sizeUsd: number;
    maxBuyPrice: number;
    scope: MarketCategory[];
    sizeMode: CopySizeMode;
    exitMode: ExitMode;
    /** The bot's COPY<N>_MARKETS (`spreads+totals.under`); '' = every market. */
    markets: string;
    /** The bot's entry timing (PREGAME_ONLY / INPLAY_ONLY, else any): a portfolio's blank choice. */
    timing: EntryTiming;
    /** The bot's COPY<N>_LEAGUES (`itf+wta`); '' = every league. */
    leagues: string;
  };
  /**
   * Every mark/fav row for this bot, including removed wallets (marks never
   * reuse). Active targets also carry mark/fav inline; this is for retired
   * portfolio rows on the bot page.
   */
  portfolios: Array<{ wallet: string; key: string; category: MarketCategory | null; mark: number; fav: number }>;
}

export interface CandidateView {
  bot: number;
  label: string;
  wallet: string;
  /**
   * The paper twin's category - what a live portfolio from it would copy. One
   * wallet can be two candidates (its E- and S- twins); each is listed until a
   * live bot follows the wallet in that category.
   */
  category: MarketCategory;
  minCopyUsd: number;
  maxSlippageCents: number;
  /** The twin's market filter (`spreads+totals.under`), the start for its live portfolio; '' = every market. */
  markets: string;
  /** The twin's entry timing (entry-timing.ts), the start for its live portfolio. */
  timing: EntryTiming;
  /** The twin's league filter (`itf`), the start for its live portfolio; '' = every league. */
  leagues: string;
  twin: PaperRecord;
  gaps: string[];
  /** Set when the review's grade pass, not the paper record, clears the bar. */
  clearedBy: string | null;
}

export interface ReviewSummary {
  /** The report's name: the date for a scheduled run, date_HHMM for a manual one, then _sports for sports. */
  id: string;
  date: string;
  kind: ReviewKind;
  category: ReviewCategory;
  actor: string;
  generatedAt: string;
  counts: Record<string, number>;
  proposals: { kind: string; slot: number | null; label: string; wallet: string; action: string; reasons: string[]; queued: number | null }[];
}

/**
 * 'scheduled' is the Monday pm2 run; 'manual' a "Run review now" or a hand
 * run. Reports written before 2026-10-28 carry no kind and read as manual
 * unless their date is a Monday.
 */
export type ReviewKind = 'scheduled' | 'manual';

/** One graded subject of a review, as the dashboard shows it. */
export interface ReviewSubjectView {
  kind: string;
  wallet: string;
  slot: number | null;
  label: string;
  letter: string | null;
  leagueMix: string;
  gates: { minUsd: number; cap: number } | null;
  r3: ReviewCell | null;
  r6: ReviewCell | null;
  suggested: {
    minUsd: number;
    cap: number;
    roi: number;
    monthlyProfit: number;
    perMonth: number;
    ci: [number, number];
  } | null;
  /** Grade letter at the suggested gates; used when live/paper has adopted them. */
  suggestedLetter: string | null;
  paper: { closed: number; staked: number; pnl: number; recentPnl: number; days: number } | null;
  gaps: string[];
  daysSinceFill: number | null;
  action: string;
  reasons: string[];
  queued: number | null;
  /** The held-out week replayed at the bot's gates: the dashboard's simulated trades. null before 2026-11-19. */
  holdout: HoldoutSim | null;
}
export interface ReviewCell {
  roi: number;
  ci: [number, number];
  perMonth: number;
  monthlyProfit: number;
  winRate: number;
}

/** A whole review for the dashboard's history - every subject, cut to the fields it shows. */
export interface ReviewRun {
  id: string;
  date: string;
  kind: ReviewKind;
  category: ReviewCategory;
  actor: string;
  generatedAt: string;
  startedAt: string | null;
  days: number | null;
  /** Where the leaderboard went (discovered → filtered → covered → graded); null before 2026-11-17 or with --skip-discovery. */
  discovery: DiscoveryFunnel | null;
  subjects: ReviewSubjectView[];
}

/** Where the weekly review writes (docs/reviews), from the bot's working directory (apps/bot). */
const REVIEWS_DIR = join(process.cwd(), '..', '..', 'docs', 'reviews');
const ACTIONABLE = new Set(['RETIRE', 'REGATE', 'PROMOTE', 'DROP', 'ADD']);
/** 2026-11-02 (scheduled) or 2026-11-02_1435 (manual); a sports run adds _sports to either. */
const REVIEW_FILE = /^(\d{4}-\d{2}-\d{2})(?:_\d{4})?(?:_sports)?\.json$/;

/** Every review report, oldest first by when it was written (a manual run before 01:00 sorts by time, not name). */
export function reviewFiles(dir = REVIEWS_DIR): { id: string; file: string; writtenAt: number }[] {
  try {
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => REVIEW_FILE.test(f))
      .map((f) => ({ id: f.slice(0, -5), file: join(dir, f), writtenAt: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => a.writtenAt - b.writtenAt);
  } catch {
    return [];
  }
}

interface RawSubject {
  kind: string;
  wallet: string;
  holdout?: unknown;
  slot?: number | null;
  label?: string;
  newLabel?: string | null;
  letter?: string | null;
  leagueMix?: string;
  gates?: { minUsd: number; cap: number } | null;
  r3?: (ReviewCell & Record<string, unknown>) | null;
  r6?: (ReviewCell & Record<string, unknown>) | null;
  suggested?: {
    minUsd: number;
    cap: number;
    row?: { roi: number; monthlyProfit: number; perMonth?: number; ci?: [number, number]; winRate?: number };
  } | null;
  suggestedLetter?: string | null;
  paper?: { closed: number; staked: number; pnl: number; recentPnl: number; days: number } | null;
  gaps?: string[];
  daysSinceFill?: number | null;
  queued?: number | null;
  proposal: { action: string; reasons: string[] };
}
interface RawReview {
  generatedAt?: string;
  days?: number;
  run?: { id?: string; kind?: ReviewKind; actor?: string; startedAt?: string; category?: ReviewCategory };
  discovery?: unknown;
  subjects?: RawSubject[];
}

/** A report's discovery funnel, or null when it has none or it does not read as one. */
export function discoveryView(raw: unknown): DiscoveryFunnel | null {
  const f = raw as Partial<DiscoveryFunnel> | null | undefined;
  const n = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  if (!f || !n(f.leaderboard) || !n(f.known) || !n(f.candidates) || !f.filtered || !f.rule) return null;
  const { fewHeld, lowScore, idle } = f.filtered;
  if (!n(fewHeld) || !n(lowScore) || !n(idle)) return null;
  const { minHeld, minPredictionSe, activeWithinDays } = f.rule;
  if (!n(minHeld) || !n(minPredictionSe) || !n(activeWithinDays)) return null;
  return {
    leaderboard: f.leaderboard,
    filtered: { fewHeld, lowScore, idle },
    known: f.known,
    capped: n(f.capped) ? f.capped : 0,
    candidates: f.candidates,
    rule: { minHeld, minPredictionSe, activeWithinDays },
  };
}

/** Which run a report was: its own word, else (older reports) a Monday date means the schedule. */
export function reviewKind(id: string, run?: { kind?: ReviewKind }): ReviewKind {
  if (run?.kind === 'scheduled' || run?.kind === 'manual') return run.kind;
  return !id.includes('_') && new Date(`${id.slice(0, 10)}T12:00:00Z`).getUTCDay() === 1 ? 'scheduled' : 'manual';
}

/** What a report graded: its own word, else its name - reports before 2026-11-04 were all esports. */
export function reviewCategory(id: string, run?: { category?: string }): ReviewCategory {
  if (run?.category === 'sports' || run?.category === 'esports') return run.category;
  return id.endsWith('_sports') ? 'sports' : 'esports';
}

const cell = (c: RawSubject['r3']): ReviewCell | null =>
  c ? { roi: c.roi, ci: c.ci, perMonth: c.perMonth, monthlyProfit: c.monthlyProfit, winRate: c.winRate } : null;

/** The 90%-rule row, with entries and range so Expected profit can use it after a REGATE. */
function suggestedView(
  s: RawSubject['suggested'],
): ReviewSubjectView['suggested'] {
  const row = s?.row;
  if (!s || !row || !Number.isFinite(row.roi) || !Number.isFinite(row.monthlyProfit)) return null;
  const perMonth =
    typeof row.perMonth === 'number' && Number.isFinite(row.perMonth)
      ? row.perMonth
      : row.roi !== 0
        ? row.monthlyProfit / row.roi
        : 0;
  const ci: [number, number] =
    Array.isArray(row.ci) && row.ci.length === 2 && Number.isFinite(row.ci[0]) && Number.isFinite(row.ci[1])
      ? [row.ci[0], row.ci[1]]
      : [row.roi, row.roi];
  return { minUsd: s.minUsd, cap: s.cap, roi: row.roi, monthlyProfit: row.monthlyProfit, perMonth, ci };
}

/** One report, read in full and cut to what the dashboard shows. Null if unreadable. */
export function readReview(id: string, dir = REVIEWS_DIR): ReviewRun | null {
  if (!REVIEW_FILE.test(`${id}.json`)) return null;
  try {
    const snap = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')) as RawReview;
    return {
      id,
      date: id.slice(0, 10),
      kind: reviewKind(id, snap.run),
      category: reviewCategory(id, snap.run),
      actor: snap.run?.actor ?? '',
      generatedAt: snap.generatedAt ?? '',
      startedAt: snap.run?.startedAt ?? null,
      days: snap.days ?? null,
      discovery: discoveryView(snap.discovery),
      subjects: (snap.subjects ?? []).map((s) => ({
        kind: s.kind,
        wallet: s.wallet,
        slot: s.slot ?? null,
        label: s.newLabel ?? s.label ?? '',
        letter: s.letter ?? null,
        leagueMix: s.leagueMix ?? '',
        gates: s.gates ?? null,
        r3: cell(s.r3),
        r6: cell(s.r6),
        suggested: suggestedView(s.suggested),
        suggestedLetter: s.suggestedLetter ?? null,
        paper: s.paper ?? null,
        gaps: s.gaps ?? [],
        daysSinceFill: s.daysSinceFill ?? null,
        action: s.proposal.action,
        reasons: s.proposal.reasons,
        queued: s.queued ?? null,
        holdout: holdoutView(s.holdout),
      })),
    };
  } catch {
    return null;
  }
}

/**
 * A subject's simulated held-out week, if it reads as one (review.ts
 * HoldoutSim). Reports before 2026-11-19 have none; a malformed one is dropped
 * rather than drawn wrong.
 */
export function holdoutView(raw: unknown): HoldoutSim | null {
  const h = raw as Partial<HoldoutSim> | null | undefined;
  const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  if (!h || !num(h.from) || !num(h.to) || !h.gates || !num(h.gates.minUsd) || !num(h.gates.cap) || !Array.isArray(h.trades)) return null;
  const trades = h.trades.filter(
    (t): t is SimTrade =>
      !!t && num(t.at) && typeof t.title === 'string' && (t.status === 'filled' || t.status === 'skipped') && num(t.copyPrice) && num(t.theirPrice),
  );
  return { from: h.from, to: h.to, gates: { minUsd: h.gates.minUsd, cap: h.gates.cap }, trades };
}

/** The newest weekly review, cut to what the dashboard lists. Null when none can be read. */
export function latestReview(dir = REVIEWS_DIR): ReviewSummary | null {
  const last = reviewFiles(dir).at(-1);
  const run = last ? readReview(last.id, dir) : null;
  if (!run) return null;
  const counts: Record<string, number> = {};
  for (const s of run.subjects) counts[s.kind] = (counts[s.kind] ?? 0) + 1;
  return {
    id: run.id,
    date: run.date,
    kind: run.kind,
    category: run.category,
    actor: run.actor,
    generatedAt: run.generatedAt,
    counts,
    proposals: run.subjects
      .filter((s) => ACTIONABLE.has(s.action))
      .map((s) => ({ kind: s.kind, slot: s.slot, label: s.label, wallet: s.wallet, action: s.action, reasons: s.reasons, queued: s.queued })),
  };
}

export function registrySnapshot(store: Store, host?: Pick<RegistryHost, 'bots' | 'isEnabled' | 'marketScope'>, now = Date.now()): RegistrySnapshot {
  const bots = host?.bots() ?? [];
  const enabled = (b: CopyBotConfig): boolean => host?.isEnabled?.(b.id) ?? b.enabled;
  const approved = new Map(store.listLiveTargets().map((r) => [`${r.bot}:${r.wallet}:${r.category ?? ''}`, r]));
  const liveBots = bots.filter((b) => !b.paper);
  const marketScope = host?.marketScope ?? 'both';
  // A wallet followed live in a category; `wallet:*` for a portfolio of no
  // category, which copies every category its bot does.
  const followed = new Set(
    liveBots.flatMap((b) => livePortfolios(b, marketScope).flatMap((p) => (p.category ? [`${p.wallet}:${p.category}`] : p.scope.map((c) => `${p.wallet}:${c}`)))),
  );
  const live: LiveBotView[] = liveBots.map((b) => {
    const targets = livePortfolios(b, marketScope).map((p) => {
      const dbCategory = parseTargetKey(p.key).category ?? '';
      const row = approved.get(`${b.id}:${p.wallet}:${dbCategory}`);
      const mine = row?.status === 'active' ? row : undefined;
      // Read on what this portfolio copies, so an esports portfolio is judged
      // on its E- twin's esports trades and a sports one on its S- twin's.
      const { twin, gaps, clearedBy } = twinOf(bots, store, p.wallet, now, p.scope);
      // First sight of a portfolio gets the next mark for this bot; one that
      // was removed and comes back keeps its old mark (row never deleted).
      const port = store.ensureLivePortfolio(b.id, p.wallet, dbCategory, now);
      return {
        wallet: p.wallet,
        key: p.key,
        category: p.category,
        label: mine?.label || twin?.label || '',
        gates: { ...(b.targets.get(p.key) ?? {}) },
        source: mine ? ('approved' as const) : ('env' as const),
        actor: mine?.actor ?? '',
        since: mine?.updatedAt ?? null,
        twin: twin ?? null,
        paused: isTargetPaused(b, p.key),
        gaps,
        clearedBy: clearedBy ?? null,
        mark: port.mark,
        fav: port.fav,
      };
    }).sort((a, c) => a.mark - c.mark);
    return {
      bot: b.id,
      label: b.label,
      enabled: enabled(b),
      defaults: {
        minCopyUsd: b.minCopyUsd,
        maxSlippageCents: b.maxSlippageCents,
        sizeUsd: b.sizeUsd,
        maxBuyPrice: b.maxBuyPrice,
        sizeMode: b.sizeMode,
        exitMode: b.exitMode,
        markets: b.markets ? formatMarketFilter(b.markets) : '',
        timing: botTiming(b),
        leagues: b.leagues ? formatLeagueFilter(b.leagues) : '',
        scope: copyCategories(b, host?.marketScope ?? 'both'),
      },
      targets,
      portfolios: store.listLivePortfolios(b.id).map((p) => {
        const category = (MARKET_CATEGORIES as readonly string[]).includes(p.category) ? (p.category as MarketCategory) : null;
        return { wallet: p.wallet, key: targetKey(p.wallet, category), category, mark: p.mark, fav: p.fav };
      }),
    };
  });
  const candidates: CandidateView[] = [];
  for (const b of bots) {
    if (!b.paper || isLiveSlot(b.id) || b.mode !== 'mirror' || b.wallets.length !== 1 || !enabled(b)) continue;
    // Rule-test cohorts share wallets with real twins; listing them as promote
    // candidates made Pipeline / live tables look like the rule bot was the target.
    if (isRuleCohort(b.label)) continue;
    const wallet = b.wallets[0]!;
    const category = twinCategory(b);
    if (followed.has(`${wallet}:${category}`) || candidates.some((c) => c.wallet === wallet && c.category === category)) continue;
    const { twin, gaps, clearedBy } = twinOf(bots, store, wallet, now, [category]);
    if (!twin) continue;
    candidates.push({
      bot: b.id,
      label: b.label,
      wallet,
      category,
      minCopyUsd: b.minCopyUsd,
      maxSlippageCents: b.maxSlippageCents,
      markets: b.markets ? formatMarketFilter(b.markets) : '',
      timing: botTiming(b),
      leagues: b.leagues ? formatLeagueFilter(b.leagues) : '',
      twin,
      gaps,
      clearedBy: clearedBy ?? null,
    });
  }
  // Clearing the bar first, then the most settled trades.
  candidates.sort((a, b) => a.gaps.length - b.gaps.length || b.twin.closed - a.twin.closed);
  return {
    autoBots: store.listAutoBots().map((b) => ({ ...b, code: slotCode(b.id) })),
    events: store.registryEvents(200),
    controls: store.recentControls(100),
    review: latestReview(),
    reviewRunning: reviewLock(store),
    live,
    candidates,
    approvals: store.awaitingControls().map((c) => ({
      control: c.id,
      kind: c.kind,
      actor: c.actor,
      expiresAt: store.getApproval(c.id)?.expiresAt ?? 0,
    })),
  };
}

// ── the weekly review's lock: one run at a time, scheduled or manual ──────

const REVIEW_LOCK_KEY = 'review_running';

export interface ReviewLock {
  pid: number;
  startedAt: number;
  actor: string;
  /** Absent on a lock from before 2026-11-04 (esports, the only kind then). */
  category?: ReviewCategory;
  /** Where the run is, for the dashboard's bar; absent until its first step reports. */
  progress?: ReviewProgress;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists, it is just not ours to signal.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** The running review, or null - a lock left by a process that died is ignored. */
export function reviewLock(store: Store): ReviewLock | null {
  const raw = store.getMeta(REVIEW_LOCK_KEY);
  if (!raw) return null;
  try {
    const lock = JSON.parse(raw) as ReviewLock;
    return Number.isInteger(lock.pid) && alive(lock.pid) ? lock : null;
  } catch {
    return null;
  }
}

/**
 * A lock left by a review that is no longer running, removed so it is
 * reported once. A finished or failed review clears its own lock, so this is
 * one that was killed (a bot restart took the 2026-11-03 manual run with it).
 */
export function takeAbandonedReviewLock(store: Store, isAlive: (pid: number) => boolean = alive): ReviewLock | null {
  const raw = store.getMeta(REVIEW_LOCK_KEY);
  if (!raw) return null;
  let lock: ReviewLock | null = null;
  try {
    lock = JSON.parse(raw) as ReviewLock;
  } catch {
    // Unreadable: blocks nothing (reviewLock ignores it), so only cleared.
  }
  if (lock && Number.isInteger(lock.pid) && isAlive(lock.pid)) return null;
  store.deleteMeta(REVIEW_LOCK_KEY);
  return lock && Number.isInteger(lock.pid) ? lock : null;
}

export function setReviewLock(store: Store, actor: string, pid = process.pid, now = Date.now(), category: ReviewCategory = 'esports'): void {
  store.setMeta(REVIEW_LOCK_KEY, JSON.stringify({ pid, startedAt: now, actor, category } satisfies ReviewLock));
}

/** The running review's progress, kept on its own lock - so it goes when the lock does. */
export function setReviewProgress(store: Store, progress: ReviewProgress, pid = process.pid): void {
  const lock = reviewLock(store);
  if (lock?.pid === pid) store.setMeta(REVIEW_LOCK_KEY, JSON.stringify({ ...lock, progress } satisfies ReviewLock));
}

export function clearReviewLock(store: Store, pid = process.pid): void {
  const lock = reviewLock(store);
  if (!lock || lock.pid === pid) store.deleteMeta(REVIEW_LOCK_KEY);
}

// ── commands from the dashboard ───────────────────────────────────────────

/** What the dashboard may ask for. The live ones go through applyControl's live rules. */
export const DASHBOARD_KINDS = [
  'set_status',
  /** An automatic paper bot's own max buy price (or back to the shared one). */
  'set_max_price',
  /** An automatic paper bot's own market filter (or back to every market). */
  'set_markets',
  'run_review',
  'add_candidate',
  'live_stop',
  'live_remove',
  'live_pause',
  'live_set',
  'live_resume',
  /** Operator fav on a live portfolio — applies at once, no Telegram confirm. */
  'live_fav',
] as const;

/**
 * Queue the commands a dashboard reply carried. Each has the dashboard's own
 * id as `ref`; the dashboard re-sends a command until it sees that ref in the
 * registry it is sent, so a ref already queued is skipped - a command applies
 * once however often it is delivered. Returns how many were newly queued.
 */
export function acceptDashboardCommands(store: Store, commands: unknown, now = Date.now()): number {
  if (!Array.isArray(commands)) return 0;
  let queued = 0;
  for (const c of commands.slice(0, 50)) {
    if (!c || typeof c !== 'object') continue;
    const { ref, kind, payload, username } = c as { ref?: unknown; kind?: unknown; payload?: unknown; username?: unknown };
    const id = typeof ref === 'number' || typeof ref === 'string' ? `dash-${ref}` : null;
    if (!id || typeof kind !== 'string' || !(DASHBOARD_KINDS as readonly string[]).includes(kind)) continue;
    if (store.hasControlRef(id)) continue;
    const who = typeof username === 'string' && /^[\w.-]{1,40}$/.test(username) ? username : 'unknown';
    const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
    store.enqueueControl(`dashboard:${who}`, kind, { ...body, ref: id }, now);
    queued++;
  }
  return queued;
}

export const BOT_STATUSES = ['active', 'paused', 'retired'] as const;
export type BotStatus = (typeof BOT_STATUSES)[number];

/** What the applier needs from the running bot. */
export interface RegistryHost {
  /** Every bot it runs, .env and automatic. */
  bots(): CopyBotConfig[];
  /** The runtime on/off switch (module_copy<N>), as /copy<N> on|off. */
  setEnabled(id: number, on: boolean): void;
  /** Start the weekly review of one category in the background; absent where it cannot be started. */
  runReview?(actor: string, category: ReviewCategory): ControlOutcome;
  /** The bot's runtime switch, as /status reports it. */
  isEnabled?(id: number): boolean;
  /** Put a confirmed live portfolio change into the running bot (null = remove that portfolio). */
  setLiveTarget?(bot: number, wallet: string, category: MarketCategory | null, change: { gates: TargetSettings; label: string } | null): void;
  /**
   * DM the admins a request's confirmation buttons. False (or absent) when
   * nobody can be asked: the request is then rejected rather than left
   * waiting for no one.
   */
  requestApproval?(item: ControlItem, nonce: string, notice: Notice): boolean;
  /** Where add_candidate reads review reports; docs/reviews when unset (the self-test points it elsewhere). */
  reviewsDir?: string;
  /** MARKET_SCOPE, which a bot without its own SCOPE follows. */
  marketScope?: MarketScope;
}

export interface ControlOutcome {
  status: 'applied' | 'rejected' | 'awaiting';
  /** One line, for the log, the control queue and the dashboard. */
  result: string;
  /** The Telegram message (notice.ts): bot, portfolio, before → after. Absent = a generic one from `result`. */
  notice?: Notice;
}

const statusName = (s: string): string => (s === 'active' ? 'Active' : s === 'paused' ? 'Paused' : s === 'retired' ? 'Retired' : s);

/** The request's reason, unless it only repeats who sent it (the footer says that). */
const reasonNote = (reason: string): string[] => (reason && !/^from the dashboard by /.test(reason) ? [`Reason: ${reason}`] : []);

/** A live portfolio for a notice: its mark and stored label when it has them. */
export function livePortfolioRef(store: Store, bot: number, wallet: string, category: MarketCategory | null, label = ''): string {
  const mark = store.getLivePortfolio(bot, wallet, category ?? '')?.mark ?? null;
  const stored = store.listLiveTargets().find((r) => r.bot === bot && r.wallet === wallet && (r.category ?? '') === (category ?? ''))?.label;
  return portfolioRef({ wallet, category, label: label || stored || '', mark });
}

/** A paper bot's gates for a notice. */
const paperGates = (min: number, cap: number): string => `min ${noticeUsd(min)} · slip ${cap}¢`;

/** One live gate set, field by field, for a before → after notice. */
function gateChanges(before: TargetSettings | undefined, after: TargetSettings, defaults: CopyBotConfig): NoticeChangeRow[] {
  const show = (g: TargetSettings | undefined, key: keyof TargetSettings): string => {
    const own = g?.[key];
    const v = own ?? (key === 'minCopyUsd' ? defaults.minCopyUsd : key === 'maxSlippageCents' ? defaults.maxSlippageCents : key === 'sizeUsd' ? defaults.sizeUsd : key === 'maxBuyPrice' ? defaults.maxBuyPrice : undefined);
    const tag = own === undefined ? ' (bot)' : '';
    if (v === undefined) return 'none';
    if (key === 'maxSlippageCents') return `${v}¢${tag}`;
    if (key === 'maxBuyPrice') return `${noticeCents(v as number)}${tag}`;
    return `${noticeUsd(v as number)}${tag}`;
  };
  const rows: Array<[string, keyof TargetSettings]> = [
    ['Min copy', 'minCopyUsd'],
    ['Slippage', 'maxSlippageCents'],
    ['Size', 'sizeUsd'],
    ['Max price', 'maxBuyPrice'],
  ];
  const out = rows.map(([label, key]) => ({ label, from: before ? show(before, key) : '', to: show(after, key) }));
  // The order type: `usd` buys the size in dollars at market, `share` posts a
  // limit order for at least the market's minimum shares.
  const mode = (g?: TargetSettings) => (g?.sizeMode ? g.sizeMode : `${defaults.sizeMode} (bot)`);
  out.splice(3, 0, { label: 'Mode', from: before ? mode(before) : '', to: mode(after) });
  // How its positions are left: sell999 rests a 99.9c sell on each (exit999.ts).
  const exit = (g?: TargetSettings) => (g?.exitMode ? exitLabel(g.exitMode) : `${exitLabel(defaults.exitMode)} (bot)`);
  out.push({ label: 'Sell mode', from: before ? exit(before) : '', to: exit(after) });
  // Which market types it copies (market-filter.ts); shown only when one side has a filter.
  if (before?.markets || after.markets || defaults.markets) {
    const m = (g?: TargetSettings) =>
      g?.markets ? formatMarketFilter(g.markets) : defaults.markets ? `${formatMarketFilter(defaults.markets)} (bot)` : 'all';
    out.push({ label: 'Markets', from: before ? m(before) : '', to: m(after) });
  }
  // When it buys relative to kickoff (entry-timing.ts); shown only when it is not "any time" throughout.
  const botWhen = botTiming(defaults);
  if (before?.timing || after.timing || botWhen !== 'any') {
    const w = (g?: TargetSettings) => (g?.timing ? entryTimingLabel(g.timing) : `${entryTimingLabel(botWhen)} (bot)`);
    out.push({ label: 'Timing', from: before ? w(before) : '', to: w(after) });
  }
  // Which leagues it copies (league-filter.ts); shown only when one side has a filter.
  if (before?.leagues || after.leagues || defaults.leagues) {
    const l = (g?: TargetSettings) =>
      g?.leagues ? formatLeagueFilter(g.leagues) : defaults.leagues ? `${formatLeagueFilter(defaults.leagues)} (bot)` : 'all';
    out.push({ label: 'Leagues', from: before ? l(before) : '', to: l(after) });
  }
  if (before?.dailySpendLimitUsd !== undefined || after.dailySpendLimitUsd !== undefined) {
    const d = (g?: TargetSettings) => (g?.dailySpendLimitUsd === undefined ? 'none' : noticeUsd(g.dailySpendLimitUsd));
    out.push({ label: 'Daily limit', from: before ? d(before) : '', to: d(after) });
  }
  return out;
}
type NoticeChangeRow = { label: string; from: string; to: string };

/** E-1000, S-4000, W-6000, C-7000 for automatic bots; the bare number otherwise. */
export function slotCode(id: number): string {
  const r = autoRange(id);
  return r ? `${r.letter}-${id}` : String(id);
}

const ADDRESS_RE = /^0x[0-9a-f]{40}$/;
const LABEL_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function applyControl(store: Store, host: RegistryHost, item: ControlItem, now = Date.now()): ControlOutcome {
  const reject = (result: string): ControlOutcome => ({ status: 'rejected', result });
  const p = item.payload;
  const reason = str(p.reason).slice(0, 500);

  if (item.kind === 'add_paper') {
    return addPaper(store, host, item.actor, {
      category: str(p.category),
      wallet: str(p.wallet),
      label: str(p.label),
      min: num(p.minCopyUsd),
      cap: num(p.maxSlippageCents),
      reason,
      requestId: item.id,
    }, now);
  }

  if (item.kind === 'add_candidate') {
    const id = str(p.review);
    if (!REVIEW_FILE.test(`${id}.json`)) return reject(`"${id}" is not a review run`);
    const wallet = str(p.wallet).toLowerCase();
    if (!ADDRESS_RE.test(wallet)) return reject(`"${str(p.wallet)}" is not a wallet address`);
    const dir = host.reviewsDir ?? REVIEWS_DIR;
    let raw: RawReview;
    try {
      raw = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')) as RawReview;
    } catch {
      return reject(`review ${id} cannot be read`);
    }
    const subject = (raw.subjects ?? []).find((x) => x.kind === 'candidate' && x.wallet.toLowerCase() === wallet);
    if (!subject) return reject(`${wallet} is not a candidate of review ${id}`);
    const g = subject.suggested;
    if (!g || !Number.isFinite(g.minUsd) || !Number.isFinite(g.cap)) {
      return reject(`review ${id} found no gates for ${wallet} (no profitable slippage cap) - nothing to copy it with`);
    }
    const prefix = reviewPrefix(store, id, reviewKind(id, raw.run), raw.subjects ?? []);
    // A candidate is stored under its Polymarket name, or the address's start when it has none.
    const category = reviewCategory(id, raw.run);
    const label = labelFor(prefix, subject.leagueMix ?? '', subject.label ?? '', wallet, category);
    const graded = `grade ${subject.letter ?? '?'} (${subject.proposal.action}): ${subject.proposal.reasons.join('; ')}`;
    return addPaper(store, host, item.actor, {
      category,
      wallet,
      label,
      min: g.minUsd,
      cap: g.cap,
      reason: `${reviewMark(id)} ${graded} · ${reason}`.slice(0, 500),
      requestId: item.id,
      grade: `${subject.letter ?? "?"} · ${subject.proposal.reasons.join("; ")}`,
    }, now);
  }

  if (item.kind === 'set_status') {
    const id = num(p.bot);
    const status = str(p.status) as BotStatus;
    if (id === null) return reject('bot must be a number');
    if (!BOT_STATUSES.includes(status)) return reject(`status must be one of ${BOT_STATUSES.join(', ')}`);
    if (isLiveSlot(id)) return reject(`bot ${id} is live - live bots change only with the user's approval`);
    const auto = store.listAutoBots().find((b) => b.id === id);
    if (auto) {
      if (auto.status === status) return reject(`${slotCode(id)} is already ${status}`);
      if (auto.status === 'retired') return reject(`${slotCode(id)} is retired - reinstating one is a decision for the user`);
      store.updateAutoBot(id, { status, reason }, now);
      // The runtime switch follows, so a restart in between cannot undo it.
      store.setModuleEnabled(`copy${id}`, status === 'active');
      store.addRegistryEvent({ bot: id, wallet: auto.wallet, action: status, detail: reason, actor: item.actor }, now);
      return {
        status: 'applied',
        result: `${slotCode(id)} ${auto.label}: ${auto.status} → ${status}`,
        notice: {
          icon: ({ active: '▶️', paused: '⏸', retired: '🗄' })[status],
          title: ({ active: 'Paper bot resumed', paused: 'Paper bot paused', retired: 'Paper bot retired' })[status],
          bot: botRef({ id, label: auto.label, paper: true }),
          changes: [{ label: 'Status', from: statusName(auto.status), to: statusName(status) }],
          fields: [
            { label: 'Wallet', value: auto.wallet },
            { label: 'Category', value: categoryName(auto.category) },
          ],
          notes: [
            status === 'retired' ? 'It stops for good; its number and history are kept.' : status === 'paused' ? 'No new paper buys; open positions settle as usual.' : '',
            ...reasonNote(reason),
          ],
          footer: requestFooter(item.actor, item.id),
        },
      };
    }
    const manual = host.bots().find((b) => b.id === id);
    if (!manual) return reject(`no bot ${id}`);
    if (!manual.paper) return reject(`bot ${id} is live`);
    const wasOn = host.isEnabled?.(id);
    host.setEnabled(id, status === 'active');
    store.addRegistryEvent({ bot: id, wallet: manual.wallets.join(','), action: status, detail: reason, actor: item.actor }, now);
    return {
      status: 'applied',
      result: `bot ${id} ${manual.label}: ${status === 'active' ? 'on' : 'off'} (${status})`,
      notice: {
        icon: ({ active: '▶️', paused: '⏸', retired: '🗄' })[status],
        title: ({ active: 'Paper bot resumed', paused: 'Paper bot paused', retired: 'Paper bot retired' })[status],
        bot: botRef(manual),
        changes: [{ label: 'Status', from: wasOn === undefined ? '—' : wasOn ? 'Active' : 'Paused', to: status === 'active' ? 'Active' : 'Paused' }],
        notes: reasonNote(reason),
        footer: requestFooter(item.actor, item.id),
      },
    };
  }

  if (item.kind === 'regate') {
    const id = num(p.bot);
    if (id === null) return reject('bot must be a number');
    const auto = store.listAutoBots().find((b) => b.id === id);
    if (!auto) return reject(`bot ${id} is not an automatic bot - .env bots are re-gated in .env`);
    if (auto.status === 'retired') return reject(`${slotCode(id)} is retired`);
    const min = num(p.minCopyUsd);
    const cap = num(p.maxSlippageCents);
    if (min === null || min < 0 || min > 1_000_000) return reject('minCopyUsd must be 0-1,000,000');
    if (cap === null || cap < 0 || cap > 100) return reject('maxSlippageCents must be 0-100');
    if (min === auto.minCopyUsd && cap === auto.maxSlippageCents) return reject(`${slotCode(id)} already runs min ${min} / ${cap}¢`);
    store.updateAutoBot(id, { minCopyUsd: min, maxSlippageCents: cap }, now);
    const detail = `min ${auto.minCopyUsd} / ${auto.maxSlippageCents}¢ → ${min} / ${cap}¢ · ${reason}`;
    store.addRegistryEvent({ bot: id, wallet: auto.wallet, action: 'regated', detail, actor: item.actor }, now);
    return {
      status: 'applied',
      result: `${slotCode(id)} ${auto.label}: ${detail}`,
      notice: {
        icon: '🔧',
        title: 'Paper bot re-gated',
        bot: botRef({ id, label: auto.label, paper: true }),
        changes: [
          { label: 'Min copy', from: noticeUsd(auto.minCopyUsd), to: noticeUsd(min) },
          { label: 'Slippage', from: `${auto.maxSlippageCents}¢`, to: `${cap}¢` },
        ],
        fields: [{ label: 'Wallet', value: auto.wallet }],
        notes: reasonNote(reason),
        footer: requestFooter(item.actor, item.id),
      },
    };
  }

  // An automatic paper bot's own max buy price, or null back to the shared one.
  // Paper only: a live target's cap goes through live_set and Telegram.
  if (item.kind === 'set_max_price') {
    const id = num(p.bot);
    if (id === null) return reject('bot must be a number');
    if (isLiveSlot(id)) return reject(`bot ${id} is live - a live target's max price is set with live_set`);
    const auto = store.listAutoBots().find((b) => b.id === id);
    if (!auto) return reject(`bot ${id} is not an automatic bot - .env bots set COPY${id}_MAX_BUY_PRICE in .env`);
    if (auto.status === 'retired') return reject(`${slotCode(id)} is retired`);
    const raw = p.maxBuyPrice;
    const price = raw === null ? null : num(raw);
    if (raw !== null && (price === null || price < 0.01 || price > 1)) return reject('maxBuyPrice must be 0.01-1, or null for the shared one');
    if (price === auto.maxBuyPrice) return reject(`${slotCode(id)} already runs ${price === null ? 'the shared max price' : `max price ${Math.round(price * 100)}¢`}`);
    store.setAutoBotMaxBuy(id, price, now);
    const show = (v: number | null) => (v === null ? 'shared' : `${Math.round(v * 100)}¢`);
    const detail = `max price ${show(auto.maxBuyPrice)} → ${show(price)} · ${reason}`;
    store.addRegistryEvent({ bot: id, wallet: auto.wallet, action: 'max_price', detail, actor: item.actor }, now);
    const running = host.bots().find((b) => b.id === id)?.maxBuyPrice;
    const was = auto.maxBuyPrice !== null ? noticeCents(auto.maxBuyPrice) : running !== undefined ? `${noticeCents(running)} (shared)` : 'shared';
    return {
      status: 'applied',
      result: `${slotCode(id)} ${auto.label}: ${detail}`,
      notice: {
        icon: '🔧',
        title: 'Paper bot max price changed',
        bot: botRef({ id, label: auto.label, paper: true }),
        changes: [{ label: 'Max price', from: was, to: price === null ? 'shared' : noticeCents(price) }],
        fields: [{ label: 'Wallet', value: auto.wallet }],
        notes: [price === null ? 'Back on the shared MAX_BUY_PRICE.' : `Buys above ${noticeCents(price)} are skipped.`, ...reasonNote(reason)],
        footer: requestFooter(item.actor, item.id),
      },
    };
  }

  // An automatic paper bot's own market filter (market-filter.ts), or null back
  // to every market. Paper only: a live portfolio's goes through live_set and
  // Telegram, and a confirmed one is copied onto its twin (syncPaperTwinGates).
  if (item.kind === 'set_markets') {
    const id = num(p.bot);
    if (id === null) return reject('bot must be a number');
    if (isLiveSlot(id)) return reject(`bot ${id} is live - a live portfolio's markets are set with live_set`);
    const auto = store.listAutoBots().find((b) => b.id === id);
    if (!auto) return reject(`bot ${id} is not an automatic bot - .env bots set COPY${id}_MARKETS in .env`);
    if (auto.status === 'retired') return reject(`${slotCode(id)} is retired`);
    const raw = p.markets;
    let next: string | null = null;
    if (raw !== null && raw !== undefined && str(raw).trim() !== '') {
      const f = parseMarketFilter(str(raw));
      if (typeof f === 'string') return reject(f);
      next = formatMarketFilter(f);
    }
    if (next === (auto.markets ?? null)) return reject(`${slotCode(id)} already copies ${next ? `markets ${next}` : 'every market'}`);
    store.setAutoBotMarkets(id, next, now);
    const show = (v: string | null) => v ?? 'all';
    const detail = `markets ${show(auto.markets)} → ${show(next)} · ${reason}`;
    store.addRegistryEvent({ bot: id, wallet: auto.wallet, action: 'markets', detail, actor: item.actor }, now);
    return {
      status: 'applied',
      result: `${slotCode(id)} ${auto.label}: ${detail}`,
      notice: {
        icon: '🔧',
        title: 'Paper bot market filter changed',
        bot: botRef({ id, label: auto.label, paper: true }),
        changes: [{ label: 'Markets', from: show(auto.markets), to: show(next) }],
        fields: [{ label: 'Wallet', value: auto.wallet }],
        notes: [next ? `Buys outside ${next} are skipped.` : 'Copies every market again.', ...reasonNote(reason)],
        footer: requestFooter(item.actor, item.id),
      },
    };
  }

  if (item.kind === 'live_stop') {
    const only =p.bot === undefined || p.bot === null ? null : num(p.bot);
    const live = host.bots().filter((b) => !b.paper && (only === null || b.id === only));
    if (live.length === 0) return reject(only === null ? 'there is no live bot' : `bot ${String(p.bot)} is not a live bot`);
    for (const b of live) {
      host.setEnabled(b.id, false);
      store.addRegistryEvent({ bot: b.id, wallet: b.wallets.join(','), action: 'live stopped', detail: reason, actor: item.actor }, now);
    }
    return {
      status: 'applied',
      result: `live buying stopped: ${live.map((b) => `${b.id} ${b.label}`).join(', ')} - open positions are held`,
      notice: {
        icon: '🛑',
        title: live.length === 1 ? 'Live buying stopped' : `Live buying stopped on ${live.length} bots`,
        bot: live.map((b) => botRef(b)).join('\n'),
        changes: [{ label: 'Status', from: 'Buying', to: 'Stopped' }],
        notes: ['Open positions are held to resolution; paper bots keep running.', 'Resume from the dashboard (Telegram confirmation).', ...reasonNote(reason)],
        footer: requestFooter(item.actor, item.id),
      },
    };
  }

  if (item.kind === 'live_remove') {
    const bot = liveBot(host, p.bot);
    if (typeof bot === 'string') return reject(bot);
    const port = namedPortfolio(bot, p);
    if (typeof port === 'string') return reject(port);
    const { wallet, key, category } = port;
    if (livePortfolios(bot, host.marketScope ?? 'both').length === 1) return reject(`${portName(port)} is bot ${bot.id}'s last target - stop the bot instead`);
    if (!host.setLiveTarget) return reject('this process cannot change live targets');
    const wasPaused = isTargetPaused(bot, key);
    const removedRef = livePortfolioRef(store, bot.id, wallet, category);
    store.upsertLiveTarget({ bot: bot.id, wallet, category: category ?? '', label: '', gates: {}, status: 'removed', actor: item.actor, controlId: item.id }, now);
    host.setLiveTarget(bot.id, wallet, category, null);
    // Re-adding it later starts unpaused, through its own confirmation.
    store.setTargetPaused(bot.id, wallet, category ?? '', false);
    bot.pausedTargets.delete(key);
    store.addRegistryEvent(
      { bot: bot.id, wallet, action: 'live target removed', detail: `${category ? `${category} portfolio · ` : ''}open positions held · ${reason}`, actor: item.actor },
      now,
    );
    return {
      status: 'applied',
      result: `bot ${bot.id}: ${portName(port)} removed - no new buys from it; its open positions are held`,
      notice: {
        icon: '🗑',
        title: 'Live portfolio removed',
        bot: botRef(bot),
        portfolio: removedRef,
        changes: [{ label: 'Status', from: wasPaused ? 'Paused' : 'Active', to: 'Removed' }],
        fields: [{ label: 'Wallet', value: wallet }],
        notes: ['No new buys from it; its open positions are held.', ...reasonNote(reason)],
        footer: requestFooter(item.actor, item.id),
      },
    };
  }

  // One target of a live bot stops buying; the others go on. Applies at once,
  // like a stop - it only reduces exposure. The last target can be paused too
  // (unlike removed): the bot then simply buys nothing.
  if (item.kind === 'live_pause') {
    const bot = liveBot(host, p.bot);
    if (typeof bot === 'string') return reject(bot);
    const port = namedPortfolio(bot, p);
    if (typeof port === 'string') return reject(port);
    const { wallet, key, category } = port;
    if (isTargetPaused(bot, key)) return reject(`${portName(port)} is already paused on bot ${bot.id}`);
    store.setTargetPaused(bot.id, wallet, category ?? '', true, item.actor, reason, now);
    bot.pausedTargets.add(key);
    store.addRegistryEvent(
      { bot: bot.id, wallet, action: 'live target paused', detail: `${category ? `${category} portfolio · ` : ''}open positions held · ${reason}`, actor: item.actor },
      now,
    );
    return {
      status: 'applied',
      result: `bot ${bot.id}: ${portName(port)} paused - no new buys from it; its gates and open positions are kept`,
      notice: {
        icon: '⏸',
        title: 'Live portfolio paused',
        bot: botRef(bot),
        portfolio: livePortfolioRef(store, bot.id, wallet, category),
        changes: [{ label: 'Status', from: 'Active', to: 'Paused' }],
        fields: [{ label: 'Wallet', value: wallet }],
        notes: ['No new buys from it; its gates and open positions are kept. Resuming needs a Telegram confirmation.', ...reasonNote(reason)],
        footer: requestFooter(item.actor, item.id),
      },
    };
  }

  // Fav is preference metadata only: apply at once, no Telegram confirmation.
  if (item.kind === 'live_fav') {
    const bot = liveBot(host, p.bot);
    if (typeof bot === 'string') return reject(bot);
    const port = namedPortfolio(bot, p);
    if (typeof port === 'string') return reject(port);
    const { wallet } = port;
    const cat = port.category ?? '';
    const fav = clampFav(num(p.fav));
    if (fav === null) return reject('fav must be an integer 0-13 (0…5 stars, then big★1–3)');
    store.ensureLivePortfolio(bot.id, wallet, cat, now);
    const before = store.getLivePortfolio(bot.id, wallet, cat)?.fav ?? 0;
    if (before === fav) return reject(`${portName(port)} is already fav ${fav}`);
    if (!store.setLiveFav(bot.id, wallet, cat, fav, now)) return reject(`no portfolio row for ${portName(port)}`);
    store.addRegistryEvent(
      { bot: bot.id, wallet, action: 'live fav', detail: `${cat ? `${cat} · ` : ''}${before} → ${fav}${reason ? ` · ${reason}` : ''}`, actor: item.actor },
      now,
    );
    return {
      status: 'applied',
      result: `bot ${bot.id}: ${formatMark(store.getLivePortfolio(bot.id, wallet, cat)!.mark)} fav ${before} → ${fav}`,
    };
  }

  if (item.kind === 'live_set' || item.kind === 'live_resume') {
    const check = item.kind === 'live_set' ? checkLiveSet(host, p) : checkLiveResume(host, p);
    if (typeof check === 'string') return reject(check);
    // One open confirmation per target: on 2026-11-04 the same scope change
    // for 6918 was sent twice, five minutes apart, and both DMs waited.
    const twin = waitingFor(store, item, check, now);
    if (twin) return reject(`request #${twin.id} for the same ${check.wallet ? 'target' : 'bot'} is still waiting for a Telegram confirmation`);
    if (!host.requestApproval) return reject('this process cannot ask for a Telegram confirmation');
    const nonce = randomBytes(8).toString('hex');
    const expiresAt = now + APPROVAL_TTL_MS;
    const result = `waiting for an admin to confirm in Telegram (until ${new Date(expiresAt).toISOString().slice(11, 16)} UTC)`;
    store.awaitControl(item.id, nonce, expiresAt, result);
    if (!host.requestApproval(item, nonce, describeLive(store, host, item, check, now))) {
      store.decideApproval(item.id, 'nobody', now);
      return reject('no admin can be asked - set TELEGRAM_ADMIN_IDS and DM the bot once');
    }
    return { status: 'awaiting', result };
  }

  if (item.kind === 'run_review') {
    if (!host.runReview) return reject('this process cannot start the review');
    const lock = reviewLock(store);
    if (lock) return reject(`a review is already running (pid ${lock.pid}, started by ${lock.actor})`);
    // One category per run; a request from before the sports review named none.
    const category = p.category === undefined ? 'esports' : str(p.category);
    if (category !== 'esports' && category !== 'sports') return reject(`category must be esports or sports, got "${str(p.category)}"`);
    return host.runReview(item.actor, category);
  }

  return reject(`unknown request "${item.kind}"`);
}

/** A new automatic paper bot - add_paper (the weekly review) and add_candidate (the dashboard). */
function addPaper(
  store: Store,
  host: RegistryHost,
  actor: string,
  req: { category: string; wallet: string; label: string; min: number | null; cap: number | null; reason: string; requestId?: number; grade?: string },
  now: number,
): ControlOutcome {
  const reject = (result: string): ControlOutcome => ({ status: 'rejected', result });
  const { category } = req;
  const block = autoBlock(category);
  if (!block) return reject(`unknown category "${category}" - one of ${AUTO_RANGES.map((r) => r.category).join(', ')}`);
  const wallet = req.wallet.toLowerCase();
  if (!ADDRESS_RE.test(wallet)) return reject(`"${req.wallet}" is not a wallet address`);
  const label = req.label.toLowerCase();
  if (!LABEL_RE.test(label)) return reject(`label "${req.label}" must be 3-48 of a-z, 0-9 and -`);
  const { min, cap, reason } = req;
  if (min === null || min < 0 || min > 1_000_000) return reject('minCopyUsd must be 0-1,000,000');
  if (cap === null || cap < 0 || cap > 100) return reject('maxSlippageCents must be 0-100');
  // One bot per wallet and category: a second would double-count its signals.
  // Another category's bot is no obstacle - an E- and an S- bot on one wallet
  // copy different markets (user, 2026-11-16).
  const auto = store.listAutoBots().find((b) => b.wallet === wallet && b.category === category && b.status === 'active');
  if (auto) return reject(`${wallet} is already copied by ${slotCode(auto.id)} ${auto.label}`);
  const manual = host
    .bots()
    .find((b) => b.paper && !isLiveSlot(b.id) && !autoRange(b.id) && b.enabled && b.wallets.includes(wallet) && slotCategory(b.id) === category);
  if (manual) return reject(`${wallet} is already copied by bot ${manual.id} ${manual.label}`);
  const id = store.insertAutoBot({ category, wallet, label, minCopyUsd: min, maxSlippageCents: cap, status: 'active', reason }, block, now);
  if (id === null) return reject(`the ${category} block ${block.first}-${block.last} is full`);
  store.setModuleEnabled(`copy${id}`, true);
  store.addRegistryEvent({ bot: id, wallet, action: 'added', detail: `min ${min} / ${cap}¢ · ${reason}`, actor }, now);
  return {
    status: 'applied',
    result: `added ${slotCode(id)} ${label} (paper, min ${min} / ${cap}¢)`,
    notice: {
      icon: '🆕',
      title: 'New paper bot',
      bot: botRef({ id, label, paper: true }),
      changes: [{ label: 'Status', from: 'Not copied', to: 'Active (paper)' }],
      fields: [
        { label: 'Wallet', value: wallet },
        { label: 'Category', value: categoryName(category) },
        { label: 'Gates', value: paperGates(min, cap) },
        ...(req.grade ? [{ label: 'Grade', value: req.grade }] : []),
      ],
      footer: requestFooter(actor, req.requestId),
    },
  };
}

/** Put in an added bot's reason, so later adds from the same run find its prefix. */
const reviewMark = (id: string): string => `[review ${id}]`;

/**
 * The label prefix of a review run (m01, a02, ...), so a candidate added from
 * its report later is named with the bots that run added. Found through those
 * bots' current labels (by wallet - so a rename such as 13th- → m01- of
 * 2026-10-29 carries over), else a bot added from the report before; a run that
 * added nothing gets the next number of its kind, the same as a new run.
 */
export function reviewPrefix(store: Store, id: string, kind: ReviewKind, subjects: { kind: string; wallet: string; proposal?: { action: string }; queued?: number | null }[]): string {
  const auto = store.listAutoBots();
  const prefixOf = (label: string): string | null => /^([am]\d{2,})-/.exec(label)?.[1] ?? null;
  const added = new Set(
    subjects.filter((x) => x.kind === 'candidate' && x.proposal?.action === 'ADD' && x.queued != null).map((x) => x.wallet.toLowerCase()),
  );
  const mark = reviewMark(id);
  for (const b of auto) {
    const pre = prefixOf(b.label);
    if (pre && (added.has(b.wallet) || b.reason.startsWith(mark))) return pre;
  }
  return runPrefix(kind, auto.map((b) => b.label));
}

// ── live: the approval flow ───────────────────────────────────────────────

/** How long a live request waits for its Telegram confirmation. */
export const APPROVAL_TTL_MS = 30 * 60_000;

/** The DM buttons' callback data: `lv:<request>:<nonce>:y|n` (Telegram allows 64 bytes). */
export function approvalCallback(controlId: number, nonce: string, approve: boolean): string {
  return `lv:${controlId}:${nonce}:${approve ? 'y' : 'n'}`;
}

export function parseApprovalCallback(data: string): { controlId: number; nonce: string; approve: boolean } | null {
  const m = /^lv:(\d{1,12}):([0-9a-f]{16}):([yn])$/.exec(data);
  return m ? { controlId: Number(m[1]), nonce: m[2]!, approve: m[3] === 'y' } : null;
}

interface LiveSetCheck {
  kind: 'live_set';
  bot: CopyBotConfig;
  wallet: string;
  /** The portfolio set: this wallet in this category (one category per live portfolio). */
  category: MarketCategory;
  key: string;
  label: string;
  gates: TargetSettings;
  /** The portfolio's gates now; undefined = a new portfolio. */
  before?: TargetSettings;
}
interface LiveResumeCheck {
  kind: 'live_resume';
  bot: CopyBotConfig;
  /** Set: resume this one paused portfolio. Unset: the whole bot (after a stop). */
  wallet?: string;
  category?: MarketCategory | null;
  key?: string;
}

/** A live portfolio a request names. */
interface NamedPortfolio {
  wallet: string;
  /** null = a portfolio of no category (a target from before 2026-11-16). */
  category: MarketCategory | null;
  key: string;
}

const portName = (p: { wallet: string; category?: MarketCategory | null }): string => `${p.wallet}${p.category ? ` (${p.category})` : ''}`;

/**
 * The portfolio a live request names: `wallet` and `category`. Without a
 * category - a request from before portfolios had one, or a wallet-wide tool -
 * the wallet's only portfolio on the bot; refused when it has two, since a
 * pause or removal must not guess which.
 */
function namedPortfolio(bot: CopyBotConfig, p: Record<string, unknown>): NamedPortfolio | string {
  const wallet = str(p.wallet).toLowerCase();
  if (!bot.wallets.includes(wallet)) return `${wallet} is not a target of bot ${bot.id}`;
  const keys = walletPortfolios(bot, wallet);
  const raw = p.category === undefined || p.category === null || p.category === '' ? null : str(p.category).toLowerCase();
  if (raw !== null && !(MARKET_CATEGORIES as readonly string[]).includes(raw)) {
    return `category must be one of ${MARKET_CATEGORIES.join(', ')}, got "${str(p.category)}"`;
  }
  const one = (key: string): NamedPortfolio => ({ wallet, category: parseTargetKey(key).category, key });
  if (raw === null) {
    if (keys.length > 1) {
      return `${wallet} is ${keys.length} portfolios on bot ${bot.id} (${keys.map((k) => parseTargetKey(k).category ?? 'all').join(', ')}) - name the category`;
    }
    return one(keys[0]!);
  }
  const exact = targetKey(wallet, raw as MarketCategory);
  if (keys.includes(exact)) return one(exact);
  // A portfolio of no category covers every category of its bot.
  if (keys.length === 1 && !keys[0]!.includes(':')) return one(keys[0]!);
  return `${wallet} has no ${raw} portfolio on bot ${bot.id}`;
}

function liveBot(host: RegistryHost, raw: unknown): CopyBotConfig | string {
  const id = num(raw);
  if (id === null) return 'bot must be a number';
  const bot = host.bots().find((b) => b.id === id);
  if (!bot) return `no bot ${id}`;
  if (bot.paper || !isLiveSlot(id)) return `bot ${id} is not a live bot`;
  return bot;
}

/** Gates in the COPY<N>_TARGET_ spelling (min, slip, size, maxbuy, daily, scope, mode, exit), checked against its ranges. */
export function parseTargetGates(raw: unknown): TargetSettings | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'gates must be an object such as {"min": 100, "slip": 2}';
  const out: TargetSettings = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (name.toLowerCase() === 'scope') {
      const scope = parseTargetScope(str(value));
      if (typeof scope === 'string') return scope;
      out.scope = scope;
      continue;
    }
    if (name.toLowerCase() === 'mode') {
      const mode = parseTargetSizeMode(str(value));
      if (!mode) return `mode must be ${SIZE_MODES.join(' or ')}`;
      out.sizeMode = mode;
      continue;
    }
    if (name.toLowerCase() === 'exit') {
      const exit = parseTargetExitMode(str(value));
      if (!exit) return `exit must be ${EXIT_MODES.join(', ')}`;
      out.exitMode = exit;
      continue;
    }
    const field = TARGET_FIELDS[name.toLowerCase()];
    if (name.toLowerCase() === 'markets') {
      // Empty / null = every market, so the dashboard can clear a filter.
      if (value === null || value === undefined || str(value).trim() === '') continue;
      const markets = parseMarketFilter(str(value));
      if (typeof markets === 'string') return markets;
      out.markets = markets;
      continue;
    }
    if (name.toLowerCase() === 'timing') {
      // Empty / null = the bot's timing, so the dashboard can clear one.
      if (value === null || value === undefined || str(value).trim() === '') continue;
      const timing = parseEntryTiming(str(value));
      if (!timing) return `timing must be ${ENTRY_TIMINGS.join(', ')}`;
      out.timing = timing;
      continue;
    }
    if (name.toLowerCase() === 'leagues') {
      // Empty / null = every league, so the dashboard can clear a filter.
      if (value === null || value === undefined || str(value).trim() === '') continue;
      const leagues = parseLeagueFilter(str(value));
      if (typeof leagues === 'string') return leagues;
      out.leagues = leagues;
      continue;
    }
    if (!field) return `unknown gate "${name}" - use ${Object.keys(TARGET_FIELDS).join(', ')}, scope, mode, exit, markets, timing, leagues`;
    const n = num(value);
    if (n === null || n < field.min || n > field.max) return `${name} must be between ${field.min} and ${field.max}`;
    out[field.key] = n;
  }
  // The graded pair is never left to the bot's defaults: a target is copied on
  // the cap its own grade picked (CLAUDE.md, the 90% rule).
  if (out.minCopyUsd === undefined || out.maxSlippageCents === undefined) return 'gates need at least min and slip';
  return out;
}

/** TargetSettings back in the COPY<N>_TARGET_ spelling. */
export function gatesByName(g: TargetSettings): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  for (const [name, f] of Object.entries(TARGET_FIELDS)) if (g[f.key] !== undefined) out[name] = g[f.key]!;
  if (g.scope?.length) out.scope = formatTargetScope(g.scope);
  if (g.sizeMode) out.mode = g.sizeMode;
  if (g.exitMode) out.exit = g.exitMode;
  if (g.markets?.length) out.markets = formatMarketFilter(g.markets);
  if (g.timing) out.timing = g.timing;
  if (g.leagues?.length) out.leagues = formatLeagueFilter(g.leagues);
  return out;
}

export function formatGates(g: TargetSettings): string {
  return Object.entries(gatesByName(g))
    .map(([name, v]) => `${name} ${v}${name === 'slip' ? '¢' : ''}`)
    .join(' · ');
}

const sameGates = (a: TargetSettings, b: TargetSettings): boolean =>
  Object.values(TARGET_FIELDS).every((f) => a[f.key] === b[f.key]) &&
  formatTargetScope(a.scope ?? []) === formatTargetScope(b.scope ?? []) &&
  a.sizeMode === b.sizeMode &&
  a.exitMode === b.exitMode &&
  sameMarketFilter(a.markets, b.markets) &&
  a.timing === b.timing &&
  sameLeagueFilter(a.leagues, b.leagues);

function checkLiveSet(host: RegistryHost, p: Record<string, unknown>): LiveSetCheck | string {
  const bot = liveBot(host, p.bot);
  if (typeof bot === 'string') return bot;
  const wallet = str(p.wallet).toLowerCase();
  if (!ADDRESS_RE.test(wallet)) return `"${str(p.wallet)}" is not a wallet address`;
  const label = str(p.label).toLowerCase();
  if (label && !LABEL_RE.test(label)) return `label "${str(p.label)}" must be 3-48 of a-z, 0-9 and -`;
  const gates = parseTargetGates(p.gates);
  if (typeof gates === 'string') return gates;
  // One category per live portfolio (user, 2026-11-16): a wallet copied in
  // esports and sports is two portfolios with their own gates, each graded on
  // its own category. Named by `category`; a request from before it existed
  // names one through a single-category scope.
  const named = p.category === undefined || p.category === null || p.category === '' ? null : str(p.category).toLowerCase();
  if (named !== null && !(MARKET_CATEGORIES as readonly string[]).includes(named)) {
    return `category must be one of ${MARKET_CATEGORIES.join(', ')}, got "${str(p.category)}"`;
  }
  if (gates.scope && gates.scope.length > 1) {
    return `scope ${formatTargetScope(gates.scope)} - a live portfolio is one category; send one request per category`;
  }
  // ... or, on a bot that copies one category, that one.
  const only = host.marketScope ? copyCategories(bot, host.marketScope) : [];
  const category = (named ?? gates.scope?.[0] ?? (only.length === 1 ? only[0] : undefined)) as MarketCategory | undefined;
  if (!category) return `name the category of this portfolio (${MARKET_CATEGORIES.join(', ')})`;
  if (gates.scope && gates.scope[0] !== category) return `scope ${formatTargetScope(gates.scope)} contradicts category ${category}`;
  gates.scope = [category];
  // A portfolio only narrows the bot's scope (the copier checks the bot's
  // first), so a category outside it would be confirmed and never copied.
  if (host.marketScope) {
    const has = copyCategories(bot, host.marketScope);
    if (!has.includes(category)) return `bot ${bot.id} copies ${has.join('+')} only - ${category} is outside its scope (set COPY${bot.id}_SCOPE to add it)`;
  }
  const key = targetKey(wallet, category);
  const keys = bot.wallets.includes(wallet) ? walletPortfolios(bot, wallet) : [];
  // This category's portfolio, or the wallet's unkeyed one it replaces.
  const current = keys.includes(key) ? key : keys.find((k) => !k.includes(':'));
  const before = current !== undefined ? { ...(bot.targets.get(current) ?? {}) } : undefined;
  if (before && current === key && sameGates(before, gates)) return `bot ${bot.id} already copies ${portName({ wallet, category })} with ${formatGates(gates)}`;
  return { kind: 'live_set', bot, wallet, category, key, label, gates, before };
}

function checkLiveResume(host: RegistryHost, p: Record<string, unknown>): LiveResumeCheck | string {
  const bot = liveBot(host, p.bot);
  if (typeof bot === 'string') return bot;
  if (p.wallet !== undefined && p.wallet !== null && p.wallet !== '') {
    const port = namedPortfolio(bot, p);
    if (typeof port === 'string') return port;
    if (!isTargetPaused(bot, port.key)) return `${portName(port)} is not paused on bot ${bot.id}`;
    return { kind: 'live_resume', bot, wallet: port.wallet, category: port.category, key: port.key };
  }
  if (host.isEnabled?.(bot.id)) return `bot ${bot.id} is already buying`;
  return { kind: 'live_resume', bot };
}

const usd = (v: number): string => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;

/** The DM: exactly what Confirm will do, and the paper evidence behind it (notice.ts). */
function describeLive(store: Store, host: RegistryHost, item: ControlItem, check: LiveSetCheck | LiveResumeCheck, now: number): Notice {
  const footer = `${requestFooter(item.actor, item.id)} · expires in ${APPROVAL_TTL_MS / 60_000} min`;
  if (check.kind === 'live_resume' && !check.wallet) {
    return {
      icon: '🔐',
      title: 'Confirm: resume live buying?',
      bot: botRef(check.bot),
      changes: [{ label: 'Status', from: 'Stopped', to: 'Buying' }],
      notes: ['It starts copying its targets with real money again.'],
      footer,
    };
  }
  // Read on what Confirm would copy: a live_set's category, else the portfolio's as it stands.
  const marketScope = host.marketScope ?? 'both';
  const scope = check.kind === 'live_set' ? [check.category] : liveTargetScope(check.bot, check.key!, marketScope);
  const { twin, gaps, clearedBy } = twinOf(host.bots(), store, check.wallet!, now, scope);
  const roi = twin && twin.staked > 0 ? ` · ROI ${((twin.pnl / twin.staked) * 100).toFixed(1)}%` : '';
  const twinLine = twin
    ? `${botRef({ id: twin.bot, label: twin.label, paper: true })} · ${twin.closed} closed · ${usd(twin.pnl)}${roi} · 7d ${usd(twin.recentPnl)}`
    : 'none - no paper record in this category';
  // A young twin can clear on the review's held-out week instead of the paper wait (promotionVerdict).
  const bar = gaps.length > 0 ? 'Below' : clearedBy ? `Clears on the review's grade, not yet on paper (${clearedBy})` : 'Clears';
  // Said in full, as CLAUDE.md asks of a proposal below the bar.
  const below = gaps.length === 0 ? [] : [`⚠️ BELOW THE PAPER BAR: ${gaps.join(', ')}`];
  // Which portfolio, since one wallet can be two on the same bot.
  const category = check.kind === 'live_set' ? check.category : (check.category ?? null);
  const portfolio = livePortfolioRef(store, check.bot.id, check.wallet!, category, check.kind === 'live_set' ? check.label : '');
  if (check.kind === 'live_resume') {
    return {
      icon: '🔐',
      title: 'Confirm: resume a paused live portfolio?',
      bot: botRef(check.bot),
      portfolio,
      changes: [{ label: 'Status', from: 'Paused', to: 'Active' }],
      fields: [
        { label: 'Wallet', value: check.wallet! },
        { label: 'Gates', value: `${formatGates(check.bot.targets.get(check.key!) ?? {}) || "the bot's defaults"} (unchanged)` },
        { label: 'Paper twin', value: twinLine },
        { label: 'Paper bar', value: bar },
      ],
      notes: [...below, 'It buys again with real money.'],
      footer,
    };
  }
  const another = !check.before && walletPortfolios(check.bot, check.wallet).some((k) => check.bot.wallets.includes(check.wallet) && k !== check.key);
  const rows = gateChanges(check.before, check.gates, check.bot);
  const sync = twin
    ? `Confirm also sets ${botRef({ id: twin.bot, label: twin.label, paper: true })} to the same min / slippage (its size stays $1).`
    : 'No paper twin to sync min / slippage to.';
  return {
    icon: '🔐',
    title: check.before ? 'Confirm: change live gates?' : another ? `Confirm: add this wallet's ${check.category} portfolio?` : 'Confirm: add a live portfolio?',
    bot: botRef(check.bot),
    portfolio,
    changes: check.before ? rows : [{ label: 'Status', from: 'Not copied', to: 'Active (real money)' }],
    fields: [
      ...(check.before ? [] : rows.map((r) => ({ label: r.label, value: r.to }))),
      { label: 'Wallet', value: check.wallet },
      { label: 'Paper twin', value: twinLine },
      { label: 'Paper bar', value: bar },
    ],
    notes: [...below, sync],
    footer,
  };
}

/**
 * An admin pressed Confirm or Reject in the DM. The request is re-checked on
 * Confirm - up to 30 minutes have passed - and applied, or rejected with why.
 * `fresh: false` = a duplicate / late press on an already-finished request: the
 * toast may say so, but the alert channel must not get a second ⛔ (2026-11-12:
 * one Confirm still fired twice and posted ✅ then ⛔ together).
 */
export function decideApproval(
  store: Store,
  host: RegistryHost,
  controlId: number,
  nonce: string,
  approve: boolean,
  who: string,
  now = Date.now(),
): ControlOutcome & { item: ControlItem | null; fresh: boolean } {
  const item = store.getControl(controlId);
  const fail = (result: string, fresh = true) => ({ status: 'rejected' as const, result, item, fresh });
  if (!item || item.status !== 'awaiting') {
    // Duplicate callback after a real Confirm/Reject - say what already happened.
    if (item?.status === 'applied') return fail(`Already confirmed — ${item.result}`, false);
    if (item?.status === 'rejected') return fail(`Already rejected — ${item.result}`, false);
    if (item?.status === 'expired') return fail('Already expired — no admin confirmed in time', false);
    return fail('This request is no longer open', false);
  }
  const ap = store.getApproval(controlId);
  const given = Buffer.from(nonce);
  if (!ap || given.length !== Buffer.byteLength(ap.nonce) || !timingSafeEqual(given, Buffer.from(ap.nonce))) {
    return fail('this button does not belong to the request', false);
  }
  if (now > ap.expiresAt) {
    store.decideApproval(controlId, 'expired', now);
    store.finishControl(controlId, 'expired', 'no admin confirmed in time', now);
    return { ...fail('the request expired'), notice: requestNotice(store, host, item, '⌛', 'Live request expired', ['No admin confirmed it in time. Nothing changed.']) };
  }
  // Twin press while the first is still applying: approvals row is taken, queue still awaiting.
  if (!store.decideApproval(controlId, who, now)) return fail('Already handled — another Confirm just finished', false);

  const bot = num(item.payload.bot) ?? undefined;
  if (!approve) {
    const result = `declined in Telegram by ${who}`;
    store.finishControl(controlId, 'rejected', result, now);
    store.addRegistryEvent({ bot, wallet: str(item.payload.wallet), action: 'live declined', detail: item.kind, actor: who }, now);
    return { status: 'rejected', result, item, fresh: true, notice: requestNotice(store, host, item, '✖', 'Live request declined', ['Nothing changed.'], `declined by ${who}`) };
  }

  const reason = str(item.payload.reason).slice(0, 500);
  const check = item.kind === 'live_set' ? checkLiveSet(host, item.payload) : checkLiveResume(host, item.payload);
  if (typeof check === 'string' || (check.kind === 'live_set' && !host.setLiveTarget)) {
    const why = typeof check === 'string' ? check : 'this process cannot change live targets';
    const result = `confirmed by ${who}, but no longer valid: ${why}`;
    store.finishControl(controlId, 'rejected', result, now);
    const notice = requestNotice(store, host, item, '⛔', 'Live request not applied', [`Confirmed, but no longer valid: ${why}.`, 'Nothing changed.'], `confirmed by ${who}`);
    return { status: 'rejected', result, item, fresh: true, notice };
  }
  const actor = `${item.actor}, confirmed by ${who}`;
  if (check.kind === 'live_resume' && check.wallet) {
    // Its own pause, or a wallet-wide one from before portfolios had a category.
    const pausedAs = check.bot.pausedTargets.has(check.key!) ? check.key! : check.wallet;
    store.setTargetPaused(check.bot.id, check.wallet, parseTargetKey(pausedAs).category ?? '', false);
    check.bot.pausedTargets.delete(pausedAs);
    store.addRegistryEvent(
      { bot: check.bot.id, wallet: check.wallet, action: 'live target resumed', detail: `${check.category ? `${check.category} portfolio · ` : ''}${reason}`, actor },
      now,
    );
    const result = `bot ${check.bot.id}: ${portName(check as { wallet: string; category?: MarketCategory | null })} buying again (confirmed by ${who})`;
    store.finishControl(controlId, 'applied', result, now);
    const notice: Notice = {
      icon: '▶️',
      title: 'Live portfolio resumed',
      bot: botRef(check.bot),
      portfolio: livePortfolioRef(store, check.bot.id, check.wallet, check.category ?? null),
      changes: [{ label: 'Status', from: 'Paused', to: 'Active' }],
      fields: [{ label: 'Wallet', value: check.wallet }],
      notes: ['It buys again with real money.'],
      footer: requestFooter(actor, controlId),
    };
    return { status: 'applied', result, item, fresh: true, notice };
  }
  if (check.kind === 'live_resume') {
    host.setEnabled(check.bot.id, true);
    store.addRegistryEvent({ bot: check.bot.id, action: 'live resumed', detail: reason, actor }, now);
    const result = `bot ${check.bot.id} ${check.bot.label} buying again (confirmed by ${who})`;
    store.finishControl(controlId, 'applied', result, now);
    const notice: Notice = {
      icon: '▶️',
      title: 'Live buying resumed',
      bot: botRef(check.bot),
      changes: [{ label: 'Status', from: 'Stopped', to: 'Buying' }],
      notes: ['It copies its targets with real money again.'],
      footer: requestFooter(actor, controlId),
    };
    return { status: 'applied', result, item, fresh: true, notice };
  }
  // A gate change from Pipeline often omits the label; keep the one we already
  // stored so a restart still shows the paper twin's name.
  const stored = store.listLiveTargets().filter((r) => r.bot === check.bot.id && r.wallet === check.wallet);
  const kept = check.label || stored.find((r) => (r.category ?? '') === check.category)?.label || '';
  // The wallet's portfolio of no category, if this one replaces it (setTargetInConfig).
  const replaced = check.before !== undefined && !check.bot.targets.has(check.key) && check.bot.targets.has(check.wallet);
  store.upsertLiveTarget(
    { bot: check.bot.id, wallet: check.wallet, category: check.category, label: kept, gates: { ...check.gates }, status: 'active', actor, controlId },
    now,
  );
  if (replaced && stored.some((r) => (r.category ?? '') === '' && r.status === 'active')) {
    store.upsertLiveTarget({ bot: check.bot.id, wallet: check.wallet, category: '', label: '', gates: {}, status: 'removed', actor, controlId }, now);
  }
  // New or returning portfolio: assign a mark on first sight, keep the old one on return.
  store.ensureLivePortfolio(check.bot.id, check.wallet, check.category, now);
  host.setLiveTarget!(check.bot.id, check.wallet, check.category, { gates: check.gates, label: kept });
  const what = check.before ? 'gates changed' : 'live target added';
  const was = check.before ? ` (was ${formatGates(check.before) || 'defaults'})` : '';
  store.addRegistryEvent(
    {
      bot: check.bot.id,
      wallet: check.wallet,
      action: what,
      detail: `${check.category} portfolio · ${formatGates(check.gates)}${was}${reason ? ` · ${reason}` : ''}`,
      actor,
    },
    now,
  );
  // The twin takes the filter and timing the live portfolio actually runs: its own, else its bot's.
  const effective: TargetSettings = {
    ...check.gates,
    markets: check.gates.markets ?? check.bot.markets,
    timing: check.gates.timing ?? botTiming(check.bot),
    leagues: check.gates.leagues ?? check.bot.leagues,
  };
  const twinNote = syncPaperTwinGates(store, host, check.wallet, effective, actor, now, [check.category]);
  const result =
    `bot ${check.bot.id}: ${kept || check.wallet} (${check.category}) ${what} - ${formatGates(check.gates)} (confirmed by ${who})` +
    (twinNote ? ` · ${twinNote}` : '');
  store.finishControl(controlId, 'applied', result, now);
  const rows = gateChanges(check.before, check.gates, check.bot);
  const notice: Notice = {
    icon: check.before ? '🔧' : '🆕',
    title: check.before ? 'Live portfolio re-gated' : 'Live portfolio added',
    bot: botRef(check.bot),
    portfolio: livePortfolioRef(store, check.bot.id, check.wallet, check.category, kept),
    changes: check.before ? rows : [{ label: 'Status', from: 'Not copied', to: 'Active (real money)' }],
    fields: [
      ...(check.before ? [] : rows.map((r) => ({ label: r.label, value: r.to }))),
      { label: 'Wallet', value: check.wallet },
      ...(twinNote ? [{ label: 'Paper twin', value: twinNote }] : []),
    ],
    footer: requestFooter(actor, controlId),
  };
  return { status: 'applied', result, item, fresh: true, notice };
}

/** A live request's notice from its payload alone: which bot and portfolio, and what became of it. */
export function requestNotice(
  store: Store,
  host: Pick<RegistryHost, 'bots'> | null,
  item: ControlItem,
  icon: string,
  title: string,
  notes: string[],
  /** Appended to the requester in the footer, e.g. "declined by admin @x". */
  outcome?: string,
): Notice {
  const p = item.payload;
  const id = num(p.bot);
  const bot = id === null ? undefined : host?.bots().find((b) => b.id === id);
  const wallet = str(p.wallet).toLowerCase();
  const category = (MARKET_CATEGORIES as readonly string[]).includes(str(p.category)) ? (str(p.category) as MarketCategory) : null;
  return {
    icon,
    title,
    bot: bot ? botRef(bot) : id !== null ? `Bot ${id}` : undefined,
    portfolio: wallet && id !== null && isLiveSlot(id) ? livePortfolioRef(store, id, wallet, category, str(p.label)) : undefined,
    fields: [{ label: 'Request', value: KIND_TITLES[item.kind] ?? item.kind }],
    notes,
    footer: requestFooter(outcome ? `${item.actor}, ${outcome}` : item.actor, item.id),
  };
}

/** What each request asks, for a notice. */
export const KIND_TITLES: Record<string, string> = {
  add_paper: 'Add a paper bot',
  add_candidate: 'Add a review candidate as a paper bot',
  set_status: "Change a paper bot's status",
  set_max_price: "Change a paper bot's max price",
  set_markets: "Change a paper bot's market filter",
  regate: 'Re-gate a paper bot',
  live_stop: 'Stop live buying',
  live_remove: 'Remove a live portfolio',
  live_pause: 'Pause a live portfolio',
  live_fav: 'Rate a live portfolio',
  live_set: 'Add or change a live portfolio',
  live_resume: 'Resume live buying',
  run_review: 'Start a review',
};

/**
 * Paper is the live target's baseline: min / slip must match so the next grade
 * measures what live actually copies. Size stays on the paper bot ($1) so
 * paper bots stay comparable. Automatic twins persist in the registry; .env
 * twins update in memory and need a .env edit to survive a restart.
 */
export function syncPaperTwinGates(
  store: Store,
  host: RegistryHost,
  wallet: string,
  gates: TargetSettings,
  actor: string,
  now = Date.now(),
  /** The live portfolio's category: its own twin (E- for esports, S- for sports) is the one synced. */
  scope?: readonly MarketCategory[],
): string | null {
  const min = gates.minCopyUsd;
  const cap = gates.maxSlippageCents;
  if (min === undefined || cap === undefined) return null;
  const { twin } = twinOf(host.bots(), store, wallet, now, scope);
  if (!twin) return null;
  const bot = host.bots().find((b) => b.id === twin.bot);
  if (!bot || !bot.paper) return null;
  // The market filter goes across too, cleared when live has none: a twin
  // copying Overs its live portfolio skips would judge it on bets it never makes.
  const gatesChange = bot.minCopyUsd !== min || bot.maxSlippageCents !== cap;
  const marketsChange = !sameMarketFilter(bot.markets, gates.markets);
  // Timing too (entry-timing.ts): a twin copying the pre-game buys its live
  // portfolio skips would grade it on bets it never makes. Only when the caller
  // names one, so a caller that predates timing never clears it.
  const twinTiming = botTiming(bot);
  const timingChange = gates.timing !== undefined && gates.timing !== twinTiming;
  // Leagues too (league-filter.ts), cleared when live has none - but only when
  // the caller carries the key, so a caller that predates leagues never clears one.
  const leaguesChange = 'leagues' in gates && !sameLeagueFilter(bot.leagues, gates.leagues);
  if (!gatesChange && !marketsChange && !timingChange && !leaguesChange) return null;

  const auto = store.listAutoBots().find((b) => b.id === twin.bot);
  if (auto?.status === 'retired') {
    return `paper ${slotCode(twin.bot)} is retired - its gates are left as they are`;
  }
  const parts: Array<{ before: string; after: string }> = [];
  if (gatesChange) parts.push({ before: `min ${bot.minCopyUsd} / ${bot.maxSlippageCents}¢`, after: `min ${min} / ${cap}¢` });
  if (marketsChange) parts.push({ before: `markets ${showMarkets(bot.markets)}`, after: `markets ${showMarkets(gates.markets)}` });
  if (timingChange) parts.push({ before: `timing ${twinTiming}`, after: `timing ${gates.timing}` });
  if (leaguesChange) parts.push({ before: `leagues ${showLeagues(bot.leagues)}`, after: `leagues ${showLeagues(gates.leagues)}` });
  const before = parts.map((p) => p.before).join(', ');
  const after = parts.map((p) => p.after).join(', ');
  if (auto) {
    if (gatesChange) store.updateAutoBot(twin.bot, { minCopyUsd: min, maxSlippageCents: cap }, now);
    if (marketsChange) store.setAutoBotMarkets(twin.bot, gates.markets ? formatMarketFilter(gates.markets) : null, now);
    if (timingChange) store.setAutoBotTiming(twin.bot, gates.timing!, now);
    if (leaguesChange) store.setAutoBotLeagues(twin.bot, gates.leagues ? formatLeagueFilter(gates.leagues) : null, now);
  }
  // The running copier reads these fields on every signal; do not wait for the
  // next loadAutoBots tick (and .env twins have no such tick).
  const mutable = bot as {
    minCopyUsd: number;
    maxSlippageCents: number;
    markets?: MarketFilter;
    leagues?: LeagueFilter;
    pregameOnly: boolean;
    inplayOnly: boolean;
  };
  mutable.minCopyUsd = min;
  mutable.maxSlippageCents = cap;
  mutable.markets = gates.markets;
  if (leaguesChange) mutable.leagues = gates.leagues;
  if (timingChange) {
    mutable.pregameOnly = gates.timing === 'pregame';
    mutable.inplayOnly = gates.timing === 'inplay';
  }
  const detail = auto
    ? `${before} → ${after} · synced from live`
    : `${before} → ${after} · synced from live (in memory - set COPY${twin.bot}_MIN_COPY_USD / MAX_SLIPPAGE_CENTS / MARKETS / PREGAME_ONLY / INPLAY_ONLY / LEAGUES in .env for next start)`;
  store.addRegistryEvent({ bot: twin.bot, wallet, action: 'regated', detail, actor }, now);
  return auto ? `paper ${slotCode(twin.bot)} ${before} → ${after}` : `paper ${twin.bot} ${before} → ${after} (update .env)`;
}

const showMarkets = (f: MarketFilter | undefined): string => (f ? formatMarketFilter(f) : 'all');
const showLeagues = (f: LeagueFilter | undefined): string => (f ? formatLeagueFilter(f) : 'all');

/**
 * Another live request on the same bot and portfolio still waiting for its
 * Confirm, if any. Per portfolio: a wallet's esports and sports requests are
 * two targets and may wait side by side.
 */
function waitingFor(store: Store, item: ControlItem, check: LiveSetCheck | LiveResumeCheck, now: number): ControlItem | undefined {
  const mine = `${check.bot.id}:${check.wallet ?? ''}:${check.wallet ? (check.category ?? '') : ''}`;
  const key = (c: ControlItem): string => {
    const wallet = str(c.payload.wallet).toLowerCase();
    if (!wallet) return `${num(c.payload.bot)}::`;
    // An older request without a category named the wallet's one portfolio.
    let cat = str(c.payload.category).toLowerCase();
    if (!cat && c.kind === 'live_set') {
      const scope = (c.payload.gates as { scope?: unknown } | undefined)?.scope;
      cat = typeof scope === 'string' && !scope.includes('+') ? scope.toLowerCase() : '';
    }
    return `${num(c.payload.bot)}:${wallet}:${cat || (check.wallet === wallet ? (check.category ?? '') : '')}`;
  };
  return store.awaitingControls().find((c) => {
    if (c.id === item.id || (c.kind !== 'live_set' && c.kind !== 'live_resume') || key(c) !== mine) return false;
    const ap = store.getApproval(c.id);
    return !ap || now <= ap.expiresAt;
  });
}

/** Requests nobody confirmed in time. Returned so their DMs can say so. */
export function expireApprovals(store: Store, now = Date.now()): ControlItem[] {
  const out: ControlItem[] = [];
  for (const item of store.awaitingControls()) {
    const ap = store.getApproval(item.id);
    if (ap && now <= ap.expiresAt) continue;
    store.decideApproval(item.id, 'expired', now);
    store.finishControl(item.id, 'expired', `no admin confirmed within ${APPROVAL_TTL_MS / 60_000} min`, now);
    out.push(item);
  }
  return out;
}

/**
 * Put one live target change into a bot's config: the wallet joins (or
 * leaves) its WALLETS and its gates replace that target's COPY<N>_TARGET_
 * line. Used at boot for every approved row and by the runner on confirm.
 */
export function setTargetInConfig(
  cfg: Config,
  bot: CopyBotConfig,
  wallet: string,
  category: MarketCategory | null,
  change: { gates: TargetSettings; label: string } | null,
): void {
  const key = targetKey(wallet, category);
  if (change === null) {
    bot.targets.delete(key);
    // The wallet stays while another of its portfolios does (removing its
    // esports one leaves its sports one copying).
    const left = [...bot.targets.keys()].some((k) => k === wallet || k.startsWith(`${wallet}:`));
    if (!left) bot.wallets = bot.wallets.filter((w) => w !== wallet);
    return;
  }
  if (!bot.wallets.includes(wallet)) bot.wallets.push(wallet);
  // A stored portfolio replaces the wallet's line of no category, as an
  // approved target always replaced its .env line.
  if (category) bot.targets.delete(wallet);
  bot.targets.set(key, { ...change.gates, ...(category ? { scope: [category] } : {}) });
  if (!cfg.copyWallets.includes(wallet)) cfg.copyWallets.push(wallet);
  if (change.label && !cfg.walletAliases.has(wallet)) cfg.walletAliases.set(wallet, change.label);
}

/** A stored row's category, if it is one ('' = a target from before portfolios had one). */
const rowCategory = (c: string | undefined): MarketCategory | null =>
  c && (MARKET_CATEGORIES as readonly string[]).includes(c) ? (c as MarketCategory) : null;

/**
 * Lay the approved live targets over .env, at boot and before anything reads
 * the bots' wallets (feeds, polynode, promotion). Returns a line per change.
 */
export function applyLiveOverlay(cfg: Config, rows: LiveTargetRow[]): string[] {
  const notes: string[] = [];
  for (const r of rows) {
    const bot = cfg.copyBots.find((b) => b.id === r.bot);
    if (!bot || bot.paper) {
      notes.push(`skipped ${r.wallet}: bot ${r.bot} is not a live bot in this config`);
      continue;
    }
    const category = rowCategory(r.category);
    const name = `${r.label || r.wallet}${category ? ` (${category})` : ''}`;
    if (r.status === 'removed') {
      if (!bot.wallets.includes(r.wallet)) continue;
      // A removed portfolio of no category took the whole wallet, as before;
      // a removed category portfolio only itself.
      if (category && !bot.targets.has(targetKey(r.wallet, category))) continue;
      if (!category && [...bot.targets.keys()].some((k) => k.startsWith(`${r.wallet}:`))) continue;
      setTargetInConfig(cfg, bot, r.wallet, category, null);
      notes.push(`bot ${r.bot}: ${name} removed (${r.actor})`);
      continue;
    }
    const gates = parseTargetGates(gatesByName(r.gates as TargetSettings));
    if (typeof gates === 'string') {
      notes.push(`skipped ${name} on bot ${r.bot}: ${gates}`);
      continue;
    }
    setTargetInConfig(cfg, bot, r.wallet, category, { gates, label: r.label });
    notes.push(`bot ${r.bot}: ${name} ${formatGates(gates)} (${r.actor})`);
  }
  return notes;
}

/**
 * Mark the targets paused one by one (live_paused), after applyLiveOverlay so
 * an approved target is in WALLETS first. A row for a wallet the bot no longer
 * follows is skipped (and said); re-adding that wallet starts unpaused.
 */
export function applyPausedTargets(cfg: Config, rows: Array<{ bot: number; wallet: string; category?: string; actor: string }>): string[] {
  const notes: string[] = [];
  for (const r of rows) {
    const bot = cfg.copyBots.find((b) => b.id === r.bot);
    const category = rowCategory(r.category);
    const key = targetKey(r.wallet, category);
    const name = `${r.wallet}${category ? ` (${category})` : ''}`;
    // A category pause needs that portfolio; one of no category (from before
    // portfolios had one) pauses the whole wallet, as it did.
    if (!bot || bot.paper || !bot.wallets.includes(r.wallet) || (category && !walletPortfolios(bot, r.wallet).includes(key))) {
      notes.push(`skipped ${name}: not a target of live bot ${r.bot}`);
      continue;
    }
    bot.pausedTargets.add(key);
    notes.push(`bot ${r.bot}: ${name} paused (${r.actor})`);
  }
  return notes;
}
