/** Shapes returned by the public Polymarket APIs, plus this bot's internal models. */

export type Side = 'BUY' | 'SELL';

/**
 * One trade, in the v1 `/trades?user=<proxyWallet>` shape (`fromV2Trade` maps
 * the v2 row onto it; `dataapi.ts`).
 *
 * A single user order almost always produces MANY of these - the matching
 * engine fills against each resting order separately, so one "position open"
 * can be 10-40 rows across a few seconds and several transactions.
 */
export interface RawTrade {
  proxyWallet: string;
  side: Side;
  /** ERC-1155 token id of the outcome share. Unique per (market, outcome). */
  asset: string;
  conditionId: string;
  /** Number of outcome shares. Notional USD = size * price. */
  size: number;
  /** 0..1 probability price. 0.42 = 42c = 42% implied. */
  price: number;
  /** Unix seconds. */
  timestamp: number;
  /** Market question, e.g. "Will Gen.G win the LCK 2026 season playoffs?" */
  title: string;
  /** Market slug. Empty string on some combo/parlay markets. */
  slug: string;
  icon: string;
  /** Event slug -> https://polymarket.com/event/<eventSlug>. Can be empty. */
  eventSlug: string;
  /** "Yes" / "No" / team name. Empty on some combo markets. */
  outcome: string;
  outcomeIndex: number;
  name: string;
  pseudonym: string;
  transactionHash: string;
}

export interface GammaTag {
  id: string;
  label: string;
  slug: string;
}

export interface GammaMarket {
  id: string;
  question: string;
  conditionId: string;
  slug: string;
  /** JSON-encoded string array, e.g. '["Yes","No"]'. */
  outcomes?: string;
  events?: GammaEvent[];
  feesEnabled?: boolean;
  /** e.g. `{ rate: 0.05, exponent: 1, takerOnly: true }` - see `takerFee`. */
  feeSchedule?: { rate?: number; exponent?: number; takerOnly?: boolean } | null;
}

export interface GammaEvent {
  id: string;
  ticker?: string;
  slug: string;
  title: string;
  description?: string;
  closed?: boolean;
  active?: boolean;
  tags?: GammaTag[];
  markets?: GammaMarket[];
}

/** Cached classification for one event slug. */
export interface EventInfo {
  slug: string;
  title: string;
  isEsports: boolean;
  /**
   * A traditional sport - football, MLB, UFC, tennis.
   *
   * Deliberately EXCLUSIVE of `isEsports`: Polymarket tags esports events with
   * `sports` and `games` as well as their discipline, so a plain "has the sports
   * tag" test would call every CS2 match a traditional sport and make the two
   * scopes impossible to tell apart.
   */
  isSport: boolean;
  /** Carries a WEATHER_TAG_SLUGS tag. Exclusive of the two above. */
  isWeather: boolean;
  /** Non-umbrella tags, e.g. ["lol"] or ["ufc"] - used for the alert badge. */
  disciplines: string[];
}

/**
 * Many `RawTrade` rows for the same wallet + outcome + side, merged into the
 * single logical position change a human would recognise.
 */
export interface PositionEvent {
  /** `${wallet}|${conditionId}|${outcomeIndex}|${side}` */
  key: string;
  wallet: string;
  side: Side;
  conditionId: string;
  asset: string;
  outcomeIndex: number;
  outcome: string;
  /** Market-level question. */
  title: string;
  eventSlug: string;
  /** Event-level title, falls back to `title` when the event lookup failed. */
  eventTitle: string;
  disciplines: string[];
  /** Total shares across all merged fills. */
  size: number;
  /** Size-weighted average fill price, 0..1. */
  avgPrice: number;
  /** Total notional USD across all merged fills. */
  usd: number;
  /** Unix ms of the first and last merged fill. */
  firstFillAt: number;
  lastFillAt: number;
  fillCount: number;
  txHashes: string[];
  /** Trade keys folded into this event - marked seen atomically on flush. */
  tradeKeys: string[];
}

/**
 * Another tracked wallet active in the same market.
 *
 * Carries its own outcome and side, because peers are now grouped by MARKET
 * rather than by outcome - two targets on opposite sides of one market are the
 * case this exists to surface, and that is only legible if each row says which
 * side it took.
 */
export interface MarketPeer {
  wallet: string;
  outcome: string;
  outcomeIndex: number;
  side: Side;
  size: number;
  avgPrice: number;
  usd: number;
  ts: number;
}

/**
 * One position, in the v1 `/positions` shape (`fromV2Position` maps the v2
 * row onto it; `dataapi.ts`).
 */
export interface RawPosition {
  proxyWallet: string;
  asset: string;
  conditionId: string;
  /** Shares still held. */
  size: number;
  /** Average entry price across everything bought. */
  avgPrice: number;
  initialValue: number;
  currentValue: number;
  cashPnl: number;
  percentPnl: number;
  /** Shares ever bought, so sold = totalBought - size. */
  totalBought: number;
  realizedPnl: number;
  percentRealizedPnl: number;
  curPrice: number;
  redeemable: boolean;
  title: string;
  slug: string;
  eventSlug: string;
  outcome: string;
  outcomeIndex: number;
  /** v2 only: market end date, `YYYY-MM-DD` (`1970-01-01` when Gamma has none). */
  endDate?: string;
  /** v2 only: the position's last economics event, unix seconds. */
  lastEventAt?: number;
}

/** One recorded order by a wallet on one outcome. */
export interface TrackedEntry {
  /** BUY adds to the position, SELL reduces it. */
  side: Side;
  size: number;
  avgPrice: number;
  usd: number;
  /** Unix ms of the last fill in that order. */
  ts: number;
}

/** What a tracked wallet still holds after a sell. */
export interface RemainingPosition {
  size: number;
  avgPrice: number;
  curPrice: number;
  currentValue: number;
  cashPnl: number;
  percentPnl: number;
  realizedPnl: number;
  totalBought: number;
}

/** Another tracked wallet still holding the outcome that was just sold. */
export interface Holder {
  wallet: string;
  size: number;
  avgPrice: number;
  currentValue: number;
  percentPnl: number;
}
