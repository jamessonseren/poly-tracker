/**
 * A market filter (the bot's market-filter.ts) as text. Kept apart from
 * lib/registry.ts, which reads the database: the live target form runs in the
 * browser and must not pull pg into its bundle.
 */

/** One rule as the bot's snapshot sends it: a market type, optionally one side. */
export type MarketRule = { type: string; side?: string };

/** A market filter in the `markets:` spelling (`spreads+totals.under`); '' = none. */
export function marketsText(m: ReadonlyArray<MarketRule> | string | null | undefined): string {
  if (!m) return '';
  if (typeof m === 'string') return m;
  return m.map((r) => (r.side ? `${r.type}.${r.side}` : r.type)).join('+');
}
