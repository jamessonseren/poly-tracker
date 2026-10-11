/**
 * Wallet screening, graded for this bot.
 *
 * The numbers come from `data/wallet-screening.json`, exported from an
 * analyze-targets run by `apps/bot/src/scripts/export-wallet-analysis.ts`. They
 * are a replay of the copier's gates over 90 days of each wallet's fills, not a
 * leaderboard: flat $1, early entries deferred to near kickoff, slipped, held to
 * settlement.
 *
 * The grade and the pros / cons are derived here from those numbers by fixed
 * rules, so a fresh export re-grades the page with no hand edits. Judgement that
 * the numbers cannot carry lives in `wallet-notes.ts`.
 */
import raw from '@/data/wallet-screening.json';
import type { BotRow, DailyRow } from './db';
import { runningDays } from './format';
import { NOTES } from './wallet-notes';

export interface ScreenRow {
  minUsd: number;
  perMonth: number;
  resolved: number;
  roi1: number;
  ci: [number, number];
  breakeven: number;
}

export interface BestRow {
  minUsd: number;
  perMonth: number;
  resolved: number;
  winRate: number;
  roi1: number;
  roi2: number;
  breakeven: number;
  ci: [number, number];
  firstHalf: number;
  secondHalf: number;
  drawdown: number;
  lossStreak: number;
  topTradeShare: number;
  medPrice: number;
  monthlyProfit: number;
}

export interface ScreenedWallet {
  address: string;
  name: string | null;
  leaderboard: {
    rank: number;
    source: string;
    pnl30d: number;
    pnl30dPct: number;
    winRatePct: number;
    avgBet: number;
    volume30d: number;
    clv: number | null;
    ageDays: number;
  } | null;
  spanDays: number;
  firstFillAt: number;
  lastFillAt: number;
  fills: number;
  truncated: boolean;
  leagueMix: string;
  soldShare: number;
  unfiltered: { perMonth: number; resolved: number; roi1: number; takerShare: number } | null;
  best: BestRow | null;
  rows: ScreenRow[];
  deferSkipShare: number | null;
}

export interface Screening {
  generatedAt: string;
  source: string;
  model: {
    days: number;
    slipCents: number;
    maxBuyPrice: number | null;
    pregameOnly: boolean;
    deferMs: number;
    maxSlipCents: number | null;
  };
  wallets: ScreenedWallet[];
}

export const SCREENING = raw as unknown as Screening;

/** Measured on every fill the bot has made, pregame and in-play, paper and live. */
export const MEASURED_SLIP = { medianCents: 1.0, p90Cents: 2.13, fills: 1365, since: '2026-08-20' };

export type Grade = 'A' | 'B' | 'watch' | 'reject' | 'dormant';

export const GRADE_LABEL: Record<Grade, string> = {
  A: 'Tier A',
  B: 'Tier B',
  watch: 'Watch',
  reject: 'Reject',
  dormant: 'Dormant',
};

/** A wallet silent this long is treated as having stopped. */
const DORMANT_DAYS = 7;
/** Below this breakeven the edge sits inside our own fill distribution. */
const MIN_BREAKEVEN = 3;
const DAY = 86_400_000;

export interface Assessment {
  wallet: ScreenedWallet;
  grade: Grade;
  /** One line: why it got this grade. */
  reason: string;
  pros: string[];
  cons: string[];
  display: string;
  daysSinceLastFill: number;
}

const pctTxt = (v: number, digits = 0): string => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(digits)}%`;

export function displayName(w: Pick<ScreenedWallet, 'address' | 'name'>): string {
  const note = NOTES[w.address];
  if (note?.alias) return note.alias;
  if (w.name && !/^0x[0-9a-f]{20,}/i.test(w.name)) return w.name;
  return `${w.address.slice(0, 6)}…${w.address.slice(-4)}`;
}

export function assess(w: ScreenedWallet, now = Date.parse(SCREENING.generatedAt)): Assessment {
  const daysSinceLastFill = w.lastFillAt ? (now - w.lastFillAt) / DAY : Infinity;
  const b = w.best;
  const { grade, reason } = classify(w, b, daysSinceLastFill);
  const note = NOTES[w.address];
  return {
    wallet: w,
    grade,
    reason: note?.reason ?? reason,
    pros: [...(note?.pros ?? []), ...prosOf(w, b)].slice(0, 3),
    cons: [...(note?.cons ?? []), ...consOf(w, b, daysSinceLastFill)].slice(0, 3),
    display: displayName(w),
    daysSinceLastFill,
  };
}

function classify(w: ScreenedWallet, b: BestRow | null, idle: number): { grade: Grade; reason: string } {
  if (w.truncated) return { grade: 'reject', reason: 'History truncated — too many fills to grade' };
  if (idle > DORMANT_DAYS) return { grade: 'dormant', reason: `Stopped trading ${Math.floor(idle)} days ago` };
  if (!b) {
    const flow = w.unfiltered?.perMonth ?? 0;
    return { grade: 'reject', reason: `Only ${flow.toFixed(flow < 10 ? 1 : 0)} entries/mo after the bot's filters` };
  }
  if (w.spanDays < 30) {
    return b.roi1 > 0
      ? { grade: 'watch', reason: `Only ${Math.round(w.spanDays)} days of history` }
      : { grade: 'reject', reason: `Loses when copied, ${Math.round(w.spanDays)} days of history` };
  }
  if (b.roi1 <= 0) return { grade: 'reject', reason: `Loses ${(Math.abs(b.roi1) * 100).toFixed(1)}% per $1 when copied` };
  if (b.breakeven < MIN_BREAKEVEN) {
    return { grade: 'reject', reason: `Breakeven ${b.breakeven.toFixed(1)}¢ — edge too thin for our fills` };
  }
  if (b.firstHalf < 0 || b.secondHalf < 0) {
    return { grade: 'reject', reason: `Unstable: ${pctTxt(b.firstHalf, 1)} → ${pctTxt(b.secondHalf, 1)} across the window` };
  }
  if (b.ci[0] > 0) return { grade: 'A', reason: 'Edge survives the bot and the 95% CI stays above zero' };
  if (b.perMonth < 40) return { grade: 'watch', reason: `Thin flow: ${Math.round(b.perMonth)} entries/mo` };
  if (w.soldShare >= 0.5) return { grade: 'watch', reason: `Sells early ${Math.round(w.soldShare * 100)}% of the time; we hold` };
  return { grade: 'B', reason: 'Positive and stable; CI still crosses zero' };
}

function prosOf(w: ScreenedWallet, b: BestRow | null): string[] {
  if (!b) return [];
  const out: string[] = [];
  if (b.roi1 > 0 && b.ci[0] > 0) out.push('95% CI above zero');
  if (b.breakeven >= 5) out.push(`Survives ${b.breakeven.toFixed(1)}¢ slippage`);
  else if (b.breakeven >= MIN_BREAKEVEN) out.push(`Breakeven ${b.breakeven.toFixed(1)}¢ clears our fills`);
  if (b.roi1 >= 0.1) out.push(`${pctTxt(b.roi1, 1)} per $1 copied`);
  if (b.firstHalf >= 0 && b.secondHalf >= 0) {
    if (b.secondHalf - b.firstHalf > 0.05) out.push(`Improving: ${pctTxt(b.firstHalf)} → ${pctTxt(b.secondHalf)}`);
    else if (Math.abs(b.secondHalf - b.firstHalf) <= 0.05) out.push('Steady across the window');
  }
  if (b.perMonth >= 150) out.push(`High flow: ${Math.round(b.perMonth)} entries/mo`);
  if (b.topTradeShare > 0 && b.topTradeShare <= 0.05 && b.roi1 > 0) out.push('No single trade carries it');
  if (w.soldShare < 0.1) out.push('Holds to settlement, like us');
  return out;
}

function consOf(w: ScreenedWallet, b: BestRow | null, idle: number): string[] {
  const out: string[] = [];
  if (idle > DORMANT_DAYS) out.push(`Silent for ${Math.floor(idle)} days`);
  if (w.truncated) out.push('History truncated');
  if (!b) {
    out.push(`${(w.unfiltered?.perMonth ?? 0).toFixed(1)} entries/mo`);
    return out;
  }
  if (w.spanDays < 30) out.push(`${Math.round(w.spanDays)}-day track record`);
  if (b.roi1 <= 0) out.push(`Copy ROI ${pctTxt(b.roi1, 1)}`);
  if (b.roi1 > 0 && b.breakeven < MIN_BREAKEVEN) out.push(`Breakeven only ${b.breakeven.toFixed(1)}¢`);
  if (b.secondHalf < 0) out.push(`Recent half ${pctTxt(b.secondHalf, 1)}`);
  else if (b.firstHalf - b.secondHalf > 0.1) out.push(`Fading: ${pctTxt(b.firstHalf)} → ${pctTxt(b.secondHalf)}`);
  if (b.firstHalf < 0 && b.secondHalf >= 0) out.push(`Older half ${pctTxt(b.firstHalf, 1)}`);
  if (b.ci[0] <= 0 && b.roi1 > 0) out.push('CI crosses zero');
  if ((w.unfiltered?.roi1 ?? 0) < 0 && b.minUsd > 0) out.push(`Negative unless MIN_COPY_USD ≥ $${b.minUsd}`);
  if (b.topTradeShare >= 0.15) out.push(`Top trade = ${Math.round(b.topTradeShare * 100)}% of profit`);
  if (w.soldShare >= 0.4) out.push(`Sells early ${Math.round(w.soldShare * 100)}% of the time`);
  if (b.perMonth < 40) out.push(`Thin flow: ${Math.round(b.perMonth)}/mo`);
  if ((w.unfiltered?.takerShare ?? 1) < 0.2) out.push('Mostly maker — we pay the spread they earn');
  return out;
}

/** The screening row a bot actually runs at: the largest filter not above its MIN_COPY_USD. */
export function rowFor(w: ScreenedWallet, minCopyUsd: number): ScreenRow | null {
  const fits = w.rows.filter((r) => r.minUsd <= minCopyUsd);
  return fits.at(-1) ?? w.rows[0] ?? null;
}

const byAddress = new Map(SCREENING.wallets.map((w) => [w.address.toLowerCase(), w]));

export function findWallet(address: string): ScreenedWallet | null {
  return byAddress.get(address.toLowerCase()) ?? null;
}

export function assessAll(): Assessment[] {
  return SCREENING.wallets.map((w) => assess(w));
}

/** Sort key for a grade group: expected dollars a month, then edge. */
export function byExpected(a: Assessment, b: Assessment): number {
  return (b.wallet.best?.monthlyProfit ?? -1e9) - (a.wallet.best?.monthlyProfit ?? -1e9);
}

// ── bots being copied now ──────────────────────────────────────────────────
const PER_MONTH = 30.44;

export interface PaperStats {
  entries: number;
  staked: number;
  realized: number;
  perMonth: number;
  roi: number | null;
}

export interface ActiveRow {
  bot: BotRow;
  /** Assessment per followed wallet, null where the wallet was never screened. */
  wallets: { address: string; a: Assessment | null }[];
  /** The screening row at this bot's own MIN_COPY_USD; single-wallet bots only. */
  model: ScreenRow | null;
  paper: PaperStats;
  expected30: number | null;
  action: { label: string; tone: 'good' | 'warn' | 'bad' | 'muted' };
}

/** One running bot set against the screening: model at its own filter, paper beside it. */
export function buildActive(bot: BotRow, daily: DailyRow[]): ActiveRow {
  const wallets = bot.wallets.map((address) => {
    const w = findWallet(address);
    return { address, a: w ? assess(w) : null };
  });
  const single = bot.wallets.length === 1 ? findWallet(bot.wallets[0]!) : null;
  const model = single ? rowFor(single, Number(bot.min_copy_usd)) : null;
  const paper = paperStats(bot, daily);
  const expected30 = model ? paper.staked * model.roi1 : null;
  return { bot, wallets, model, paper, expected30, action: actionFor(wallets, model, paper) };
}

function paperStats(bot: BotRow, rows: DailyRow[]): PaperStats {
  const entries = rows.reduce((s, d) => s + Number(d.entries), 0);
  const staked = rows.reduce((s, d) => s + Number(d.spent), 0);
  const realized = rows.reduce((s, d) => s + Number(d.realized), 0);
  const days = Math.max(1, Math.min(30, runningDays(bot.run_started_at) ?? 30));
  return {
    entries,
    staked,
    realized,
    perMonth: (entries / days) * PER_MONTH,
    // Return on turnover, as on the bot page: the figure comparable to the model.
    roi: staked > 0 ? realized / staked : null,
  };
}

function actionFor(
  wallets: ActiveRow['wallets'],
  model: ScreenRow | null,
  paper: PaperStats,
): ActiveRow['action'] {
  const graded = wallets.map((w) => w.a).filter((a): a is Assessment => a !== null);
  if (graded.some((a) => a.grade === 'dormant')) {
    return { label: wallets.length > 1 ? 'A voter stopped trading' : 'Disable — source stopped', tone: 'bad' };
  }
  if (wallets.length > 1) return { label: 'Consensus — judge on paper', tone: 'muted' };
  const a = graded[0];
  if (!a || !model) return { label: 'Not screened', tone: 'muted' };
  if (model.perMonth < 5) return { label: 'Disable — almost never trades', tone: 'bad' };
  if (model.roi1 <= 0) return { label: 'Disable — negative at this filter', tone: 'bad' };
  if (a.grade === 'reject') return { label: 'Probation', tone: 'warn' };
  // Enough paper to compare, and it is running far below the model.
  if (paper.roi !== null && paper.staked >= 20 && paper.roi < model.roi1 - 0.15) {
    return { label: 'Watch — paper far below model', tone: 'warn' };
  }
  if (a.grade === 'watch') return { label: 'Watch', tone: 'warn' };
  return { label: 'Keep', tone: 'good' };
}
