/**
 * Live-portfolio mark + favourite rate.
 *
 * Mark is a per-live-bot number (shown as 001, 002, …), assigned once and never
 * reused when a target is removed. Fav is the operator's own ranking, separate
 * from the review letter: half-star steps 0…5, then three "big star" tiers.
 *
 * Display and sort only — never gates, promotion, or alerts.
 */

/** Discrete fav levels: 0, 0.5, …, 5, then big★1, big★2, big★3. */
export const FAV_MAX = 13;

/** Half-star steps occupy 0..10; big-star tiers are 11..13. */
export const FAV_STAR_MAX = 10;
export const FAV_BIG_BASE = 11;

export function clampFav(n: unknown): number | null {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > FAV_MAX) return null;
  return n;
}

/** Display form of a mark: 1 → "001". Past 999 just grows (1000, …). */
export function formatMark(mark: number): string {
  return String(Math.max(0, Math.floor(mark))).padStart(3, '0');
}

/** Stars value for levels 0..10 (0, 0.5, …, 5). */
export function favStars(fav: number): number {
  if (fav <= 0) return 0;
  if (fav <= FAV_STAR_MAX) return fav / 2;
  return 5;
}

/** Big-star tier 1..3 for levels 11..13; 0 otherwise. */
export function favBig(fav: number): number {
  if (fav < FAV_BIG_BASE) return 0;
  return Math.min(3, fav - FAV_BIG_BASE + 1);
}

/**
 * Compact fav for Telegram / logs. Empty when unrated (0) so messages stay
 * clean; half stars as "★3.5", big tiers as "✦" / "✦✦" / "✦✦✦" only.
 */
export function formatFavShort(fav: number): string {
  if (fav <= 0) return '';
  const big = favBig(fav);
  if (big > 0) return '✦'.repeat(big);
  const stars = favStars(fav);
  return Number.isInteger(stars) ? `★${stars}` : `★${stars.toFixed(1)}`;
}

/** "001" or "001 · ★3.5" for a Source line. */
export function formatPortfolioTag(mark: number, fav: number): string {
  const m = formatMark(mark);
  const f = formatFavShort(fav);
  return f ? `${m} · ${f}` : m;
}
