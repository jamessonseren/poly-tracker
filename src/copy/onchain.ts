import { createPublicClient, http, parseAbiItem, webSocket } from 'viem';
import { polygon } from 'viem/chains';
import { logger } from '../logger.js';

const log = logger('onchain');

/**
 * The exchange Polymarket actually settles through.
 *
 * NOT the address `@polymarket/clob-client`'s `getContractConfig(137)` returns
 * (`0x4bFb41d5…`) - that config is stale and live trades never touch it. This
 * address was taken from a real fill: the `tx.to` of a tracked wallet's trade,
 * cross-checked by decoding the event back to the exact size and price the REST
 * API reported for it.
 */
export const EXCHANGE_ADDRESS = '0xe111180000d2663c0091e4f400237545b87b996b' as const;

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
  txHash: string;
  blockNumber: bigint;
  /** Unix ms the watcher saw it, for measuring end-to-end latency. */
  seenAt: number;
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
export function toSignal(args: RawFilled, wallet: string, txHash: string, blockNumber: bigint): CopySignal | null {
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
    txHash,
    blockNumber,
    seenAt: Date.now(),
  };
}

/**
 * Watches Polygon for fills by the copy wallets.
 *
 * This exists because the REST route cannot be fast enough: Polymarket indexes
 * a trade ~4.5s after it happens and then serves it through a 5-minute CDN
 * cache. Reading the chain directly puts detection at block time, ~2s.
 */
export class OnChainWatcher {
  private unwatch: (() => void) | null = null;
  private started = false;

  constructor(
    private readonly rpcUrl: string,
    private readonly wallets: string[],
    private readonly onSignal: (signal: CopySignal) => void,
  ) {}

  get isRunning(): boolean {
    return this.started;
  }

  start(): void {
    if (this.started || this.wallets.length === 0) return;

    const useWs = this.rpcUrl.startsWith('ws');
    const client = createPublicClient({
      chain: polygon,
      transport: useWs ? webSocket(this.rpcUrl) : http(this.rpcUrl),
    });

    if (!useWs) {
      log.warn('POLYGON_RPC_URL is http(s) - falling back to polling. Use a wss:// endpoint for the lowest latency.');
    }

    const targets = this.wallets.map((w) => w.toLowerCase() as `0x${string}`);

    // Two subscriptions: a wallet can be the maker of a resting order that got
    // hit, or the taker crossing the spread. Only one of the two indexed
    // fields will match, and either is a fill worth copying.
    const stops = (['maker', 'taker'] as const).map((role) =>
      client.watchEvent({
        address: EXCHANGE_ADDRESS,
        event: ORDER_FILLED,
        args: { [role]: targets } as never,
        // Websocket transports subscribe; http transports fall back to polling.
        ...(useWs ? {} : { poll: true as const, pollingInterval: 2_000 }),
        onLogs: (logs) => {
          for (const entry of logs) {
            const args = entry.args as RawFilled;
            const who = role === 'maker' ? args.maker : args.taker;
            if (!who) continue;
            const signal = toSignal(args, who, entry.transactionHash ?? '', entry.blockNumber ?? 0n);
            if (signal) this.onSignal(signal);
          }
        },
        onError: (err) => log.error(`watch(${role}) error`, err),
      }),
    );

    this.unwatch = () => stops.forEach((s) => s());
    this.started = true;
    log.info(
      `watching ${targets.length} wallet(s) on-chain via ${useWs ? 'websocket' : 'http polling'} ` +
        `at ${EXCHANGE_ADDRESS.slice(0, 10)}…`,
    );
  }

  stop(): void {
    this.unwatch?.();
    this.unwatch = null;
    this.started = false;
  }
}
