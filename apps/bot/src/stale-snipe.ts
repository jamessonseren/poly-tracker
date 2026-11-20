/**
 * The unpriced-entry rule of `analyze-targets --drop-stale-snipes` (every weekly
 * grade since 2026-11-18). Kept apart from that script so the self-test can
 * check it without running a grade.
 *
 * An entry that no one traded after (no taker trade in the copy-slip window, so
 * `copySlip` is null) has no evidence a copier seconds late could have bought
 * at any price. Until 2026-11-19 only in-play ones were dropped; unmeasured
 * pre-match entries took the wallet's median slip and counted as filled. That
 * filled grades with prices the grade never saw. The review's measurement fix
 * drops every non-deferred unpriced entry - before kickoff included.
 *
 * Until 2026-11-16 this dropped in-play entries only under 20c; above that they
 * took the wallet's median slip. That graded ITF/soccer in-play buyer 0xb595 at
 * +9.3% (95% +3..+16%), 336 copies a month at a 6c cap - a passing sports grade
 * - while its 528 entries with a measured copy price returned -3.3%: all of the
 * profit was 737 unmeasured in-play entries (+22.8% at its 5.3c median slip).
 *
 * A deferred entry is priced near kickoff, not on the post-fill tape, and is
 * never dropped here.
 */
export interface SnipeCheck {
  inPlay: boolean;
  /** Unix ms the copier would buy when the entry was deferred to near kickoff; 0 when it was not. */
  deferAt: number;
  /** Measured copy slip in cents; null when nothing traded after their fill to measure it on. */
  copySlip?: number | null;
}

/** True when the grade must not count this entry as filled (no measured copy price). */
export const isStaleSnipe = (e: SnipeCheck): boolean => !e.deferAt && e.copySlip === null;
