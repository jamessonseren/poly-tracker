import { logger } from '../logger.js';

const log = logger('clob');

const CLOB = 'https://clob.polymarket.com';
const TIMEOUT_MS = 8_000;
/** USDC.e and share amounts are both 6dp on Polymarket. */
const UNIT = 1_000_000;

/**
 * How long one token's book is reused.
 *
 * Short enough that an entry decision is still priced against a live book, long
 * enough to matter: marking the ledger reads the book once per open position,
 * and that happens on every trade decision as well as every maintenance tick.
 * With a hundred positions open, a burst of signals otherwise turns into
 * hundreds of identical requests seconds apart.
 */
const BOOK_TTL_MS = 2_500;

/**
 * Statuses meaning "taken, outcome unknown" rather than "filled".
 *
 * Lowercased, because the POST response spells status in lower case while
 * `getOrder` returns it upper.
 */
const PENDING_STATUSES = ['delayed', 'pending', 'matching'];

/** Terminal order states - nothing more can match. */
const TERMINAL_STATUSES = ['MATCHED', 'CANCELED', 'CANCELLED', 'EXPIRED'];

/**
 * How long a `delayed` accept is given to resolve before we book what it has.
 *
 * The copy queue is serialised, so this blocks other signals. Six seconds was
 * too short in production: Polymarket often accepts the order but `getOrder`
 * does not return a match in time, which left real fills marked failed. Anything
 * still unreadable after this window is queued for the reconciliation sweep.
 */
const PENDING_CONFIRM_MS = 30_000;
/** Every CLOB client HTTP call (axios default). */
const CLOB_HTTP_TIMEOUT_MS = 15_000;

/** How long unconfirmed rows are retried by the reconciliation sweep. */
export const UNCONFIRMED_MAX_AGE_MS = 24 * 60 * 60_000;

export interface OrderOutcome {
  ok: boolean;
  detail: string;
  orderId?: string;
  price?: number;
  shares?: number;
  /** Accepted on the exchange but not confirmed within {@link PENDING_CONFIRM_MS}. */
  unconfirmed?: boolean;
  /**
   * Accepted as "delayed" and being confirmed in the background (the outcome
   * arrives through OrderPlacer.onDelayedSettled). Also unconfirmed.
   */
  pending?: boolean;
  /** Dollars sent on a market BUY — carried for later reconciliation. */
  usdSent?: number;
  /** Slippage cap used when the order was placed. */
  capPrice?: number;
}

export interface BookQuote {
  /** Size-weighted price of the portion the book can actually fill. */
  avgPrice: number;
  /** Best ask, for reference. */
  bestAsk: number;
  /** Dollars the book can fill of the request - may be less than asked for. */
  fillableUsd: number;
  /** Shares `fillableUsd` buys. */
  shares: number;
  /** Total ask liquidity, at any price. */
  available: number;
}

interface RawBook {
  asks?: Array<{ price: string; size: string }>;
  bids?: Array<{ price: string; size: string }>;
  /** The condition id - and the market's limits, so they need no second GET. */
  market?: string;
  min_order_size?: string | number;
  tick_size?: string | number;
}

const bookCache = new Map<string, { at: number; book: RawBook }>();
/** Reads in flight, so a prewarm and the handler that follows share one GET. */
const bookInFlight = new Map<string, Promise<RawBook | null>>();

/**
 * Start reading a book now, for a buy about to be decided. Called as a live
 * target's fill arrives, before the serial queue reaches it: the handler then
 * finds it fetched (or in flight) instead of paying a sequential round trip.
 */
export function prefetchBook(tokenId: string): void {
  void fetchBook(tokenId).catch(() => undefined);
}

/** One `/book` read, shared by the quote, exit and mark paths. */
function fetchBook(tokenId: string): Promise<RawBook | null> {
  const hit = bookCache.get(tokenId);
  if (hit && Date.now() - hit.at < BOOK_TTL_MS) return Promise.resolve(hit.book);
  const pending = bookInFlight.get(tokenId);
  if (pending) return pending;
  const p = readBook(tokenId).finally(() => bookInFlight.delete(tokenId));
  bookInFlight.set(tokenId, p);
  return p;
}

async function readBook(tokenId: string): Promise<RawBook | null> {
  const res = await fetch(`${CLOB}/book?token_id=${tokenId}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) return null;

  const book = (await res.json()) as RawBook;
  bookCache.set(tokenId, { at: Date.now(), book });
  // /book carries the market's limits too: fill the limits cache from it, which
  // saves fetchMarketLimits its own GET (~50ms) on a market's first entry.
  const minOrderSize = Number(book.min_order_size);
  const tickSize = Number(book.tick_size);
  if (book.market && Number.isFinite(minOrderSize) && minOrderSize > 0 && !limitsCache.has(book.market)) {
    limitsCache.set(book.market, { minOrderSize, tickSize: Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01 });
  }
  // Bounded without a timer: markets churn, and the map would otherwise hold a
  // row per token the bot has ever priced.
  if (bookCache.size > 500) {
    const cutoff = Date.now() - BOOK_TTL_MS;
    for (const [k, v] of bookCache) if (v.at < cutoff) bookCache.delete(k);
  }
  return book;
}

function levels(rows: Array<{ price: string; size: string }> | undefined): Array<{ price: number; size: number }> {
  return (rows ?? [])
    .map((l) => ({ price: Number(l.price), size: Number(l.size) }))
    .filter((l) => l.price > 0 && l.size > 0);
}

/**
 * Walk the ask side to find what `usd` would actually pay right now.
 *
 * The top of book is not the answer: a $5 order can clear several levels on a
 * thin esports market, and the copy is only worth making if the *achievable*
 * price is close to the one being copied.
 *
 * Public endpoint - no credentials - which is what lets paper mode produce
 * real numbers before any key exists.
 */
export async function fetchBookQuote(tokenId: string, usd: number): Promise<BookQuote | null> {
  const book = await fetchBook(tokenId);
  if (!book) return null;

  // The API returns asks worst-first; we need the cheapest fills first.
  const asks = levels(book.asks).sort((a, b) => a.price - b.price);
  if (asks.length === 0) return null;

  let remaining = usd;
  let shares = 0;
  let spent = 0;
  for (const level of asks) {
    const levelUsd = level.price * level.size;
    const take = Math.min(remaining, levelUsd);
    shares += take / level.price;
    spent += take;
    remaining -= take;
    if (remaining <= 1e-9) break;
  }

  if (shares <= 0) return null;

  // `spent` is what the book could actually absorb, which on a thin market is
  // less than asked for. Reporting it - rather than the requested size at the
  // achieved price - is what stops a caller buying $1 of a market holding 20c
  // of asks and booking the whole dollar as filled.
  return {
    avgPrice: spent / shares,
    bestAsk: asks[0]!.price,
    fillableUsd: spent,
    shares,
    available: asks.reduce((sum, l) => sum + l.price * l.size, 0),
  };
}

export interface ExitQuote {
  /** Size-weighted price achieved selling `shares` into the bids. */
  avgPrice: number;
  /** Dollars the sale would return. */
  proceeds: number;
  bestBid: number;
  /** Shares the book can actually absorb, if less than requested. */
  fillable: number;
}

/**
 * Walk the bid side to price an exit of `shares`.
 *
 * The mirror of `fetchBookQuote`: selling consumes bids from the top down, and
 * a thin book means the last shares go materially cheaper than the first.
 */
export async function fetchExitQuote(tokenId: string, shares: number): Promise<ExitQuote | null> {
  const book = await fetchBook(tokenId);
  if (!book) return null;

  // Best bid first - the highest price someone will pay.
  const bids = levels(book.bids).sort((a, b) => b.price - a.price);
  if (bids.length === 0) return null;

  let remaining = shares;
  let sold = 0;
  let proceeds = 0;
  for (const level of bids) {
    const take = Math.min(remaining, level.size);
    proceeds += take * level.price;
    sold += take;
    remaining -= take;
    if (remaining <= 1e-9) break;
  }

  if (sold <= 0) return null;
  return { avgPrice: proceeds / sold, proceeds, bestBid: bids[0]!.price, fillable: sold };
}

/**
 * Best bid / ask and the mark used for open P&L.
 *
 * Until 2026-11-23 the mark was the best bid alone, and an empty book returned
 * 0: thin ITF markets (e.g. Sharm ElSheikh with no bids, or a 20¢/80¢ spread)
 * painted every open lot as a near-total loss even though the bots hold to
 * resolution. A fully empty book is still unmarked (null). But no bid with an
 * ask still there (often 0.1¢ after a lost match) means the long is unsellable
 * and effectively worthless — mark 0, not "no bid" flat (2026-11-23, Madrid /
 * Hradec lots on eFMBS).
 */
export interface MarkQuote {
  /** Best bid, or null when nobody bids. */
  bid: number | null;
  /** Best ask, or null when nobody asks. */
  ask: number | null;
  /**
   * Open-position mark: mid when both sides exist, bid alone when only the
   * bid side is there, 0 when there is an ask but no bid (unsellable →
   * worthless), null only when the book is empty on both sides.
   */
  mark: number | null;
}

/**
 * Pure mark from the top of each side. Kept free of I/O so selftest can pin
 * the empty-book and wide-spread cases without hitting the CLOB.
 */
export function markFromSides(bid: number | null, ask: number | null): number | null {
  if (bid === null) return ask === null ? null : 0;
  if (ask === null) return bid;
  return (bid + ask) / 2;
}

/** Live bid / ask / mark for one token. null when the book could not be read. */
export async function fetchMarkQuote(tokenId: string): Promise<MarkQuote | null> {
  try {
    const book = await fetchBook(tokenId);
    if (!book) return null;
    const bids = levels(book.bids).map((l) => l.price);
    const asks = levels(book.asks).map((l) => l.price);
    const bid = bids.length ? Math.max(...bids) : null;
    const ask = asks.length ? Math.min(...asks) : null;
    return { bid, ask, mark: markFromSides(bid, ask) };
  } catch {
    return null;
  }
}

/**
 * What a position is currently worth per share, for marking P&L.
 * Prefer {@link fetchMarkQuote} when the caller also wants bid / ask.
 */
export async function fetchMarkPrice(tokenId: string): Promise<number | null> {
  const q = await fetchMarkQuote(tokenId);
  return q ? q.mark : null;
}

/** A token's book as it is now: its CURRENT tick, minimum and best prices. */
export interface BookInfo {
  /** The tick right now - Polymarket narrows 0.01 to 0.001 once a price passes 96c (or 4c). */
  tickSize: number;
  /** Smallest limit order, in shares. */
  minOrderSize: number;
  /** 0 when nobody bids. */
  bestBid: number;
  /** 0 when nobody asks. */
  bestAsk: number;
}

/**
 * The live tick and best prices of one token, from its book. Not
 * fetchMarketLimits: that caches the tick for good, and the tick moves - a
 * 99.9c sell is only a legal price once it is 0.001 (copy/exit999.ts).
 */
export async function fetchBookInfo(tokenId: string): Promise<BookInfo | null> {
  const book = await fetchBook(tokenId);
  if (!book) return null;
  const tickSize = Number(book.tick_size);
  const minOrderSize = Number(book.min_order_size);
  const bids = levels(book.bids).map((l) => l.price);
  const asks = levels(book.asks).map((l) => l.price);
  return {
    tickSize: Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01,
    minOrderSize: Number.isFinite(minOrderSize) && minOrderSize > 0 ? minOrderSize : 5,
    bestBid: bids.length ? Math.max(...bids) : 0,
    bestAsk: asks.length ? Math.min(...asks) : 0,
  };
}

export interface MarketLimits {
  /** Smallest order the market accepts, in SHARES. */
  minOrderSize: number;
  /** Price granularity. A price off the tick is rejected before it is sized. */
  tickSize: number;
}

/**
 * The size and price granularity this market enforces.
 *
 * Not a formality: the minimum is what rejected the first live order this bot
 * ever placed. A market BUY is sized at the LIMIT price, not the book price -
 * the client computes `shares = dollars / price` - so a $1 copy of a 20c fill
 * with 5c of slippage allowance declares 1/0.25 = 4 shares. The market's
 * minimum was 5, and the CLOB refused it. The book quote said 5.26 shares at
 * 19c, which is why paper mode saw nothing wrong.
 *
 * Cached forever: neither figure moves over a market's life, and this is
 * consulted on the hot path of every entry.
 */
const limitsCache = new Map<string, MarketLimits>();

export async function fetchMarketLimits(conditionId: string): Promise<MarketLimits | null> {
  const hit = limitsCache.get(conditionId);
  if (hit !== undefined) return hit;
  try {
    const res = await fetch(`${CLOB}/markets/${conditionId}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { minimum_order_size?: number | string; minimum_tick_size?: number | string };
    const minOrderSize = Number(body.minimum_order_size);
    const tickSize = Number(body.minimum_tick_size);
    if (!Number.isFinite(minOrderSize) || minOrderSize <= 0) return null;
    const limits: MarketLimits = {
      minOrderSize,
      tickSize: Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01,
    };
    limitsCache.set(conditionId, limits);
    return limits;
  } catch {
    // Unknown is not zero. The caller proceeds rather than blocking every entry
    // on one failed lookup - a rejection is now reported honestly either way.
    return null;
  }
}

/**
 * The highest limit price at which `spend` still declares `minOrderSize` shares.
 *
 * Down to the tick, never up: a lower price declares MORE shares
 * (`shares = dollars / price`), so rounding this way cannot fall back under the
 * minimum. The epsilon and the re-rounding are not cosmetic - `1/5/0.001` is
 * 199.99999999999997 in binary, and a price of 0.19999999999999998 is rejected
 * outright as off the tick.
 */
export function priceForMinSize(spend: number, limits: MarketLimits): number {
  const ticks = Math.floor(spend / limits.minOrderSize / limits.tickSize + 1e-9);
  const decimals = Math.max(0, Math.ceil(-Math.log10(limits.tickSize)));
  return Number((ticks * limits.tickSize).toFixed(decimals));
}

/**
 * Polymarket's website geoblock endpoint returns `blocked: true` for three
 * different things (docs.polymarket.com/api-reference/geoblock). Only the first
 * two stop CLOB API orders; the third is website-only and must not page as a
 * hard block — Ireland (IE) on this VPS was the false alarm that proved it
 * (2026-11-12), and another Dublin host already placed live orders fine.
 *
 * Close-only on Frontend (API unrestricted): IE, JP, MT, NL, KR.
 */
const GEO_FRONTEND_ONLY = new Set(['IE', 'JP', 'MT', 'NL', 'KR']);

export type TradingGeo =
  | { status: 'allowed'; country?: string; region?: string }
  | { status: 'frontend_only'; country?: string; region?: string }
  | { status: 'api_blocked'; country?: string; region?: string };

/** Pure: turn the website geoblock payload into what the CLOB API will do. */
export function interpretGeoblock(body: {
  blocked: boolean;
  country?: string;
  region?: string;
}): TradingGeo {
  const country = body.country?.trim().toUpperCase() || undefined;
  const region = body.region?.trim().toUpperCase() || undefined;
  if (!body.blocked) return { status: 'allowed', country, region };
  if (country && GEO_FRONTEND_ONLY.has(country)) {
    return { status: 'frontend_only', country, region };
  }
  return { status: 'api_blocked', country, region };
}

/**
 * Will this host's CLOB orders be accepted?
 *
 * Checked once at startup when a live bot is configured. A truly API-blocked
 * host reads books and trades fine and 403s only on order placement — that is
 * what first burned two phantom live fills. The website endpoint also flags
 * frontend-only countries (IE/…); those are reported separately so they do not
 * scream "every live order will fail".
 *
 * Returns null when the check itself could not be made — unknown is not the
 * same as blocked, and a flaky lookup must not read as a verdict.
 */
export async function checkTradingAllowed(): Promise<TradingGeo | null> {
  try {
    const res = await fetch('https://polymarket.com/api/geoblock', {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { blocked?: boolean; country?: string; region?: string };
    if (typeof body.blocked !== 'boolean') return null;
    return interpretGeoblock({ blocked: body.blocked, country: body.country, region: body.region });
  } catch {
    return null;
  }
}

/**
 * Did the exchange actually accept and match this order?
 *
 * A rejection is not always shaped like one. The response that prompted this
 * carried `{ error, status }` and no `success` field at all, so a check of
 * `success !== false && !errorMsg` passed it: `undefined !== false` is true and
 * the error lived under `error`, not `errorMsg`. The bot announced "COPIED" for
 * an order the account never made, and the position it then tracked did not
 * exist.
 *
 * FAK is fill-and-kill, so acceptance alone is not a fill either - an order can
 * be taken, match nothing, and be cancelled, which is a normal outcome and not
 * an error. Anything not positively known to have matched is reported as
 * unfilled, because inventing a position is far worse than missing one.
 */
export function readOrderResult(res: Record<string, unknown>): {
  ok: boolean;
  detail: string;
  status?: string;
  orderId?: string;
  /**
   * Accepted, but the exchange has NOT said what it matched yet.
   *
   * `status: "delayed"` comes back with `success: true`, a real order id, and
   * empty `makingAmount`/`takingAmount`. It passed every check here and was
   * booked as a fill at the price we had quoted - a position recorded from our
   * own estimate rather than from anything the exchange confirmed. Seen twice
   * in production; both did eventually match, which is luck, not correctness.
   *
   * The caller must read the order back before booking anything.
   */
  pending?: boolean;
} {
  const text = (v: unknown): string | undefined =>
    typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;

  // Any error field, under any of its spellings, is a rejection.
  const error = text(res.error) ?? text(res.errorMsg) ?? text(res.error_msg) ?? text(res.message);
  if (res.success === false || error) {
    return { ok: false, detail: error ?? 'order rejected', status: text(res.status) };
  }

  const status = text(res.status)?.toLowerCase();
  // Statuses the CLOB uses for an order that took no liquidity. Reported as a
  // miss rather than an error - the book simply moved.
  if (status && ['unmatched', 'cancelled', 'canceled', 'expired', 'killed'].includes(status)) {
    return { ok: false, detail: `not filled (status ${status})`, status };
  }

  // An accepted order always comes back with an id. The rejection that started
  // all this had none - and the bot recorded the position with `order_id: ''`,
  // which was the only trace on disk that nothing had happened. Requiring the
  // id turns that silent tell into a refusal.
  const orderId = text(res.orderID) ?? text(res.orderId) ?? text(res.order_id);
  if (!orderId) {
    return { ok: false, detail: 'no order id in the response', status };
  }

  if (status && PENDING_STATUSES.includes(status)) {
    return { ok: true, pending: true, detail: `accepted but not yet matched (status ${status})`, status, orderId };
  }

  return { ok: true, detail: status ? `filled (${status})` : 'filled', status, orderId };
}

/**
 * Pull the achieved size and price out of an order response.
 *
 * Without this every live fill is recorded at the price we *quoted* before
 * sending, never the one we got - so realised P&L in live mode would be a
 * restatement of our own estimate, and wrong in exactly the direction that
 * flatters it. Paper mode is unaffected; it never places an order.
 *
 * The response shape is not stable across client versions, so several spellings
 * are tried and an unrecognised one falls back to the quote rather than
 * inventing a number. `making`/`taking` are role-based: on a BUY we make USDC
 * and take shares, on a SELL the reverse.
 */
export function parseFill(res: Record<string, unknown>, side: 'BUY' | 'SELL'): { price?: number; shares?: number } {
  const num = (...keys: string[]): number | undefined => {
    for (const k of keys) {
      const v = res[k];
      const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : Number.NaN;
      if (Number.isFinite(n) && n > 0) return n;
    }
    return undefined;
  };

  const making = num('makingAmount', 'making_amount');
  const taking = num('takingAmount', 'taking_amount');
  const usd = side === 'BUY' ? making : taking;
  const shares = side === 'BUY' ? taking : making;

  if (usd !== undefined && shares !== undefined && shares > 0) {
    // The ratio is the same whichever units these are in, so the price is safe
    // to take either way. The share COUNT is not: amounts come back as 6dp
    // integers on some paths and as plain decimals on others, and getting that
    // wrong is a millionfold error in the position size. Only report a count
    // when both amounts look unambiguously like one form.
    const price = usd / shares;
    const raw = Number.isInteger(usd) && Number.isInteger(shares) && usd >= 1e4 && shares >= 1e4;
    const decimal = !Number.isInteger(usd) || !Number.isInteger(shares);
    if (raw) return { price, shares: shares / UNIT };
    if (decimal) return { price, shares };
    // Ambiguous (small integers either way) - the caller derives the count
    // from what it actually spent instead of trusting a guess.
    return { price };
  }
  // Some responses report the average price directly and nothing else.
  const price = num('price', 'avgPrice', 'average_price');
  return price !== undefined ? { price } : {};
}

/**
 * Reconcile what the order response CLAIMED with what the exchange confirms.
 *
 * A reported price at or above our own limit is the response describing the
 * ORDER we sent, not the fill we got. Measured against the chain: a buy booked
 * as 2.44 shares at 44.0c was really 2.63 shares at 38.0c - the cost basis 7%
 * high and the share count 7% low, on every live fill after the CLOB V2
 * cutover. Every fill landing exactly on the slippage cap is the tell.
 *
 * `size_matched` is the only quantity the exchange states about what actually
 * happened, and a market BUY is denominated in DOLLARS, so the honest average
 * price is what we sent over what it bought.
 *
 * When nothing can be confirmed this reports NOTHING rather than guessing: the
 * caller then falls back to its own book quote, which is what the pre-V2 build
 * effectively did and what produced sane numbers for six days.
 *
 * Pure, because it is the piece that decides a position's cost basis and must
 * be checkable without an exchange.
 */
export function restateFill(opts: {
  /** Price the POST response claimed, if any. */
  reportedPrice?: number;
  reportedShares?: number;
  /** `size_matched` read back from the exchange. Null when unreadable. */
  matched: number | null;
  /** Dollars sent on a market BUY. */
  usdSent: number;
  /** Our own limit - the value an echoed response reports back. */
  capPrice: number;
}): { price?: number; shares?: number; restated: boolean } {
  const { reportedPrice, reportedShares, matched, usdSent, capPrice } = opts;

  const echoed = reportedPrice !== undefined && reportedPrice >= capPrice - 1e-9;
  if (!echoed) return { price: reportedPrice, shares: reportedShares, restated: false };

  if (matched !== null && matched > 0 && usdSent > 0) {
    // Slightly overstates the price on a PARTIAL fill, where less than `usdSent`
    // actually left the account. Bounded by the limit either way, and the
    // copier already caps the spend at what the book can absorb, so a full
    // match is the normal case.
    return { price: Math.min(usdSent / matched, capPrice), shares: matched, restated: true };
  }
  return { restated: true };
}

/**
 * Places market orders on Polymarket.
 *
 * Constructed lazily and only when live trading is on, so the bot runs in
 * paper mode with no key present. `amount` on a market BUY is a DOLLAR figure
 * (the client's own typing: "BUY orders: $$$ Amount to buy"), which is why a
 * $1 copy is possible even though limit orders have a 5-share minimum.
 */
export class OrderPlacer {
  private client: unknown = null;
  private ready = false;
  private initing: Promise<void> | null = null;
  /**
   * Where a buy accepted as "delayed" reports its outcome once confirmed in the
   * background - the runner books it and reports it as a fill or a miss.
   */
  onDelayedSettled: ((orderId: string, outcome: OrderOutcome) => void) | null = null;

  constructor(
    private readonly privateKey: string,
    private readonly funder: string,
    private readonly signatureType: number,
  ) {}

  /**
   * Called once per account at start (runner), so the first live order after a
   * restart does not pay the client import, key derivation and allowance sync
   * - measured 0.7-2.6s on 4 of 16 orders, about 8 restarts a day. Concurrent
   * callers share one attempt; a failed one is not kept, so the next retries.
   */
  init(): Promise<void> {
    if (this.ready) return Promise.resolve();
    this.initing ??= this.doInit().finally(() => {
      this.initing = null;
    });
    return this.initing;
  }

  /**
   * Prefetch the CLOB client's per-token market-info cache (condition map +
   * feeInfos) so the first createAndPost* on this token does not pay two GETs
   * inside `_ensureMarketInfoCached` (project review 2026-11-19 §4.4 #6).
   * Best-effort: a miss just leaves the order path to fetch as before.
   */
  async warmToken(tokenId: string): Promise<void> {
    try {
      await this.init();
      const client = this.client as { getFeeExponent?: (t: string) => Promise<unknown> } | null;
      if (client && typeof client.getFeeExponent === 'function') await client.getFeeExponent(tokenId);
    } catch {
      // cold path still works
    }
  }

  private async doInit(): Promise<void> {
    // The client's HTTP calls have no timeout of their own: a hung POST or
    // getOrder blocked the serial queue until the socket died (~100s behind a
    // CDN). A timed-out POST is booked as unconfirmed, never as failed (buy()).
    const axios = (await import('axios')).default;
    axios.defaults.timeout = CLOB_HTTP_TIMEOUT_MS;

    const { ClobClient, Chain } = await import('@polymarket/clob-client-v2');
    const { privateKeyToAccount } = await import('viem/accounts');
    const { createWalletClient, http } = await import('viem');
    const { polygon } = await import('viem/chains');

    const account = privateKeyToAccount(
      (this.privateKey.startsWith('0x') ? this.privateKey : `0x${this.privateKey}`) as `0x${string}`,
    );

    /**
     * The client takes an ethers signer OR a viem WalletClient - and a bare
     * viem Account is neither.
     *
     * It sniffs the two apart by duck-typing: anything with `signTypedData` is
     * treated as a WalletClient, and its address is then read from
     * `.account.address`. An Account has `signTypedData` but keeps its address
     * at `.address`, so it passes the sniff and fails the read with "wallet
     * client is missing account address" - at `init()`, meaning EVERY live
     * order fails while paper mode stays perfectly green, because paper never
     * constructs this.
     *
     * Wrapping the account in a real WalletClient satisfies both. The transport
     * is never used: a local account signs in-process, so no RPC call is made.
     */
    const wallet = createWalletClient({ account, chain: polygon, transport: http() });

    // L1 signature derives the L2 API credentials; nothing is stored server
    // side that we do not re-derive on each boot. V2 takes an options object
    // (not positional args) and signs EIP-712 domain version "2".
    const bootstrap = new ClobClient({
      host: CLOB,
      chain: Chain.POLYGON,
      signer: wallet,
      signatureType: this.signatureType,
      funderAddress: this.funder,
    });
    const creds = await bootstrap.createOrDeriveApiKey();
    // Both create and derive failing come back as an object of undefineds, not
    // a throw - and a client built on it failed every order until a restart
    // ("secret is empty"). Not ready; the next order retries.
    if (!creds?.key || !creds?.secret) {
      throw new Error('could not derive CLOB API credentials - will retry on the next order');
    }

    this.client = new ClobClient({
      host: CLOB,
      chain: Chain.POLYGON,
      signer: wallet,
      creds,
      signatureType: this.signatureType,
      funderAddress: this.funder,
    });
    // Deposit-wallet accounts (sigType 3) keep CLOB-side balance caches keyed by
    // signature type. Without a sync, the matcher can still see zero collateral
    // even when the proxy holds pUSD on-chain.
    if (this.signatureType === 3) {
      try {
        const { AssetType } = await import('@polymarket/clob-client-v2');
        await (this.client as { updateBalanceAllowance: (p: unknown) => Promise<unknown> }).updateBalanceAllowance({
          asset_type: AssetType.COLLATERAL,
        });
      } catch (err) {
        log.warn(
          `updateBalanceAllowance failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    this.ready = true;
    log.info(`clob v2 ready · signer ${account.address.slice(0, 10)}… · funder ${this.funder.slice(0, 10)}… · sigType ${this.signatureType}`);
  }

  /**
   * Buy `usd` worth, refusing anything above `maxPrice`.
   *
   * FAK (fill-and-kill) takes whatever is available at or better than the cap
   * and cancels the rest - a resting remainder that fills an hour later is not
   * copying, it is a different trade.
   */
  async buy(
    tokenId: string,
    usd: number,
    maxPrice: number,
  ): Promise<OrderOutcome> {
    try {
      await this.init();
      const { OrderType, Side } = await import('@polymarket/clob-client-v2');
      const client = this.client as {
        createAndPostMarketOrder: (o: unknown, opts: unknown, t: unknown) => Promise<Record<string, unknown>>;
      };

      const res = await client.createAndPostMarketOrder(
        { tokenID: tokenId, amount: usd, side: Side.BUY, price: maxPrice },
        {},
        OrderType.FAK,
      );

      const verdict = readOrderResult(res);
      if (!verdict.ok) {
        // The whole response, not just its keys: the next rejection has to be
        // diagnosable from the log without reproducing it against real money.
        // No answer is not a rejection: the order may have reached the book.
        // Booked as unconfirmed (no order id) and settled from the account's
        // own trades by the reconciliation sweep - never released as a miss.
        if (/timeout|ECONNRESET|socket hang up|ETIMEDOUT/i.test(String((res as { error?: unknown }).error ?? ''))) {
          log.error(`buy POST got no answer (${String((res as { error?: unknown }).error).slice(0, 80)}) - booking it unconfirmed`);
          return {
            ok: false,
            unconfirmed: true,
            capPrice: maxPrice,
            usdSent: usd,
            detail: 'order POST got no answer - it may have been placed; to be settled from the account trades',
          };
        }
        log.error(`buy rejected: ${verdict.detail} · response ${JSON.stringify(res).slice(0, 400)}`);
        return { ok: false, detail: verdict.detail, capPrice: maxPrice, usdSent: usd };
      }
      // Accepted with no outcome yet: the response carries no amounts, so the
      // only honest size comes from reading the order back.
      if (verdict.pending && verdict.orderId) {
        // Confirmed OFF the serial queue. Every in-play live order comes back
        // delayed (14 of 14), and waiting here held every signal behind it for
        // 1.6s typically and 30s at worst. The caller books the row as
        // unconfirmed (its claim kept, its dollars counted by the limits) and
        // onDelayedSettled books the outcome.
        const orderId = verdict.orderId;
        log.info(`buy accepted as "${verdict.status}" - confirming in the background`);
        void this.confirmPending(orderId, maxPrice, usd)
          .then((outcome) => this.onDelayedSettled?.(orderId, outcome))
          .catch((err) => log.warn(`background confirmation of ${orderId.slice(0, 12)}… failed`, err));
        return {
          ok: false,
          pending: true,
          unconfirmed: true,
          orderId,
          capPrice: maxPrice,
          usdSent: usd,
          detail: `accepted as "${verdict.status}" - confirming on the exchange`,
        };
      }
      const fill = parseFill(res, 'BUY');
      if (fill.price === undefined) {
        log.warn(
          `buy accepted but the response carried no size/price · ${JSON.stringify(res).slice(0, 400)}`,
        );
      }

      // Only pays for a read-back when the response looks like an echo of our
      // own order, so a healthy fill still costs one round trip, not two.
      const suspect = fill.price !== undefined && fill.price >= maxPrice - 1e-9;
      const matched = suspect && verdict.orderId ? (await this.readOrder(verdict.orderId))?.matched ?? null : null;
      const real = restateFill({
        reportedPrice: fill.price,
        reportedShares: fill.shares,
        matched,
        usdSent: usd,
        capPrice: maxPrice,
      });

      if (real.restated) {
        if (real.shares !== undefined) {
          log.info(
            `buy restated from the exchange: reported ${fill.shares?.toFixed(2) ?? '?'}sh @ ` +
              `${((fill.price ?? 0) * 100).toFixed(1)}¢ -> matched ${real.shares.toFixed(2)}sh @ ` +
              `${((real.price ?? 0) * 100).toFixed(1)}¢`,
          );
        } else {
          log.warn(
            'buy reported at exactly the slippage cap and could not be read back - ' +
              'booking the book quote instead of the limit price',
          );
        }
      }

      return {
        ok: true,
        orderId: verdict.orderId,
        price: real.price,
        shares: real.shares,
        detail: verdict.detail,
      };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err), capPrice: maxPrice, usdSent: usd };
    }
  }

  /**
   * Read back an order placed earlier. Used by the reconciliation sweep for
   * rows that timed out during {@link confirmPending}.
   */
  async reconcileOrder(orderId: string, capPrice: number, usdSent: number): Promise<OrderOutcome> {
    await this.init();
    const last = await this.readOrder(orderId, capPrice);
    if (last === null) {
      return {
        ok: false,
        unconfirmed: true,
        orderId,
        capPrice,
        usdSent,
        detail: 'order still unreadable on the exchange',
      };
    }
    if (last.matched <= 0 && last.live) {
      // Still delayed or resting: it can yet fill, so it is not a miss. The
      // sweep keeps it unconfirmed and, past ACCOUNT_CHECK_AFTER_MS, settles it
      // from the account's own trades.
      return {
        ok: false,
        unconfirmed: true,
        orderId,
        capPrice,
        usdSent,
        detail: `still open with no match yet (status ${last.status})`,
      };
    }
    if (last.matched <= 0) {
      return { ok: false, orderId, detail: `matched nothing (status ${last.status})` };
    }
    return {
      ok: true,
      orderId,
      price: usdSent > 0 ? Math.min(usdSent / last.matched, capPrice) : last.price,
      shares: last.matched,
      detail: `reconciled ${last.matched.toFixed(2)} shares (status ${last.status})`,
    };
  }

  /**
   * Buy `shares` as a GTC LIMIT order, priced at `price` or better.
   *
   * The other instrument, and a genuinely different one. A market order is
   * denominated in dollars with a $1 floor; a limit order is denominated in
   * shares with a 5-share floor. Below 20c the limit order is the smaller
   * trade - five shares of a nickel outcome is 25c, which no market order can
   * express - and above 20c the market order is.
   *
   * GTC rests if it does not match, which for a copy bot is a liability rather
   * than a feature: an order that fills forty minutes later is a different
   * trade on a stale thesis. So it is priced to CROSS (at `maxPrice`, at or
   * above the book) and then watched for `waitMs`; whatever has not matched by
   * then is cancelled. In practice a crossing order matches on the first poll
   * and the cancel never runs.
   *
   * The bounded wait is what lets this keep the same shape as `buy()` - post,
   * learn the outcome, return it - instead of needing a whole pending-order
   * subsystem. The cost is that the caller is blocked for up to `waitMs`.
   */
  async buyLimit(
    tokenId: string,
    shares: number,
    price: number,
    waitMs: number,
  ): Promise<OrderOutcome> {
    try {
      await this.init();
      const { OrderType, Side } = await import('@polymarket/clob-client-v2');
      const client = this.client as {
        createAndPostOrder: (o: unknown, opts: unknown, t: unknown) => Promise<Record<string, unknown>>;
      };

      const res = await client.createAndPostOrder(
        { tokenID: tokenId, price, size: shares, side: Side.BUY },
        {},
        OrderType.GTC,
      );

      const verdict = readOrderResult(res);
      if (!verdict.ok) {
        log.error(`limit buy rejected: ${verdict.detail} · response ${JSON.stringify(res).slice(0, 400)}`);
        return { ok: false, detail: verdict.detail };
      }

      return await this.settleLimitOrder(verdict.orderId as string, shares, price, waitMs);
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Read one order back from the exchange. Null when it could not be read.
   *
   * `size_matched` is the only figure that says what actually happened - the
   * POST response says at most that the order was accepted.
   */
  private async readOrder(
    orderId: string,
    fallbackPrice = 0,
  ): Promise<{ matched: number; price: number; live: boolean; status: string } | null> {
    const client = this.client as { getOrder: (id: string) => Promise<Record<string, unknown> | null> };
    try {
      const o = await client.getOrder(orderId);
      // The client does not throw on an HTTP error: it RETURNS `{error, status}`
      // (throwOnError is off). Read as an order, a 429 or 5xx became "open, 0
      // matched, status 500" - and a fill the exchange made was booked as a miss
      // with its claim released, free to be bought again. That is unreadable.
      if (!o || typeof o !== 'object' || 'error' in o) return null;
      const matched = Number(o.size_matched ?? 0);
      const price = Number(o.price ?? fallbackPrice);
      const status = String(o.status ?? '').toUpperCase();
      return {
        matched: Number.isFinite(matched) ? matched : 0,
        price: Number.isFinite(price) && price > 0 ? price : fallbackPrice,
        // Anything terminal means no more can match.
        live: !TERMINAL_STATUSES.includes(status),
        status: status || 'UNKNOWN',
      };
    } catch {
      return null;
    }
  }

  /**
   * Resolve an order the exchange accepted without saying what it matched.
   *
   * An unreadable order is reported as a FAILURE, not a fill. That understates
   * a position which may genuinely exist, and it is deliberately the safer
   * direction - the caller records nothing and releases the outcome, where
   * booking an imagined fill would leave the bot tracking a position it does
   * not hold and exiting one it never entered. The detail names the order id so
   * the one case that needs a human can be reconciled by hand.
   */
  private async confirmPending(
    orderId: string,
    fallbackPrice: number,
    /**
     * Dollars sent, for a market BUY. Given, the average price is derived from
     * it; omitted (a SELL, which is denominated in shares) no price is reported
     * at all, because `getOrder` states the order's LIMIT and booking that as
     * the fill is the very bug this path exists to avoid.
     */
    usdSent?: number,
    waitMs = PENDING_CONFIRM_MS,
  ): Promise<OrderOutcome> {
    const deadline = Date.now() + waitMs;
    let last = await this.readOrder(orderId, fallbackPrice);
    while (Date.now() < deadline && (last === null || last.live)) {
      await new Promise((r) => setTimeout(r, 400));
      last = await this.readOrder(orderId, fallbackPrice);
    }

    // Unreadable, or still delayed with nothing matched: either way it may yet
    // fill, so it goes to reconciliation rather than being booked as a miss
    // (which releases the claim and lets the same outcome be bought again).
    if (last === null || (last.live && last.matched <= 0)) {
      const why = last === null ? 'could not be read back' : `was still ${last.status} with nothing matched`;
      log.error(`order ${orderId} was accepted as "delayed" and ${why} - queued for reconciliation`);
      return {
        ok: false,
        orderId,
        unconfirmed: true,
        capPrice: fallbackPrice,
        usdSent,
        detail:
          `accepted as "delayed" but ${why} within ${Math.round(waitMs / 1000)}s — ` +
          `UNCONFIRMED, check order ${orderId.slice(0, 12)}… on Polymarket`,
      };
    }
    if (last.matched <= 0) {
      return {
        ok: false,
        orderId,
        detail: `delayed order matched nothing within ${Math.round(waitMs / 1000)}s (status ${last.status})`,
      };
    }
    return {
      ok: true,
      orderId,
      price: usdSent !== undefined && usdSent > 0 ? Math.min(usdSent / last.matched, fallbackPrice) : undefined,
      shares: last.matched,
      detail: `filled ${last.matched.toFixed(2)} shares after a delayed accept`,
    };
  }

  /**
   * Wait for a resting order to match, then cancel whatever is left.
   *
   * A limit order's POST response says "accepted", never "filled", so the
   * position cannot be booked from it - doing that is how a rejection became a
   * phantom position in the first place. The truth is `size_matched`, read back
   * from the exchange.
   *
   * Cancelling is best-effort by necessity: the order can fill in the gap
   * between the timeout and the cancel landing. So the order is re-read AFTER
   * the cancel and that reading is what gets booked, which makes a lost race
   * harmless rather than a silent overstatement.
   */
  private async settleLimitOrder(
    orderId: string,
    requested: number,
    limitPrice: number,
    waitMs: number,
  ): Promise<{ ok: boolean; orderId?: string; price?: number; shares?: number; detail: string }> {
    const client = this.client as {
      cancelOrder: (p: { orderID: string }) => Promise<unknown>;
    };
    const read = () => this.readOrder(orderId, limitPrice);

    const deadline = Date.now() + waitMs;
    let last = await read();
    while (Date.now() < deadline && (last === null || (last.live && last.matched < requested))) {
      await new Promise((r) => setTimeout(r, 400));
      last = await read();
    }

    // Anything still resting is not a copy any more.
    if (last === null || (last.live && last.matched < requested)) {
      try {
        await client.cancelOrder({ orderID: orderId });
      } catch (err) {
        log.warn(`cancel of ${orderId} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      // Re-read AFTER cancelling: it may have filled while the cancel was in
      // flight, and booking the pre-cancel number would understate the position
      // we are actually holding.
      last = (await read()) ?? last;
    }

    const matched = last?.matched ?? 0;
    if (matched <= 0) {
      return { ok: false, detail: `limit order did not fill within ${Math.round(waitMs / 1000)}s — cancelled` };
    }

    const partial = matched < requested - 1e-9;
    return {
      ok: true,
      orderId,
      price: last?.price ?? limitPrice,
      shares: matched,
      detail: partial
        ? `limit filled ${matched.toFixed(2)} of ${requested.toFixed(2)} shares — rest cancelled`
        : `limit filled ${matched.toFixed(2)} shares`,
    };
  }

  /**
   * Rest a GTC limit SELL of `shares` at `price` - the 99.9c take-profit
   * (copy/exit999.ts). Returns as soon as the exchange answers; its fills are
   * read back later with {@link orderState}.
   *
   * The client caches each token's tick for good (`tickSizes`, filled on our
   * first order there), and the tick narrows from 0.01 to 0.001 above 96c. With
   * the old 0.01 cached, 0.999 is refused in the client itself ("invalid price
   * (0.999), min: 0.01 - max: 0.99"), so the entry is dropped and read afresh.
   */
  async postRestingSell(
    tokenId: string,
    shares: number,
    price: number,
  ): Promise<{ ok: boolean; orderId?: string; status?: string; detail: string }> {
    try {
      await this.init();
      const { OrderType, Side } = await import('@polymarket/clob-client-v2');
      const client = this.client as {
        tickSizes?: Record<string, string>;
        createAndPostOrder: (o: unknown, opts: unknown, t: unknown) => Promise<Record<string, unknown>>;
      };
      if (client.tickSizes) delete client.tickSizes[tokenId];
      const res = await client.createAndPostOrder({ tokenID: tokenId, price, size: shares, side: Side.SELL }, {}, OrderType.GTC);
      const verdict = readOrderResult(res);
      if (!verdict.ok || !verdict.orderId) {
        log.warn(`resting sell refused: ${verdict.detail} · response ${JSON.stringify(res).slice(0, 300)}`);
        return { ok: false, detail: verdict.detail || 'no order id in the answer' };
      }
      return { ok: true, orderId: verdict.orderId, status: verdict.status, detail: verdict.detail };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  /** One order as the exchange has it now (size matched, still live), or null when unreadable. */
  async orderState(orderId: string): Promise<{ matched: number; live: boolean; status: string } | null> {
    try {
      await this.init();
    } catch {
      return null;
    }
    const o = await this.readOrder(orderId);
    return o ? { matched: o.matched, live: o.live, status: o.status } : null;
  }

  /** Cancel one order; false when the exchange did not take the cancel. */
  async cancel(orderId: string): Promise<boolean> {
    try {
      await this.init();
      const client = this.client as { cancelOrder: (p: { orderID: string }) => Promise<unknown> };
      const res = (await client.cancelOrder({ orderID: orderId })) as Record<string, unknown> | null;
      return !(res && typeof res === 'object' && 'error' in res);
    } catch (err) {
      log.warn(`cancel of ${orderId.slice(0, 12)}… failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /**
   * Sell `shares`, refusing anything below `minPrice`.
   *
   * On a SELL the client's `amount` is a SHARE count, not dollars - the
   * opposite of a BUY, per its own typing ("SELL orders: Shares to sell").
   */
  async sell(
    tokenId: string,
    shares: number,
    minPrice: number,
  ): Promise<{ ok: boolean; orderId?: string; price?: number; shares?: number; detail: string }> {
    try {
      await this.init();
      const { OrderType, Side } = await import('@polymarket/clob-client-v2');
      const client = this.client as {
        createAndPostMarketOrder: (o: unknown, opts: unknown, t: unknown) => Promise<Record<string, unknown>>;
      };

      const res = await client.createAndPostMarketOrder(
        { tokenID: tokenId, amount: shares, side: Side.SELL, price: minPrice },
        {},
        OrderType.FAK,
      );

      const verdict = readOrderResult(res);
      if (!verdict.ok) {
        log.error(`sell rejected: ${verdict.detail} · response ${JSON.stringify(res).slice(0, 400)}`);
        return { ok: false, detail: verdict.detail };
      }
      if (verdict.pending && verdict.orderId) {
        log.warn(`sell accepted as "${verdict.status}" - confirming against the exchange before booking it`);
        return await this.confirmPending(verdict.orderId, minPrice);
      }
      const fill = parseFill(res, 'SELL');
      if (fill.price === undefined) {
        log.warn(
          `sell accepted but the response carried no size/price · ${JSON.stringify(res).slice(0, 400)}`,
        );
      }
      return {
        ok: true,
        orderId: verdict.orderId,
        price: fill.price,
        shares: fill.shares,
        detail: verdict.detail,
      };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }
}
