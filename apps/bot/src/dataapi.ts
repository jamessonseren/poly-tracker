/**
 * Polymarket Data API v2: row shapes, the mapping onto this bot's v1-era
 * types, and the cursor walk.
 *
 * v1 (bare camelCase arrays, `limit`/`offset` paging) was retired on
 * 2026-11-02: from 22:28 UTC every v1 route answered `410 Gone`, which stopped
 * the alert poller, the live holdings sync and every screening script at once.
 * v2 differs in three ways that matter here:
 *
 *  - Every response is `{ data, pagination? }` and rows are snake_case. A miss
 *    is `data: null` or `[]`, never an error.
 *  - Paging is an opaque, signed cursor (`pagination.next_cursor`, null at the
 *    end). `offset` is REJECTED with 400 even at 0, and the 10,000-row offset
 *    ceiling is gone. The cursor carries only the page position, so the filter
 *    parameters are sent again with it.
 *  - `/trades` defaults to `taker_only=true` (v1 did too): a wallet's resting
 *    orders that got hit are hidden unless `taker_only=false` is passed.
 *
 * Callers keep the camelCase `RawTrade` / `RawPosition` they always had, so
 * nothing downstream - trade keys, caches, the screens' arithmetic - changes.
 * Each caller brings its own `get` (the bot's retry budget is not a script's).
 */
import type { RawPosition, RawTrade, Side } from './types.js';

export const DATA_API_V2 = 'https://data-api.polymarket.com/v2';

/** Fetches a URL and returns its parsed JSON body (throwing, or null, on failure). */
export type JsonGetter = (url: string) => Promise<unknown>;

export interface V2Pagination {
  limit?: number;
  has_more?: boolean;
  next_cursor?: string | null;
}

/** One row of `GET /v2/trades`. */
export interface V2Trade {
  proxy_wallet: string;
  side: Side;
  token_id: string;
  condition_id: string;
  size: number;
  price: number;
  timestamp: number;
  title?: string;
  slug?: string;
  icon?: string;
  event_slug?: string;
  outcome?: string;
  outcome_index?: number;
  name?: string;
  pseudonym?: string;
  transaction_hash: string;
}

/**
 * One row of `GET /v2/positions`, which serves the whole lifecycle behind
 * `status` (OPEN, REDEEMABLE, REDEEMABLE_LOST, MERGEABLE, CLOSED) and replaces
 * v1's `/closed-positions`. OPEN includes settled positions still held -
 * losers at a price of 0 among them - marked `status: REDEEMABLE`.
 */
export interface V2Position {
  proxy_wallet: string;
  token_id: string;
  condition_id: string;
  /** The current holding. */
  current_size: number;
  /** LIFETIME bought shares (v1 `totalBought`), never the balance. */
  total_size: number;
  avg_price: number;
  current_price: number;
  current_value: number;
  /** Fee-exclusive basis of the current holding. */
  entry_cost_usdc: number;
  /** `current_value - entry_cost_usdc`. */
  unrealized_pnl: number;
  realized_pnl: number;
  /**
   * `realized_pnl + unrealized_pnl`. On a settled position still held it is
   * the result: a loser shows only its fee as realised and the stake as
   * unrealised until it is redeemed, which most never are.
   */
  total_pnl?: number;
  /** Taker fees paid buying it, already inside realized_pnl. */
  entry_fees_usdc?: number;
  percent_pnl: number;
  percent_realized_pnl: number;
  redeemable: boolean;
  status?: string;
  title?: string;
  slug?: string;
  /** Gamma's event id - looked up 100 at a time (`/events?id=..`), where a slug is one call each. */
  event_id?: string;
  event_slug?: string;
  outcome?: string;
  outcome_index?: number;
  /** `YYYY-MM-DD`; `1970-01-01` when Gamma has none. */
  end_date?: string;
  /** Last economics event, epoch seconds (v1 closed-positions `timestamp`). */
  last_event_at?: number;
}

/** One row of `GET /v2/activity`. */
export interface V2Activity {
  proxy_wallet: string;
  type: string;
  timestamp: number;
  condition_id: string;
  token_id: string;
  side: string;
  size: number;
  usdc_size: number;
  price: number;
  transaction_hash: string;
  outcome?: string;
  outcome_index?: number;
  title?: string;
  slug?: string;
  event_slug?: string;
}

/** A v2 activity row in the camelCase v1 shape. */
export interface RawActivity {
  proxyWallet: string;
  type: string;
  timestamp: number;
  conditionId: string;
  asset: string;
  side: string;
  size: number;
  usdcSize: number;
  price: number;
  transactionHash: string;
  outcome: string;
  outcomeIndex: number;
  title: string;
  slug: string;
  eventSlug: string;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
/** v2 labels an outcome it could not resolve 999, as v1 did (`UNKNOWN_OUTCOME_INDEX`). */
const index = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) ? v : 999);

export function fromV2Trade(r: V2Trade): RawTrade {
  return {
    proxyWallet: str(r.proxy_wallet),
    side: r.side,
    asset: str(r.token_id),
    conditionId: str(r.condition_id),
    size: num(r.size),
    price: num(r.price),
    timestamp: num(r.timestamp),
    title: str(r.title),
    slug: str(r.slug),
    icon: str(r.icon),
    eventSlug: str(r.event_slug),
    outcome: str(r.outcome),
    outcomeIndex: index(r.outcome_index),
    name: str(r.name),
    pseudonym: str(r.pseudonym),
    transactionHash: str(r.transaction_hash),
  };
}

export function fromV2Position(r: V2Position): RawPosition {
  return {
    proxyWallet: str(r.proxy_wallet),
    asset: str(r.token_id),
    conditionId: str(r.condition_id),
    size: num(r.current_size),
    avgPrice: num(r.avg_price),
    initialValue: num(r.entry_cost_usdc),
    currentValue: num(r.current_value),
    cashPnl: num(r.unrealized_pnl),
    percentPnl: num(r.percent_pnl),
    totalBought: num(r.total_size),
    realizedPnl: num(r.realized_pnl),
    percentRealizedPnl: num(r.percent_realized_pnl),
    curPrice: num(r.current_price),
    redeemable: r.redeemable === true,
    title: str(r.title),
    slug: str(r.slug),
    eventSlug: str(r.event_slug),
    outcome: str(r.outcome),
    outcomeIndex: index(r.outcome_index),
    endDate: str(r.end_date),
    lastEventAt: num(r.last_event_at),
  };
}

export function fromV2Activity(r: V2Activity): RawActivity {
  return {
    proxyWallet: str(r.proxy_wallet),
    type: str(r.type),
    timestamp: num(r.timestamp),
    conditionId: str(r.condition_id),
    asset: str(r.token_id),
    side: str(r.side),
    size: num(r.size),
    usdcSize: num(r.usdc_size),
    price: num(r.price),
    transactionHash: str(r.transaction_hash),
    outcome: str(r.outcome),
    outcomeIndex: index(r.outcome_index),
    title: str(r.title),
    slug: str(r.slug),
    eventSlug: str(r.event_slug),
  };
}

export class DataApiShapeError extends Error {}

/**
 * The rows and next cursor of one v2 list response. Throws on a body that is
 * not a v2 envelope - a v1-shaped array or an error object must not read as
 * "no rows", which the alert poller and the holdings sync would both act on.
 */
export function v2Rows<T>(body: unknown, what: string): { rows: T[]; next: string | null } {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('data' in body)) {
    throw new DataApiShapeError(`${what}: not a Data API v2 response`);
  }
  const { data, pagination } = body as { data: unknown; pagination?: V2Pagination };
  if (data !== null && !Array.isArray(data)) throw new DataApiShapeError(`${what}: data is not a list`);
  const next = typeof pagination?.next_cursor === 'string' && pagination.next_cursor ? pagination.next_cursor : null;
  return { rows: (data ?? []) as T[], next };
}

/** A v2 URL; null/undefined/'' parameters are left out (v2 rejects some, e.g. `offset`). */
export function v2Url(route: string, params: Record<string, string | number | boolean | null | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  return `${DATA_API_V2}/${route.replace(/^\/+/, '')}?${qs.toString()}`;
}

/**
 * Walk a v2 list route page by page, newest first (the default order).
 *
 * Stops at the last page, after `maxPages`, or when `stop` returns true for a
 * page - the screens stop once a page reaches back past their window.
 * `exhausted` is true only when the route itself ran out of rows.
 *
 * `map` runs on each page as it arrives. Every trade row carries the trader's
 * avatar, bio and the market icon; on a wallet with 180,000 fills a quarter,
 * keeping them ran the heap out of memory, so the screens strip each page here
 * rather than after the walk.
 */
export async function v2Walk<T, U = T>(
  get: JsonGetter,
  route: string,
  params: Record<string, string | number | boolean | null | undefined>,
  opts: { maxPages: number; stop?: (page: T[]) => boolean; map?: (row: T) => U },
): Promise<{ rows: U[]; exhausted: boolean }> {
  const rows: U[] = [];
  const map = opts.map ?? ((r: T) => r as unknown as U);
  let cursor: string | null = null;
  for (let page = 0; page < opts.maxPages; page++) {
    const body = await get(v2Url(route, cursor ? { ...params, cursor } : params));
    const got = v2Rows<T>(body, route);
    for (const r of got.rows) rows.push(map(r));
    if (!got.next || got.rows.length === 0) return { rows, exhausted: true };
    if (opts.stop?.(got.rows)) return { rows, exhausted: false };
    cursor = got.next;
  }
  return { rows, exhausted: false };
}
