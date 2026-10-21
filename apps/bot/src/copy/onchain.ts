import { createPublicClient, http, parseAbiItem, webSocket } from 'viem';
import { polygon } from 'viem/chains';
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
  maker?: string;
  taker?: string;
  side?: number;
  tokenId?: bigint;
  makerAmountFilled?: bigint;
  takerAmountFilled?: bigint;
}

/**
 * Turn one decoded log into a signal, from the point of view of `wallet`.
 *
 * `side` describes the MAKER. When our wallet is the taker it took the other
 * side of that trade, so the direction inverts - a taker sweeping several
 * maker orders shows up once per maker, each with the maker's side. Copying
 * without this inversion would mirror every taker fill backwards.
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

  const isMaker = maker === target;
  if (!isMaker && taker !== target) return null;

  const makerSide = args.side === 0 ? 'BUY' : 'SELL';
  const side: 'BUY' | 'SELL' = isMaker ? makerSide : makerSide === 'BUY' ? 'SELL' : 'BUY';

  // makerAmountFilled is whatever the maker gave up: USDC on a buy, shares on
  // a sell. Reading them by role rather than position keeps both cases right.
  const makerGaveUsd = makerSide === 'BUY';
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
    private readonly wallets: string[],
    private readonly onSignal: (signal: CopySignal) => void,
  ) {}

  get isRunning(): boolean {
    return this.started;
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
      const id = await this.client().client.getChainId();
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

    // Two subscriptions: a wallet can be the maker of a resting order that got
    // hit, or the taker crossing the spread. Only one of the two indexed
    // fields will match, and either is a fill worth copying.
    const stops = (['maker', 'taker'] as const).map((role) =>
      client.watchEvent({
        // Spread, because the constant is a readonly tuple and viem wants a
        // mutable array. One subscription covers both contracts.
        address: [...EXCHANGE_ADDRESSES],
        event: ORDER_FILLED,
        args: { [role]: targets } as never,
        // Websocket transports subscribe; http transports fall back to polling.
        ...(useWs ? {} : { poll: true as const, pollingInterval: 2_000 }),
        onLogs: (logs) => {
          this.lastEventAt = Date.now();
          this.consecutiveErrors = 0;
          for (const entry of logs) {
            const args = entry.args as RawFilled;
            const who = role === 'maker' ? args.maker : args.taker;
            if (!who) continue;
            const signal = toSignal(
              args,
              who,
              entry.transactionHash ?? '',
              entry.blockNumber ?? 0n,
              entry.logIndex ?? 0,
              blockTimeOf(entry as { blockTimestamp?: unknown }),
            );
            if (signal) this.onSignal(signal);
          }
        },
        onError: (err) => this.onWatchError(role, err),
      }),
    );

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
    try {
      await this.client().client.getBlockNumber();
      this.lastBlockAt = Date.now();
    } catch (err) {
      log.warn('rpc liveness probe failed', err);
    }
  }

  stop(): void {
    this.started = false;
    if (this.probe) clearInterval(this.probe);
    if (this.resubscribeTimer) clearTimeout(this.resubscribeTimer);
    this.probe = null;
    this.resubscribeTimer = null;
    this.unwatch?.();
    this.unwatch = null;
  }
}
