import { botUsesExitMode, type CopyBotConfig, gatesFor, marketCategoryOf, portfolioFor, walletExitMode } from '../config.js';
import { logger } from '../logger.js';
import type { Store } from '../store.js';
import type { BookInfo } from './clob.js';
import { type CopyDecision, feeOn, type MarketMeta } from './copier.js';

const log = logger('exit999');

/**
 * The take-profit price of `sell999` (config.ts ExitMode).
 *
 * A won match trades at 99.9c from the final whistle until the market resolves
 * and is redeemed - often hours, longer when the result is disputed - and the
 * cash sits in the position all that time. A sell resting at 99.9c gives that
 * cash back as soon as a buyer takes it, for 0.1c a share (user, 2026-11-18).
 * Posted as early as the exchange allows, it also stands near the front of the
 * 99.9c queue, which is where every other winner's exit waits.
 */
export const TAKE_PROFIT_PRICE = 0.999;

/** 99.9c is a legal price only on a 0.001 tick (the client refuses it on 0.01). */
const TAKE_PROFIT_TICK = 0.001;

/**
 * The sell goes up once the best bid is at least this (the user's rule,
 * 2026-11-18): Polymarket narrows the tick past 96c, and also under 4c - where
 * a 99.9c sell on a losing side would only sit there.
 */
export const TAKE_PROFIT_FROM_PRICE = 0.96;

/** A refused post is retried after this long, not on every tick. */
const RETRY_AFTER_MS = 5 * 60_000;

/** Shares are sent with 2 decimals, rounded DOWN: never offer more than is held. */
const floorShares = (n: number): number => Math.floor(n * 100 + 1e-6) / 100;

/** What to do with one open lot right now. */
export type TakeProfitPlan = { kind: 'rest'; shares: number } | { kind: 'wait'; why: string };

/**
 * Decide one lot. Pure, for the self-test.
 *
 * `held` is the lot's shares, `resting` what its open take-profit sells still
 * offer. The sell rests once the best bid is at least 96c and the tick is
 * 0.001 (99.9c is no legal price before), for at least the market's minimum
 * order (5 shares). A lot under the minimum is held to resolution, as under
 * `manual` (the user's rule, 2026-11-18): a $1 copy above 20c is one.
 */
export function planTakeProfit(held: number, resting: number, book: BookInfo | null): TakeProfitPlan {
  const free = floorShares(held - resting);
  if (free < 0.01) return { kind: 'wait', why: resting > 0 ? 'resting at 99.9¢' : 'nothing left to sell' };
  if (!book) return { kind: 'wait', why: 'book unreadable (closed market?)' };
  if (free < book.minOrderSize) {
    return { kind: 'wait', why: `held: ${free.toFixed(2)} sh is under the market's ${book.minOrderSize}-share minimum` };
  }
  if (book.bestBid < TAKE_PROFIT_FROM_PRICE - 1e-9) {
    return { kind: 'wait', why: `bid ${(book.bestBid * 100).toFixed(1)}¢ - not yet 96¢` };
  }
  if (book.tickSize > TAKE_PROFIT_TICK + 1e-9) {
    return { kind: 'wait', why: `tick ${book.tickSize} - 99.9¢ is not a legal price yet` };
  }
  return { kind: 'rest', shares: free };
}

/** The order calls the take-profit needs (OrderPlacer). */
export interface TakeProfitPlacer {
  postRestingSell(tokenId: string, shares: number, price: number): Promise<{ ok: boolean; orderId?: string; status?: string; detail: string }>;
  orderState(orderId: string): Promise<{ matched: number; live: boolean; status: string } | null>;
  cancel(orderId: string): Promise<boolean>;
}

export interface TakeProfitBot {
  cfg: CopyBotConfig;
  ledger: { credit(usd: number): void };
}

/** What the take-profit reads and calls back into (the runner). */
export interface TakeProfitHost {
  store: Store;
  placer(botId: number): TakeProfitPlacer | undefined;
  market(tokenId: string): Promise<MarketMeta | null>;
  book(tokenId: string): Promise<BookInfo | null>;
  /** May this bot place new orders (switched on)? Fills of orders already out are booked regardless. */
  canTrade(bot: TakeProfitBot): boolean;
  /** Log, trade-log, decision row and alert, as for any exit. */
  record(bot: TakeProfitBot, decision: CopyDecision): Promise<void>;
}

/**
 * The 99.9c take-profit sells of live portfolios in `sell999` mode.
 *
 * One sell per lot (bot, outcome, target): a lot belongs to one portfolio, so
 * to one sell mode, and its P&L stays with its target. Each sweep books what
 * the resting sells have matched since the last (read back from the exchange -
 * the POST only says "accepted"), then posts a sell for every lot that has
 * none and can have one. Booked rows are ordinary SELLs, so the ledger, the
 * dashboard and the settlement sweep see the position shrink as it fills.
 */
export class TakeProfit {
  /** lot key -> why it last waited, so a wait is logged when it changes, not every minute. */
  private readonly waits = new Map<string, string>();
  /** lot key -> when a post was last refused. */
  private readonly refused = new Map<string, number>();

  constructor(private readonly host: TakeProfitHost) {}

  /** Book fills, then post what is due, for every live bot. */
  async sweep(bots: TakeProfitBot[], now = Date.now()): Promise<void> {
    for (const bot of bots) {
      if (bot.cfg.paper) continue;
      const placer = this.host.placer(bot.cfg.id);
      if (!placer) continue;
      await this.syncOrders(bot, placer);
      if (botUsesExitMode(bot.cfg, 'sell999') && this.host.canTrade(bot)) await this.post(bot, placer, now);
    }
  }

  /**
   * Before a resolved outcome is settled: book what its sells matched, then
   * close them. A resolved market trades no more, so nothing can match after
   * this, and settlement redeems only the shares that are left.
   */
  async closeToken(bot: TakeProfitBot, tokenId: string): Promise<void> {
    const placer = this.host.placer(bot.cfg.id);
    const orders = this.host.store.openExitOrders(bot.cfg.id).filter((o) => o.tokenId === tokenId);
    if (orders.length === 0) return;
    if (placer) await this.syncOrders(bot, placer, tokenId);
    for (const o of this.host.store.openExitOrders(bot.cfg.id).filter((x) => x.tokenId === tokenId)) {
      if (placer) await placer.cancel(o.orderId);
      this.host.store.updateExitOrder(o.orderId, o.booked, false, 'resolved');
    }
  }

  /** Read back every open sell of a bot (or of one outcome) and book what it matched since. */
  private async syncOrders(bot: TakeProfitBot, placer: TakeProfitPlacer, tokenId?: string): Promise<void> {
    for (const o of this.host.store.openExitOrders(bot.cfg.id)) {
      if (tokenId && o.tokenId !== tokenId) continue;
      const state = await placer.orderState(o.orderId);
      if (!state) continue; // unreadable is not "done": read again next time
      const matched = Math.min(state.matched, o.shares);
      if (matched > o.booked + 1e-6) {
        await this.book(bot, o.tokenId, o.sourceWallet, matched - o.booked, TAKE_PROFIT_PRICE, 0, o.orderId, 'resting 99.9¢ sell filled');
      }
      this.host.store.updateExitOrder(o.orderId, Math.max(matched, o.booked), state.live, state.status);
    }
  }

  private async post(bot: TakeProfitBot, placer: TakeProfitPlacer, now: number): Promise<void> {
    const orders = this.host.store.openExitOrders(bot.cfg.id);
    for (const lot of this.host.store.openLots(bot.cfg.id)) {
      const key = `${bot.cfg.id}|${lot.tokenId}|${lot.sourceWallet}`;
      if (!(await this.isSell999(bot.cfg, lot.sourceWallet, lot.tokenId))) continue;
      if (now - (this.refused.get(key) ?? 0) < RETRY_AFTER_MS) continue;
      const resting = orders
        .filter((o) => o.tokenId === lot.tokenId && o.sourceWallet === lot.sourceWallet.toLowerCase())
        .reduce((s, o) => s + Math.max(0, o.shares - o.booked), 0);
      if (floorShares(lot.shares - resting) < 0.01) continue; // covered: no book read needed
      const plan = planTakeProfit(lot.shares, resting, await this.host.book(lot.tokenId).catch(() => null));

      if (plan.kind === 'wait') {
        if (this.waits.get(key) !== plan.why) log.debug(`[${bot.cfg.label}] ${lot.outcome}: ${plan.why}`);
        this.waits.set(key, plan.why);
        continue;
      }
      this.waits.delete(key);

      const res = await placer.postRestingSell(lot.tokenId, plan.shares, TAKE_PROFIT_PRICE);
      if (!res.ok || !res.orderId) {
        this.refused.set(key, now);
        log.warn(`[${bot.cfg.label}] 99.9¢ sell refused for ${lot.outcome} (${plan.shares} sh): ${res.detail}`);
        continue;
      }
      this.refused.delete(key);
      this.host.store.addExitOrder({
        orderId: res.orderId,
        bot: bot.cfg.id,
        tokenId: lot.tokenId,
        sourceWallet: lot.sourceWallet,
        price: TAKE_PROFIT_PRICE,
        shares: plan.shares,
        status: res.status ?? '',
      });
      log.info(`[${bot.cfg.label}] 99.9¢ sell resting · ${plan.shares} sh of ${lot.outcome} · ${lot.title} · order ${res.orderId.slice(0, 12)}…`);
      // Matched on arrival (a 99.9c bid came in since the book read): it took
      // liquidity, so it pays the taker fee. Booked now rather than next sweep.
      if ((res.status ?? '').toLowerCase() === 'matched') {
        const state = await placer.orderState(res.orderId);
        if (state && state.matched > 0) {
          const matched = Math.min(state.matched, plan.shares);
          const fee = feeOn(await this.host.market(lot.tokenId), matched, TAKE_PROFIT_PRICE);
          await this.book(bot, lot.tokenId, lot.sourceWallet, matched, TAKE_PROFIT_PRICE, fee, res.orderId, '99.9¢ sell matched on arrival');
          this.host.store.updateExitOrder(res.orderId, matched, state.live, state.status);
        }
      }
    }
  }

  /** This lot's portfolio sells at 99.9c? The market is read only for a wallet whose portfolios here differ. */
  private async isSell999(bot: CopyBotConfig, wallet: string, tokenId: string): Promise<boolean> {
    const same = walletExitMode(bot, wallet);
    if (same) return same === 'sell999';
    const market = await this.host.market(tokenId);
    const key = portfolioFor(bot, wallet, market ? marketCategoryOf(market) : null);
    return key !== undefined && gatesFor(bot, key).exitMode === 'sell999';
  }

  /** Book `shares` sold at `price` against the lot: a SELL row, the cash, and the report. */
  private async book(
    bot: TakeProfitBot,
    tokenId: string,
    wallet: string,
    shares: number,
    price: number,
    fee: number,
    orderId: string | undefined,
    how: string,
  ): Promise<void> {
    const { store } = this.host;
    const position = store.findOpenPosition(bot.cfg.id, tokenId, false);
    if (!position) {
      // Closed already (settled, or a manual sale booked it): booking again would double it.
      log.warn(`[${bot.cfg.label}] 99.9¢ sell of ${shares.toFixed(2)} sh on ${tokenId.slice(0, 12)}… matched, but the position is already closed - not booked`);
      return;
    }
    const sold = Math.min(shares, position.shares);
    const costSold = position.cost * (sold / position.shares);
    const proceeds = price * sold - fee;
    const pnl = proceeds - costSold;
    const detail =
      `take profit · ${how} · ${(position.entryPrice * 100).toFixed(1)}¢ → ${(price * 100).toFixed(1)}¢ · ` +
      `${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)}${fee > 0 ? ` · fee $${fee.toFixed(4)}` : ''}`;
    bot.ledger.credit(proceeds);
    store.recordCopy({
      bot: bot.cfg.id,
      tokenId,
      conditionId: position.conditionId,
      outcome: position.outcome,
      title: position.title,
      eventSlug: position.eventSlug,
      sourceWallet: wallet.toLowerCase(),
      side: 'SELL',
      sourcePrice: price,
      fillPrice: price,
      usd: proceeds,
      shares: sold,
      paper: false,
      status: 'filled',
      orderId,
      detail,
      fee,
    });
    const now = Date.now();
    await this.host.record(bot, {
      action: 'filled',
      reason: `TAKE PROFIT 99.9¢ · ${detail}`,
      // Our own sale, not a target's fill: a signal of it so the usual exit
      // path logs, reports and keeps it. The key part is unique per partial fill.
      signal: {
        wallet: wallet.toLowerCase(),
        side: 'SELL',
        tokenId,
        shares: sold,
        usd: proceeds,
        price,
        isMaker: fee === 0,
        txHash: `exit999:${orderId ?? now}`,
        blockNumber: 0n,
        logIndex: Math.round(now % 1_000_000),
        seenAt: now,
      },
      fillPrice: price,
      shares: sold,
      usd: proceeds,
      realizedPnl: pnl,
      latencyMs: 0,
    });
  }
}
