import { createPublicClient, http, parseAbi, webSocket } from 'viem';
import { polygon } from 'viem/chains';
import { logger } from '../logger.js';

const log = logger('ctf');

/**
 * The Conditional Tokens contract: every outcome share is an ERC-1155 balance
 * here, whatever moved it - a trade, a MERGE or SPLIT, a neg-risk conversion,
 * a redemption.
 *
 * Why the copier asks it rather than its own picture of a target: that picture
 * is folded from OrderFilled events only, and a MERGE emits none (1e52 merged
 * 10,747 FURIA/BetBoom pairs on 2026-10-18 - its book never moved). It also
 * starts empty, so a position held before the book existed, or a fill missed
 * while the bot was restarting, read as "sold out". The chain cannot be wrong
 * about what a wallet holds. Checked 2026-10-23: balanceOf equals the data-api
 * position to the share for every open position of two targets, ~55 ms a read.
 */
export const CTF_ADDRESS = '0x4d97dcd97ec945f40cf65f87097ace5ea0476045' as const;

const ABI = parseAbi(['function balanceOf(address account, uint256 id) view returns (uint256)']);

/** A read is reused this long: one decision asks the same question several times. */
const TTL_MS = 2_000;

export class OutcomeBalances {
  private client: ReturnType<typeof createPublicClient> | null = null;
  private readonly cache = new Map<string, { at: number; shares: number }>();

  constructor(private readonly rpcUrl: string) {}

  /** Shares of `tokenId` that `wallet` holds right now, or null when the chain could not be read. */
  async of(wallet: string, tokenId: string): Promise<number | null> {
    const key = `${wallet.toLowerCase()}|${tokenId}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.shares;
    try {
      this.client ??= createPublicClient({
        chain: polygon,
        transport: this.rpcUrl.startsWith('ws') ? webSocket(this.rpcUrl) : http(this.rpcUrl),
      });
      const raw = (await this.client.readContract({
        address: CTF_ADDRESS,
        abi: ABI,
        functionName: 'balanceOf',
        args: [wallet as `0x${string}`, BigInt(tokenId)],
      })) as bigint;
      const shares = Number(raw) / 1_000_000;
      this.cache.set(key, { at: Date.now(), shares });
      if (this.cache.size > 2_000) this.cache.clear();
      return shares;
    } catch (err) {
      // Logged without the error object: viem puts the RPC URL - key and all -
      // into its message (CLAUDE.md: never print an RPC URL unredacted).
      log.warn(`could not read ${wallet.slice(0, 10)}…'s balance of ${tokenId.slice(0, 12)}…: ${err instanceof Error ? err.name : 'error'}`);
      return null;
    }
  }
}
