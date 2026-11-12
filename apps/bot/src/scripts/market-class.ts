/**
 * Esports / sports / weather / other, from a market or event slug - for the screening
 * scripts, which see thousands of positions per wallet and cannot afford the
 * per-event Gamma tag lookup the bot itself classifies by.
 *
 * Polymarket names fixture markets `<league>-<teams>-<date>-…`, so the first
 * slug token IS the league code, and Gamma's /sports lists every code (491 on
 * 2026-10-23, esports titles among them). Futures and props that do not carry
 * a league prefix ("2026-nba-champion") read as `other`: the bot's tag-based
 * sports scope would copy them, but a live bot's MAX_DAYS_TO_END=3 drops them
 * anyway, and they are not the match markets a target is graded on.
 *
 * Esports wins over sports, as in the bot: Gamma lists cs2, lol, dota2, val …
 * among its sports.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type MarketClass = 'esports' | 'sports' | 'weather' | 'other';

/**
 * The daily temperature ladders WEATHER_TAG_SLUGS=daily-temperature selects:
 * "highest-temperature-in-ankara-on-october-21-2026". Checked 2026-11-04
 * against the bot's event_cache: all 892 weather events match, no other does.
 */
export const isWeatherSlug = (slug: string | undefined): boolean => /^(highest|lowest)-temperature-in-/.test((slug ?? '').toLowerCase());

/** Esports markets by slug prefix. */
export const ESPORTS_PREFIXES = [
  'cs2-', 'csgo-', 'counter-strike', 'lol-', 'league-of-legends', 'dota2-', 'dota-', 'val-', 'valorant',
  'r6-', 'r6siege-', 'rainbow-six', 'rl-', 'rocket-league', 'ow-', 'overwatch', 'cod-', 'codmw-', 'call-of-duty',
  'mlbb-', 'mobile-legends', 'hok-', 'honor-of-kings', 'kog-', 'sc2-', 'starcraft', 'pubg-', 'fortnite-', 'apex-',
  'starladder', 'esl-', 'blast-', 'iem-', 'pgl-', 'lck-', 'lpl-', 'lec-', 'lcs-', 'msi-', 'worlds-',
];

/**
 * League codes the grader has always recognised, kept as a floor in case
 * Gamma's /sports cannot be read.
 */
const FALLBACK_SPORT_CODES = [
  'mlb', 'nba', 'nfl', 'nhl', 'ncaab', 'ncaaf', 'cfb', 'cbb', 'wnba', 'ufc', 'mma', 'boxing', 'epl', 'lal', 'laliga',
  'ucl', 'uel', 'sea', 'bun', 'fl1', 'seriea', 'bundesliga', 'ligue1', 'mls', 'fifa', 'atp', 'wta', 'tennis', 'golf',
  'pga', 'f1', 'nascar', 'cricket', 'ipl', 'rugby', 'kabaddi', 'afl', 'nrl', 'kbo', 'npb', 'khl',
];

export const isEsportsSlug = (slug: string | undefined): boolean => {
  const s = (slug ?? '').toLowerCase();
  return ESPORTS_PREFIXES.some((p) => s.startsWith(p));
};

export class MarketClassifier {
  constructor(private readonly sportCodes: ReadonlySet<string>) {}

  classify(...slugs: Array<string | undefined>): MarketClass {
    const found = slugs.filter((s): s is string => !!s);
    if (found.some((s) => isEsportsSlug(s))) return 'esports';
    if (found.some((s) => isWeatherSlug(s))) return 'weather';
    for (const s of found) {
      const head = s.toLowerCase().split('-')[0] ?? '';
      if (this.sportCodes.has(head)) return 'sports';
    }
    return 'other';
  }
}

/**
 * The classifier, with Gamma's league codes cached for a day under `cacheDir`.
 * Hyphenated codes (atp-doubles, nascar-xfinity) are matched on their first
 * token, which is itself a code.
 */
export async function loadClassifier(cacheDir: string): Promise<MarketClassifier> {
  const file = join(cacheDir, 'gamma-sports.json');
  let codes: string[] | null = null;
  if (existsSync(file)) {
    try {
      const hit = JSON.parse(readFileSync(file, 'utf8')) as { at: number; codes: string[] };
      if (Date.now() - hit.at < 86_400_000) codes = hit.codes;
    } catch {
      // refetched below
    }
  }
  if (!codes) {
    try {
      const res = await fetch('https://gamma-api.polymarket.com/sports', { signal: AbortSignal.timeout(30_000) });
      const rows = res.ok ? ((await res.json()) as Array<{ sport?: string }>) : [];
      codes = rows.map((r) => String(r.sport ?? '').toLowerCase()).filter(Boolean);
      if (codes.length) {
        mkdirSync(cacheDir, { recursive: true });
        writeFileSync(file, JSON.stringify({ at: Date.now(), codes }));
      }
    } catch {
      codes = [];
    }
  }
  const set = new Set<string>(FALLBACK_SPORT_CODES);
  for (const c of codes) {
    const head = c.split('-')[0] ?? '';
    // An esports title listed by Gamma stays esports.
    if (head && !isEsportsSlug(`${c}-`)) set.add(head);
  }
  return new MarketClassifier(set);
}
