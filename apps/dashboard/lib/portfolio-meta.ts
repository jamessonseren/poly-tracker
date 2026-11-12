/**
 * Live-portfolio mark + favourite rate (mirrors apps/bot/src/portfolio-meta.ts).
 * Display and sort only — never gates or promotion.
 */

export const FAV_MAX = 13;
export const FAV_STAR_MAX = 10;
export const FAV_BIG_BASE = 11;

export function formatMark(mark: number): string {
  return String(Math.max(0, Math.floor(mark))).padStart(3, '0');
}

/** `001 alias` — mark as a prefix, no separate column. */
export function markedLabel(name: string, mark?: number | null): string {
  return mark != null ? `${formatMark(mark)} ${name}` : name;
}

export function favStars(fav: number): number {
  if (fav <= 0) return 0;
  if (fav <= FAV_STAR_MAX) return fav / 2;
  return 5;
}

export function favBig(fav: number): number {
  if (fav < FAV_BIG_BASE) return 0;
  return Math.min(3, fav - FAV_BIG_BASE + 1);
}

/** Sort key: mark ascending (001, 002, …). */
export function comparePortfolio(
  a: { mark?: number | null },
  b: { mark?: number | null },
): number {
  return (a.mark ?? 0) - (b.mark ?? 0);
}
