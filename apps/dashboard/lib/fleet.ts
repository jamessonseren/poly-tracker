/**
 * The Bots page's figures: settled P&L per window, and what the latest review
 * expects of a bot in a month.
 */
import type { BotRow, SettledDay } from './db';
import { calendarDay, fillDailySpan, isoDay } from './format';
import type { ReviewRun, ReviewSubject } from './reviews';

/** A window's settled P&L, the positions behind it, and its day-by-day path. */
export interface Window {
  pnl: number;
  entries: number;
  /** Bought on the settled positions. */
  staked: number;
  days: number[];
}

const empty = (): Window => ({ pnl: 0, entries: 0, staked: 0, days: [] });

/** Fewer settled positions than this and an ROI is noise: the promotion bar's own minimum. */
export const MIN_ROI_ENTRIES = 30;

/**
 * Settled P&L over what those positions cost. Open positions stay out of both
 * sides - Overview divides by every buy, open ones included, which pulls a
 * young bot's ROI toward zero. Null with nothing settled.
 */
export const windowRoi = (w: Window): number | null => (w.staked > 0 ? w.pnl / w.staked : null);

/** One JST day, `back` days before today. */
export const dayBack = (back: number, now = Date.now()): string => calendarDay(now - back * 86_400_000);

/** One day: today is `oneDay(rows, 0)`, yesterday `oneDay(rows, 1)`. */
export function oneDay(rows: SettledDay[], back: number, now = Date.now()): Window {
  const key = dayBack(back, now);
  const hit = rows.find((r) => r.day === key);
  return hit ? { pnl: hit.pnl, entries: hit.entries, staked: hit.staked, days: [hit.pnl] } : empty();
}

/** The last `n` JST days, today included, with a point for each. */
export function lastDays(rows: SettledDay[], n: number, now = Date.now()): Window {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const out = empty();
  for (let back = n - 1; back >= 0; back--) {
    const r = byDay.get(dayBack(back, now));
    out.days.push(r?.pnl ?? 0);
    out.pnl += r?.pnl ?? 0;
    out.entries += r?.entries ?? 0;
    out.staked += r?.staked ?? 0;
  }
  return out;
}

/** The whole current run, from its first day (getSettledDays holds nothing older). */
export function wholeRun(rows: SettledDay[], startedAt: string | null, now = Date.now()): Window {
  const start = isoDay(startedAt);
  const series: Array<[string, number]> = rows.map((r) => [r.day, r.pnl]);
  // The line starts on the run's first day, not its first settlement.
  if (start && !rows.some((r) => r.day === start)) series.push([start, 0]);
  const days = fillDailySpan(series, now).map(([, v]) => v);
  return {
    pnl: rows.reduce((s, r) => s + r.pnl, 0),
    entries: rows.reduce((s, r) => s + r.entries, 0),
    staked: rows.reduce((s, r) => s + r.staked, 0),
    days,
  };
}

export interface Expected {
  /** Expected dollars a month: the graded monthly profit × the bot's stake. */
  monthlyUsd: number;
  /** Expected entries a month. */
  perMonth: number;
  roi: number;
  /** 95% range of the ROI; absent when the grade came from a suggested row, which reports carry without it. */
  ci: [number, number] | null;
  letter: string | null;
}

/**
 * What the latest review expects of a bot in a month.
 *
 * Grades are on a $1 stake (slot 1: $12.99/mo over 32.5 entries is its 40%),
 * so the bot's own stake turns one into dollars. A subject with a slot is that
 * bot, graded at its gates. A candidate has no slot yet, and its
 * r3 is at the screen's default gates, so it counts only for a bot that took the
 * suggested gates - the bot the review or "Add to paper" just created.
 */
export function expectedFor(
  bot: Pick<BotRow, 'bot' | 'wallets' | 'size_usd'>,
  gates: { minCopyUsd: number; maxSlippageCents: number },
  run: Pick<ReviewRun, 'subjects'> | null,
): Expected | null {
  if (!run) return null;
  const size = Number(bot.size_usd);
  const own = run.subjects.find((s) => s.slot === bot.bot);
  if (own?.r3) {
    return {
      monthlyUsd: own.r3.monthlyProfit * size,
      perMonth: own.r3.perMonth,
      roi: own.r3.roi,
      ci: own.r3.ci ?? null,
      letter: own.letter,
    };
  }
  const wallets = new Set(bot.wallets.map((w) => w.toLowerCase()));
  const cand: ReviewSubject | undefined = run.subjects.find(
    (s) =>
      s.slot === null &&
      wallets.has(s.wallet.toLowerCase()) &&
      s.suggested?.minUsd === gates.minCopyUsd &&
      s.suggested?.cap === gates.maxSlippageCents,
  );
  if (!cand?.suggested || typeof cand.suggested.roi !== 'number') return null;
  // A suggested row reaches the dashboard without its count; profit = ROI × entries gives it back.
  const { roi, monthlyProfit } = cand.suggested;
  return {
    monthlyUsd: monthlyProfit * size,
    perMonth: roi !== 0 ? monthlyProfit / roi : 0,
    roi,
    ci: null,
    letter: cand.letter,
  };
}

/** Compact for a narrow cell: cents under $100, whole dollars above. */
export function shortSigned(v: number): string {
  const n = Math.abs(v) < 0.005 ? 0 : v;
  const a = Math.abs(n);
  return `${n >= 0 ? '+' : '−'}$${a >= 100 ? a.toFixed(0) : a.toFixed(2)}`;
}
