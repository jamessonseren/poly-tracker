/**
 * Each copied wallet's settled P&L by category and day, kept in the database
 * for the dashboard's target cards.
 *
 * The card's chart used Polymarket's `/v2/user-pnl`, which is one series for
 * the whole wallet and ignores any category - so an esports portfolio showed
 * the wallet's sports and politics too (lemickeyfries 2026-11-16: all-time
 * +$7,956, of it esports -$470, sports +$8,821). It was also re-read whole on
 * every page view.
 *
 * Settled positions carry their result and their event, and a settled result
 * never changes. So each wallet's history is read once, classified by its
 * events' Gamma tags (as the copier classifies, `eventInfoFromGamma`), kept,
 * and then only topped up: a sync reads the CLOSED positions newer than the
 * last one it saw - one page as a rule - and the recently settled ones still
 * held. Sum of CLOSED + REDEEMABLE `total_pnl` matched the wallet's all-time
 * leaderboard P&L to the cent, per category too (lemickeyfries 2026-11-17:
 * esports -$470.40, sports $8,821.30, total $7,956.30). The positions run
 * ahead of Polymarket's own series: on d37d they read $7,365 more, ten
 * positions closed in the hour since the series last updated (a $9,000
 * win redeemed at 05:22 UTC, series last at 02:59).
 *
 * Telemetry like the push: it runs off the copy path, one wallet at a time,
 * and a failure only leaves that wallet for the next tick.
 */
import { eventInfoFromGamma } from './markets.js';
import { logger } from './logger.js';
import { EVENTS_PER_CALL, fetchEventsByIds, isRateLimited, walkPositions } from './polymarket.js';
import type { Config } from './config.js';
import type { V2Position } from './dataapi.js';
import type { Store } from './store.js';
import type { EventInfo, GammaEvent } from './types.js';

const log = logger('target-pnl');

/** Overlap re-read behind the newest CLOSED position seen, for rows indexed late. */
const CLOSED_OVERLAP_SEC = 3_600;
/**
 * How far back a sync re-reads settled positions still held. Their
 * last_event_at is the last trade, not the settlement, so a market traded
 * weeks before it resolved sorts behind newer ones. A match market settles
 * within a day; past this only an outright left unredeemed is missed - and
 * it is booked anyway once redeemed (it then shows as CLOSED).
 */
const REDEEMABLE_LOOKBACK_SEC = 45 * 86_400;
/**
 * Pages of 500 per list: 200,000 positions is past any wallet we follow. The
 * same for a top-up, which stops on its own after a page as a rule - a wallet
 * followed again after months away may need many.
 */
const MAX_PAGES = 400;
/** Wallets synced per tick, one after another: the first reads of a busy wallet run to dozens of pages. */
const WALLETS_PER_TICK = 15;

export type PnlCategory = 'esports' | 'sports' | 'weather' | 'other';

export const categoryOf = (info: Pick<EventInfo, 'isEsports' | 'isSport' | 'isWeather'> | undefined): PnlCategory =>
  info?.isEsports ? 'esports' : info?.isSport ? 'sports' : info?.isWeather ? 'weather' : 'other';

/** Where the sync reads from: Polymarket in the bot, fakes in the selftest. */
export interface TargetPnlSource {
  positions(wallet: string, status: 'CLOSED' | 'REDEEMABLE', opts: { stopBeforeSec?: number; maxPages: number }): Promise<V2Position[]>;
  events(ids: readonly string[]): Promise<GammaEvent[]>;
}

export const polymarketSource: TargetPnlSource = { positions: walkPositions, events: fetchEventsByIds };

/**
 * When a position's result is booked: its last event (the sell, for one sold
 * out), but no later than the end of its market's end day.
 *
 * Redeeming moves `last_event_at` to the redemption, which can be months
 * after the match: 8c0b redeemed 205 settled positions at 2026-07-17 13:00
 * UTC in one batch (paying $0.02 - nearly all losers, from markets that ended
 * April to July), and dated by the redemption they put -$1.32M on that one
 * day. `end_date` is Gamma's; a placeholder later than the real end (tennis,
 * 7 days on) leaves the last event in charge, which is never before it.
 */
export function bookedAt(p: Pick<V2Position, 'last_event_at' | 'end_date'>): number {
  const last = Number(p.last_event_at) * 1000;
  const end = /^\d{4}-\d{2}-\d{2}$/.test(p.end_date ?? '') && p.end_date !== '1970-01-01' ? Date.parse(`${p.end_date}T23:59:59Z`) : NaN;
  return Number.isFinite(end) && end < last ? end : last;
}

/** A position's result: `total_pnl`, which on a loser still held is the stake, not just the fee. */
export function positionPnl(p: V2Position): number {
  const total = Number(p.total_pnl);
  if (Number.isFinite(total)) return total;
  return (Number(p.realized_pnl) || 0) + (Number(p.unrealized_pnl) || 0);
}

export class TargetPnlSync {
  private running = false;

  constructor(
    private readonly cfg: Pick<Config, 'esportsTagSlugs' | 'sportsTagSlugs' | 'weatherTagSlugs' | 'targetPnlSyncMs'>,
    private readonly store: Store,
    /** The wallets the bots follow now. */
    private readonly wallets: () => string[],
    private readonly source: TargetPnlSource = polymarketSource,
  ) {}

  /**
   * Sync the wallets that are due (never synced first, then the stalest), up
   * to WALLETS_PER_TICK. A tick still running when the next fires is skipped.
   */
  async tick(now = Date.now()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let done = 0;
    try {
      const due = [...new Set(this.wallets().map((w) => w.toLowerCase()))]
        .map((wallet) => ({ wallet, at: this.store.targetSyncState(wallet)?.syncedAt ?? 0 }))
        .filter((w) => now - w.at >= this.cfg.targetPnlSyncMs)
        .sort((a, b) => a.at - b.at)
        .slice(0, WALLETS_PER_TICK);
      for (const { wallet } of due) {
        try {
          await this.syncWallet(wallet, now);
          done++;
        } catch (err) {
          // A 429 means everyone else is being slowed too: stop, the rest wait a tick.
          if (isRateLimited(err)) {
            log.warn(`rate limited after ${done} wallet(s) - the rest wait for the next tick`);
            break;
          }
          log.warn(`sync failed for ${wallet} - retried next tick`, err);
        }
      }
    } finally {
      this.running = false;
    }
    return done;
  }

  /** Read what is new for one wallet, classify it and store it. Throws on any failed read. */
  async syncWallet(wallet: string, now = Date.now()): Promise<number> {
    const w = wallet.toLowerCase();
    const state = this.store.targetSyncState(w);
    const nowSec = Math.floor(now / 1000);
    // Before the first complete read: the whole history, both lists.
    const closed = await this.source.positions(
      w,
      'CLOSED',
      state ? { stopBeforeSec: state.closedAfter - CLOSED_OVERLAP_SEC, maxPages: MAX_PAGES } : { maxPages: MAX_PAGES },
    );
    const held = await this.source.positions(
      w,
      'REDEEMABLE',
      state ? { stopBeforeSec: nowSec - REDEEMABLE_LOOKBACK_SEC, maxPages: MAX_PAGES } : { maxPages: MAX_PAGES },
    );

    const rows = [...closed, ...held].filter((p) => p.token_id && Number(p.last_event_at) > 0);
    const categories = await this.categories(w, rows);
    const changed = this.store.saveTargetPositions(
      w,
      rows.map((p) => ({
        tokenId: p.token_id,
        eventSlug: p.event_slug ?? '',
        category: categories.get(p.event_slug ?? '') ?? 'other',
        status: p.status === 'CLOSED' ? 'CLOSED' : 'REDEEMABLE',
        pnl: positionPnl(p),
        fees: Number(p.entry_fees_usdc) || 0,
        at: bookedAt(p),
      })),
      {
        // A loop, not Math.max(...): a first read can be 100,000 rows.
        closedAfter: closed.reduce((a, p) => Math.max(a, Number(p.last_event_at) || 0), state?.closedAfter ?? 0),
        syncedAt: now,
      },
      // A whole read restates the wallet: every day it held before is
      // recomputed, so one left with no position goes to zero on the dashboard.
      !state,
    );
    log.debug(`${w}: ${closed.length} closed + ${held.length} held read, ${changed} day(s) changed${state ? '' : ' (first read)'}`);
    return changed;
  }

  /**
   * Each event's category: as this wallet's history already has it, else
   * from the event cache when the bot has seen it (no expiry - a settled
   * event keeps its category), else from Gamma by id, 100 a call, and cached
   * for the copier too. An event Gamma does not return counts as `other` and
   * is NOT put in the event cache - caching it as out of scope would make the
   * copier skip that market for the cache's 14 days - but the history keeps
   * it, so the held positions re-read every sync do not ask Gamma again.
   */
  private async categories(wallet: string, rows: readonly V2Position[]): Promise<Map<string, PnlCategory>> {
    const slugs = [...new Set(rows.map((p) => p.event_slug ?? '').filter(Boolean))];
    const out = new Map<string, PnlCategory>();
    for (const [slug, category] of this.store.targetSlugCategories(wallet, slugs)) out.set(slug, category as PnlCategory);
    for (const [slug, info] of this.store.eventCategories(slugs.filter((s) => !out.has(s)))) out.set(slug, categoryOf(info));

    const idOf = new Map<string, string>();
    for (const p of rows) {
      const slug = p.event_slug ?? '';
      if (slug && !out.has(slug) && p.event_id) idOf.set(String(p.event_id), slug);
    }
    const ids = [...idOf.keys()];
    for (let i = 0; i < ids.length; i += EVENTS_PER_CALL) {
      for (const event of await this.source.events(ids.slice(i, i + EVENTS_PER_CALL))) {
        const slug = idOf.get(String(event.id)) ?? event.slug;
        if (!slug) continue;
        const info = eventInfoFromGamma(this.cfg, slug, event);
        this.store.putEvent(info);
        out.set(slug, categoryOf(info));
      }
    }
    return out;
  }
}
