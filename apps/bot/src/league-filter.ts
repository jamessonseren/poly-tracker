/**
 * A league filter: which of a target's buys are copied, by the league the
 * market belongs to.
 *
 *   leagues:itf          copies ITF tennis only
 *   leagues:itf+wta      ITF and WTA
 *
 * The league is the first part of the market's EVENT slug: Polymarket names
 * game events `<league>-<sides>-<date>` (`itf-smith-jones-2026-11-20`,
 * `atp-sinner-alcaraz-...`, `nba-lal-bos-...`, `cs2-g2-fal2-...`), so the copier
 * reads it from the MarketMeta it already holds, with no extra request. An
 * event whose slug has no such prefix (an outright, "will X win the 2026
 * title") matches no league, so a filtered target never copies one.
 * Unset = every league, as before.
 *
 * Why (user, 2026-11-21): eFMBS (0x6a86, S-4057) copies at +9.1% (95% +4..+14%)
 * over 62 days, and ITF carries it - +12.5% on 1,883 simulated copies (+5..+20%
 * in the second half alone) and +32% on its first 90 paper trades - while ATP
 * made +3.3% (-4..+10%) and lost 26% on 41 paper trades. The `markets:` filter
 * reads Gamma's market TYPE (moneyline, spreads), which is the same for both
 * tours, so it could not split them. Like `markets:` it is an in-sample choice
 * on one wallet's history: re-check it on newer trades before trusting it.
 */

export type LeagueFilter = readonly string[];

/** A league code: the slug's first segment, letters and digits (itf, atp, nba, cs2, dota2, lol, epl, mls, ...). */
const LEAGUE_RE = /^[a-z][a-z0-9]{1,15}$/;

/**
 * `itf+wta` → leagues, or why not. `+` joins them because a comma separates
 * the gates on a target line. Duplicates collapse and the list is sorted, so
 * two spellings of one filter compare equal.
 */
export function parseLeagueFilter(value: string): LeagueFilter | string {
  const parts = value
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return `leagues needs at least one league (e.g. itf or itf+wta), got "${value}"`;
  for (const p of parts) {
    if (!LEAGUE_RE.test(p)) return `leagues: "${p}" is not a league - use the event slug's first part, e.g. itf, atp, nba, cs2`;
  }
  return [...new Set(parts)].sort();
}

/** Back in the `leagues:` spelling. */
export const formatLeagueFilter = (f: LeagueFilter): string => f.join('+');

/** Same filter? Undefined (every league) equals only undefined. */
export const sameLeagueFilter = (a: LeagueFilter | undefined, b: LeagueFilter | undefined): boolean =>
  (a ? formatLeagueFilter(a) : '') === (b ? formatLeagueFilter(b) : '');

/** The league an event slug names: its first segment, lower case; '' when it has none. */
export function leagueOfSlug(eventSlug: string): string {
  const head = (eventSlug.split('-')[0] ?? '').trim().toLowerCase();
  return LEAGUE_RE.test(head) ? head : '';
}

/** Is this market's event inside the filter? */
export const inLeagueFilter = (f: LeagueFilter, eventSlug: string): boolean => {
  const league = leagueOfSlug(eventSlug);
  return league !== '' && f.includes(league);
};
