import { logger } from './logger.js';
import { fetchPositions } from './polymarket.js';
import type { Holder, RawPosition, RemainingPosition } from './types.js';

const log = logger('positions');

/** Shares below this are dust left by rounding, not a real remaining position. */
const DUST_SHARES = 0.01;

interface CacheEntry {
  at: number;
  rows: RawPosition[];
}

/**
 * Answers "what does this wallet still hold?" against the positions API.
 *
 * Lookups are keyed per wallet+market and cached briefly, because a sell alert
 * asks the same question of every tracked wallet at once and several targets
 * usually share the market that just moved.
 */
export class PositionTracker {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private readonly ttlMs: number) {}

  private key(wallet: string, conditionId: string): string {
    return `${wallet.toLowerCase()}|${conditionId}`;
  }

  /**
   * Drop a wallet's cached view of one market.
   *
   * Called right before reading back a seller's remaining size, so the answer
   * reflects the trade that triggered the alert rather than a stale snapshot.
   */
  invalidate(wallet: string, conditionId: string): void {
    this.cache.delete(this.key(wallet, conditionId));
  }

  private async rowsFor(wallet: string, conditionId: string): Promise<RawPosition[]> {
    const key = this.key(wallet, conditionId);
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.rows;

    const rows = await fetchPositions(wallet, conditionId);
    this.cache.set(key, { at: Date.now(), rows });
    return rows;
  }

  /**
   * What `wallet` still holds of one outcome.
   *
   * Returns a zeroed position when the API reports nothing, which is how a
   * fully-closed position looks - distinct from `null`, which means the lookup
   * itself failed and the alert should simply omit the detail.
   */
  /**
   * The real outcome index behind an asset, for trades the API returned
   * unresolved. Null when the wallet holds nothing of it (a fully closed
   * position leaves no row to read).
   */
  async outcomeIndexForAsset(wallet: string, conditionId: string, asset: string): Promise<number | null> {
    try {
      const rows = await this.rowsFor(wallet, conditionId);
      return rows.find((r) => r.asset === asset)?.outcomeIndex ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Matching is on `asset` rather than `outcomeIndex`: the token id is exact
   * and always present, while the index is occasionally reported as a
   * placeholder on freshly-settled trades.
   */
  async remaining(wallet: string, conditionId: string, asset: string): Promise<RemainingPosition | null> {
    try {
      const rows = await this.rowsFor(wallet, conditionId);
      const row = rows.find((r) => r.asset === asset);

      if (!row || row.size < DUST_SHARES) {
        return {
          size: 0,
          avgPrice: row?.avgPrice ?? 0,
          curPrice: row?.curPrice ?? 0,
          currentValue: 0,
          cashPnl: row?.cashPnl ?? 0,
          percentPnl: row?.percentPnl ?? 0,
          realizedPnl: row?.realizedPnl ?? 0,
          totalBought: row?.totalBought ?? 0,
        };
      }

      return {
        size: row.size,
        avgPrice: row.avgPrice,
        curPrice: row.curPrice,
        currentValue: row.currentValue,
        cashPnl: row.cashPnl,
        percentPnl: row.percentPnl,
        realizedPnl: row.realizedPnl,
        totalBought: row.totalBought,
      };
    } catch (err) {
      log.warn(`could not read remaining position for ${wallet}`, err);
      return null;
    }
  }

  /**
   * Which of the other tracked wallets still hold the same outcome.
   *
   * This is the "one target is getting out while the others stay in" signal -
   * it reads live positions rather than recent trades, so a wallet that bought
   * days ago and never sold still shows up.
   */
  async holders(wallets: string[], conditionId: string, asset: string, exclude: string): Promise<Holder[]> {
    const others = wallets.filter((w) => w.toLowerCase() !== exclude.toLowerCase());

    const found = await Promise.all(
      others.map(async (wallet): Promise<Holder | null> => {
        try {
          const rows = await this.rowsFor(wallet, conditionId);
          // Same token id across every holder, so this needs no index.
          const row = rows.find((r) => r.asset === asset);
          if (!row || row.size < DUST_SHARES) return null;
          return {
            wallet,
            size: row.size,
            avgPrice: row.avgPrice,
            currentValue: row.currentValue,
            percentPnl: row.percentPnl,
          };
        } catch (err) {
          // One wallet's lookup failing must not cost the whole alert.
          log.debug(`holder lookup failed for ${wallet}`, err);
          return null;
        }
      }),
    );

    return found.filter((h): h is Holder => h !== null).sort((a, b) => b.currentValue - a.currentValue);
  }
}
