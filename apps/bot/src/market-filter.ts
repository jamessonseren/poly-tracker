/**
 * A market-type filter: which of a target's buys are copied, by Gamma's
 * `sportsMarketType` and, optionally, the outcome bought.
 *
 *   markets:spreads+totals.under
 *
 * copies spreads (either side) and the Under of totals; everything else - Overs,
 * moneylines, props, outrights (which carry no sportsMarketType) - is skipped.
 * Unset = every market, as before.
 *
 * Why (user, 2026-11-19): luckycat8888 (0b5e, S-4049, a sports portfolio on
 * live 101) made +21.8% on 104 NBA spreads and +15.9% on 81 Unders over its
 * first four weeks, but lost 20% on its Overs and moneylines. Split at 11-09,
 * spreads + Unders beat copying everything in both halves (+24% vs +14%, then
 * +14% vs +8%) and the dropped bets lost in both. The filter rides on the
 * portfolio (`markets:` on a target line or in live_set), on a paper bot
 * (COPY<N>_MARKETS, or set_markets for an automatic one) and in the grade
 * (`analyze-targets --markets=`), so paper, live and grade measure one thing.
 */

/** One rule: a market type, and optionally the one outcome of it that is copied. */
export interface MarketRule {
  /** Gamma sportsMarketType, lower case: spreads, totals, moneyline, child_moneyline, map_handicap, ... */
  type: string;
  /** Only this outcome (lower case) of the type; unset = either side. */
  side?: MarketSide;
}

export type MarketFilter = readonly MarketRule[];

/** The sides a rule may name. Over / Under are the only outcome names shared across every league's totals. */
export const MARKET_SIDES = ['under', 'over'] as const;
export type MarketSide = (typeof MARKET_SIDES)[number];

const TYPE_RE = /^[a-z][a-z0-9_]{1,40}$/;

/**
 * `spreads+totals.under` → rules, or why not. `+` joins rules because a comma
 * separates the gates on a target line, and `.` names the side because `:`
 * separates a gate from its value. Duplicates collapse; the result is sorted,
 * so two spellings of one filter compare equal.
 */
export function parseMarketFilter(value: string): MarketFilter | string {
  const parts = value
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return `markets needs at least one market type (e.g. spreads+totals.under), got "${value}"`;
  const rules = new Map<string, MarketRule>();
  for (const part of parts) {
    const [type = '', side, extra] = part.split('.');
    if (!TYPE_RE.test(type) || extra !== undefined) {
      return `markets: "${part}" is not a market type - use Gamma's sportsMarketType names, e.g. spreads, totals, moneyline`;
    }
    if (side !== undefined && !(MARKET_SIDES as readonly string[]).includes(side)) {
      return `markets: "${part}" - a side must be ${MARKET_SIDES.join(' or ')}`;
    }
    const rule: MarketRule = side ? { type, side: side as MarketSide } : { type };
    rules.set(ruleText(rule), rule);
  }
  // A whole type covers its sides: `totals+totals.under` is `totals`.
  for (const r of [...rules.values()]) if (r.side && rules.has(r.type)) rules.delete(ruleText(r));
  return [...rules.values()].sort((a, b) => ruleText(a).localeCompare(ruleText(b)));
}

const ruleText = (r: MarketRule): string => (r.side ? `${r.type}.${r.side}` : r.type);

/** Rules back in the `markets:` spelling. */
export const formatMarketFilter = (f: MarketFilter): string => f.map(ruleText).join('+');

/** Same filter? Undefined (every market) equals only undefined. */
export const sameMarketFilter = (a: MarketFilter | undefined, b: MarketFilter | undefined): boolean =>
  (a ? formatMarketFilter(a) : '') === (b ? formatMarketFilter(b) : '');

/**
 * Is this buy inside the filter? A market with no sportsMarketType (an
 * outright, a non-sports market) matches no rule, so a filtered target never
 * copies one.
 */
export function inMarketFilter(f: MarketFilter, market: { sportsMarketType?: string; outcome?: string }): boolean {
  const type = (market.sportsMarketType ?? '').toLowerCase();
  if (!type) return false;
  const outcome = (market.outcome ?? '').trim().toLowerCase();
  return f.some((r) => r.type === type && (!r.side || r.side === outcome));
}
