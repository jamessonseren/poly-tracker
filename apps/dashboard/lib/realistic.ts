/**
 * A grade cut down to what the paper twin has actually shown.
 *
 * The Expected profit panel used to show grade × size alone. On 2026-11-18 that
 * read ~$2,900/mo on slot 101 (esports) and ~$1,800 (sports) while 101 had
 * booked -$116 and the whole paper fleet -$109 on $7,033
 * (docs/PROFIT-SYSTEM-ANALYSIS-2026-11-18.md). The grade is an upper bound: it
 * counts every gated fill as copyable and prices unresolved ones at the
 * resolved mean. Two cuts, each from the paper twin (the same wallet at $1,
 * same gates, no bankroll bind):
 *
 *   ROI   - the twin's own ROI once it has PAPER_CLOSED closed trades (the
 *           promotion bar's count), never above the grade's; before that the
 *           grade's lower 95% bound, so an unproven B with a CI through zero
 *           is worth nothing here rather than its point estimate.
 *   Fill  - the twin's closed trades per 30 days over the grade's entries per
 *           month, once it has run FILL_DAYS (capped at 1): the share of the
 *           graded volume a copier really got. lightotunnel's grade said
 *           +16.5%; its twin made +1.1%.
 *
 * Live P&L per target is not used: it books only when the whole token is flat
 * and resolutions land under 'resolution' (the same analysis, B3), so it is
 * not yet a fair per-target number.
 */

/** Closed paper trades before the twin's ROI replaces the grade's lower bound (promotion bar). */
export const PAPER_CLOSED = 30;
/** Days a twin must have run before its pace says anything about the fill rate. */
export const FILL_DAYS = 7;
const MONTH_DAYS = 30;

export interface PaperRecord {
  closed: number;
  staked: number;
  pnl: number;
  days: number;
}

export interface Realistic {
  roi: number;
  /** paper: the twin's ROI (≥ PAPER_CLOSED closed); ci-low: the grade's lower 95% bound. */
  roiBasis: 'paper' | 'ci-low';
  /** 0..1 of the graded entries a month. */
  fill: number;
  /** paper: the twin's pace; none: no twin with FILL_DAYS behind it (taken as 1). */
  fillBasis: 'paper' | 'none';
  /** Entries a month after the fill cut. */
  perMonth: number;
  /** Dollars a month at this size. */
  profit: number;
}

export function realisticOf(
  grade: { roi: number; ci: [number, number]; perMonth: number },
  paper: PaperRecord | null,
  size: number,
): Realistic {
  const paperRoi = paper && paper.closed >= PAPER_CLOSED && paper.staked > 0 ? paper.pnl / paper.staked : null;
  const roi = paperRoi !== null ? Math.min(grade.roi, paperRoi) : Math.min(grade.roi, grade.ci[0]);
  const pace = paper && paper.days >= FILL_DAYS ? (paper.closed / paper.days) * MONTH_DAYS : null;
  const fill = pace !== null && grade.perMonth > 0 ? Math.max(0, Math.min(1, pace / grade.perMonth)) : 1;
  const perMonth = grade.perMonth * fill;
  return {
    roi,
    roiBasis: paperRoi !== null ? 'paper' : 'ci-low',
    fill,
    fillBasis: pace !== null && grade.perMonth > 0 ? 'paper' : 'none',
    perMonth,
    profit: perMonth * size * roi,
  };
}
