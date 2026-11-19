import { calendarDay } from './format';
import type { DailyRow, TargetRow } from './db';
import { keyOf } from './portfolio-key';
import { realisticOf, type Realistic } from './realistic';
import { categoryOfRun, getReview, listReviews, type ReviewCell, type ReviewRun, type ReviewSubject } from './reviews';

/**
 * What a bot's targets are expected to make, from weekly review grades.
 *
 * Workflow: review suggests gates → paper runs them → live copies the same
 * min/slip (size alone differs). So Expected profit always comes from a report
 * row measured at the gates the target runs now:
 *   - live subject at those gates, else
 *   - paper twin at those gates, else
 *   - that wallet's suggested (90% rule) row at those gates (after a REGATE).
 *
 * If min/slip were changed with no matching row in a kept report, the target
 * is listed with "—" and marked - the total ignores it until the next review.
 */

/** analyze-targets counts copies per 30 days. */
const MONTH_DAYS = 30;
/** The day of the month a period ends on (the operator's settlement day). */
export const PERIOD_DAY = 25;
/** Runs read per category: live targets sit in every esports run, so the newest almost always has them. */
const RUNS_PER_CATEGORY = 3;

export interface TargetExpectation {
  wallet: string;
  /** The portfolio (lib/portfolio-key.ts): one wallet can be an esports and a sports row. */
  key: string;
  category: string | null;
  name: string;
  sizeUsd: number;
  current: { minUsd: number; cap: number };
  /**
   * true: numbers come from a report at these gates.
   * false: gates do not match any kept grade - show "—" and mark.
   */
  known: boolean;
  reviewId: string | null;
  generatedAt: string | null;
  letter: string | null;
  source: 'live' | 'paper' | 'suggested' | null;
  graded: { minUsd: number; cap: number } | null;
  perMonth: number | null;
  roi: number | null;
  ci: [number, number] | null;
  stake: number | null;
  profit: number | null;
  range: [number, number] | null;
  /** The grade cut to what the paper twin has shown (lib/realistic.ts); null when ungraded. */
  realistic: Realistic | null;
}

export interface Expectations {
  targets: TargetExpectation[];
  /** Followed portfolios (keys) with no matching report grade at their current gates. */
  ungraded: string[];
  total: { entries: number; stake: number; profit: number; range: [number, number]; realistic: number };
}

type Hit = {
  cell: ReviewCell;
  gates: { minUsd: number; cap: number };
  letter: string | null;
  source: 'live' | 'paper' | 'suggested';
  priority: number;
  /** The subject's paper record: a live target's twin, a paper bot's own book. */
  paper: ReviewSubject['paper'];
};

const gatesEq = (a: { minUsd: number; cap: number } | null | undefined, b: { minUsd: number; cap: number }): boolean =>
  !!a && a.minUsd === b.minUsd && a.cap === b.cap;

/** Suggested row as a ReviewCell; older pushes lack perMonth/ci. */
function suggestedCell(s: ReviewSubject['suggested']): ReviewCell | null {
  if (!s || !Number.isFinite(s.roi) || !Number.isFinite(s.monthlyProfit)) return null;
  const perMonth =
    typeof s.perMonth === 'number' && Number.isFinite(s.perMonth)
      ? s.perMonth
      : s.roi !== 0
        ? s.monthlyProfit / s.roi
        : 0;
  const ci: [number, number] =
    Array.isArray(s.ci) && s.ci.length === 2 && Number.isFinite(s.ci[0]) && Number.isFinite(s.ci[1])
      ? [s.ci[0], s.ci[1]]
      : [s.roi, s.roi];
  return { roi: s.roi, ci, perMonth, monthlyProfit: s.monthlyProfit, winRate: 0 };
}

/**
 * A grade in this subject measured at `cur` gates. Prefer live, then paper,
 * then suggested - the same wallet can appear as all three across runs.
 */
function hitAtGates(s: ReviewSubject, bot: number, cur: { minUsd: number; cap: number }): Hit | null {
  if (s.slot === bot && s.r3 && gatesEq(s.gates, cur)) {
    return { cell: s.r3, gates: s.gates!, letter: s.letter, source: 'live', priority: 3, paper: s.paper };
  }
  if (s.kind === 'paper' && s.r3 && gatesEq(s.gates, cur)) {
    return { cell: s.r3, gates: s.gates!, letter: s.letter, source: 'paper', priority: 2, paper: s.paper };
  }
  const sug = suggestedCell(s.suggested);
  if (sug && s.suggested && gatesEq({ minUsd: s.suggested.minUsd, cap: s.suggested.cap }, cur)) {
    return {
      cell: sug,
      gates: { minUsd: s.suggested.minUsd, cap: s.suggested.cap },
      letter: s.suggestedLetter ?? s.letter,
      source: 'suggested',
      priority: 1,
      paper: s.paper,
    };
  }
  return null;
}

function bestHit(run: ReviewRun, bot: number, wallet: string, cur: { minUsd: number; cap: number }): Hit | null {
  let best: Hit | null = null;
  for (const s of run.subjects) {
    if (s.wallet?.toLowerCase() !== wallet) continue;
    const hit = hitAtGates(s, bot, cur);
    if (hit && (!best || hit.priority > best.priority)) best = hit;
  }
  return best;
}

/**
 * Every followed target, with a report grade only when min/slip still match.
 * Unknown rows stay in the list (marked); the total sums known ones only.
 */
export async function expectationsFor(bot: number, targets: TargetRow[]): Promise<Expectations> {
  const followed = targets.filter((t) => t.gates);
  const runs = await listReviews().catch(() => []);
  const picked = (['esports', 'sports'] as const).flatMap((cat) =>
    runs.filter((r) => categoryOfRun(r) === cat).slice(0, RUNS_PER_CATEGORY),
  );
  picked.sort((a, b) => (a.generatedAt < b.generatedAt ? 1 : -1));
  const loaded: ReviewRun[] = [];
  for (const item of picked) {
    const run = await getReview(item.id).catch(() => null);
    if (run) loaded.push(run);
  }

  const list: TargetExpectation[] = [];
  for (const t of followed) {
    const cur = { minUsd: t.gates!.minCopyUsd, cap: t.gates!.maxSlippageCents };
    const wallet = t.wallet.toLowerCase();
    // A portfolio is graded by its own category's run: a wallet's esports grade
    // says nothing about its sports portfolio. Weather is not reviewed; a legacy
    // target (no category) reads every run, as before.
    const runs = t.category ? loaded.filter((r) => categoryOfRun(r) === t.category) : loaded;
    let chosen: { hit: Hit; reviewId: string; generatedAt: string } | null = null;
    for (const run of runs) {
      const hit = bestHit(run, bot, wallet, cur);
      if (hit) {
        chosen = { hit, reviewId: run.id, generatedAt: run.generatedAt };
        break;
      }
    }
    list.push(chosen ? scale(t, cur, chosen) : unknown(t, cur));
  }

  const known = list.filter((t) => t.known && t.profit !== null);
  const profit = known.reduce((a, t) => a + t.profit!, 0);
  const half = Math.sqrt(known.reduce((a, t) => a + ((t.range![1] - t.range![0]) / 2) ** 2, 0));
  return {
    targets: list,
    ungraded: list.filter((t) => !t.known).map((t) => t.key),
    total: {
      entries: known.reduce((a, t) => a + (t.perMonth ?? 0), 0),
      stake: known.reduce((a, t) => a + (t.stake ?? 0), 0),
      profit,
      range: [profit - half, profit + half],
      realistic: known.reduce((a, t) => a + (t.realistic?.profit ?? 0), 0),
    },
  };
}

function unknown(t: TargetRow, current: { minUsd: number; cap: number }): TargetExpectation {
  return {
    wallet: t.wallet,
    key: keyOf(t),
    category: t.category ?? null,
    name: t.name ?? t.wallet,
    sizeUsd: t.gates!.sizeUsd,
    current,
    known: false,
    reviewId: null,
    generatedAt: null,
    letter: null,
    source: null,
    graded: null,
    perMonth: null,
    roi: null,
    ci: null,
    stake: null,
    profit: null,
    range: null,
    realistic: null,
  };
}

function scale(
  t: TargetRow,
  current: { minUsd: number; cap: number },
  chosen: { hit: Hit; reviewId: string; generatedAt: string },
): TargetExpectation {
  const { hit, reviewId, generatedAt } = chosen;
  const size = t.gates!.sizeUsd;
  const stake = hit.cell.perMonth * size;
  return {
    wallet: t.wallet,
    key: keyOf(t),
    category: t.category ?? null,
    name: t.name ?? t.wallet,
    sizeUsd: size,
    current,
    known: true,
    reviewId,
    generatedAt,
    letter: hit.letter,
    source: hit.source,
    graded: hit.gates,
    perMonth: hit.cell.perMonth,
    roi: hit.cell.roi,
    ci: hit.cell.ci,
    stake,
    profit: stake * hit.cell.roi,
    range: [stake * hit.cell.ci[0], stake * hit.cell.ci[1]],
    realistic: realisticOf(hit.cell, hit.paper ?? null, size),
  };
}

export interface Period {
  /** JST days: the period runs from `start` up to (not including) `end`. */
  start: string;
  end: string;
  /** Days gone and days left, fractional. */
  elapsed: number;
  left: number;
  /** What the bot booked so far in the period. */
  realized: number;
  entries: number;
}

const DAY_MS = 86_400_000;
const JST_MS = 9 * 3_600_000;
/** 00:00 JST of a YYYY-MM-DD day, as a UTC instant. */
const jstMidnight = (day: string): number => Date.parse(`${day}T00:00:00Z`) - JST_MS;

/**
 * The current 25th-to-25th period in the operator's days (JST, as the bot
 * keys its daily series), and what the bot made in it so far.
 */
export function currentPeriod(daily: DailyRow[], now = Date.now()): Period {
  const today = calendarDay(now);
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const at = (yy: number, mm: number) => new Date(Date.UTC(yy, mm - 1, PERIOD_DAY)).toISOString().slice(0, 10);
  const start = d >= PERIOD_DAY ? at(y, m) : at(y, m - 1);
  const end = d >= PERIOD_DAY ? at(y, m + 1) : at(y, m);
  const rows = daily.filter((r) => r.day >= start && r.day < end);
  return {
    start,
    end,
    elapsed: (now - jstMidnight(start)) / DAY_MS,
    left: (jstMidnight(end) - now) / DAY_MS,
    realized: rows.reduce((a, r) => a + Number(r.realized), 0),
    entries: rows.reduce((a, r) => a + Number(r.entries), 0),
  };
}

/** A monthly figure over `days`. */
export const overDays = (perMonth: number, days: number): number => (perMonth * days) / MONTH_DAYS;
