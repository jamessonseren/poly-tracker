import type { Config } from './config.js';
import { logger } from './logger.js';
import { fetchEventBySlug, fetchMarketByConditionId } from './polymarket.js';
import type { Store } from './store.js';
import type { EventInfo, GammaEvent, RawTrade } from './types.js';

const log = logger('markets');

/**
 * Tags that only name a category and carry no discipline information.
 * Excluded from the alert badge so it reads "CS2" rather than "Esports, CS2".
 */
const UMBRELLA_TAGS = new Set(['esports', 'games', 'gaming', 'sports', 'all']);

/** Pretty names for the discipline tags Polymarket actually uses. */
const DISCIPLINE_LABELS: Record<string, string> = {
  lol: 'League of Legends',
  'league-of-legends': 'League of Legends',
  cs2: 'CS2',
  'counter-strike-2': 'CS2',
  csgo: 'CS:GO',
  'counter-strike': 'Counter-Strike',
  dota: 'Dota 2',
  'dota-2': 'Dota 2',
  'rainbow-six': 'Rainbow Six',
  'king-of-glory': 'King of Glory',
  'honor-of-kings': 'Honor of Kings',
  smash: 'Smash',
  valorant: 'Valorant',
  overwatch: 'Overwatch',
  'rocket-league': 'Rocket League',
  'call-of-duty': 'Call of Duty',
  starcraft: 'StarCraft',
  rainbow6: 'Rainbow Six',
  'mobile-legends': 'Mobile Legends',
  pubg: 'PUBG',
  fortnite: 'Fortnite',
  apex: 'Apex Legends',
  chess: 'Chess',
};

export function disciplineLabel(slug: string): string {
  const known = DISCIPLINE_LABELS[slug];
  if (known) return known;
  return slug
    .split('-')
    .map((part) => (part.length <= 3 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ');
}

/**
 * An event's category from its Gamma tags - the one rule the copier and the
 * target P&L sync (target-pnl.ts) both use, so a target's history is split by
 * the same categories its trades are copied under.
 */
export function eventInfoFromGamma(
  cfg: Pick<Config, 'esportsTagSlugs' | 'sportsTagSlugs' | 'weatherTagSlugs'>,
  slug: string,
  event: GammaEvent,
  fallbackTitle = '',
): EventInfo {
  const tagSlugs = (event.tags ?? []).map((t) => (t.slug ?? '').toLowerCase()).filter(Boolean);
  const isEsports = tagSlugs.some((t) => cfg.esportsTagSlugs.has(t));
  // Esports events carry the `sports` and `games` tags too, so the
  // esports verdict has to win outright - otherwise every CS2 match is
  // also a traditional sport and the two scopes stop meaning anything.
  const isSport = !isEsports && tagSlugs.some((t) => cfg.sportsTagSlugs.has(t));
  return {
    slug,
    title: event.title || fallbackTitle,
    isEsports,
    isSport,
    isWeather: !isEsports && !isSport && tagSlugs.some((t) => cfg.weatherTagSlugs.has(t)),
    disciplines: tagSlugs.filter((t) => !UMBRELLA_TAGS.has(t)).slice(0, 3),
  };
}

export class MarketClassifier {
  /** Short-lived mirror of the sqlite cache, saves a query per fill. */
  private readonly memo = new Map<string, EventInfo>();

  constructor(
    private readonly cfg: Config,
    private readonly store: Store,
  ) {}

  /**
   * Resolve the event behind a trade and decide which category it is.
   *
   * Verdicts are cached both ways - an "out of scope" answer is just as worth
   * caching, since noisy wallets trade the same irrelevant markets all day.
   */
  /**
   * `strict` is the copy path: the fast Gamma budget, and a lookup that fails
   * THROWS rather than answering "out of scope" - the copier would otherwise
   * cache that answer and skip every later fill on the market as outside its
   * scope. A failed lookup there is a skipped signal, retried on the next fill.
   */
  async classify(trade: RawTrade, strict = false): Promise<EventInfo> {
    const slug = await this.resolveEventSlug(trade, strict);

    // No event could be resolved: cache the miss against the condition id so we
    // do not re-query Gamma for every fill on this market.
    if (!slug) {
      const key = `cond:${trade.conditionId}`;
      const cached = this.lookup(key);
      // Blank the synthetic cache key back out - it is not a real event slug
      // and must never reach the polymarket.com/event/<slug> link builder.
      if (cached) return { ...cached, slug: '' };
      const info: EventInfo = { slug: '', title: trade.title, isEsports: false, isSport: false, isWeather: false, disciplines: [] };
      this.save(key, info);
      return info;
    }

    const cached = this.lookup(slug);
    if (cached) return cached;

    let info: EventInfo;
    try {
      const event = await fetchEventBySlug(slug, strict);
      if (!event) {
        info = { slug, title: trade.title, isEsports: false, isSport: false, isWeather: false, disciplines: [] };
      } else {
        info = eventInfoFromGamma(this.cfg, slug, event, trade.title);
      }
    } catch (err) {
      if (strict) throw err;
      // A Gamma hiccup must not drop the trade. Return an uncached provisional
      // verdict so the next fill retries the lookup.
      log.warn(`event lookup failed for "${slug}", treating as out of scope this round`, err);
      return { slug, title: trade.title, isEsports: false, isSport: false, isWeather: false, disciplines: [] };
    }

    this.save(slug, info);
    log.debug(
      `${slug} -> ${info.isEsports ? 'esports' : info.isSport ? 'sport' : info.isWeather ? 'weather' : 'other'} tags=[${info.disciplines.join(',')}]`,
    );
    return info;
  }

  /**
   * Trade rows on combo / parlay markets ship with `eventSlug` blank, so fall
   * back to a condition-id market lookup to recover it.
   */
  private async resolveEventSlug(trade: RawTrade, strict = false): Promise<string> {
    if (trade.eventSlug) return trade.eventSlug;
    if (!trade.conditionId) return '';

    try {
      const market = await fetchMarketByConditionId(trade.conditionId, strict);
      return market?.events?.[0]?.slug ?? '';
    } catch (err) {
      if (strict) throw err;
      log.warn(`market lookup failed for condition ${trade.conditionId}`, err);
      return '';
    }
  }

  private lookup(key: string): EventInfo | undefined {
    const inMemory = this.memo.get(key);
    if (inMemory) return inMemory;
    const persisted = this.store.getEvent(key);
    if (persisted) this.memo.set(key, persisted);
    return persisted;
  }

  private save(key: string, info: EventInfo): void {
    this.memo.set(key, info);
    this.store.putEvent({ ...info, slug: key });
  }
}
