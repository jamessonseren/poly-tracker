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
}

const bookCache = new Map<string, { at: number; book: RawBook }>();

/** One `/book` read, shared by the quote, exit and mark paths. */
async function fetchBook(tokenId: string): Promise<RawBook | null> {
  const hit = bookCache.get(tokenId);
  if (hit && Date.now() - hit.at < BOOK_TTL_MS) return hit.book;

  const res = await fetch(`${CLOB}/book?token_id=${tokenId}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) return null;

  const book = (await res.json()) as RawBook;
  bookCache.set(tokenId, { at: Date.now(), book });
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
 * What a position is currently worth per share, for marking P&L.
 *
 * Uses the best BID, not the mid or the ask: a long position can only be
 * realised by selling into a bid, so anything higher overstates the paper
 * result - exactly the flattery a paper run is supposed to avoid.
 */
export async function fetchMarkPrice(tokenId: string): Promise<number | null> {
  try {
    const book = await fetchBook(tokenId);
    if (!book) return null;
    const bids = levels(book.bids).map((l) => l.price);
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
    // side that we do not re-derive on each boot.
    const bootstrap = new ClobClient(CLOB, Chain.POLYGON, wallet, undefined, this.signatureType, this.funder);
    const creds = await bootstrap.createOrDeriveApiKey();

    this.client = new ClobClient(CLOB, Chain.POLYGON, wallet, creds, this.signatureType, this.funder);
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
      const fill = parseFill(res, 'BUY');
      if (fill.price === undefined) {
        log.warn(`buy filled but the response carried no size/price (keys: ${Object.keys(res).join(',')})`);
      }
      return {
        ok: true,
        orderId: String(res.orderID ?? res.orderId ?? ''),
        price: fill.price,
        shares: fill.shares,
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
      const fill = parseFill(res, 'SELL');
      if (fill.price === undefined) {
        log.warn(`sell filled but the response carried no size/price (keys: ${Object.keys(res).join(',')})`);
      }
      return {
        ok: true,
        orderId: String(res.orderID ?? res.orderId ?? ''),
        price: fill.price,
        shares: fill.shares,
        detail: 'sold',
      };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }
}
