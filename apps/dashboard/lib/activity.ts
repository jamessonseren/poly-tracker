/**
 * Activity rows for one bot: what it bought of an outcome, and what it got back.
 *
 * Grouped by event_slug + title + outcome. Title alone is not enough: prop
 * markets reuse the question across matches, and grouping without the slug
 * merged those into one row (slot 8, 2026-10-26).
 *
 * A flip exit is its own row, per target. Slot 100 sold 8c0b's T1 on
 * lol-blg-t1-2026-11-08 at 09:34 JST because that target flipped, while any
 * other target's shares of the same outcome stay on the row that redeems
 * later. One grouped row was giving both the flip's exit time and hiding
 * which portfolio did which. A remainder of 0.01 shares or less stays on the
 * flip (exchange dust, the same close rule as getClosedRecords) so a 0.009
 * share shortfall does not become a second row.
 */

/** Below this, a leftover is not its own position. */
const DUST_SHARES = 0.01;

export interface ActivityFill {
  title: string;
  outcome: string;
  event_slug: string;
  side: string;
  shares: number;
  usd: number;
  fee: number;
  at: string | Date;
  source_wallet: string;
  /** The market's category ('' unknown); absent in older callers' fills. */
  category?: string;
  detail: string;
}

export interface ActivityRow {
  title: string;
  outcome: string;
  event_slug: string;
  buy_shares: number;
  sell_shares: number;
  bet: number;
  amount: number;
  fee: number;
  /**
   * Share-weighted fill price (bet − buy fees) ÷ shares. Live bet includes the
   * taker fee on top of the fill, so bet÷shares would read high (60.2¢ vs 59¢).
   */
  avg_buy: number;
  first_entry: string;
  final_exit: string | null;
  sources: string[];
  /**
   * The position's market category ('' unknown). One outcome is one market, so
   * one category: with each source wallet it names the portfolio the row is
   * from, for a wallet that is an esports and a sports portfolio of one bot.
   */
  category: string;
  /** Set when this row was split off a flip so the two exits can be told apart. */
  exit_kind: 'flip' | 'redeem' | null;
}

interface Lot {
  title: string;
  outcome: string;
  event_slug: string;
  buyShares: number;
  buyUsd: number;
  buyFee: number;
  firstEntry: number;
  lastBuy: number;
  wallet: string;
  category: string;
}

interface FlipLot {
  shares: number;
  usd: number;
  fee: number;
  at: number;
}

interface OtherLot {
  shares: number;
  usd: number;
  fee: number;
  at: number;
  redeemed: boolean;
}

function atMs(at: string | Date): number {
  const ms = at instanceof Date ? at.getTime() : Date.parse(at);
  return Number.isFinite(ms) ? ms : 0;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** Flip exits are booked with a detail that starts "FLIP · they left …". */
function isFlip(detail: string): boolean {
  return (detail ?? '').toUpperCase().includes('FLIP');
}

function isRedeem(source: string, detail: string): boolean {
  const wallet = (source ?? '').toLowerCase();
  const text = (detail ?? '').toLowerCase();
  return wallet === 'resolution' || text.startsWith('settled');
}

function posKey(fill: ActivityFill): string {
  return `${fill.event_slug}\0${fill.title}\0${fill.outcome}`;
}

/** Fill VWAP: (dollars spent − buy fee) ÷ shares. Live bet includes fee on top. */
function avgBuy(shares: number, bet: number, buyFee: number): number {
  return shares > 0 ? (bet - buyFee) / shares : 0;
}

/**
 * One row per held-to-resolution outcome, plus one row per target that flip-sold
 * that outcome. Newest first entry first (open and closed alike).
 */
export function buildActivityRows(fills: ActivityFill[]): ActivityRow[] {
  const buys = new Map<string, Lot>();
  const flips = new Map<string, FlipLot>();
  const others = new Map<string, OtherLot>();

  for (const fill of fills) {
    const shares = Number(fill.shares) || 0;
    const usd = Number(fill.usd) || 0;
    const fee = Number(fill.fee) || 0;
    const at = atMs(fill.at);
    const wallet = fill.source_wallet ?? '';
    if (fill.side === 'BUY') {
      const key = `${posKey(fill)}\0${wallet.toLowerCase()}`;
      const lot = buys.get(key) ?? {
        title: fill.title,
        outcome: fill.outcome,
        event_slug: fill.event_slug,
        buyShares: 0,
        buyUsd: 0,
        buyFee: 0,
        firstEntry: at,
        lastBuy: at,
        wallet,
        category: '',
      };
      if (!lot.category && fill.category) lot.category = fill.category;
      lot.buyShares += shares;
      lot.buyUsd += usd;
      lot.buyFee += fee;
      if (at < lot.firstEntry) lot.firstEntry = at;
      if (at > lot.lastBuy) lot.lastBuy = at;
      buys.set(key, lot);
      continue;
    }
    if (fill.side !== 'SELL') continue;
    if (isFlip(fill.detail)) {
      const key = `${posKey(fill)}\0${wallet.toLowerCase()}`;
      const lot = flips.get(key) ?? { shares: 0, usd: 0, fee: 0, at: 0 };
      lot.shares += shares;
      lot.usd += usd;
      lot.fee += fee;
      if (at > lot.at) lot.at = at;
      flips.set(key, lot);
      continue;
    }
    const key = posKey(fill);
    const lot = others.get(key) ?? { shares: 0, usd: 0, fee: 0, at: 0, redeemed: false };
    lot.shares += shares;
    lot.usd += usd;
    lot.fee += fee;
    if (at > lot.at) lot.at = at;
    if (isRedeem(wallet, fill.detail)) lot.redeemed = true;
    others.set(key, lot);
  }

  const byPos = new Map<string, Lot[]>();
  for (const [key, lot] of buys) {
    const pos = key.slice(0, key.lastIndexOf('\0'));
    const list = byPos.get(pos) ?? [];
    list.push(lot);
    byPos.set(pos, list);
  }

  const rows: ActivityRow[] = [];
  for (const [pos, lots] of byPos) {
    let holdShares = 0;
    let holdBet = 0;
    let holdFee = 0;
    let holdFirst = Number.POSITIVE_INFINITY;
    const holdSources: string[] = [];
    let anyFlip = false;

    for (const lot of lots) {
      const flip = flips.get(`${pos}\0${lot.wallet.toLowerCase()}`);
      const taken = flip && flip.shares > DUST_SHARES ? Math.min(lot.buyShares, flip.shares) : 0;
      const remain = lot.buyShares - taken;
      // Dust left unsold is still this exit: a later redeem of 0.009 shares
      // would otherwise become its own row with a different time.
      const foldDust = taken > DUST_SHARES && remain <= DUST_SHARES;
      if (taken > DUST_SHARES && flip) {
        anyFlip = true;
        const buyRatio = foldDust || lot.buyShares <= 0 ? 1 : taken / lot.buyShares;
        const sellRatio = flip.shares > 0 ? taken / flip.shares : 0;
        const flipShares = foldDust ? lot.buyShares : taken;
        const flipBet = lot.buyUsd * buyRatio;
        const flipBuyFee = lot.buyFee * buyRatio;
        rows.push({
          title: lot.title,
          outcome: lot.outcome,
          event_slug: lot.event_slug,
          buy_shares: flipShares,
          sell_shares: flip.shares * sellRatio,
          bet: flipBet,
          amount: flip.usd * sellRatio,
          fee: flipBuyFee + flip.fee * sellRatio,
          avg_buy: avgBuy(flipShares, flipBet, flipBuyFee),
          first_entry: iso(lot.firstEntry),
          final_exit: iso(flip.at),
          sources: lot.wallet ? [lot.wallet] : [],
          category: lot.category,
          exit_kind: 'flip',
        });
      }
      if (remain > DUST_SHARES) {
        const ratio = lot.buyShares > 0 ? remain / lot.buyShares : 0;
        holdShares += remain;
        holdBet += lot.buyUsd * ratio;
        holdFee += lot.buyFee * ratio;
        if (lot.wallet) holdSources.push(lot.wallet);
        if (lot.firstEntry < holdFirst) holdFirst = lot.firstEntry;
      }
    }

    if (holdShares > DUST_SHARES) {
      const other = others.get(pos);
      const sold = other?.shares ?? 0;
      const redeemed = Boolean(other?.redeemed) && sold + DUST_SHARES >= holdShares;
      rows.push({
        title: lots[0]!.title,
        outcome: lots[0]!.outcome,
        event_slug: lots[0]!.event_slug,
        buy_shares: holdShares,
        sell_shares: sold,
        bet: holdBet,
        amount: other?.usd ?? 0,
        fee: holdFee + (other?.fee ?? 0),
        avg_buy: avgBuy(holdShares, holdBet, holdFee),
        first_entry: iso(holdFirst),
        final_exit: sold > 0 && other ? iso(other.at) : null,
        sources: holdSources.sort(),
        category: lots.find((l) => l.category)?.category ?? '',
        exit_kind: anyFlip && redeemed ? 'redeem' : null,
      });
    }
  }

  rows.sort((a, b) => b.first_entry.localeCompare(a.first_entry) || (b.final_exit ?? '').localeCompare(a.final_exit ?? ''));
  return rows;
}
