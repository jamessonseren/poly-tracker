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
  // Automatic paper bots (AUTO_RANGES in apps/bot/src/config.ts), created by the
  // weekly review through the registry. Numbers are never reused.
  { first: 1000, last: 3999, category: 'esports' },
  { first: 4000, last: 5999, category: 'sports' },
  { first: 6000, last: 6999, category: 'weather' },
];

const AUTO_LETTER: { first: number; last: number; letter: string }[] = [
  { first: 1000, last: 3999, letter: 'E' },
  { first: 4000, last: 5999, letter: 'S' },
  { first: 6000, last: 6999, letter: 'W' },
];

/** An automatic bot is shown as E-1000 / S-4000 / W-6000; any other slot as its number. */
export function slotCode(slot: number): string {
  const r = AUTO_LETTER.find((a) => slot >= a.first && slot <= a.last);
  return r ? `${r.letter}-${slot}` : String(slot);
}

export const isAutoSlot = (slot: number): boolean => slot >= 1000;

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

/**
 * The scope: a wallet is proposed for live with - the category its paper twin
 * was graded and run on ('' for a slot outside the three blocks: the form then
 * starts from the live bot's categories). A live bot copies esports and sports
 * alike, so without it an esports grade also sends the wallet's sports trades
 * through, unmeasured.
 */
export function twinScope(slot: number): string {
  const cat = categoryOf(slot);
  return cat === 'esports' || cat === 'sports' || cat === 'weather' ? cat : '';
}

export function parseCategory(value: string | string[] | undefined): CategoryFilter {
  const v = (Array.isArray(value) ? value[0] : value)?.toLowerCase();
  return CATEGORIES.find((c) => CATEGORY_SHORT[c].toLowerCase() === v) ?? 'all';
}

/** The slot blocks of a category as [first, last] pairs, for a filter run in SQL. */
export function categoryRanges(cat: CategoryFilter): Array<[number, number]> {
  if (cat === 'all') return [[-2147483648, 2147483647]];
  return RANGES.filter((r) => r.category === cat).map((r) => [r.first, r.last]);
}

export function filterByCategory<T>(rows: T[], cat: CategoryFilter, slot: (row: T) => number): T[] {
  if (cat === 'all') return rows;
  return rows.filter((r) => categoryOf(slot(r)) === cat);
}

/** Prefix for a card stamp: "WE · " under a filter, nothing without one. */
export function categoryStamp(cat: CategoryFilter): string {
  return cat === 'all' ? '' : `${CATEGORY_SHORT[cat]} · `;
}
