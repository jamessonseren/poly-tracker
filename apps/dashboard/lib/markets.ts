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

/** The side of an over/under type a rule keeps; '' = both. */
export type MarketSidePick = '' | 'under' | 'over';

/** `spreads+totals.under` → type → side ('' = both sides). Bad parts are dropped. */
export function parseMarketsText(text: string): Map<string, MarketSidePick> {
  const out = new Map<string, MarketSidePick>();
  for (const part of text.trim().toLowerCase().split('+')) {
    const [type = '', side = ''] = part.trim().split('.');
    if (!/^[a-z][a-z0-9_]{1,40}$/.test(type)) continue;
    const pick: MarketSidePick = side === 'under' || side === 'over' ? side : '';
    // A whole type covers its sides, as the bot collapses `totals+totals.under`.
    if (out.get(type) === '') continue;
    out.set(type, out.has(type) && out.get(type) !== pick ? '' : pick);
  }
  return out;
}

/** Back to the `markets:` spelling, sorted as the bot sorts it so equal filters compare equal. */
export function formatMarketsText(picks: ReadonlyMap<string, MarketSidePick>): string {
  return [...picks]
    .map(([type, side]) => (side ? `${type}.${side}` : type))
    .sort((a, b) => a.localeCompare(b))
    .join('+');
}

/** One market type the picker offers: Gamma's sportsMarketType name, a label, and whether it has Over / Under sides. */
export type MarketTypeInfo = { type: string; label: string; ou?: boolean };

/**
 * The market types the targets actually trade, from Gamma's `sportsMarketType`
 * on every market slots 100-102 bought or were offered (2026-11-20 sample of
 * ~4,800 markets; moneyline, child_moneyline, spreads and totals are 90% of
 * them). A type not listed here still works: the picker shows any type a
 * filter already holds under "Other". Over / Under sides are offered only
 * where Gamma names the outcomes Over and Under (totals-style markets).
 */
export const MARKET_TYPE_GROUPS: ReadonlyArray<{ group: string; types: ReadonlyArray<MarketTypeInfo> }> = [
  {
    group: 'Match',
    types: [
      { type: 'moneyline', label: 'Moneyline - match / series winner' },
      { type: 'child_moneyline', label: 'Game / map winner (esports)' },
      { type: 'spreads', label: 'Spread / handicap' },
      { type: 'map_handicap', label: 'Map handicap (esports)' },
      { type: 'totals', label: 'Total (O/U)', ou: true },
    ],
  },
  {
    group: 'Halves & periods',
    types: [
      { type: 'first_half_moneyline', label: '1st half moneyline' },
      { type: 'first_half_spreads', label: '1st half spread' },
      { type: 'first_half_totals', label: '1st half total', ou: true },
      { type: 'second_half_spreads', label: '2nd half spread' },
      { type: 'second_half_team_totals', label: '2nd half team total', ou: true },
      { type: 'q1_moneyline', label: '1st quarter moneyline' },
      { type: 'soccer_halftime_result', label: 'Half-time result (soccer)' },
      { type: 'soccer_first_half_team_totals', label: '1st half team total (soccer)', ou: true },
      { type: 'both_teams_to_score_first_half', label: 'Both teams to score, 1st half' },
    ],
  },
  {
    group: 'Team & game',
    types: [
      { type: 'team_totals', label: 'Team total', ou: true },
      { type: 'soccer_team_totals', label: 'Team total (soccer)', ou: true },
      { type: 'both_teams_to_score', label: 'Both teams to score' },
      { type: 'soccer_exact_score', label: 'Exact score (soccer)' },
      { type: 'total_corners', label: 'Total corners', ou: true },
    ],
  },
  {
    group: 'Player props',
    types: [
      { type: 'points', label: 'Points' },
      { type: 'rebounds', label: 'Rebounds' },
      { type: 'assists', label: 'Assists' },
      { type: 'threes', label: 'Threes' },
      { type: 'receptions', label: 'Receptions' },
      { type: 'receiving_yards', label: 'Receiving yards' },
      { type: 'rushing_yards', label: 'Rushing yards' },
      { type: 'anytime_touchdowns', label: 'Anytime touchdown' },
      { type: 'first_touchdowns', label: 'First touchdown' },
    ],
  },
  {
    group: 'Tennis',
    types: [
      { type: 'tennis_set_handicap', label: 'Set handicap' },
      { type: 'tennis_game_handicap', label: 'Game handicap' },
      { type: 'tennis_set_winner', label: 'Set winner' },
      { type: 'tennis_first_set_winner', label: '1st set winner' },
      { type: 'tennis_first_set_totals', label: '1st set total games', ou: true },
    ],
  },
  {
    group: 'Esports props',
    types: [
      { type: 'kill_over_under_game', label: 'Total kills in a game', ou: true },
      { type: 'lol_game_duration', label: 'Game duration (LoL)' },
      { type: 'round_handicap_game_1', label: 'Round handicap, game 1' },
      { type: 'round_handicap_game_2', label: 'Round handicap, game 2' },
      { type: 'round_handicap_game_3', label: 'Round handicap, game 3' },
      { type: 'round_over_under_game_1', label: 'Total rounds, game 1', ou: true },
      { type: 'round_over_under_game_2', label: 'Total rounds, game 2', ou: true },
      { type: 'round_over_under_game_3', label: 'Total rounds, game 3', ou: true },
    ],
  },
  {
    group: 'Fights',
    types: [
      { type: 'ufc_go_the_distance', label: 'Goes the distance' },
      { type: 'ufc_method_of_victory', label: 'Method of victory' },
    ],
  },
];

const KNOWN = new Map(MARKET_TYPE_GROUPS.flatMap((g) => g.types.map((t) => [t.type, t] as const)));

/** A short human summary of a filter: "Spread / handicap, Total (Under)"; '' = none. */
export function marketsSummary(text: string): string {
  const picks = parseMarketsText(text);
  return [...picks]
    .map(([type, side]) => `${KNOWN.get(type)?.label ?? type}${side ? ` (${side === 'under' ? 'Under' : 'Over'})` : ''}`)
    .join(', ');
}

/**
 * A portfolio's entry timing (`timing:`, the bot's entry-timing.ts), judged by
 * the target's fill: any time, only before kickoff, or only once the game is
 * under way. In-play only also skips markets with no kickoff (outrights).
 */
export const TIMINGS = [
  { value: 'any', label: 'Any time' },
  { value: 'pregame', label: 'Pre-game only' },
  { value: 'inplay', label: 'In-play only' },
] as const;
export const timingName = (v: string | undefined): string => TIMINGS.find((t) => t.value === v)?.label ?? 'Any time';
