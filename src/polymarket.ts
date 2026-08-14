import { logger } from './logger.js';
import type { GammaEvent, GammaMarket, RawPosition, RawTrade } from './types.js';

const log = logger('polymarket');

const DATA_API = 'https://data-api.polymarket.com';
const GAMMA_API = 'https://gamma-api.polymarket.com';

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 4;
const USER_AGENT = 'poly-bot/1.0 (esports position tracker)';

export class PolymarketApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'PolymarketApiError';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * GET a JSON endpoint with bounded retries.
 *
 * Retries on network errors, timeouts, 429 and 5xx. A 4xx other than 429 is a
 * request bug, not a blip, so it fails immediately rather than burning retries.
 */
async function getJson<T>(url: string): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json', 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (res.ok) return (await res.json()) as T;

      const retryable = res.status === 429 || res.status >= 500;
      const body = await res.text().catch(() => '');
      const err = new PolymarketApiError(
        `GET ${url} -> ${res.status} ${res.statusText} ${body.slice(0, 200)}`,
        res.status,
      );
      if (!retryable) throw err;
      lastError = err;
    } catch (err) {
      if (err instanceof PolymarketApiError && err.status !== undefined && err.status !== 429 && err.status < 500) {
        throw err;
      }
      lastError = err;
    }

    if (attempt < MAX_ATTEMPTS) {
      // 500ms, 1s, 2s with jitter so parallel wallet polls do not resonate.
      const backoff = 500 * 2 ** (attempt - 1);
      const jitter = Math.floor(Math.random() * 250);
      log.debug(`retry ${attempt}/${MAX_ATTEMPTS - 1} in ${backoff + jitter}ms: ${url}`);
      await sleep(backoff + jitter);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new PolymarketApiError(`GET ${url} failed after ${MAX_ATTEMPTS} attempts`);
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

/**
 * Recent trades for one proxy wallet, newest first.
 *
 * `takerOnly=false` is essential: the endpoint otherwise reports only fills
 * where the wallet crossed the spread, hiding every resting limit order that
 * got hit - which is how large accounts usually build a position.
 */
export async function fetchTrades(wallet: string, limit: number, offset = 0): Promise<RawTrade[]> {
  const params = new URLSearchParams({
    user: wallet,
    limit: String(limit),
    offset: String(offset),
    takerOnly: 'false',
    _: cacheBucket(),
  });
  const rows = await getJson<RawTrade[]>(`${DATA_API}/trades?${params.toString()}`);
  if (!Array.isArray(rows)) {
    throw new PolymarketApiError(`trades response for ${wallet} was not an array`);
  }
  return rows;
}

/**
 * Open positions for a wallet, optionally narrowed to one market.
 *
 * Passing `conditionId` turns this into a single-row lookup, which is how the
 * sell path asks "what is left of this position?" without pulling the wallet's
 * entire book.
 */
export async function fetchPositions(wallet: string, conditionId?: string): Promise<RawPosition[]> {
  const params = new URLSearchParams({ user: wallet, limit: '500' });
  if (conditionId) params.set('market', conditionId);

  const rows = await getJson<RawPosition[]>(`${DATA_API}/positions?${params.toString()}`);
  if (!Array.isArray(rows)) {
    throw new PolymarketApiError(`positions response for ${wallet} was not an array`);
  }
  return rows;
}

/** Full event (including its `tags` array) by event slug. Null when unknown. */
export async function fetchEventBySlug(slug: string): Promise<GammaEvent | null> {
  const params = new URLSearchParams({ slug });
  const rows = await getJson<GammaEvent[]>(`${GAMMA_API}/events?${params.toString()}`);
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

/**
 * Market lookup by condition id, used only when a trade row carries no
 * `eventSlug` (combo / parlay markets ship with the field blank).
 *
 * Note the nested `events` here come back WITHOUT their tags, so callers must
 * still resolve the discovered slug via `fetchEventBySlug`.
 */
export async function fetchMarketByConditionId(conditionId: string): Promise<GammaMarket | null> {
  const params = new URLSearchParams({ condition_ids: conditionId });
  const rows = await getJson<GammaMarket[]>(`${GAMMA_API}/markets?${params.toString()}`);
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}
