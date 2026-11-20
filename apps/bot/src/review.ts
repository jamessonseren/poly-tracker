/**
 * The weekly review's decisions, kept pure so the selftest can pin each rule.
 *
 * Phase 1 of automating the workflow in docs/ref: the review grades, compares
 * and PROPOSES. It never edits .env, restarts the bot or moves money; a person
 * applies what they agree with. So every proposal carries its reasons.
 *
 * Grades come from analyze-targets (--copy-slip, at 3 s and 6 s), read at the
 * gates a bot actually runs. Two choices here are deliberate, against noise:
 *
 *   - a losing week alone never proposes anything - 6918's −$3.72 week on 20
 *     trades (2026-10-28) was one standard deviation. Paper is judged against
 *     the grade's 95% range, on at least MIN_JUDGED closed trades;
 *   - a re-gate needs the current gates to be clearly worse (REGATE_MARGIN),
 *     because the best cap moves between overlapping windows (6918: 5¢ on
 *     10-25, 1¢ on 10-28).
 */

/**
 * Mirrors analyze-targets: a row is only usable with this many entries a month,
 * resolved copies and distinct matches. Raised 2026-11-19 (PROJECT-REVIEW): 20
 * resolved was one lucky weekend; one copy's return SD is ~1.05× stake, so an A
 * needs hundreds of independent entries across dozens of matches.
 */
export const MIN_PER_MONTH = 30;
export const MIN_RESOLVED = 200;
export const MIN_MATCHES = 60;

export const REVIEW_RULE = {
  version: 'review-v2',
  /** Closed paper trades before paper is judged against the grade's range. */
  minJudged: 30,
  /** Closed paper trades before a paper bot below its range is proposed for retirement. */
  minRetire: 50,
  /** Days without a fill before a wallet counts as stopped. */
  stoppedDays: 14,
  /** A live target is dropped sooner: it costs real money while it idles or drifts. */
  liveStoppedDays: 7,
  /** Paper days before a bot is re-gated: 11th-generation bots drew re-gates after 3 days (2026-10-28). */
  minRegateDays: 7,
  /** Re-gate only when the current gates earn less than this share of the suggested ones. */
  regateMargin: 0.8,
  /**
   * Days of trading history a candidate needs before it is added. 9c56 graded A on
   * 2026-10-28 from 7.6 days (20 trades projected to 80 a month); the doc warns
   * that a short history must not pass for the whole window.
   */
  minHistoryDays: 21,
  /** The 90%-of-best rule from CLAUDE.md. */
  keepShare: 0.9,
  /**
   * Grade on the earlier part of the window; the last this many days are held
   * out and never used to pick gates or the letter. ADD needs the holdout not to
   * contradict the grade (PROJECT-REVIEW-2026-11-19 §5). The review grades
   * gradeDays + holdoutDays: days 97–8 vs 7–0.
   */
  holdoutDays: 7,
  /**
   * Days the gates and the letter are fit on. 90 since 2026-11-19 (it was 30):
   * a wallet's long record was the only thing that carried over in the
   * walk-forward test (rank correlation 0.28 on 100+ entries before and after),
   * and on 30 days few wallets reach MIN_RESOLVED. The history cache keeps 120.
   */
  gradeDays: 90,
  /**
   * A held-out week with fewer resolved copies says the wallet barely traded:
   * nothing to check the grade against, so no ADD and no grade pass.
   */
  holdoutMinResolved: 10,
  /**
   * Discovery reads the leaderboard saved by a run this many days ago (±), so
   * the 30-day P&L that ranked the wallets ends where the held-out week starts.
   * The slack lets a Monday run use last Monday's file when this week's
   * leaderboard read was a few minutes quicker; a quarter-day overlap of a
   * 30-day ranking is negligible.
   */
  snapshotSlackDays: 0.25,
  /** The oldest snapshot used: one a week older than the holdout still ranks before it. */
  snapshotMaxExtraDays: 7,
  /**
   * How long a review's grade pass stands in for the paper wait on the live
   * bar (promotion.ts). Reviews are weekly; past this the twin is judged on
   * paper alone until the next review.
   */
  gradePassMaxAgeDays: 10,
  /**
   * Empirical-Bayes prior for a copy's ROI: fleet paper sits near −2%, and true
   * edges across wallets spread about 3 points (PROJECT-REVIEW §5 item 6). A
   * raw +30% on 60 entries shrinks to about −0.5%.
   */
  shrinkPrior: -0.02,
  shrinkTau: 0.03,
  /** Per-copy return SD used to weight the observation (section 6 of the review). */
  shrinkTradeSd: 1.05,
} as const;

/** One (MIN_COPY_USD, MAX_SLIPPAGE_CENTS) cell of analyze-targets' measured-slip sweep. */
export interface CapRow {
  cap: number;
  filled: number;
  perMonth: number;
  resolved: number;
  /** Distinct matches (eventSlug) among resolved entries; independent units for the CI. */
  matches?: number;
  roi: number;
  ci: [number, number];
  monthlyProfit: number;
  winRate: number;
}

/** Style / long-record fields the review uses to rank candidates (item 12). */
export interface GradeStyle {
  /** t-statistic of mean profit at the headline / measured slip. */
  tStat: number;
  /** Share of entries before kickoff. */
  preKickShare: number;
  /** Share of entries that were taker fills. */
  takerShare: number;
  resolved: number;
}

/** The fields of an analyze-targets wallet the review reads. */
export interface WalletGrade {
  sweeps: Record<string, CapRow[]>;
  /**
   * Holdout sweeps at the same (minUsd, cap) grid, graded only on the last
   * REVIEW_RULE.holdoutDays. Absent when the analyzer ran without --holdout-days.
   */
  holdoutSweeps?: Record<string, CapRow[]>;
  /** The held-out entries per MIN_COPY_USD row (analyze-targets --dump-holdout), cap not yet applied. */
  holdoutEntries?: Record<string, HoldoutEntry[]>;
  /** Flat-slip rows per MIN_COPY_USD; only the halves / style are read from them. */
  rows: {
    minUsd: number;
    firstHalfRoi: number;
    secondHalfRoi: number;
    topTradeShare?: number;
    takerShare?: number;
    inPlayShare?: number;
    tStat?: number;
    resolved?: number;
  }[];
  leagueMix: string;
  lastFillAt: number;
  /** Days between its first and last fill in the window. */
  spanDays?: number;
}

export type Letter = 'A' | 'B' | 'WATCH' | 'REJECT';

export interface Gates {
  minUsd: number;
  cap: number;
}

export const usable = (r: CapRow | undefined): r is CapRow =>
  !!r &&
  r.perMonth >= MIN_PER_MONTH &&
  r.resolved >= MIN_RESOLVED &&
  // Older grades (before review-v2) omit matches; treat them as thin so a
  // reused JSON cannot pass the new bar without a fresh grade.
  (r.matches ?? 0) >= MIN_MATCHES;

/** One held-out entry from analyze-targets --dump-holdout: priced, cap not applied. */
export interface HoldoutEntry {
  at: number;
  title: string;
  outcome: string;
  slug: string;
  tokenId: string;
  theirPrice: number;
  /** Modelled copy slip in cents. */
  slip: number;
  measured: boolean;
  cost: number;
  priceOk: boolean;
  settle: number | null;
  fee: number;
  closedAt: number | null;
  inPlay: boolean;
}

/**
 * One trade of the review's simulated held-out week, as the bot at `gates`
 * would have taken it at $1: what the dashboard draws beside the real paper
 * trades, always marked as simulated. Not a fill - the copy price is the
 * grade's model (within about a point of the bots' real fills, PROJECT-REVIEW).
 */
export interface SimTrade {
  at: number;
  title: string;
  outcome: string;
  slug: string;
  theirPrice: number;
  /** The modelled copy price a share. */
  copyPrice: number;
  slipCents: number;
  /** false = the slip was the wallet's median, nothing traded to measure it. */
  measured: boolean;
  status: 'filled' | 'skipped';
  /** For a skip: why, as the copier would log it. */
  skipReason: string | null;
  stake: number;
  /** Shares after the taker fee comes out of them, as a paper fill books it. */
  shares: number;
  fee: number;
  /** 1 / 0 once resolved, null while open. */
  settle: number | null;
  /** Realised P&L once resolved; null while open or when skipped. */
  pnl: number | null;
  closedAt: number | null;
  inPlay: boolean;
}

/** The simulated week at a bot's gates, and the window it covers. */
export interface HoldoutSim {
  /** Unix ms of the held-out window: the run's start minus holdoutDays, to the run's start. */
  from: number;
  to: number;
  gates: Gates;
  trades: SimTrade[];
}

/** The held-out entries of the MIN_COPY_USD row a bot's gates read (as rowAt). */
export function holdoutEntriesAt(g: WalletGrade | undefined, gates: Gates): HoldoutEntry[] | undefined {
  const table = g?.holdoutEntries;
  if (!table) return undefined;
  const mins = Object.keys(table).map(Number).sort((a, b) => a - b);
  const min = [...mins].reverse().find((m) => m <= gates.minUsd) ?? mins[0];
  return min === undefined ? undefined : table[String(min)];
}

/**
 * The held-out entries replayed at a bot's slippage cap and a flat stake: a
 * copy whose modelled slip is over the cap is skipped, as the copier skips it;
 * the rest are bought at their copy price with the fee out of the shares
 * (polymarket.ts takerFee) and held to resolution.
 */
export function simulateHoldout(entries: readonly HoldoutEntry[], gates: Gates, stake = 1): SimTrade[] {
  return [...entries]
    .sort((a, b) => a.at - b.at)
    .map((e) => {
      const over = e.slip > gates.cap + 1e-6;
      const skipReason = !e.priceOk
        ? `copy price ${(e.cost * 100).toFixed(1)}¢ outside the bot's price range`
        : over
          ? `slippage ${e.slip.toFixed(1)}¢ > cap ${gates.cap}¢`
          : null;
      const filled = skipReason === null;
      const grossShares = filled ? stake / e.cost : 0;
      const feeShares = grossShares * e.fee * (1 - e.cost);
      const shares = grossShares - feeShares;
      const pnl = filled && e.settle !== null ? shares * e.settle - stake : null;
      return {
        at: e.at,
        title: e.title,
        outcome: e.outcome,
        slug: e.slug,
        theirPrice: e.theirPrice,
        copyPrice: e.cost,
        slipCents: e.slip,
        measured: e.measured,
        status: filled ? ('filled' as const) : ('skipped' as const),
        skipReason,
        stake: filled ? stake : 0,
        shares: Math.round(shares * 10_000) / 10_000,
        fee: Math.round(feeShares * e.cost * 10_000) / 10_000,
        settle: e.settle,
        pnl: pnl === null ? null : Math.round(pnl * 10_000) / 10_000,
        closedAt: e.closedAt,
        inPlay: e.inPlay,
      };
    });
}

/**
 * The sweep cell for a bot's gates. Off-grid values read the nearest grid
 * point at or below them (MIN 300 reads 250), else the lowest.
 */
export function rowAt(g: WalletGrade | undefined, gates: Gates, sweeps: 'train' | 'holdout' = 'train'): CapRow | undefined {
  if (!g) return undefined;
  const table = sweeps === 'holdout' ? g.holdoutSweeps : g.sweeps;
  if (!table) return undefined;
  const mins = Object.keys(table).map(Number).sort((a, b) => a - b);
  const min = [...mins].reverse().find((m) => m <= gates.minUsd) ?? mins[0];
  const rows = min === undefined ? [] : (table[String(min)] ?? []);
  return [...rows].reverse().find((r) => r.cap <= gates.cap) ?? rows[0];
}

/**
 * CLAUDE.md's gate rule: of the usable cells, the smallest slippage cap that
 * keeps ≥90% of the best expected monthly profit (more profit breaks a tie).
 * Null when nothing usable makes money.
 */
export function pickGates(g: WalletGrade | undefined, keepShare: number = REVIEW_RULE.keepShare): (Gates & { row: CapRow }) | null {
  if (!g) return null;
  const cells: (Gates & { row: CapRow })[] = [];
  for (const [min, rows] of Object.entries(g.sweeps)) {
    for (const row of rows) if (usable(row)) cells.push({ minUsd: Number(min), cap: row.cap, row });
  }
  const best = Math.max(0, ...cells.map((c) => c.row.monthlyProfit));
  if (best <= 0) return null;
  const keep = cells.filter((c) => c.row.monthlyProfit >= keepShare * best);
  keep.sort((a, b) => a.cap - b.cap || b.row.monthlyProfit - a.row.monthlyProfit);
  return keep[0] ?? null;
}

/**
 * A: the 95% range is above zero at 3 s AND 6 s, and both halves of the month
 *    made money - the halves are what would have caught 1e52 (+18% then −2%).
 * B: profitable at both latencies, but the range reaches zero or a half lost.
 * WATCH: too few trades to say. REJECT: not profitable.
 *
 * The letter is graded on the train window only. The holdout week is a separate
 * ADD gate in proposeCandidate (holdoutAgrees), not part of the letter.
 */
export function gradeLetter(r3: CapRow | undefined, r6: CapRow | undefined, halves?: { first: number; second: number }): Letter {
  if (!usable(r3)) return 'WATCH';
  if (r3.roi <= 0 || (r6 !== undefined && r6.roi <= 0)) return 'REJECT';
  const rangeUp = r3.ci[0] > 0 && (r6 === undefined || r6.ci[0] > 0);
  const halvesUp = !halves || (halves.first > 0 && halves.second > 0);
  return rangeUp && halvesUp ? 'A' : 'B';
}

export function halvesAt(g: WalletGrade | undefined, minUsd: number): { first: number; second: number } | undefined {
  const rows = (g?.rows ?? []).filter((r) => r.minUsd <= minUsd).sort((a, b) => b.minUsd - a.minUsd);
  const r = rows[0];
  return r ? { first: r.firstHalfRoi, second: r.secondHalfRoi } : undefined;
}

/**
 * Shrink a raw ROI toward the fleet prior. Weight = τ² / (τ² + σ²/n): a short
 * hot streak barely moves the prior; a long measured edge keeps most of itself.
 */
export function shrinkRoi(
  roi: number,
  resolved: number,
  rule: Pick<typeof REVIEW_RULE, 'shrinkPrior' | 'shrinkTau' | 'shrinkTradeSd'> = REVIEW_RULE,
): number {
  if (!(resolved > 0) || !Number.isFinite(roi)) return rule.shrinkPrior;
  const se2 = (rule.shrinkTradeSd * rule.shrinkTradeSd) / resolved;
  const tau2 = rule.shrinkTau * rule.shrinkTau;
  const w = tau2 / (tau2 + se2);
  return rule.shrinkPrior + w * (roi - rule.shrinkPrior);
}

/**
 * The held-out week as a VETO on the train grade, at the same gates.
 *
 * One week cannot confirm an edge: ~15 copies carry ±25 points of noise, so
 * the rule before 2026-11-19 ("holdout ROI > 0") passed half of the wallets
 * with no edge and failed ~40% of real +5% ones. What a week can show is a
 * wallet that broke: it stopped trading (fewer than holdoutMinResolved), or it
 * did clearly worse than the train window measured - the week's 95% upper end
 * (by match) below the train ROI. The 90-day record decides the rest.
 *
 * Missing holdout data means the analyzer did not split the window - refuse
 * rather than trust an in-sample grade alone.
 */
export function holdoutAgrees(
  holdout: CapRow | undefined,
  train?: CapRow,
  rule: Pick<typeof REVIEW_RULE, 'holdoutMinResolved'> = REVIEW_RULE,
): { ok: boolean; reason: string } {
  if (!holdout) return { ok: false, reason: 'no holdout week graded (re-run with --holdout-days)' };
  if (holdout.resolved < rule.holdoutMinResolved) {
    return {
      ok: false,
      reason: `holdout week has only ${holdout.resolved} resolved (< ${rule.holdoutMinResolved}): too little trading to check the grade`,
    };
  }
  const trainRoi = train?.roi ?? 0;
  if (holdout.ci[1] < trainRoi) {
    return {
      ok: false,
      reason:
        `holdout week ${pct(holdout.roi)} (95% ${range(holdout)}) on ${holdout.resolved} resolved, ` +
        `clearly below the train window's ${pct(trainRoi)}: the edge did not carry over`,
    };
  }
  return { ok: true, reason: `holdout ${pct(holdout.roi)} (95% ${range(holdout)}) on ${holdout.resolved} resolved, consistent with the grade` };
}

/**
 * A review's verdict on whether a wallet's grade can stand in for the paper
 * wait on the live bar (promotion.ts promotionVerdict). Written per subject
 * into the report; the bot reads the newest verdict per wallet and category
 * (src/grade-pass.ts). null = no verdict this run (an older one may stand).
 */
export interface GradePass {
  ok: boolean;
  reason: string;
}

/**
 * A new candidate's pass: its ADD (grade A on the train window, holdout not
 * contradicting it), unless discovery itself saw the held-out week - then the
 * week was part of what picked the wallet and checks nothing.
 */
export function candidateGradePass(p: Proposal, discoveryLeak: boolean): GradePass {
  if (p.action !== 'ADD') return { ok: false, reason: p.reasons.join('; ') };
  if (discoveryLeak) {
    return { ok: false, reason: 'discovery read a leaderboard that includes the holdout week (no snapshot 7-14 days old): paper bar applies' };
  }
  return { ok: true, reason: p.reasons.join('; ') };
}

/**
 * An existing paper bot's pass: grade A at its own gates and the holdout week
 * not contradicting it. null for a bot younger than the holdout: the run that
 * added it picked it on data overlapping this week, so its ADD's verdict
 * stands instead.
 */
export function paperGradePass(
  letter: Letter,
  train: CapRow | undefined,
  holdout: CapRow | undefined,
  paperDays: number | undefined,
  rule: Pick<typeof REVIEW_RULE, 'holdoutDays' | 'holdoutMinResolved'> = REVIEW_RULE,
): GradePass | null {
  if (paperDays === undefined || paperDays < rule.holdoutDays) return null;
  if (letter !== 'A') return { ok: false, reason: `grade ${letter} at its gates` };
  const h = holdoutAgrees(holdout, train, rule);
  return h.ok ? { ok: true, reason: `grade A at its gates; ${h.reason}` } : { ok: false, reason: `grade A at its gates, but ${h.reason}` };
}

/** A leaderboard CSV a past run saved, and when it was read. */
export interface LeaderboardSnapshot {
  file: string;
  at: number;
}

/**
 * The leaderboard discovery reads: the newest one saved holdoutDays (± slack)
 * to holdoutDays + snapshotMaxExtraDays ago, so the P&L that ranked a wallet
 * never covers the held-out week. Today's leaderboard ranks on the last 30
 * days: a wallet that reached the top 1,000 on a lucky last week would be
 * picked on the very week meant to test it. null = no such file (discovery
 * then uses today's, and its candidates get no grade pass).
 */
export function pickDiscoverySnapshot(
  snaps: readonly LeaderboardSnapshot[],
  now: number,
  rule: Pick<typeof REVIEW_RULE, 'holdoutDays' | 'snapshotSlackDays' | 'snapshotMaxExtraDays'> = REVIEW_RULE,
): LeaderboardSnapshot | null {
  const day = 86_400_000;
  const minAge = (rule.holdoutDays - rule.snapshotSlackDays) * day;
  const maxAge = (rule.holdoutDays + rule.snapshotMaxExtraDays) * day;
  return [...snaps].filter((s) => now - s.at >= minAge && now - s.at <= maxAge).sort((a, b) => b.at - a.at)[0] ?? null;
}

/** Style fields at a MIN_COPY_USD row (or the lowest available). */
export function styleAt(g: WalletGrade | undefined, minUsd = 0): GradeStyle | undefined {
  const rows = (g?.rows ?? []).filter((r) => r.minUsd <= minUsd).sort((a, b) => b.minUsd - a.minUsd);
  const r = rows[0];
  if (!r || r.tStat === undefined || r.takerShare === undefined || r.inPlayShare === undefined) return undefined;
  return {
    tStat: r.tStat,
    preKickShare: 1 - r.inPlayShare,
    takerShare: r.takerShare,
    resolved: r.resolved ?? 0,
  };
}

/**
 * Rank key for candidates: prefer a long measured edge (t-stat), then
 * pre-match share, then taker share. Higher is better.
 */
export function candidateRank(style: GradeStyle | undefined, row: CapRow | undefined): number {
  if (!row) return Number.NEGATIVE_INFINITY;
  const t = style?.tStat ?? (row.resolved > 1 ? row.roi / (REVIEW_RULE.shrinkTradeSd / Math.sqrt(row.resolved)) : 0);
  const pre = style?.preKickShare ?? 0;
  const taker = style?.takerShare ?? 0;
  // t-stat dominates; style breaks ties among similar edges.
  return t * 1000 + pre * 10 + taker;
}

export interface Paper {
  closed: number;
  staked: number;
  pnl: number;
  recentClosed: number;
  recentPnl: number;
  days: number;
}

export type Action = 'KEEP' | 'RETIRE' | 'REGATE' | 'PROMOTE' | 'DROP' | 'ADD' | 'WATCH' | 'REJECT';

export interface Proposal {
  action: Action;
  reasons: string[];
  /** For REGATE and ADD: the gates proposed. */
  gates?: Gates;
}

const pct = (x: number): string => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
const range = (r: CapRow): string => `${pct(r.ci[0])}…${pct(r.ci[1])}`;

export interface BotInput {
  gates: Gates;
  /** The grade at its own gates, 3 s and 6 s. */
  r3: CapRow | undefined;
  r6: CapRow | undefined;
  letter: Letter;
  suggested: (Gates & { row: CapRow }) | null;
  suggestedLetter: Letter | null;
  paper: Paper | undefined;
  /** Gaps against the promotion bar (promotion.ts); empty = clears it. */
  gaps: string[];
  /** Set when a review's grade pass, not the paper record, clears the bar (promotionVerdict). */
  clearedBy?: string;
  daysSinceFill: number;
}

function regate(b: BotInput, rule = REVIEW_RULE): Proposal | null {
  const s = b.suggested;
  if (!s || (s.minUsd === b.gates.minUsd && s.cap === b.gates.cap)) return null;
  if (!b.paper || b.paper.days < rule.minRegateDays) return null;
  if (b.suggestedLetter !== 'A' && b.suggestedLetter !== 'B') return null;
  // What the current gates earned, usable or not. "Unusable" means too few
  // entries to letter-grade, not "earns nothing", and monthly profit already
  // shrinks with the entry count. Read as $0, any B beat it: on 2026-11-06 live
  // c49f at 1000/2¢ ($3.75/mo, +13.3%, 28.2/mo - two short of 30) was re-gated
  // to 0/3¢ ($3.06/mo, +9.7%), printed as "$0.00 → $3.06".
  const now = b.r3 ? b.r3.monthlyProfit : 0;
  if (now >= rule.regateMargin * s.row.monthlyProfit) return null;
  return {
    action: 'REGATE',
    gates: { minUsd: s.minUsd, cap: s.cap },
    reasons: [
      `min ${b.gates.minUsd} / ${b.gates.cap}¢ → ${s.minUsd} / ${s.cap}¢: $${now.toFixed(2)} → $${s.row.monthlyProfit.toFixed(2)}/mo ` +
        `(${pct(s.row.roi)}, 95% ${range(s.row)}, grade ${b.suggestedLetter})`,
    ],
  };
}

/** Paper ROI against the grade's range at its gates, once there is enough to judge. */
function belowRange(b: BotInput, minClosed: number): boolean {
  return !!b.paper && usable(b.r3) && b.paper.closed >= minClosed && b.paper.staked > 0 && b.paper.pnl / b.paper.staked < b.r3.ci[0];
}

/** A paper bot (slots 1-99): retire, re-gate, propose for live, or keep. */
export function proposePaper(b: BotInput & { isLiveTarget: boolean }, rule = REVIEW_RULE): Proposal {
  if (b.daysSinceFill >= rule.stoppedDays) {
    return { action: 'RETIRE', reasons: [`the wallet has not traded for ${Math.floor(b.daysSinceFill)} days`] };
  }
  if (b.letter === 'REJECT' && (b.suggestedLetter === null || b.suggestedLetter === 'REJECT')) {
    return { action: 'RETIRE', reasons: ['no gate is profitable in the fresh grade'] };
  }
  if (belowRange(b, rule.minRetire) && b.paper!.pnl < 0) {
    return {
      action: 'RETIRE',
      reasons: [`paper ${pct(b.paper!.pnl / b.paper!.staked)} on ${b.paper!.closed} closed, below the grade's range ${range(b.r3!)}`],
    };
  }
  const re = regate(b, rule);
  if (re) return re;
  const ok = !belowRange(b, rule.minJudged);
  if (!b.isLiveTarget && b.gaps.length === 0 && b.letter === 'A' && ok) {
    return {
      action: 'PROMOTE',
      reasons: [
        `${b.clearedBy ? `clears the bar on the review's grade (${b.clearedBy}), not yet on paper` : 'clears the paper bar'}; ` +
          `grade A at its gates (${pct(b.r3!.roi)}, 95% ${range(b.r3!)})`,
      ],
    };
  }
  const notes = [`grade ${b.letter}${usable(b.r3) ? ` ${pct(b.r3.roi)} (95% ${range(b.r3)})` : ''}`];
  if (!ok) notes.push(`paper below the grade's range on ${b.paper!.closed} closed - watch`);
  return { action: 'KEEP', reasons: notes };
}

/** A target of a live bot, judged at its live gates and on its paper twin. */
export function proposeLive(b: BotInput & { hasTwin: boolean }, rule = REVIEW_RULE): Proposal {
  if (!b.hasTwin) return { action: 'DROP', reasons: ['no paper twin to measure it'] };
  if (b.daysSinceFill >= rule.liveStoppedDays) {
    return { action: 'DROP', reasons: [`the wallet has not traded for ${Math.floor(b.daysSinceFill)} days`] };
  }
  if (b.letter === 'REJECT') return { action: 'DROP', reasons: ['not profitable at its live gates in the fresh grade'] };
  if (belowRange(b, rule.minJudged)) {
    return {
      action: 'DROP',
      reasons: [`paper twin ${pct(b.paper!.pnl / b.paper!.staked)} on ${b.paper!.closed} closed, below the grade's range ${range(b.r3!)}`],
    };
  }
  const re = regate(b, rule);
  if (re) return re;
  return {
    action: 'KEEP',
    reasons: [`grade ${b.letter} at its live gates`, ...(b.gaps.length ? [`below the paper bar: ${b.gaps.join(', ')}`] : [])],
  };
}

/** A wallet found by discovery: a paper slot for an A, nothing yet for the rest. */
export function proposeCandidate(
  letter: Letter,
  suggested: (Gates & { row: CapRow }) | null,
  spanDays = Infinity,
  rule = REVIEW_RULE,
  holdout?: CapRow | undefined,
): Proposal {
  if (letter === 'A' && suggested && spanDays < rule.minHistoryDays) {
    return { action: 'WATCH', reasons: [`grade A, but on only ${spanDays.toFixed(1)} days of history (< ${rule.minHistoryDays})`] };
  }
  if (letter === 'A' && suggested) {
    const held = holdoutAgrees(holdout, suggested.row, rule);
    if (!held.ok) {
      return { action: 'WATCH', reasons: [`grade A on the train window, but ${held.reason}`] };
    }
    const shrunk = shrinkRoi(suggested.row.roi, suggested.row.resolved, rule);
    return {
      action: 'ADD',
      gates: { minUsd: suggested.minUsd, cap: suggested.cap },
      reasons: [
        `grade A: raw ${pct(suggested.row.roi)} (95% ${range(suggested.row)}), shrunk ${pct(shrunk)}, ` +
          `${Math.round(suggested.row.perMonth)}/mo, $${suggested.row.monthlyProfit.toFixed(2)}/mo at $1; ${held.reason}`,
      ],
    };
  }
  if (letter === 'REJECT') return { action: 'REJECT', reasons: ['not profitable after measured slippage and fees'] };
  return { action: 'WATCH', reasons: [letter === 'WATCH' ? 'too few trades to grade' : 'grade B: positive, not yet A'] };
}

// ── forecast scorecard ─────────────────────────────────────────────────────

/** One automatic bot that a past review added on a grade-A forecast. */
export interface ScorecardBot {
  /** Review run id that added it, when known. */
  runId: string;
  label: string;
  wallet: string;
  /** Predicted ROI from the ADD reason (raw, before shrinkage). */
  predictedRoi: number;
  predictedLo: number;
  predictedHi: number;
  predictedPerMonth: number;
  predictedUsdMonth: number;
  /** Realised paper book since add. */
  closed: number;
  staked: number;
  pnl: number;
  realisedRoi: number;
}

export interface ScorecardSummary {
  bots: number;
  judged: number;
  meanPredictedRoi: number;
  pooledRealisedRoi: number;
  /** Of judged bots, how many realised below the grade's 95% low. */
  belowRange: number;
  /** Of judged bots, how many realised ROI > 0. */
  profitable: number;
  lines: string[];
}

const GRADE_A_RE =
  /grade A:\s*(?:raw\s+)?([+\-−][\d.]+)%\s*\(95%\s*([+\-−][\d.]+)%…([+\-−][\d.]+)%\)(?:,\s*shrunk\s+[+\-−][\d.]+%)?,\s*(\d+)\/mo,\s*\$([\d.]+)\/mo/;

/** Parse the predicted numbers out of an ADD reason string. */
export function parseGradeForecast(reason: string): Omit<ScorecardBot, 'runId' | 'label' | 'wallet' | 'closed' | 'staked' | 'pnl' | 'realisedRoi'> | null {
  const m = reason.match(GRADE_A_RE);
  if (!m) return null;
  const num = (s: string) => Number(s.replace('−', '-'));
  return {
    predictedRoi: num(m[1]!) / 100,
    predictedLo: num(m[2]!) / 100,
    predictedHi: num(m[3]!) / 100,
    predictedPerMonth: Number(m[4]),
    predictedUsdMonth: Number(m[5]),
  };
}

/**
 * Scorecard of past ADD forecasts against what those paper bots then did.
 * Printed every review so a wrong measurement stays visible (PROJECT-REVIEW §5 item 7).
 */
export function forecastScorecard(
  bots: ScorecardBot[],
  minJudged = REVIEW_RULE.minJudged,
): ScorecardSummary {
  const judged = bots.filter((b) => b.closed >= minJudged);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const mean = (xs: number[]) => (xs.length ? sum(xs) / xs.length : NaN);
  const staked = sum(bots.map((b) => b.staked));
  const pnl = sum(bots.map((b) => b.pnl));
  const pooled = staked > 0 ? pnl / staked : NaN;
  const below = judged.filter((b) => b.realisedRoi < b.predictedLo).length;
  const profit = judged.filter((b) => b.realisedRoi > 0).length;
  const pct1 = (x: number) => (Number.isFinite(x) ? pct(x) : '—');
  const lines = [
    `Past ADD forecasts vs paper: ${bots.length} bots, ${judged.length} with ≥${minJudged} closed.`,
    `  mean predicted ROI ${pct1(mean(bots.map((b) => b.predictedRoi)))} → pooled realised ${pct1(pooled)}` +
      (staked > 0 ? ` on $${staked.toFixed(0)} staked` : ''),
    judged.length
      ? `  of judged: ${profit}/${judged.length} profitable, ${below}/${judged.length} below their grade's 95% low` +
        ` (≈${(judged.length * 0.025).toFixed(1)} expected if the range were honest)`
      : '  not enough closed trades yet to judge calibration.',
  ];
  return {
    bots: bots.length,
    judged: judged.length,
    meanPredictedRoi: mean(bots.map((b) => b.predictedRoi)),
    pooledRealisedRoi: pooled,
    belowRange: below,
    profitable: profit,
    lines,
  };
}

// ── discovery ──────────────────────────────────────────────────────────────

export const DISCOVERY_RULE = {
  /** Settled positions held to resolution: a wallet that mostly trades out is not graded on its own exits. */
  minHeld: 30,
  /**
   * The prediction score must sit this many standard errors above 0.
   *
   * It was a flat score ≥ 3c, a copier's rough break-even (≈1c slippage + the
   * 5% taker fee, up to 1.25c a share) - but each held position settles at 0
   * or 1, so the score of a typical wallet (209 held, 2026-11-02) carries a
   * standard error of ~3c: 3.0 was about one standard error of evidence, and
   * the grades showed no step at 3 (score 0-3: 11% grade A, +5.4% median ROI;
   * 3-5: 17%, +6.0%). Replayed on the 2026-11-02 leaderboard, one SE grades 248
   * wallets where the flat 3 graded 222: 198 in both, 50 with a small but
   * well-measured edge added, 24 inside their own noise dropped. The grade,
   * with measured slippage, fees and a 95% range, decides.
   */
  minPredictionSe: 1,
  /**
   * A wallet idle this long has stopped, whatever its month was. 7 since
   * 2026-11-17 (it was 4, at the user's request): a week covers a wallet that
   * plays only weekend leagues or skips a quiet midweek, and a run is weekly.
   */
  activeWithinDays: 7,
} as const;

/** The first discovery filter a leaderboard row fails, or null when it passes them all. */
export type DiscoveryMiss = 'fewHeld' | 'lowScore' | 'idle';

export function discoveryMiss(r: Record<string, string>, now: number, rule = DISCOVERY_RULE): DiscoveryMiss | null {
  if (!(Number(r.held_to_resolution) >= rule.minHeld)) return 'fewHeld';
  const score = r.prediction_score === '' || r.prediction_score === undefined ? Number.NaN : Number(r.prediction_score);
  if (!(score >= rule.minPredictionSe * predictionSe(r))) return 'lowScore';
  if (!(Date.parse(r.last_active ?? '') >= now - rule.activeWithinDays * 86_400_000)) return 'idle';
  return null;
}

/**
 * Where a run's leaderboard went, for the report's few-line summary
 * (discovered → filtered → already covered → graded). Each row is counted
 * once: a filtered row under the first rule it fails, in the rule's order.
 */
export interface DiscoveryFunnel {
  /** Rows the leaderboard read (its top --top by 30-day P&L). */
  leaderboard: number;
  filtered: Record<DiscoveryMiss, number>;
  /** Passed the filters, but already covered in this run's category (knownIn). */
  known: number;
  /** New and passing, but beyond --candidates. */
  capped: number;
  /** Graded this run. */
  candidates: number;
  rule: { minHeld: number; minPredictionSe: number; activeWithinDays: number };
}

/** Discovery's candidates, best prediction score first, and the funnel that led to them. */
export function discoveryFunnel(
  rows: Record<string, string>[],
  now: number,
  known: ReadonlySet<string>,
  max = Infinity,
  rule = DISCOVERY_RULE,
): { funnel: DiscoveryFunnel; picked: Record<string, string>[] } {
  const filtered: Record<DiscoveryMiss, number> = { fewHeld: 0, lowScore: 0, idle: 0 };
  let nKnown = 0;
  const pass: Record<string, string>[] = [];
  for (const r of rows) {
    const miss = discoveryMiss(r, now, rule);
    if (miss) filtered[miss]++;
    else if (known.has((r.address ?? '').toLowerCase())) nKnown++;
    else pass.push(r);
  }
  pass.sort((a, b) => Number(b.prediction_score) - Number(a.prediction_score));
  const picked = pass.slice(0, max);
  return {
    funnel: {
      leaderboard: rows.length,
      filtered,
      known: nKnown,
      capped: pass.length - picked.length,
      candidates: picked.length,
      rule: { minHeld: rule.minHeld, minPredictionSe: rule.minPredictionSe, activeWithinDays: rule.activeWithinDays },
    },
    picked,
  };
}

/**
 * The prediction score and its standard error, from a wallet's positions held
 * to resolution: the mean of (settlement − average entry) × 100, in cents a
 * share.
 *
 * The SE is the one the question needs - "better than the price?" - so it is
 * taken under no edge: a position bought at p then settles at 1 with
 * probability p, a spread of √(p(1−p)) per share. Entry price and outcome move
 * together (favourites win), so a coin-flip spread from the win rate overstated
 * it, and the wallets' own scatter is no test of zero (thirty winners bought at
 * 95c scatter by nothing).
 */
export function predictionScore(held: { avg: number; cur: number }[]): { score: number; se: number } | null {
  const n = held.length;
  if (n === 0) return null;
  const score = (held.reduce((a, p) => a + (p.cur - p.avg), 0) / n) * 100;
  const variance = held.reduce((a, p) => a + Math.min(Math.max(p.avg, 0), 1) * (1 - Math.min(Math.max(p.avg, 0), 1)), 0);
  return { score, se: (100 * Math.sqrt(variance)) / n };
}

/**
 * The score's standard error from a leaderboard row: its `prediction_se`, or -
 * for a CSV from before that column, which has no entry prices - the coarser
 * coin-flip spread of its resolution win rate.
 */
export function predictionSe(r: Record<string, string>): number {
  const se = Number(r.prediction_se);
  if (r.prediction_se && Number.isFinite(se) && se > 0) return se;
  const n = Number(r.held_to_resolution);
  const w = Number(r.resolution_win_rate);
  if (!(n > 0) || !Number.isFinite(w)) return Number.POSITIVE_INFINITY;
  const ws = (w * n + 1) / (n + 2);
  return (100 * Math.sqrt(ws * (1 - ws))) / Math.sqrt(n);
}

/**
 * A leaderboard row worth grading. There is no esports-share floor (it was
 * 60%, and dropped 23 of 132 on 2026-10-28): candidates are graded on their
 * esports fills only (--scope=esports, what an E-bot copies), and the grade's
 * 30 entries a month decides whether that part is enough.
 */
export function discoverable(r: Record<string, string>, now: number, rule = DISCOVERY_RULE): boolean {
  return discoveryMiss(r, now, rule) === null;
}

// ── who discovery leaves out ───────────────────────────────────────────────

/**
 * A wallet the review already covers, and in which category. `any` covers
 * both: a wallet watched without a bot, or a retired one whose category the
 * record does not say.
 */
export interface KnownWallet {
  wallet: string;
  category: string;
}

/**
 * The wallets a run's discovery skips: those already covered in ITS category.
 * A wallet copied (or retired) in the other category is graded again here, on
 * this category's trades - a wallet strong at both gets an E- and an S- bot,
 * each copying its own markets (user, 2026-11-16). Until then any bot in either
 * category hid a wallet from both runs.
 */
export function knownIn(category: ReviewCategory, known: readonly KnownWallet[]): Set<string> {
  return new Set(known.filter((k) => k.category === category || k.category === 'any').map((k) => k.wallet.toLowerCase()));
}

/**
 * The retired wallets in docs/SLOT-HISTORY.md or saved-bots.md, each in the
 * category its slot says (`COPY74`, `S-4042`, a table row starting `| 74 |`).
 * A line naming no slot covers both categories, as every line did before.
 */
export function historyWallets(text: string, categoryOfSlot: (slot: number) => string): KnownWallet[] {
  const out: KnownWallet[] = [];
  for (const line of text.split('\n')) {
    const wallets = line.match(/0x[0-9a-fA-F]{40}/g);
    if (!wallets) continue;
    const slots = [
      ...[...line.matchAll(/COPY(\d+)/g)].map((m) => Number(m[1])),
      ...[...line.matchAll(/\b[ESW]-(\d+)\b/g)].map((m) => Number(m[1])),
      ...[...line.matchAll(/^\|\s*(\d+)\s*\|/g)].map((m) => Number(m[1])),
    ];
    const cats = [...new Set(slots.map(categoryOfSlot))];
    for (const w of wallets) {
      for (const category of cats.length ? cats : ['any']) out.push({ wallet: w.toLowerCase(), category });
    }
  }
  return out;
}

// ── naming a new paper bot ─────────────────────────────────────────────────

/** The two categories a review run grades, one per run. */
export type ReviewCategory = 'esports' | 'sports';

/**
 * Which weekly run grades a paper bot or live target, from the markets it
 * copies. Sports-only → the sports run; anything else (esports, both, weather)
 * → the esports run. Live targets are split the same way so a sports portfolio
 * is not graded inside the esports review (and the reverse).
 */
export function reviewCategoryOfScope(scope: readonly string[]): ReviewCategory {
  return scope.length > 0 && scope.every((c) => c === 'sports') ? 'sports' : 'esports';
}

/**
 * The analyzer flags a grade's categories add: every grade drops stale snipes
 * (src/stale-snipe.ts), sports also pays each market's own fee.
 *
 * Until 2026-11-18 only sports grades dropped them, so esports grades still
 * counted an in-play entry no one traded after as filled at the wallet's
 * median slip. Slot 101's esports live rows graded ~$2,900/mo at their sizes
 * while 101 had booked -$116 and the paper fleet -$109
 * (docs/PROFIT-SYSTEM-ANALYSIS-2026-11-18.md, B1). An esports map or round
 * swings a book as a goal does; a copier seconds late gets no such price.
 */
export function gradeFlags(scope: readonly string[]): string[] {
  // Hold out the last week from gate picking / the letter; drop every
  // unpriced non-deferred entry (pre-match included) - review-v2.
  return [
    ...(scope.includes('sports') ? ['--fee=market'] : []),
    '--drop-stale-snipes',
    `--holdout-days=${REVIEW_RULE.holdoutDays}`,
    // The held-out week trade by trade, for the dashboard's simulated rows.
    '--dump-holdout',
  ];
}

/**
 * The live bots a review grades and proposes on: enabled ones only. A disabled
 * live slot copies nothing, so it is not graded, proposed on or counted as
 * covering a wallet. On 2026-11-16 the review still proposed a REGATE and two
 * DROPs for slot 100 after it was switched off (COPY100_ENABLED=false): noise
 * next to slot 101's real proposals.
 */
export function reviewedLiveBots<B extends { paper: boolean; enabled: boolean }>(bots: readonly B[]): B[] {
  return bots.filter((b) => !b.paper && b.enabled);
}

/**
 * "cs2 78% · other 20% · lol 2%" → "cs2"; "lol 79% · dota2 18%" → "loldota".
 * With no league at 15%: "esports", or "multi" for sports (as the .env sports
 * bots were named - a soccer wallet spreads over many leagues).
 */
export function disciplineTag(leagueMix: string, category: ReviewCategory = 'esports'): string {
  const parts = leagueMix
    .split('·')
    .map((p) => p.trim().match(/^(\S+)\s+(\d+)%$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => ({ name: m[1]!.replace(/^dota2$/, 'dota'), share: Number(m[2]) }))
    .filter((p) => p.name !== 'other' && p.share >= 15)
    .sort((a, b) => b.share - a.share);
  return parts.length ? parts.map((p) => p.name).join('') : category === 'sports' ? 'multi' : 'esports';
}

/**
 * The prefix an automatic bot's label starts with: `m01` for the first review
 * run started by hand that added bots, `a01` for the first scheduled one. Every
 * bot a run adds shares it, and the count moves only when a run adds a bot, so
 * it is one past the highest in use - retired bots included, since their labels
 * stay. .env bots keep the screening generations (`7th-`, `13th-`).
 */
export function runPrefix(kind: 'manual' | 'scheduled', labels: string[]): string {
  const letter = kind === 'manual' ? 'm' : 'a';
  const re = new RegExp(`^${letter}(\\d+)-`);
  const used = labels.map((l) => Number(l.match(re)?.[1] ?? 0));
  return `${letter}${String(Math.max(0, ...used) + 1).padStart(2, '0')}`;
}

/**
 * What a run is called in Telegram and in its report. Only the scheduled run is
 * weekly; until 2026-11-15 a dashboard "Run review" was also titled "Weekly
 * review", which read as a second scheduled run.
 */
export function reviewTitle(kind: 'manual' | 'scheduled'): string {
  return kind === 'scheduled' ? 'Scheduled weekly review' : 'Manual review';
}

/**
 * `m01-cs2-somename-ab12`. A wallet with no Polymarket name has no name part
 * (`m01-cs2-ab12`): Polymarket shows such a wallet as `0x<address>-<ms>`.
 */
export function labelFor(prefix: string, leagueMix: string, name: string, address: string, category: ReviewCategory = 'esports'): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
  const named = slug && !/^0x/i.test(name) ? [slug] : [];
  return [prefix, disciplineTag(leagueMix, category), ...named, address.slice(2, 6).toLowerCase()].join('-');
}

// ── progress of a run, for the dashboard's bar ─────────────────────────────

/** One step of a review run: how many units (wallets) and about how long each takes. */
export interface ReviewStep {
  label: string;
  units: number;
  secPerUnit: number;
}

/**
 * Seconds per wallet, from the 2026-10-28..11-03 runs: the leaderboard read
 * ~0.7 s a wallet (682 s for 1,000); grading a new candidate 4-18 s a wallet
 * at each latency (3,533 s for 191 at 3 s on the first run, 810 s for 187 at
 * 6 s once its history was cached); an existing bot's wallet well under 1 s,
 * its history topped up rather than read. Only the shares matter - the time
 * left is scaled by how fast this run has actually gone.
 */
export const STEP_SECONDS = { leaderboard: 0.7, candidate: 10, bot: 0.5 } as const;

export interface ReviewProgress {
  /** 1-based step now running, of `steps`. */
  step: number;
  steps: number;
  label: string;
  /** Inside the step: wallets done of total, as its script last reported. */
  done: number;
  total: number;
  /** 0-1 over the whole run, steps weighted by their expected time. */
  share: number;
  /** Estimated time left; null until enough of the run is done to say. */
  etaMs: number | null;
  updatedAt: number;
}

export function reviewProgress(steps: ReviewStep[], index: number, done: number, total: number, elapsedMs: number, now: number): ReviewProgress {
  const weight = (s: ReviewStep): number => Math.max(0, s.units) * s.secPerUnit;
  const all = steps.reduce((sum, s) => sum + weight(s), 0);
  const i = Math.min(Math.max(0, index), Math.max(0, steps.length - 1));
  const inStep = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  const behind = steps.slice(0, i).reduce((sum, s) => sum + weight(s), 0) + (steps[i] ? weight(steps[i]!) * inStep : 0);
  const share = all > 0 ? Math.min(1, behind / all) : 0;
  // Below 3% the rate is mostly start-up time, and says little about the rest.
  const etaMs = share >= 0.03 && share < 1 ? Math.round((elapsedMs * (1 - share)) / share) : share >= 1 ? 0 : null;
  return { step: i + 1, steps: steps.length, label: steps[i]?.label ?? '', done, total, share, etaMs, updatedAt: now };
}

/** The lowest slot in [first, last] that is neither configured nor carrying history. */
export function lowestFreeSlots(first: number, last: number, taken: Set<number>, n: number): number[] {
  const out: number[] = [];
  for (let id = first; id <= last && out.length < n; id++) if (!taken.has(id)) out.push(id);
  return out;
}

/** A minimal CSV reader: commas, double-quoted fields, "" escapes. */
export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const split = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!;
      if (q) {
        if (c === '"' && line[i + 1] === '"') (cur += '"'), i++;
        else if (c === '"') q = false;
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',') out.push(cur), (cur = '');
      else cur += c;
    }
    out.push(cur);
    return out;
  };
  const [head, ...rest] = lines;
  if (!head) return [];
  const keys = split(head);
  return rest.map((l) => Object.fromEntries(split(l).map((v, i) => [keys[i] ?? String(i), v])));
}
