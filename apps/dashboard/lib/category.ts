/**
 * A bot's market category, from its slot number.
 *
 * Mirrors SLOT_RANGES in apps/bot/src/config.ts: slots come in blocks,
 * one category each. Derived here rather than sent with the snapshot, so the
 * ingest payload and the database are unchanged and every page - including
 * history for bots no longer configured - labels a slot the same way.
 */
export type BotCategory = 'esports' | 'weather' | 'sports' | 'live';

export type CategoryFilter = 'all' | BotCategory;

const RANGES: { first: number; last: number; category: BotCategory }[] = [
  { first: 100, last: 110, category: 'live' },
  { first: 1, last: 50, category: 'esports' },
  { first: 51, last: 70, category: 'weather' },
  { first: 71, last: 99, category: 'sports' },
];

/** Badge and filter text, also the `?cat=` value in lowercase. */
export const CATEGORY_SHORT: Record<BotCategory, string> = {
  esports: 'ES',
  sports: 'SP',
  weather: 'WE',
  live: 'LV',
};

/** Order the filter buttons appear in. */
export const CATEGORIES: BotCategory[] = ['esports', 'sports', 'weather', 'live'];

/** null for a slot outside every block, which then gets no badge. */
export function categoryOf(slot: number): BotCategory | null {
  return RANGES.find((r) => slot >= r.first && slot <= r.last)?.category ?? null;
}

export function parseCategory(value: string | string[] | undefined): CategoryFilter {
  const v = (Array.isArray(value) ? value[0] : value)?.toLowerCase();
  return CATEGORIES.find((c) => CATEGORY_SHORT[c].toLowerCase() === v) ?? 'all';
}

export function filterByCategory<T>(rows: T[], cat: CategoryFilter, slot: (row: T) => number): T[] {
  if (cat === 'all') return rows;
  return rows.filter((r) => categoryOf(slot(r)) === cat);
}

/** Prefix for a card stamp: "WE · " under a filter, nothing without one. */
export function categoryStamp(cat: CategoryFilter): string {
  return cat === 'all' ? '' : `${CATEGORY_SHORT[cat]} · `;
}
