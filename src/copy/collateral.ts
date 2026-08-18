import { createPublicClient, formatUnits, http, webSocket } from 'viem';
import { polygon } from 'viem/chains';
import { logger } from '../logger.js';

const log = logger('collateral');

/**
 * The token Polymarket actually settles in: "Polymarket USD" (pUSD), 6dp.
 *
 * NOT USDC.e, and not the `collateral` address `@polymarket/clob-client`'s
 * `getContractConfig(137)` returns - both are stale. The venue migrated, and
 * reading the wrong one reports $0.00 for a funded account, which is the single
 * most dangerous wrong answer here: it looks exactly like an unfunded wallet.
 *
 * Taken from a decoded fill - the proxy paid and was paid in this token - and
 * confirmed against the account's own balance.
 */
export const COLLATERAL_TOKEN = '0xc011a7e12a19f7b1f670d46f03b03f3342e82dfb' as const;

const BALANCE_OF = [
  {
    name: 'balanceOf',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'a', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;

/**
 * Reads the real collateral balance of a Polymarket account.
 *
 * One client is kept for the process rather than built per call: viem caches
 * websocket connections by url, so this costs one socket no matter how often
 * the balance is marked.
 */
export class CollateralReader {
  private client: ReturnType<typeof createPublicClient> | null = null;

  constructor(
    private readonly rpcUrl: string,
    private readonly funder: string,
  ) {}

  /** Dollars of pUSD, or null when the chain could not be read. */
  async balance(): Promise<number | null> {
    try {
      if (!this.client) {
        this.client = createPublicClient({
          chain: polygon,
          transport: this.rpcUrl.startsWith('ws') ? webSocket(this.rpcUrl) : http(this.rpcUrl),
        });
      }
      const raw = (await this.client.readContract({
        address: COLLATERAL_TOKEN,
        abi: BALANCE_OF,
        functionName: 'balanceOf',
        args: [this.funder as `0x${string}`],
      })) as bigint;
      return Number(formatUnits(raw, 6));
    } catch (err) {
      log.warn('could not read the collateral balance', err);
      return null;
    }
  }
}
