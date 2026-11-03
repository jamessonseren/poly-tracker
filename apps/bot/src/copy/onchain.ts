import { createPublicClient, http, parseAbiItem, webSocket } from 'viem';
import { polygon } from 'viem/chains';
import { apiMeter } from '../apiusage.js';
import { logger } from '../logger.js';

const log = logger('onchain');

/**
 * The exchange Polymarket actually settles through.
 *
 * CLOB V2 CTF Exchange. Address taken from a real fill (`tx.to` of a tracked
 * wallet's trade), cross-checked by decoding the event back to the exact size
 * and price the REST API reported for it.
 */
export const EXCHANGE_ADDRESS = '0xe111180000d2663c0091e4f400237545b87b996b' as const;

/**
 * The OTHER contract fills arrive through, and the reason a soccer bot can sit
 * silent for a week while the wallet it follows trades every day.
 *
 * Multi-outcome markets - a 3-way match with a draw, anything with more than
 * two contracts - settle through the neg-risk adapter, which emits the SAME
 * `OrderFilled` event from a different address. Watching only the CTF exchange
 * therefore does not lose a few edge cases: measured over 60 recent blocks it
 * carried 741 fills against the CTF exchange's 4174, and one tracked wallet had
 * 15 of its last 15 fills here - it was invisible to the copier in full.
 *
 * The neg-risk EXCHANGE (0xd91E80cF…) is a third address that this event never
 * comes from - zero in the same window - so it is deliberately not watched.
 * `preflight` still checks its allowance, which is a separate question.
 */
export const NEG_RISK_ADAPTER = '0xe2222d279d744050d28e00520010520000310f59' as const;

/**
 * Every address a fill can reach us from.
 *
 * Missed fills are not recoverable: alerts have the REST poller behind them,
 * but the copy module's only source is this subscription, so an address left
 * off this list is trades that are simply never copied.
 */
export const EXCHANGE_ADDRESSES = [EXCHANGE_ADDRESS, NEG_RISK_ADAPTER] as const;

/**
 * What a wallet's OWN taker-order log names as `taker`: the contract that
 * matched it, never a wallet. Measured 2026-10-21 on 340 polynode fills (the CTF
 * Exchange and the Neg Risk CTF Exchange) and 2026-10-23 on 240 chain receipts
 * (this exchange and the neg-risk adapter). Both feeds read maker vs taker off
 * this set.
 */
export const EXCHANGE_TAKERS = new Set<string>([
  '0x4bfb41d5b3570defd03c39a9a4d8de6bd8b8982e',
  '0xc5d563a36ae78145c45a50134d48a1215220f80a',
  EXCHANGE_ADDRESS,
  NEG_RISK_ADAPTER,
  '0xd91e80cf2e7be2e162c6513ced06f1dd0da35296',
]);

/**
 * The live event shape, which differs from the documented one - it carries a
 * single `tokenId` plus an explicit `side`, rather than maker/taker asset ids.
 *
 * Field layout confirmed against a known trade (5338.97 shares @ $0.17):
 *   side=0, tokenId=2387320933…, makerAmountFilled=907624900 ($907.62),
 *   takerAmountFilled=5338970000 (5338.97 shares).
 */
export const ORDER_FILLED = parseAbiItem(
  'event OrderFilled(bytes32 indexed orderHash, address indexed maker, address indexed taker, uint8 side, uint256 tokenId, uint256 makerAmountFilled, uint256 takerAmountFilled, uint256 fee, bytes32 r, bytes32 s)',
);

/** USDC.e and share amounts are both 6dp on Polymarket. */
const UNIT = 1_000_000;

export interface CopySignal {
  /** The tracked wallet whose fill this is. */
  wallet: string;
  side: 'BUY' | 'SELL';
  /** ERC-1155 outcome token id - the `asset` the REST API reports. */
  tokenId: string;
  shares: number;
  usd: number;
  /** usd / shares. */
  price: number;
  /**
   * Was OUR wallet the maker - a resting order that got hit?
   *
   * A maker was paid the spread; a taker crossed it. Copying the two is not the
   * same trade, so the distinction has to survive as far as the copier rather
   * than being consumed inside `toSignal`.
   */
  isMaker: boolean;
  txHash: string;
  blockNumber: bigint;
  /** Position within the block. With txHash it identifies the fill exactly. */
  logIndex: number;
  /** Unix ms the watcher saw it, for measuring end-to-end latency. */
  seenAt: number;
  /**
   * Unix ms of the block the fill landed in, when the RPC sends it (Alchemy
   * does). With `seenAt` it splits copy delay into chain-to-us and our own.
   */
  blockTimeMs?: number;
  /** Which feed reported it. Absent = the chain. */
  feed?: 'chain' | 'polynode';
  /** polynode: the order this fill belongs to - its per-fill dedupe key. */
  orderHash?: string;
}

/** Health of the chain subscription, for the operator-facing warning. */
export interface WatcherHealth {
  healthy: boolean;
  /** Unix ms of the last log delivered, 0 if none yet. */
  lastEventAt: number;
  /** Unix ms the RPC last answered a block query. */
  lastBlockAt: number;
  consecutiveErrors: number;
  resubscribes: number;
}

interface RawFilled {
  orderHash?: string;
  maker?: string;
  taker?: string;
  side?: number;
  tokenId?: bigint;
  makerAmountFilled?: bigint;
  takerAmountFilled?: bigint;
}

/**
 * Turn one decoded log into a signal for `wallet` - only from its OWN order.
 *
 * Every order filled in a match gets its own log with `maker` = the order's
 * owner and that order's side and token: a resting order that was hit (`taker`
 * = the wallet that hit it), and a taker order's log for its whole size
 * (`taker` = the exchange). A log where our wallet is only the `taker` is the
 * COUNTERPARTY's order. Inverting it was right only when both sides traded the
 * same token: matched against the other outcome it reads SELL YES as "BUY NO
 * at 1 - p". 2026-10-20..23 that turned 20 of 682 copied buys into entries the
 * target never made (slot 53 bought YES at 0.1c when its target sold NO at
 * 99.9c), and it counted every taker order twice. Checked 2026-10-23 on 240
 * receipts across all 21 targets: the own logs alone give the exact side, token
 * and size the data-api reports, every time.
 *
 * Exported for the selftest: it is pure, and it is the piece that would be
 * silently and expensively wrong.
 */
export function toSignal(
  args: RawFilled,
  wallet: string,
  txHash: string,
  blockNumber: bigint,
  logIndex = 0,
  blockTimeMs?: number,
): CopySignal | null {
  const maker = (args.maker ?? '').toLowerCase();
  const taker = (args.taker ?? '').toLowerCase();
  const target = wallet.toLowerCase();

  if (maker !== target) return null;
  // Its own taker order names the exchange; a resting order names who hit it.
  // A self-match (taker = itself) is a taker fill, as polynode reports it.
  const isMaker = taker !== target && !EXCHANGE_TAKERS.has(taker);

  const side: 'BUY' | 'SELL' = args.side === 0 ? 'BUY' : 'SELL';

  // makerAmountFilled is whatever the maker gave up: USDC on a buy, shares on
  // a sell. Reading them by role rather than position keeps both cases right.
  const makerGaveUsd = side === 'BUY';
  const usd = Number(makerGaveUsd ? args.makerAmountFilled : args.takerAmountFilled) / UNIT;
  const shares = Number(makerGaveUsd ? args.takerAmountFilled : args.makerAmountFilled) / UNIT;
  if (!(shares > 0) || !(usd > 0)) return null;

  return {
    wallet: target,
    side,
    tokenId: String(args.tokenId ?? ''),
    shares,
    usd,
    price: usd / shares,
    isMaker,
    txHash,
    blockNumber,
    logIndex,
    seenAt: Date.now(),
    blockTimeMs,
    // The order this log fills: one own log per order per transaction, and the
    // same hash polynode reports, so it keys a fill across both feeds.
    orderHash: args.orderHash ? String(args.orderHash).toLowerCase() : undefined,
  };
}

/** A log's block timestamp as unix ms - viem may hand it over as bigint or hex. */
function blockTimeOf(entry: { blockTimestamp?: unknown }): number | undefined {
  const t = entry.blockTimestamp;
  if (t === undefined || t === null) return undefined;
  try {
    const sec = typeof t === 'bigint' ? Number(t) : Number(BigInt(String(t)));
    return sec > 0 ? sec * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Watches Polygon for fills by the copy wallets.
 *
 * This exists because the REST route cannot be fast enough: Polymarket indexes
 * a trade ~4.5s after it happens and then serves it through a 5-minute CDN
 * cache. Reading the chain directly puts detection at block time, ~2s.
 */
/** Errors in a row before the subscription is torn down and rebuilt. */
const ERRORS_BEFORE_RESUBSCRIBE = 3;
/** How often liveness is proven against the RPC, independent of any logs. */
const PROBE_INTERVAL_MS = 60_000;
/** No successful block read for this long and the watcher is declared blind. */
const BLIND_AFTER_MS = 5 * 60_000;
/** Backoff between resubscribe attempts, so a dead RPC is not hammered. */
const RESUBSCRIBE_DELAY_MS = 5_000;
/** How long the old subscription stays open after a wallet change (setWallets). */
const OVERLAP_MS = 10_000;

export class OnChainWatcher {
  private unwatch: (() => void) | null = null;
  private started = false;
  private probe: NodeJS.Timeout | null = null;
  private resubscribeTimer: NodeJS.Timeout | null = null;
  private lastEventAt = 0;
  private lastBlockAt = 0;
  private consecutiveErrors = 0;
  private resubscribes = 0;

  constructor(
    private readonly rpcUrl: string,
    private wallets: string[],
    private readonly onSignal: (signal: CopySignal) => void,
    /** Which watcher this is on the APIs page: the copy feed and the alert feed can share an endpoint. */
    private readonly role = 'copy',
  ) {}

  /** This endpoint's meter (rpc1-rpc4 by its POLYGON_RPC_URL key). */
  private get meterId(): string {
    return apiMeter.rpcId(this.rpcUrl);
  }

  /** A websocket call made by hand; over http the fetch meter already counts it. */
  private async metered<T>(method: string, run: () => Promise<T>): Promise<T> {
    if (!this.rpcUrl.startsWith('ws')) return run();
    const t0 = Date.now();
    try {
      const out = await run();
      apiMeter.call(this.meterId, method, { ok: true, ms: Date.now() - t0 });
      return out;
    } catch (err) {
      apiMeter.call(this.meterId, method, { ok: false, ms: Date.now() - t0, err });
      throw err;
    }
  }

  get isRunning(): boolean {
    return this.started;
  }

  /** The wallets this feed is subscribed to, lowercased. */
  get watching(): string[] {
    return this.wallets.map((w) => w.toLowerCase());
  }

  /**
   * Change the subscribed wallets without a restart - the registry adds and
   * pauses automatic bots while the bot runs.
   *
   * Make-before-break: the new subscription is opened before the old one is
   * closed, so no fill falls into a gap. A fill both deliver in the overlap is
   * the same (tx, log index), which the runner's claimFill drops the second time.
   * Not started yet = just remembered, for start().
   */
  setWallets(next: string[]): boolean {
    const want = [...new Set(next.map((w) => w.toLowerCase()))].sort();
    const have = [...new Set(this.watching)].sort();
    if (want.join() === have.join()) return false;
    this.wallets = want;
    if (!this.started) return true;
    if (want.length === 0) {
      this.stop();
      return true;
    }
    const old = this.unwatch;
    this.unwatch = null;
    this.subscribe();
    const close = setTimeout(() => old?.(), OVERLAP_MS);
    close.unref();
    return true;
  }

  /**
   * Is the chain feed actually working?
   *
   * Silence is NOT the test - a quiet hour on a quiet market produces no logs
   * and is perfectly healthy. What is tested is whether the RPC still answers
   * at all, proven by an independent block read, because the failure this
   * exists to catch is the one that looks exactly like a quiet market: a
   * dropped filter that silently stops delivering. The copy module's only
   * source of trades is this subscription, so blindness here is invisible
   * everywhere else.
   */
  health(): WatcherHealth {
    const blind = this.started && this.lastBlockAt > 0 && Date.now() - this.lastBlockAt > BLIND_AFTER_MS;
    return {
      healthy: this.started && !blind,
      lastEventAt: this.lastEventAt,
      lastBlockAt: this.lastBlockAt,
      consecutiveErrors: this.consecutiveErrors,
      resubscribes: this.resubscribes,
    };
  }

  /**
   * Confirm the RPC actually serves Polygon before trusting a word it says.
   *
   * The exchange contract exists only on Polygon, so an endpoint for any other
   * chain subscribes cleanly, polls happily and returns nothing - forever, with
   * no error. The liveness probe cannot catch it either: the RPC *is*
   * responding. This happened - an `eth-mainnet` Alchemy URL ran for 35 minutes
   * looking perfectly healthy while it could never have seen a single fill.
   *
   * A wrong chain is a configuration error and refuses the module. An
   * unreachable RPC is not: that is transient, the watchdog already handles it,
   * and refusing to boot over a blip would be worse than starting.
   */
  async verifyChain(): Promise<{ ok: boolean; chainId?: number; detail: string }> {
    try {
      const id = await this.metered('eth_chainId', () => this.client().client.getChainId());
      if (id === polygon.id) return { ok: true, chainId: id, detail: `Polygon (${id})` };
      return {
        ok: false,
        chainId: id,
        detail:
          `POLYGON_RPC_URL serves chain ${id}, but Polymarket settles on Polygon (${polygon.id}). ` +
          'A wrong-chain endpoint sees zero fills forever without ever erroring.',
      };
    } catch (err) {
      // Reachability is the watchdog's problem, not a reason to refuse to boot.
      return { ok: true, detail: `chain check skipped: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /** How fills arrive: a websocket subscription, or repeated http polling. */
  get transport(): 'websocket' | 'http polling' {
    return this.rpcUrl.startsWith('ws') ? 'websocket' : 'http polling';
  }

  start(): void {
    if (this.started || this.wallets.length === 0) return;
    this.started = true;
    this.subscribe();

    // Proves the RPC is alive whether or not any trades happen.
    this.probe = setInterval(() => void this.checkAlive(), PROBE_INTERVAL_MS);
    this.probe.unref();
    void this.checkAlive();
  }

  private client() {
    const useWs = this.rpcUrl.startsWith('ws');
    return {
      useWs,
      client: createPublicClient({
        chain: polygon,
        transport: useWs ? webSocket(this.rpcUrl) : http(this.rpcUrl),
      }),
    };
  }

  private subscribe(): void {
    const { useWs, client } = this.client();

    if (!useWs) {
      log.warn('POLYGON_RPC_URL is http(s) - falling back to polling. Use a wss:// endpoint for the lowest latency.');
    }

    const targets = this.wallets.map((w) => w.toLowerCase() as `0x${string}`);
    apiMeter.setWallets(this.meterId, this.role, targets.length);
    if (useWs) apiMeter.call(this.meterId, 'eth_subscribe', { ok: true });

    // One subscription, on `maker`: every fill of a wallet's own order - resting
    // or taker - is logged with the wallet as maker. Logs naming it as `taker`
    // are its counterparties' orders, which toSignal would drop anyway.
    const stops = [
      client.watchEvent({
        // Spread, because the constant is a readonly tuple and viem wants a
        // mutable array. One subscription covers both contracts.
        address: [...EXCHANGE_ADDRESSES],
        event: ORDER_FILLED,
        args: { maker: targets } as never,
        // Websocket transports subscribe; http transports fall back to polling.
        ...(useWs ? {} : { poll: true as const, pollingInterval: 2_000 }),
        onLogs: (logs) => {
          this.lastEventAt = Date.now();
          apiMeter.event(this.meterId, logs.length, 0, 'logs delivered');
          this.consecutiveErrors = 0;
          for (const entry of logs) {
            const args = entry.args as RawFilled;
            if (!args.maker) continue;
            const signal = toSignal(
              args,
              args.maker,
              entry.transactionHash ?? '',
              entry.blockNumber ?? 0n,
              entry.logIndex ?? 0,
              blockTimeOf(entry as { blockTimestamp?: unknown }),
            );
            if (signal) this.onSignal(signal);
          }
        },
        onError: (err) => this.onWatchError('maker', err),
      }),
    ];

    this.unwatch = () => {
      for (const stop of stops) {
        try {
          stop();
        } catch {
          // Tearing down a already-dead subscription is not worth reporting.
        }
      }
    };

    log.info(
      `watching ${targets.length} wallet(s) on-chain via ${useWs ? 'websocket' : 'http polling'} ` +
        `at ${EXCHANGE_ADDRESSES.map((a) => `${a.slice(0, 10)}…`).join(' + ')}`,
    );
  }

  /**
   * A public RPC load-balances across nodes and filters are node-local, so
   * `eth_getFilterChanges` routinely comes back "filter not found" - observed
   * 15 times in one session. Logging and carrying on leaves a subscription that
   * never recovers, so a run of errors rebuilds it.
   */
  private onWatchError(role: string, err: unknown): void {
    this.consecutiveErrors++;
    apiMeter.call(this.meterId, 'subscription error', { ok: false, err });
    log.error(`watch(${role}) error ${this.consecutiveErrors}/${ERRORS_BEFORE_RESUBSCRIBE}`, err);
    if (this.consecutiveErrors < ERRORS_BEFORE_RESUBSCRIBE || this.resubscribeTimer) return;

    this.resubscribeTimer = setTimeout(() => {
      this.resubscribeTimer = null;
      if (!this.started) return;
      this.resubscribes++;
      this.consecutiveErrors = 0;
      log.warn(`resubscribing to the chain feed (attempt ${this.resubscribes})`);
      this.unwatch?.();
      this.unwatch = null;
      this.subscribe();
    }, RESUBSCRIBE_DELAY_MS);
    this.resubscribeTimer.unref();
  }

  private async checkAlive(): Promise<void> {
    if (!this.started) return;
    const ws = this.rpcUrl.startsWith('ws');
    try {
      await this.metered('eth_blockNumber', () => this.client().client.getBlockNumber());
      this.lastBlockAt = Date.now();
      if (ws) apiMeter.setConnected(this.meterId, true);
    } catch (err) {
      if (ws) apiMeter.setConnected(this.meterId, false);
      log.warn('rpc liveness probe failed', err);
    }
  }

  stop(): void {
    this.started = false;
    apiMeter.setWallets(this.meterId, this.role, 0);
    if (this.probe) clearInterval(this.probe);
    if (this.resubscribeTimer) clearTimeout(this.resubscribeTimer);
    this.probe = null;
    this.resubscribeTimer = null;
    this.unwatch?.();
    this.unwatch = null;
  }
}
