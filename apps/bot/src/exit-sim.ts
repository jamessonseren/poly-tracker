/**
 * Copied exits, simulated: what a $1 copy earns when the target's sells are
 * copied (EXIT_MODE=auto, copier.ts exit()) rather than held to resolution.
 * Used by analyze-targets --exits; kept apart from that script so the
 * self-test can check it without running a grade.
 */

/** As copier.ts: a sell of less than this share of what they held is noise, not an exit. */
export const EXIT_NOISE_FRACTION = 0.1;
/** As copier.ts: a remainder under this cannot be sold into the book later, so it goes too. */
export const EXIT_DUST_SHARES = 1;

/**
 * Which of their sells a copy follows. `all` is EXIT_MODE=auto. `full` follows
 * only a sell that leaves them out (under EXIT_DUST_SHARES), and then sells it
 * all - trims and rebalancing ignored. `pregame` follows any sell before
 * kickoff and none in play, where a copier seconds late sells after the news
 * that moved them.
 */
export type ExitRule = 'all' | 'full' | 'pregame';
export const EXIT_RULES: ExitRule[] = ['all', 'full', 'pregame'];

/** One of the target's fills, as much of it as this needs. */
export interface ExitSimFill {
  tokenId: string;
  conditionId: string;
  side: 'BUY' | 'SELL';
  price: number;
  shares: number;
  /** Unix ms. */
  at: number;
  taker: boolean;
}

export interface TheirSell {
  at: number;
  /** Their average price over the merged fills. */
  price: number;
  shares: number;
  /** What they held of the outcome just before, from their fills in the window. */
  heldBefore: number;
  taker: boolean;
  inPlay: boolean;
  conditionId: string;
  tokenId: string;
  /** Cents under their price a copier landing seconds later sold at. null = nothing traded to measure it on. */
  exitSlip?: number | null;
}

/**
 * Their sells of each outcome in `tokens`, in order, with what they held
 * before each. `fills` must be sorted by time; `kickoffOf` gives a market's
 * kickoff in unix ms (0 = not a fixture, never in play).
 *
 * Sells of one outcome in the same second are one sell: the bot sees one log
 * per order per transaction (onchain.ts), while the Data API may list an order
 * crossing several makers as several fills - read one by one, a 30% exit
 * split across five makers would be five sub-10% "noise" sells.
 *
 * A position built before the window reads as held 0, and a sell of it as a
 * full exit - the copier's own rule when it never saw them build it.
 */
export function theirSells(
  fills: ExitSimFill[],
  tokens: Set<string>,
  kickoffOf: (conditionId: string) => number,
): Map<string, TheirSell[]> {
  const held = new Map<string, number>();
  const out = new Map<string, TheirSell[]>();
  for (const f of fills) {
    if (!tokens.has(f.tokenId)) continue;
    const before = held.get(f.tokenId) ?? 0;
    held.set(f.tokenId, before + (f.side === 'BUY' ? f.shares : -f.shares));
    if (f.side !== 'SELL') continue;
    const list = out.get(f.tokenId) ?? [];
    const last = list.at(-1);
    if (last && Math.floor(last.at / 1000) === Math.floor(f.at / 1000)) {
      last.price = (last.price * last.shares + f.price * f.shares) / (last.shares + f.shares);
      last.shares += f.shares;
      last.taker ||= f.taker;
      continue;
    }
    const start = kickoffOf(f.conditionId);
    list.push({
      at: f.at,
      price: f.price,
      shares: f.shares,
      heldBefore: Math.max(0, before),
      taker: f.taker,
      inPlay: start > 0 && f.at >= start,
      conditionId: f.conditionId,
      tokenId: f.tokenId,
    });
    out.set(f.tokenId, list);
  }
  return out;
}

/**
 * Profit on $1 copied at `cost` a share, when their sells are copied by
 * `rule`, sized as copier.ts exit() sizes them: the share of their holding
 * they sold, nothing under EXIT_NOISE_FRACTION, all of it when the rest would
 * be under EXIT_DUST_SHARES. Only sells after `boughtAt` count (a deferred
 * entry buys at kickoff minus the defer). The buy's fee comes out of the
 * shares and each sale pays the taker fee out of its proceeds (feeOn); what is
 * left settles at `settle`. Book depth is not modelled, as on entries.
 */
export function exitProfit(
  copy: { settle: number; fee: number; boughtAt: number },
  cost: number,
  sells: TheirSell[],
  rule: ExitRule,
  slipOf: (s: TheirSell) => number,
): { profit: number; sold: boolean } {
  let held = (1 / cost) * (1 - copy.fee * (1 - cost));
  let proceeds = 0;
  let sold = false;
  for (const s of sells) {
    if (s.at <= copy.boughtAt || held <= 0) continue;
    if (rule === 'pregame' && s.inPlay) continue;
    const out = s.heldBefore - s.shares < EXIT_DUST_SHARES;
    if (rule === 'full' && !out) continue;
    const fraction = s.heldBefore > 0 ? Math.min(1, s.shares / s.heldBefore) : 1;
    if (s.heldBefore > 0 && fraction < EXIT_NOISE_FRACTION) continue;
    let qty = rule === 'full' ? held : held * fraction;
    if (held - qty < EXIT_DUST_SHARES) qty = held;
    const p = Math.min(0.999, Math.max(0.001, s.price - slipOf(s) / 100));
    proceeds += qty * p - qty * copy.fee * p * (1 - p);
    held -= qty;
    sold = true;
  }
  return { profit: proceeds + held * copy.settle - 1, sold };
}
