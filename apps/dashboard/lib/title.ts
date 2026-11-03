import type { BotCategory, CategoryFilter } from './category';
import type { BotMode } from './mode';

/**
 * Browser tab titles: the page, then whatever filter narrows it ("Trades · Esports · Live").
 * No product name: the favicon already says which site the tab is.
 */
export function tabTitle(...parts: (string | null | undefined | false)[]): string {
  return parts.filter(Boolean).join(' · ');
}

const CATEGORY_NAME: Record<BotCategory, string> = {
  esports: 'Esports',
  sports: 'Sports',
  weather: 'Weather',
  live: 'Live',
};

export function categoryName(cat: CategoryFilter | BotCategory | null): string | null {
  return cat && cat !== 'all' ? CATEGORY_NAME[cat] : null;
}

export function modeName(mode: BotMode): string | null {
  return mode === 'all' ? null : mode === 'live' ? 'Live' : 'Paper';
}
