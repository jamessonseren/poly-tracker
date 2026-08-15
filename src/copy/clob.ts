import { logger } from '../logger.js';

const log = logger('clob');

const CLOB = 'https://clob.polymarket.com';
const TIMEOUT_MS = 8_000;

export interface BookQuote {
  /** Size-weighted price to fill `usd` from the current asks. */
  avgPrice: number;
  /** Best ask, for reference. */
  bestAsk: number;
  /** Dollars of ask liquidity available at or better than the walk. */
  available: number;
}

interface RawBook {
  asks?: Array<{ price: string; size: string }>;
  bids?: Array<{ price: string; size: string }>;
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
  const res = await fetch(`${CLOB}/book?token_id=${tokenId}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) return null;

  const book = (await res.json()) as RawBook;
  // The API returns asks worst-first; we need the cheapest fills first.
  const asks = (book.asks ?? [])
    .map((l) => ({ price: Number(l.price), size: Number(l.size) }))
    .filter((l) => l.price > 0 && l.size > 0)
    .sort((a, b) => a.price - b.price);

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

  // Not enough depth to fill the whole order; price what is there.
  if (shares <= 0) return null;

  return {
    avgPrice: spent / shares,
    bestAsk: asks[0]!.price,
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
  const res = await fetch(`${CLOB}/book?token_id=${tokenId}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) return null;

  const book = (await res.json()) as RawBook;
  // Best bid first - the highest price someone will pay.
  const bids = (book.bids ?? [])
    .map((l) => ({ price: Number(l.price), size: Number(l.size) }))
    .filter((l) => l.price > 0 && l.size > 0)
    .sort((a, b) => b.price - a.price);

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
 * What a position is currently worth per share, for marking P&L.
 *
 * Uses the best BID, not the mid or the ask: a long position can only be
 * realised by selling into a bid, so anything higher overstates the paper
 * result - exactly the flattery a paper run is supposed to avoid.
 */
export async function fetchMarkPrice(tokenId: string): Promise<number | null> {
  try {
    const res = await fetch(`${CLOB}/book?token_id=${tokenId}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const book = (await res.json()) as RawBook;
    const bids = (book.bids ?? []).map((l) => Number(l.price)).filter((p) => p > 0);
    if (bids.length === 0) return 0; // nothing bid: the position is unsellable
    return Math.max(...bids);
  } catch {
    return null;
  }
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

  constructor(
    private readonly privateKey: string,
    private readonly funder: string,
    private readonly signatureType: number,
  ) {}

  async init(): Promise<void> {
    if (this.ready) return;

    const { ClobClient, Chain } = await import('@polymarket/clob-client');
    const { privateKeyToAccount } = await import('viem/accounts');

    const account = privateKeyToAccount(
      (this.privateKey.startsWith('0x') ? this.privateKey : `0x${this.privateKey}`) as `0x${string}`,
    );

    // L1 signature derives the L2 API credentials; nothing is stored server
    // side that we do not re-derive on each boot.
    const bootstrap = new ClobClient(CLOB, Chain.POLYGON, account as never, undefined, this.signatureType, this.funder);
    const creds = await bootstrap.createOrDeriveApiKey();

    this.client = new ClobClient(CLOB, Chain.POLYGON, account as never, creds, this.signatureType, this.funder);
    this.ready = true;
    log.info(`clob ready · signer ${account.address.slice(0, 10)}… · funder ${this.funder.slice(0, 10)}… · sigType ${this.signatureType}`);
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
  ): Promise<{ ok: boolean; orderId?: string; price?: number; shares?: number; detail: string }> {
    try {
      await this.init();
      const { OrderType, Side } = await import('@polymarket/clob-client');
      const client = this.client as {
        createAndPostMarketOrder: (o: unknown, opts: unknown, t: unknown) => Promise<Record<string, unknown>>;
      };

      const res = await client.createAndPostMarketOrder(
        { tokenID: tokenId, amount: usd, side: Side.BUY, price: maxPrice },
        {},
        OrderType.FAK,
      );

      const success = res.success !== false && !res.errorMsg;
      if (!success) {
        return { ok: false, detail: String(res.errorMsg ?? 'order rejected') };
      }
      return {
        ok: true,
        orderId: String(res.orderID ?? res.orderId ?? ''),
        detail: 'filled',
      };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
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
      const { OrderType, Side } = await import('@polymarket/clob-client');
      const client = this.client as {
        createAndPostMarketOrder: (o: unknown, opts: unknown, t: unknown) => Promise<Record<string, unknown>>;
      };

      const res = await client.createAndPostMarketOrder(
        { tokenID: tokenId, amount: shares, side: Side.SELL, price: minPrice },
        {},
        OrderType.FAK,
      );

      if (res.success === false || res.errorMsg) {
        return { ok: false, detail: String(res.errorMsg ?? 'sell rejected') };
      }
      return { ok: true, orderId: String(res.orderID ?? res.orderId ?? ''), detail: 'sold' };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }
}
