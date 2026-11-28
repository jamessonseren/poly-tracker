/**
 * A live portfolio's key: one target wallet in one market category.
 *
 * Since 2026-11-16 one wallet can be two portfolios in the same live bot - its
 * esports trades and its sports trades, each with its own gates, pause, mark,
 * results and paper twin (an E- and an S- bot), because a wallet strong at both
 * is graded apart in each review. Crypto is a category too (live slots 104/105,
 * since 2026-11-27): the same one-wallet-one-category key. The bot sends
 * `key` = `<wallet>:<category>`;
 * a target from before then (or a .env line with no category) is keyed by the
 * bare wallet and has no category. Mirrors targetKey in apps/bot/src/config.ts.
 *
 * Plain functions, no React: shared by server pages and client components.
 */

export type PortfolioCategory = 'esports' | 'sports' | 'weather' | 'crypto';

/** The bot's order (MARKET_CATEGORIES), so a choice lists the same way everywhere. */
export const PORTFOLIO_CATEGORIES: PortfolioCategory[] = ['esports', 'sports', 'weather', 'crypto'];

export const PORTFOLIO_SHORT: Record<PortfolioCategory, string> = { esports: 'ES', sports: 'SP', weather: 'WE', crypto: 'CR' };

export function asPortfolioCategory(v: unknown): PortfolioCategory | null {
  return typeof v === 'string' && (PORTFOLIO_CATEGORIES as string[]).includes(v) ? (v as PortfolioCategory) : null;
}

export function portfolioKey(wallet: string, category?: string | null): string {
  const w = (wallet ?? '').toLowerCase();
  const c = asPortfolioCategory(category);
  return c ? `${w}:${c}` : w;
}

/** A row's key: the one the bot sent, else built from its wallet and category (rows from an older bot). */
export function keyOf(t: { wallet: string; key?: string | null; category?: string | null }): string {
  return t.key ? t.key.toLowerCase() : portfolioKey(t.wallet, t.category);
}

export function walletOfKey(key: string): string {
  return key.split(':')[0]!.toLowerCase();
}

export function categoryOfKey(key: string): PortfolioCategory | null {
  return asPortfolioCategory(key.split(':')[1]);
}

/**
 * Which of a bot's portfolios a trade or decision belongs to, from its source
 * wallet and its market's category ('' when the bot could not tell).
 *
 *   - the wallet's portfolio in that category, when it has one;
 *   - else the wallet's only portfolio: all its rows were one target's book
 *     before categories (and a row with no category cannot be placed otherwise);
 *   - else its legacy (category-less) portfolio, which copies every category;
 *   - else none: a row of a two-portfolio wallet whose category is unknown is
 *     left out rather than credited to the wrong one.
 */
export function portfolioResolver(keys: Iterable<string>): (wallet: string, category?: string | null) => string | undefined {
  const byWallet = new Map<string, string[]>();
  for (const k of keys) {
    const key = k.toLowerCase();
    const w = walletOfKey(key);
    const list = byWallet.get(w) ?? [];
    if (!list.includes(key)) list.push(key);
    byWallet.set(w, list);
  }
  return (wallet, category) => {
    const w = (wallet ?? '').toLowerCase();
    const list = byWallet.get(w);
    if (!list?.length) return undefined;
    const c = asPortfolioCategory(category);
    if (c && list.includes(`${w}:${c}`)) return `${w}:${c}`;
    if (list.length === 1) return list[0];
    if (list.includes(w)) return w;
    return undefined;
  };
}

/** How many portfolios each wallet has: a badge is only needed where two could look alike. */
export function portfoliosPerWallet(keys: Iterable<string>): Map<string, number> {
  const out = new Map<string, number>();
  for (const k of new Set([...keys].map((x) => x.toLowerCase()))) {
    const w = walletOfKey(k);
    out.set(w, (out.get(w) ?? 0) + 1);
  }
  return out;
}
