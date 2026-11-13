/** Shared by the server bot page and the client Portfolio table (no 'use client'). */

export type PortfolioTab = 'active' | 'retired';

/** The paper bot that mirrors a target, keyed by lowercased wallet. */
export interface TwinLink {
  bot: number;
  label: string;
}

/** Mark + fav (+ pause) from the registry, keyed by lowercased wallet. Plain object for RSC → client. */
export type PortfolioMetaMap = Record<string, { mark: number; fav: number; paused?: boolean }>;

/** Today's closed-lot stats per target (JST day), for the Results columns. */
export type TodayByWallet = Record<
  string,
  { realized: number; spent: number; wins: number; closed: number; entries: number }
>;

export type TwinsMap = Record<string, TwinLink>;

export function parsePortfolioTab(value: string | undefined): PortfolioTab {
  return value === 'retired' ? 'retired' : 'active';
}
