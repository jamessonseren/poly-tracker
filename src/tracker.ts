import { FillAggregator, tradeKey } from './aggregator.js';
import type { Config } from './config.js';
import { EsportsClassifier } from './esports.js';
import { renderAlert, renderStartup, walletLabel } from './format.js';
import { logger } from './logger.js';
import { findConsensus } from './overlap.js';
import { fetchTrades } from './polymarket.js';
import type { Store } from './store.js';
import type { TelegramNotifier } from './telegram.js';
import { formatDateTime } from './time.js';
import type { RawTrade } from './types.js';

const log = logger('tracker');

/** Wallets polled at once. Keeps a 20-wallet config inside a 10s tick. */
const WALLET_CONCURRENCY = 4;
/** Safety net when catching up after downtime; 5 x 100 rows per wallet. */
const MAX_PAGES_PER_POLL = 5;
const PRUNE_INTERVAL_MS = 3_600_000;

const BOOTSTRAP_KEY = 'bootstrapped_at';
const TRACKING_SINCE_KEY = 'tracking_since_ms';

/**
 * Oldest trade timestamp that may still produce an alert.
 *
 * Two independent guards, whichever is stricter:
 *   - the tracking watermark, so history predating the bot is never announced;
 *   - MAX_TRADE_AGE_MS, so returning from a long outage replays recent activity
 *     rather than days of stale news.
 *
 * Pure so the selftest can pin the behaviour down without a network or clock.
 */
export function alertCutoffMs(opts: {
  trackingSince: number;
  maxTradeAgeMs: number;
  backfillOnStart: boolean;
  now: number;
}): number {
  if (opts.backfillOnStart) return 0;
  const byAge = opts.maxTradeAgeMs > 0 ? opts.now - opts.maxTradeAgeMs : 0;
  return Math.max(opts.trackingSince, byAge);
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!);
    }
  });

  await Promise.all(workers);
  return results;
}

export class Tracker {
  private readonly aggregator: FillAggregator;
  private readonly classifier: EsportsClassifier;
  /** Unix ms; trades older than this are never alerted. See `alertCutoffMs`. */
  private trackingSince = 0;
  private lastPrunedAt = 0;
  private running = false;
  private stopping = false;

  constructor(
    private readonly cfg: Config,
    private readonly store: Store,
    private readonly notifier: TelegramNotifier,
  ) {
    this.aggregator = new FillAggregator(cfg.aggregationWindowMs);
    this.classifier = new EsportsClassifier(cfg, store);
  }

  /**
   * Establish the tracking watermark, then best-effort sweep existing history
   * into the seen table so the channel is not flooded on first start.
   *
   * The watermark is persisted BEFORE any network call, and it - not the sweep
   * - is what actually guarantees old trades stay quiet. An earlier version
   * relied on the sweep alone; when a single wallet's fetch failed, that
   * wallet's whole page looked new, the catch-up pager walked back five pages,
   * and three days of history went out as alerts.
   */
  async bootstrap(): Promise<void> {
    const existing = this.store.getMeta(TRACKING_SINCE_KEY);
    if (existing !== undefined) {
      this.trackingSince = Number(existing);
      log.info(`tracking trades newer than ${formatDateTime(this.trackingSince)}`);
      return;
    }

    // Database created before the watermark existed: adopt its bootstrap time
    // so upgrading does not replay everything since.
    const legacy = this.store.getMeta(BOOTSTRAP_KEY);
    if (legacy !== undefined) {
      this.trackingSince = this.cfg.backfillOnStart ? 0 : Number(legacy);
      this.store.setMeta(TRACKING_SINCE_KEY, String(this.trackingSince));
      log.info(`existing database adopted, tracking trades newer than ${formatDateTime(this.trackingSince)}`);
      return;
    }

    this.trackingSince = this.cfg.backfillOnStart ? 0 : Date.now();
    this.store.setMeta(TRACKING_SINCE_KEY, String(this.trackingSince));
    this.store.setMeta(BOOTSTRAP_KEY, String(Date.now()));

    if (this.cfg.backfillOnStart) {
      log.warn('BACKFILL_ON_START=true - recent history WILL be alerted on');
      return;
    }

    log.info('first run: marking existing trade history as seen (no alerts)');
    let marked = 0;

    await mapLimit(this.cfg.targetWallets, WALLET_CONCURRENCY, async (wallet) => {
      try {
        const rows = await fetchTrades(wallet, this.cfg.tradesPageLimit);
        this.store.markSeen(rows.map(tradeKey));
        marked += rows.length;
        log.info(`  ${walletLabel(wallet, this.cfg)}: ${rows.length} historical trades suppressed`);
      } catch (err) {
        // Harmless now - the watermark already covers this wallet.
        log.warn(`  history sweep failed for ${walletLabel(wallet, this.cfg)}, watermark still applies`, err);
      }
    });

    log.info(`bootstrap complete, ${marked} trades suppressed`);
  }

  /** Oldest trade timestamp still eligible to alert, evaluated per tick. */
  private cutoff(now = Date.now()): number {
    return alertCutoffMs({
      trackingSince: this.trackingSince,
      maxTradeAgeMs: this.cfg.maxTradeAgeMs,
      backfillOnStart: this.cfg.backfillOnStart,
      now,
    });
  }

  async announceStartup(): Promise<void> {
    await this.notifier.send(renderStartup(this.cfg));
  }

  /**
   * Pull new fills for one wallet, oldest first, paging back only as far as
   * needed to reach trades already on record.
   */
  private async collectWallet(wallet: string, cutoff: number): Promise<RawTrade[]> {
    const fresh: RawTrade[] = [];
    const label = walletLabel(wallet, this.cfg);

    for (let page = 0; page < MAX_PAGES_PER_POLL; page++) {
      const rows = await fetchTrades(wallet, this.cfg.tradesPageLimit, page * this.cfg.tradesPageLimit);
      if (rows.length === 0) break;

      let newOnPage = 0;
      let reachedCutoff = false;
      const stale: string[] = [];

      for (const row of rows) {
        const key = tradeKey(row);
        if (this.store.hasSeenTrade(key) || this.aggregator.isInFlight(key)) continue;

        if (row.timestamp * 1000 < cutoff) {
          // Predates tracking, or is older than MAX_TRADE_AGE_MS. Retire it
          // quietly so it is never reconsidered.
          stale.push(key);
          reachedCutoff = true;
          continue;
        }

        fresh.push(row);
        newOnPage++;
      }

      if (stale.length > 0) {
        this.store.markSeen(stale);
        log.debug(`${label}: suppressed ${stale.length} trade(s) older than the cutoff`);
      }

      // Rows only get older further back, so there is nothing left worth reading.
      if (reachedCutoff) break;
      // Any known trade on this page means we have caught up with history.
      if (newOnPage < rows.length || rows.length < this.cfg.tradesPageLimit) break;
      log.debug(`${label}: page ${page + 1} was entirely new, paging further back`);
    }

    // The API returns newest first; replay chronologically.
    return fresh.reverse();
  }

  private async ingest(trade: RawTrade): Promise<void> {
    const key = tradeKey(trade);

    if (trade.side === 'SELL' && !this.cfg.trackSells) {
      this.store.markSeen([key]);
      return;
    }

    const info = await this.classifier.classify(trade);

    if (this.cfg.esportsOnly && !info.isEsports) {
      // Retire it permanently - this market will never become interesting.
      this.store.markSeen([key]);
      return;
    }

    this.aggregator.add(trade, key, info);
  }

  private async pollWallets(): Promise<void> {
    // One cutoff for the whole tick so wallets are treated consistently.
    const cutoff = this.cutoff();

    await mapLimit(this.cfg.targetWallets, WALLET_CONCURRENCY, async (wallet) => {
      try {
        const trades = await this.collectWallet(wallet, cutoff);
        if (trades.length === 0) return;
        log.debug(`${walletLabel(wallet, this.cfg)}: ${trades.length} new fill(s)`);
        for (const trade of trades) await this.ingest(trade);
      } catch (err) {
        // One wallet erroring must not stall the others or kill the loop.
        log.error(`poll failed for ${walletLabel(wallet, this.cfg)} (${wallet})`, err);
      }
    });
  }

  /**
   * Emit alerts for every group whose fills have gone quiet.
   *
   * All events are written to the activity table before any are rendered, so
   * two targets flushing in the same tick still see each other and produce one
   * consensus banner between them rather than two disconnected alerts.
   */
  private async dispatch(force = false): Promise<void> {
    const flushed = force ? this.aggregator.flushAll() : this.aggregator.flushReady();
    if (flushed.length === 0) return;

    flushed.sort((a, b) => a.lastFillAt - b.lastFillAt);

    const notifiable = [];
    for (const event of flushed) {
      if (event.usd < this.cfg.minTradeUsd) {
        log.debug(`skipping ${event.eventTitle} - ${event.usd.toFixed(2)} USD below MIN_TRADE_USD`);
        this.store.markSeen(event.tradeKeys);
        continue;
      }
      this.store.recordActivity(event);
      notifiable.push(event);
    }

    for (const event of notifiable) {
      const consensus = findConsensus(event, this.store, this.cfg);
      if (consensus.peers.length > 0) {
        log.info(
          `consensus: ${consensus.peers.length + 1} targets on "${event.outcome}" ` +
            `in ${event.eventTitle} (new=${consensus.isNew})`,
        );
      }
      log.info(
        `${event.side} ${event.outcome} · ${event.size.toFixed(2)} sh @ ${event.avgPrice.toFixed(3)} ` +
          `($${event.usd.toFixed(2)}) · ${walletLabel(event.wallet, this.cfg)} · ${event.eventTitle}`,
      );
      await this.notifier.send(renderAlert(event, consensus, this.cfg));
    }
  }

  async tick(): Promise<void> {
    await this.pollWallets();
    await this.dispatch();

    if (Date.now() - this.lastPrunedAt > PRUNE_INTERVAL_MS) {
      this.store.prune();
      this.lastPrunedAt = Date.now();
    }
  }

  async run(): Promise<void> {
    this.running = true;
    log.info(`polling ${this.cfg.targetWallets.length} wallet(s) every ${this.cfg.pollIntervalMs}ms`);

    while (this.running) {
      const startedAt = Date.now();
      try {
        await this.tick();
      } catch (err) {
        log.error('unexpected error during tick', err);
      }

      // Measure the sleep from the start of the tick so a slow poll does not
      // compound into ever-longer gaps between checks.
      const elapsed = Date.now() - startedAt;
      const wait = Math.max(1000, this.cfg.pollIntervalMs - elapsed);
      if (!this.running) break;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  /** Flush buffered fills so a restart does not swallow an in-progress order. */
  async shutdown(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    this.running = false;

    if (this.aggregator.pendingCount > 0) {
      log.info(`flushing ${this.aggregator.pendingCount} buffered position event(s)`);
      try {
        await this.dispatch(true);
      } catch (err) {
        log.error('error flushing on shutdown', err);
      }
    }
  }
}
