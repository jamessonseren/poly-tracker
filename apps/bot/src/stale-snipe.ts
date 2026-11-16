/**
 * The stale-snipe rule of `analyze-targets --drop-stale-snipes` (sports grades
 * in the weekly review). Kept apart from that script so the self-test can check
 * it without running a grade.
 *
 * An in-play entry that no one traded after (no taker trade in the copy-slip
 * window, so `copySlip` is null) has no evidence a copier seconds late could
 * have bought at any price: the target took the last of a book that a goal or a
 * break of serve had just made stale. The grade must not count it as filled.
 *
 * Until 2026-11-16 this dropped such entries only under 20c; above that they
 * took the wallet's median slip and counted as filled. That graded ITF/soccer
 * in-play buyer 0xb595 at +9.3% (95% +3..+16%), 336 copies a month at a 6c cap
 * - a passing sports grade - while its 528 entries with a measured copy price
 * returned -3.3%: all of the profit was 737 unmeasured in-play entries (+22.8%
 * at its 5.3c median slip), mostly at 20-90c. The cap sweep's tell was a jump
 * at the median slip: every cap from 1c to 5c negative, then 6c positive as all
 * the unmeasured entries came in at once.
 *
 * A deferred entry is priced near kickoff, not on the in-play tape, and is
 * never a snipe; nor is an unmeasured pre-match entry, which keeps the
 * wallet's median slip as before.
 */
export interface SnipeCheck {
  inPlay: boolean;
  /** Unix ms the copier would buy when the entry was deferred to near kickoff; 0 when it was not. */
  deferAt: number;
  /** Measured copy slip in cents; null when nothing traded after their fill to measure it on. */
  copySlip?: number | null;
}

export const isStaleSnipe = (e: SnipeCheck): boolean => e.inPlay && !e.deferAt && e.copySlip === null;
