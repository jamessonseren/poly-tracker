/** Shapes returned by the public Polymarket APIs, plus this bot's internal models. */

export type Side = 'BUY' | 'SELL';

/**
 * One row from `GET https://data-api.polymarket.com/trades?user=<proxyWallet>`.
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

/** Cached esports verdict for one event slug. */
export interface EventInfo {
  slug: string;
  title: string;
  isEsports: boolean;
  /** Non-umbrella tags, e.g. ["lol"] or ["cs2"] - used for the alert badge. */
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

/** A prior position event by a *different* wallet on the same outcome+side. */
export interface PeerActivity {
  wallet: string;
  size: number;
  avgPrice: number;
  usd: number;
  ts: number;
}
