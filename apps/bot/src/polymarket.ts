import { logger } from './logger.js';
import type { GammaEvent, GammaMarket, RawPosition, RawTrade } from './types.js';
import { fromV2Activity, fromV2Position, fromV2Trade, v2Rows, v2Url, v2Walk, type V2Activity, type V2Position, type V2Trade } from './dataapi.js';

const log = logger('polymarket');

const GAMMA_API = 'https://gamma-api.polymarket.com';

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 4;
const USER_AGENT = 'poly-bot/1.0 (esports position tracker)';

/**
 * Budget for a request the copy decision is waiting on.
 *
 * The patient defaults above are right for the alert poller, which runs in the
 * background and wants completeness: four attempts at a 20s timeout, so a bad
 * request can take 83 seconds. On the copy path that same call sits inside the
 * serialised signal queue, where it does not delay one decision but every
 * decision behind it - the chain feed's entire advantage is ~2s detection, and
 * a minute of waiting spends it many times over.
 *
 * So the copy path gets its own budget: fail fast, skip the signal, stay
 * responsive for the next one. A missed copy costs one trade. A stalled queue
 * costs every trade until it drains. Matches the 8s clob.ts already uses for
 * exactly this reason.
 */
const FAST_TIMEOUT_MS = 6_000;
const FAST_ATTEMPTS = 2;

export class PolymarketApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** A 429's Retry-After in ms, when the server sent one. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'PolymarketApiError';
  }
}

export const isRateLimited = (err: unknown): err is PolymarketApiError => err instanceof PolymarketApiError && err.status === 429;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A Retry-After header (delta-seconds or an HTTP date) in ms; undefined when absent or unreadable. */
export function retryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const secs = Number(header.trim());
  if (header.trim() !== '' && Number.isFinite(secs) && secs >= 0) return secs * 1000;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

/** Longest Retry-After slept on inside one request; a longer one is the caller's to handle. */
const RETRY_AFTER_CAP_MS = 10_000;

/**
 * GET a JSON endpoint with bounded retries.
 *
 * Retries on network errors, timeouts, 429 and 5xx. A 4xx other than 429 is a
 * request bug, not a blip, so it fails immediately rather than burning retries.
 * `retry429: false` fails a 429 at once, for a caller that backs off as a whole
 * (the wallet poller: four reads retrying on their own only add to the load).
 */
async function getJson<T>(url: string, opts: { timeoutMs?: number; attempts?: number; retry429?: boolean } = {}): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const maxAttempts = opts.attempts ?? MAX_ATTEMPTS;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let serverWait = 0;
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json', 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.ok) return (await res.json()) as T;

      const retryable = (res.status === 429 && opts.retry429 !== false) || res.status >= 500;
      const body = await res.text().catch(() => '');
      const wait = res.status === 429 ? retryAfterMs(res.headers.get('retry-after')) : undefined;
      const err = new PolymarketApiError(
        `GET ${url} -> ${res.status} ${res.statusText} ${body.slice(0, 200)}`,
        res.status,
        wait,
      );
      if (!retryable) throw err;
      serverWait = Math.min(wait ?? 0, RETRY_AFTER_CAP_MS);
      lastError = err;
    } catch (err) {
      if (err instanceof PolymarketApiError && err.status !== undefined && err.status < 500) {
        if (err.status !== 429 || opts.retry429 === false) throw err;
      }
      lastError = err;
    }

    if (attempt < maxAttempts) {
      // 500ms, 1s, 2s with jitter so parallel wallet polls do not resonate,
      // or the server's Retry-After when it asks for longer.
      const backoff = Math.max(500 * 2 ** (attempt - 1), serverWait);
      const jitter = Math.floor(Math.random() * 250);
      log.debug(`retry ${attempt}/${maxAttempts - 1} in ${backoff + jitter}ms: ${url}`);
      await sleep(backoff + jitter);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new PolymarketApiError(`GET ${url} failed after ${maxAttempts} attempts`);
}

/**
 * Bucketed cache-buster, in whole `CACHE_BUCKET_MS` units.
 *
 * `/trades` is served through Cloudflare with `Cache-Control: max-age=300`, so
 * a fixed URL returns the same page for five minutes - measured at `age: 227`
 * on a live poll. Polling faster than that learns nothing; the bot was finding
 * trades an average of ~2.5 minutes after they happened.
 *
 * Bucketing rather than using a raw timestamp keeps this honest: requests
 * inside the same 5s window still share a cache key, so retries and
 * overlapping polls are served from cache instead of hammering the origin.
 */
function cacheBucket(): string {
  return String(Math.floor(Date.now() / CACHE_BUCKET_MS));
}

const CACHE_BUCKET_MS = 5_000;

/** A v2 envelope's rows, or the PolymarketApiError the callers already catch. */
function rowsOf<T>(body: unknown, what: string): { rows: T[]; next: string | null } {
  try {
    return v2Rows<T>(body, what);
  } catch (err) {
    throw new PolymarketApiError(err instanceof Error ? err.message : String(err));
  }
}

/**
 * One page of a proxy wallet's trades, newest first, and the cursor to the
 * page behind it (null at the end of its history).
 *
 * `taker_only=false` is essential: the endpoint otherwise reports only fills
 * where the wallet crossed the spread, hiding every resting limit order that
 * got hit - which is how large accounts usually build a position. Only the
 * first page needs the cache-buster; a cursor page is its own URL.
 */
export async function fetchTradesPage(
  wallet: string,
  limit: number,
  cursor?: string,
  opts: { retry429?: boolean } = {},
): Promise<{ rows: RawTrade[]; next: string | null }> {
  const body = await getJson<unknown>(
    v2Url('trades', { user: wallet, limit, taker_only: false, cursor, _: cursor ? undefined : cacheBucket() }),
    opts,
  );
  const { rows, next } = rowsOf<V2Trade>(body, `trades for ${wallet}`);
  return { rows: rows.map(fromV2Trade), next };
}

/** Recent trades for one proxy wallet, newest first (the first page). */
export async function fetchTrades(wallet: string, limit: number): Promise<RawTrade[]> {
  return (await fetchTradesPage(wallet, limit)).rows;
}

/** Pages read for one wallet's positions: 10,000 open positions is no wallet we follow. */
const POSITION_PAGES = 10;

/**
 * Open positions for a wallet (settled-but-unredeemed ones included, as v1
 * returned them), optionally narrowed to one market.
 *
 * Passing `conditionId` turns this into a single-row lookup, which is how the
 * sell path asks "what is left of this position?" without pulling the wallet's
 * entire book. v1 read one page of 500 and silently dropped the rest; this
 * follows the cursor. `filter_amount` matches `HOLDINGS_DUST` rather than v2's
 * 0.1-share default floor, so a small remainder still reads as held.
 */
export async function fetchPositions(wallet: string, conditionId?: string): Promise<RawPosition[]> {
  const params = { user: wallet, condition: conditionId, limit: 1000, filter_amount: 0.01 };
  const out: RawPosition[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < POSITION_PAGES; page++) {
    const body: unknown = await getJson<unknown>(v2Url('positions', cursor ? { ...params, cursor } : params));
    const { rows, next }: { rows: V2Position[]; next: string | null } = rowsOf<V2Position>(body, `positions for ${wallet}`);
    out.push(...rows.map(fromV2Position));
    if (!next || rows.length === 0) return out;
    cursor = next;
  }
  // A partial list would read as "sold" for every position past it.
  throw new PolymarketApiError(`positions for ${wallet} run past ${POSITION_PAGES} pages`);
}

/**
 * A wallet's positions of one lifecycle `status` (CLOSED, REDEEMABLE), newest
 * `last_event_at` first, as raw v2 rows. With `stopBeforeSec` the walk ends on
 * the first page reaching back before it, so a sync that already holds the
 * older rows reads one page, not the whole history. Throws past `maxPages`
 * rather than return a partial history as if it were whole.
 */
export async function walkPositions(
  wallet: string,
  status: 'CLOSED' | 'REDEEMABLE',
  opts: { stopBeforeSec?: number; maxPages: number },
): Promise<V2Position[]> {
  const { rows, exhausted } = await v2Walk<V2Position, V2Position>(
    (url) => getJson<unknown>(url),
    'positions',
    { user: wallet, status, sort_by: 'TIMESTAMP', sort_direction: 'DESC', limit: 500 },
    {
      maxPages: opts.maxPages,
      stop: opts.stopBeforeSec === undefined ? undefined : (page) => Number(page[page.length - 1]?.last_event_at ?? 0) < opts.stopBeforeSec!,
      // Only what a P&L history needs: a full row is ~1.5 KB (titles, icon,
      // names), and a first read of a busy wallet runs to 100,000 of them.
      map: (r) =>
        ({
          token_id: r.token_id,
          status: r.status,
          realized_pnl: r.realized_pnl,
          unrealized_pnl: r.unrealized_pnl,
          total_pnl: r.total_pnl,
          entry_fees_usdc: r.entry_fees_usdc,
          event_id: r.event_id,
          event_slug: r.event_slug,
          end_date: r.end_date,
          last_event_at: r.last_event_at,
        }) as V2Position,
    },
  );
  const stopped = opts.stopBeforeSec !== undefined && rows.length > 0 && Number(rows[rows.length - 1]!.last_event_at ?? 0) < opts.stopBeforeSec;
  if (!exhausted && !stopped) throw new PolymarketApiError(`${status} positions for ${wallet} run past ${opts.maxPages} pages`);
  return rows;
}

/** Gamma's `/events` takes at most 100 ids a call (422 above). */
export const EVENTS_PER_CALL = 100;

/**
 * Events by Gamma id, with their tags, up to EVENTS_PER_CALL a call.
 * `include_markets=false` is what makes it cheap: with the markets, 20 events
 * came to 23 MB; without, 100 are ~0.5 MB. An id Gamma does not know is
 * simply absent from the answer.
 */
export async function fetchEventsByIds(ids: readonly string[]): Promise<GammaEvent[]> {
  if (ids.length === 0) return [];
  if (ids.length > EVENTS_PER_CALL) throw new Error(`fetchEventsByIds: at most ${EVENTS_PER_CALL} ids, got ${ids.length}`);
  const qs = new URLSearchParams();
  for (const id of ids) qs.append('id', id);
  qs.set('limit', String(ids.length));
  qs.set('include_markets', 'false');
  const rows = await getJson<GammaEvent[]>(`${GAMMA_API}/events?${qs.toString()}`);
  return Array.isArray(rows) ? rows : [];
}

/** One REDEEM from a wallet's activity feed: a settled position paid out (or zeroed). */
export interface RawRedeem {
  type: string;
  conditionId: string;
  asset: string;
  size: number;
  usdcSize: number;
  timestamp: number;
}

/** A wallet's most recent redemptions (automatic ones included), newest first. */
export async function fetchRedeems(wallet: string, limit = 100): Promise<RawRedeem[]> {
  const body = await getJson<unknown>(v2Url('activity', { user: wallet, type: 'REDEEM', limit }));
  return rowsOf<V2Activity>(body, `activity for ${wallet}`).rows.map(fromV2Activity);
}

/**
 * Market lookup by ERC-1155 outcome token id.
 *
 * This is the only reliable token -> market mapping. The data API's
 * `/trades?asset=` parameter looks like it should work and is SILENTLY
 * IGNORED - it returns an unrelated recent trade, so using it would attach the
 * wrong market, outcome and esports verdict to every copied signal.
 *
 * `outcomes` and `clobTokenIds` are positional: the token's index in the
 * latter names the outcome in the former.
 */
export async function fetchMarketByTokenId(
  tokenId: string,
  /** True on the copy path, where a slow answer delays every queued signal. */
  fast = false,
): Promise<{
  conditionId: string;
  question: string;
  outcome: string;
  /** Position of this token in the market's outcomes. -1 when unresolvable. */
  outcomeIndex: number;
  eventSlug: string;
  /** Unix ms kickoff, 0 when the market is not a scheduled fixture. */
  gameStartMs: number;
  /** Unix ms the market is scheduled to end (Gamma `endDate`), 0 when absent. */
  endMs: number;
  /** Gamma sportsMarketType - set on game markets, empty on outrights (see market-end.ts). */
  sportsMarketType: string;
  /** Taker fee rate from the market's fee schedule, 0 when fees are off. See `takerFee`. */
  takerFeeRate: number;
  takerFeeExponent: number;
} | null> {
  const params = new URLSearchParams({ clob_token_ids: tokenId });
  const rows = await getJson<GammaMarket[]>(
    `${GAMMA_API}/markets?${params.toString()}`,
    fast ? { timeoutMs: FAST_TIMEOUT_MS, attempts: FAST_ATTEMPTS } : {},
  );
  const market = Array.isArray(rows) ? rows[0] : undefined;
  if (!market?.conditionId) return null;

  let outcome = '';
  let outcomeIndex = -1;
  try {
    const ids = JSON.parse((market as { clobTokenIds?: string }).clobTokenIds ?? '[]') as string[];
    const names = JSON.parse(market.outcomes ?? '[]') as string[];
    const index = ids.indexOf(tokenId);
    if (index >= 0) {
      outcomeIndex = index;
      if (names[index]) outcome = names[index]!;
    }
  } catch {
    // Malformed JSON in either field just means we report an unnamed outcome.
  }

  return {
    conditionId: market.conditionId,
    question: market.question ?? '',
    outcome,
    outcomeIndex,
    eventSlug: market.events?.[0]?.slug ?? '',
    gameStartMs: parseGameStart((market as { gameStartTime?: string }).gameStartTime),
    endMs: Date.parse((market as { endDate?: string }).endDate ?? '') || 0,
    sportsMarketType: String((market as { sportsMarketType?: string }).sportsMarketType ?? ''),
    takerFeeRate: market.feesEnabled ? Number(market.feeSchedule?.rate ?? 0) || 0 : 0,
    takerFeeExponent: Number(market.feeSchedule?.exponent ?? 1) || 1,
  };
}

/** Whether a market still trades, and its kickoff as Gamma has it now. */
export interface MarketState {
  closed: boolean;
  acceptingOrders: boolean;
  /** Unix ms kickoff, 0 when the market is not a scheduled fixture. */
  gameStartMs: number;
}

/**
 * A market's state, read fresh for a buy that has been waiting for kickoff.
 *
 * Gamma moves kickoffs after they are first read (an hour earlier on HLE-BLG,
 * 10-31), and a match can be called off and closed while the entry waits.
 * /markets lists OPEN markets unless asked for closed ones, so a market that
 * is not there is looked up again among the closed. Null when neither has it
 * (not indexed, or the token is unknown); a network failure throws.
 */
export async function fetchMarketState(tokenId: string): Promise<MarketState | null> {
  for (const closed of [false, true]) {
    const params = new URLSearchParams({ clob_token_ids: tokenId, _: cacheBucket() });
    if (closed) params.set('closed', 'true');
    const rows = await getJson<GammaMarket[]>(`${GAMMA_API}/markets?${params.toString()}`, {
      timeoutMs: FAST_TIMEOUT_MS,
      attempts: FAST_ATTEMPTS,
    });
    const m = (Array.isArray(rows) ? rows[0] : undefined) as
      | (GammaMarket & { closed?: boolean; acceptingOrders?: boolean; gameStartTime?: string })
      | undefined;
    if (!m) continue;
    return {
      closed: closed || m.closed === true,
      // Absent reads as accepting: only an explicit false means the book is shut.
      acceptingOrders: m.acceptingOrders !== false,
      gameStartMs: parseGameStart(m.gameStartTime),
    };
  }
  return null;
}

/**
 * The taker fee on a fill, in dollars: `shares × rate × (p × (1 − p))^exponent`.
 *
 * Polymarket's documented formula is `C × feeRate × p × (1 − p)`; every
 * schedule sampled has exponent 1, which is that exactly. On a $1 buy at p it
 * comes to `rate × (1 − p)` of the stake - 2.5% at 50c on a 5% market - which
 * is the same size as the edge on most copied wallets, so a paper book that
 * leaves it out is not measuring the trade the live bot makes.
 */
export function takerFee(shares: number, price: number, rate: number, exponent = 1): number {
  if (!(rate > 0) || !(shares > 0) || !(price > 0) || price >= 1) return 0;
  return shares * rate * (price * (1 - price)) ** exponent;
}

/**
 * Gamma reports kickoff as `2026-08-17 17:40:00+00` - a space instead of the
 * `T`, and a two-digit UTC offset. Safari and Node disagree about whether that
 * parses at all, so it is normalised to ISO-8601 first rather than handed
 * straight to `Date.parse`.
 */
function parseGameStart(value: string | undefined): number {
  if (!value) return 0;
  const iso = value.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export interface Resolution {
  /** Settlement price for this token: 1 = won, 0 = lost, 0.5 on a split. */
  price: number;
  question: string;
  outcome: string;
}

/**
 * Has this outcome settled, and at what price?
 *
 * `outcomePrices` holds LIVE prices while a market trades and the settlement
 * values once it resolves, so it is only meaningful behind the `closed` +
 * `resolved` check - reading it on an open market would "settle" a position at
 * whatever it happened to be worth at that moment.
 *
 * Like `fetchMarketByTokenId`, the three arrays are positional.
 */
export async function fetchResolution(tokenId: string): Promise<Resolution | null> {
  // `closed=true` is load-bearing, not a belt-and-braces filter: /markets
  // defaults to OPEN markets and returns zero rows for a settled one, so
  // without it every resolved position looks unresolved forever and the paper
  // run never books a result.
  //
  // `_` busts the CDN cache, as for /trades: each token is its own URL, and on
  // 2026-10-23 a market's losing token read resolved (fresh copy) while the
  // winner's URL still served the pre-resolution one - slot 100's +$2.52 win
  // settled a sweep (5 min) after the losers on the same market.
  const params = new URLSearchParams({ clob_token_ids: tokenId, closed: 'true', _: cacheBucket() });
  const rows = await getJson<GammaMarket[]>(`${GAMMA_API}/markets?${params.toString()}`);
  const market = Array.isArray(rows) ? rows[0] : undefined;
  if (!market) return null; // still trading, or unknown

  const m = market as GammaMarket & {
    closed?: boolean;
    outcomePrices?: string;
    clobTokenIds?: string;
    umaResolutionStatus?: string;
  };
  if (!m.closed) return null;
  // A market can close before UMA reports. Settling then would book a result
  // that has not happened yet.
  if (m.umaResolutionStatus && m.umaResolutionStatus !== 'resolved') return null;

  try {
    const ids = JSON.parse(m.clobTokenIds ?? '[]') as string[];
    const prices = JSON.parse(m.outcomePrices ?? '[]') as string[];
    const names = JSON.parse(m.outcomes ?? '[]') as string[];
    const index = ids.indexOf(tokenId);
    if (index < 0) return null;

    const price = Number(prices[index]);
    if (!Number.isFinite(price)) return null;
    return { price, question: m.question ?? '', outcome: names[index] ?? '' };
  } catch {
    return null;
  }
}

/** Full event (including its `tags` array) by event slug. Null when unknown. */
export async function fetchEventBySlug(slug: string, fast = false): Promise<GammaEvent | null> {
  const params = new URLSearchParams({ slug });
  // fast: the copy path's budget - the default 20s x 4 could stall the serial
  // queue ~83s on a new event while Gamma struggled.
  const rows = await getJson<GammaEvent[]>(
    `${GAMMA_API}/events?${params.toString()}`,
    fast ? { timeoutMs: FAST_TIMEOUT_MS, attempts: FAST_ATTEMPTS } : {},
  );
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

/**
 * Market lookup by condition id, used only when a trade row carries no
 * `eventSlug` (combo / parlay markets ship with the field blank).
 *
 * Note the nested `events` here come back WITHOUT their tags, so callers must
 * still resolve the discovered slug via `fetchEventBySlug`.
 */
export async function fetchMarketByConditionId(conditionId: string, fast = false): Promise<GammaMarket | null> {
  const params = new URLSearchParams({ condition_ids: conditionId });
  const rows = await getJson<GammaMarket[]>(
    `${GAMMA_API}/markets?${params.toString()}`,
    fast ? { timeoutMs: FAST_TIMEOUT_MS, attempts: FAST_ATTEMPTS } : {},
  );
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}
