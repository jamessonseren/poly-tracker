/**
 * Detect shares the bot still books but the live funder no longer holds
 * (manual sells on Polymarket). Pure helpers live here so they can be tested
 * without an exchange.
 */
import { fetchMarkPrice } from './clob.js';
import { fetchPositions, fetchTrades } from '../polymarket.js';
import type { RawTrade } from '../types.js';

/** Same dust floor as the open-position book. */
export const HOLDINGS_DUST = 0.01;

export interface BookedHolding {
  botId: number;
  shares: number;
}

/**
 * How many shares each bot should close when the funder holds less than the
 * combined book. Allocates the missing size in proportion to each bot's open
 * size; remainders under dust round up to a full close.
 */
export function allocateMissingShares(
  opens: BookedHolding[],
  onChain: number,
  dust = HOLDINGS_DUST,
): Array<{ botId: number; sellShares: number }> {
  const booked = opens.reduce((s, o) => s + o.shares, 0);
  if (!(booked > dust) || onChain >= booked - dust) return [];

  const missing = booked - Math.max(0, onChain);
  const out: Array<{ botId: number; sellShares: number }> = [];
  let left = missing;

  for (let i = 0; i < opens.length; i++) {
    const o = opens[i]!;
    if (left <= dust) break;
    const raw = o.shares * (missing / booked);
    let sell = i === opens.length - 1 ? Math.min(o.shares, left) : Math.min(o.shares, raw);
    if (o.shares - sell < dust) sell = o.shares;
    if (sell <= dust) continue;
    out.push({ botId: o.botId, sellShares: sell });
    left -= sell;
  }
  return out;
}

/** Size of each outcome token still held by a funder. */
export async function fetchFunderHoldings(funder: string): Promise<Map<string, number>> {
  const rows = await fetchPositions(funder);
  const held = new Map<string, number>();
  for (const r of rows) {
    if (!(r.size > 0) || !r.asset) continue;
    held.set(r.asset, (held.get(r.asset) ?? 0) + r.size);
  }
  return held;
}

/**
 * Best-effort exit price for an off-book sell: VWAP of recent funder SELLs on
 * this token, else the live mark.
 */
export async function estimateManualExitPrice(
  funder: string,
  tokenId: string,
  trades?: RawTrade[],
): Promise<{ price: number; source: 'trade' | 'mark' } | null> {
  const rows = trades ?? (await fetchTrades(funder, 80).catch(() => [] as RawTrade[]));
  let sold = 0;
  let notional = 0;
  for (const t of rows) {
    if (t.asset !== tokenId || t.side !== 'SELL') continue;
    if (!(t.size > 0) || !(t.price > 0)) continue;
    sold += t.size;
    notional += t.size * t.price;
  }
  if (sold > HOLDINGS_DUST) return { price: notional / sold, source: 'trade' };

  const mark = await fetchMarkPrice(tokenId);
  if (mark !== null && mark > 0) return { price: mark, source: 'mark' };
  return null;
}
