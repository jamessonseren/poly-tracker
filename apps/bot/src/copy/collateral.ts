import { createPublicClient, formatUnits, http, webSocket } from 'viem';
import { polygon } from 'viem/chains';
import { logger } from '../logger.js';

const log = logger('collateral');

/**
 * The token Polymarket actually settles in: "Polymarket USD" (pUSD), 6dp.
 *
 * NOT USDC.e. The venue migrated to pUSD; reading the wrong token reports
 * $0.00 for a funded account, which is the single most dangerous wrong answer
 * here: it looks exactly like an unfunded wallet.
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
 * How long one balance read is reused.
 *
 * Short enough that an entry is still gated on a current figure, long enough
 * to matter: the cash check now sits on the entry path, and a burst of fills
 * in one block would otherwise be one `eth_call` per signal per bot.
 */
const BALANCE_TTL_MS = 10_000;

/**
 * Reads the real collateral balance of a Polymarket account.
 *
 * One client is kept for the process rather than built per call: viem caches
 * websocket connections by url, so this costs one socket no matter how often
 * the balance is marked.
 */
export class CollateralReader {
  private client: ReturnType<typeof createPublicClient> | null = null;
  private cached: { at: number; value: number } | null = null;

  constructor(
    private readonly rpcUrl: string,
    private readonly funder: string,
  ) {}

  private refresher: NodeJS.Timeout | null = null;

  /**
   * Re-read in the background so the entry path always finds a fresh figure:
   * an expired cache cost ~45ms on about half the live orders (10-23).
   */
  keepFresh(intervalMs = 5_000): void {
    if (this.refresher) return;
    this.refresher = setInterval(() => {
      this.cached = null;
      void this.balance();
    }, intervalMs);
    this.refresher.unref();
  }

  /** Dollars of pUSD, or null when the chain could not be read. */
  async balance(): Promise<number | null> {
    if (this.cached && Date.now() - this.cached.at < BALANCE_TTL_MS) return this.cached.value;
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
      const value = Number(formatUnits(raw, 6));
      this.cached = { at: Date.now(), value };
      return value;
    } catch (err) {
      log.warn('could not read the collateral balance', err);
      // NOT cached: a failed read must not pin a stale figure for the TTL.
      return null;
    }
  }
}
