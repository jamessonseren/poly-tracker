import { FillAggregator, fillKey, isKnownOutcomeIndex, restFillKey, tradeKey } from './aggregator.js';
import { mapLimit, trimOldest } from './concurrency.js';
import { type Config, inScope } from './config.js';
import { MarketClassifier } from './markets.js';
import { type PositionContext, type StartupState, renderAlert, renderProvisionalAlert, renderStartup, walletLabel } from './format.js';
import { logger } from './logger.js';
import { renderNotice } from './notice.js';
import { findConsensus } from './overlap.js';
import { type CopySignal, OnChainWatcher } from './copy/onchain.js';
import { fetchMarketByTokenId, fetchTrades, fetchTradesPage, isRateLimited } from './polymarket.js';
import { PositionTracker } from './positions.js';
import type { Store } from './store.js';
import type { TelegramNotifier } from './telegram.js';
import { formatDateTime } from './time.js';
import type { PositionEvent, RawTrade } from './types.js';

const log = logger('tracker');

/** Market metadata a chain fill needs and does not carry. */
type TokenMarket = NonNullable<Awaited<ReturnType<typeof fetchMarketByTokenId>>>;

/** Wallets polled at once. Keeps a 20-wallet config inside a 10s tick. */
const WALLET_CONCURRENCY = 4;
/** Safety net when catching up after downtime; 5 x 100 rows per wallet. */
const MAX_PAGES_PER_POLL = 5;
const PRUNE_INTERVAL_MS = 3_600_000;
/**
 * How long the whole poll stands down after a 429, unless the server's
 * Retry-After asks for longer (up to the max). A missed round is caught up by
 * the next one: it pages back to the last trade it has seen.
 */
const RATE_LIMIT_PAUSE_MS = 20_000;
const RATE_LIMIT_PAUSE_MAX_MS = 120_000;
/**
 * How long a positions lookup stays cached. Short, because a sell alert asks
 * "who still holds this?" of every target and the answer must be current.
 */
const POSITION_CACHE_MS = 30_000;
/** Ceiling on provisional alerts per tick, so they cannot starve real ones. */
const MAX_FAST_ALERTS_PER_TICK = 5;
/**
 * A provisional alert older than this will never be completed - its fills are
 * long past the trade-age cutoff - so it is forgotten rather than carried.
 */
const LIVE_ALERT_TTL_MS = 60 * 60_000;
/** Markets remembered by token id, before the oldest are evicted. */
const TOKEN_CACHE_MAX = 20_000;

const BOOTSTRAP_KEY = 'bootstrapped_at';
const TRACKING_SINCE_KEY = 'tracking_since_ms';
const LAST_BOOT_KEY = 'last_boot_at';
const BOOT_STREAK_KEY = 'boot_streak';
const HEARTBEAT_KEY = 'instance_heartbeat';

/** Restarts closer together than this collapse the banner to one line. */
const RESTART_QUIET_MS = 10 * 60_000;
/**
 * A heartbeat older than this belongs to a process that is gone. Refreshed
 * every tick and cleared on a clean exit, so this only matters after a crash.
 */
const HEARTBEAT_STALE_MS = 45_000;

/** What a flushed event should cost. See `planAlert`. */
export type AlertPlan =
  /** Say nothing, and do no work to decide what would have been said. */
  | 'suppress'
  /** Silently finish a provisional message already in the channel. */
  | 'complete'
  /** A new alert, or an edit completing one. */
  | 'announce';

/**
 * Decide an event's fate BEFORE anything expensive happens to it.
 *
 * The order matters more than the logic. Rendering an alert means asking the
 * positions API what the wallet still holds, uncached by design, and that used
 * to happen before the mute check - so a muted wallet cost a full network
 * round-trip per event to produce text that was then thrown away. With the
 * busiest wallets on the board muted precisely because they are busy, that was
 * most of the alert pipeline's work.
 *
 * `complete` exists because muting mid-order must not strand a "still filling"
 * message forever. A Telegram edit is silent, so finishing it costs no
 * notification - and that is the only case where a silenced event still earns
 * the lookup.
 *
 * Pure so the selftest can pin the behaviour down without a network or clock.
 */
export function planAlert(opts: {
  alertsOn: boolean;
  muted: boolean;
  hasProvisional: boolean;
}): AlertPlan {
  if (opts.alertsOn && !opts.muted) return 'announce';
  return opts.hasProvisional ? 'complete' : 'suppress';
}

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
  /** When THIS wallet joined the watchlist. 0 when it has always been tracked. */
  walletSince?: number;
  maxTradeAgeMs: number;
  backfillOnStart: boolean;
  now: number;
}): number {
  if (opts.backfillOnStart) return 0;
  const byAge = opts.maxTradeAgeMs > 0 ? opts.now - opts.maxTradeAgeMs : 0;
  return Math.max(opts.trackingSince, opts.walletSince ?? 0, byAge);
}

/**
 * Is a process still running? `signal 0` performs the permission/existence
 * check without delivering anything. EPERM means it exists but belongs to
 * someone else, which still counts as alive.
 */
function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class Tracker {
  private readonly aggregator: FillAggregator;
  private readonly classifier: MarketClassifier;
  private readonly positions = new PositionTracker(POSITION_CACHE_MS);
  /** Fast feed. The REST poller stays as backfill; see `startChainFeed`. */
  private readonly chain: OnChainWatcher;
  /** tokenId -> market metadata the chain does not carry. */
  private readonly tokenCache = new Map<string, TokenMarket | null>();
  /**
   * Groups already posted to the channel while still filling, keyed by group
   * key, so the flush can edit that message instead of sending a second one.
   */
  private readonly live = new Map<string, { messageId: number; size: number }>();
  /** Unix ms; trades older than this are never alerted. See `alertCutoffMs`. */
  private trackingSince = 0;
  private modules: { alerts: boolean } = { alerts: true };
  /** Did the poll stand down because alerts were off? Its next round is then a fresh start. */
  private pollIdle = false;
  /** When polling resumed after alerts were off; nothing traded before it is alerted. */
  private resumedAt = 0;
  /** No wallet read before this - the Data API answered 429. */
  private rateLimitedUntil = 0;
  /** Is the alert chain subscription running? It follows the alerts module. */
  private chainLive = false;
  private lastPrunedAt = 0;
  /** Serialises chain fills so two in one block cannot race the dedup check. */
  private chainQueue: Promise<void> = Promise.resolve();
  private running = false;
  private stopping = false;
  /** ALERT_MUTED_WALLETS, used only as the default when the db has no row. */
  private readonly bootMuted: Set<string>;

  constructor(
    private readonly cfg: Config,
    private readonly store: Store,
    private readonly notifier: TelegramNotifier,
  ) {
    this.aggregator = new FillAggregator(cfg.aggregationWindowMs);
    this.chain = new OnChainWatcher(
      cfg.polygonRpcUrl,
      cfg.targetWallets,
      (signal) => {
        this.chainQueue = this.chainQueue
          .then(() => this.onChainFill(signal))
          .catch((err) => log.error('chain fill failed', err));
      },
      'alerts',
    );
    this.classifier = new MarketClassifier(cfg, store);
    this.bootMuted = new Set(cfg.alertMutedWallets.map((w) => w.toLowerCase()));
  }

  /**
   * Is this target silenced?
   *
   * Read from the database every time rather than cached, so `/mute` takes
   * effect on the next alert instead of the next restart. It is a primary-key
   * lookup on a table of a few dozen rows.
   *
   * The env list is only the fallback, which is what lets `/unmute` stick: once
   * a row exists the database wins, so a wallet unmuted in Telegram does not
   * quietly re-mute itself the next time the process starts.
   */
  private isMuted(wallet: string): boolean {
    const w = wallet.toLowerCase();
    return this.store.isWalletMuted(w, this.bootMuted.has(w));
  }

  /**
   * Refuse to run if another process is already using this database.
   *
   * Two bots on one database double every alert and race each other's
   * dedup writes. Note this can only see instances sharing this file - a copy
   * running elsewhere with its own database is invisible here, so it stays the
   * operator's job not to point two deployments at the same Telegram channel.
   */
  assertSoleInstance(): void {
    const raw = this.store.getMeta(HEARTBEAT_KEY);
    // Stored as "pid:timestamp". Older databases hold a bare timestamp.
    const [pidPart, timePart] = (raw ?? '').includes(':') ? (raw ?? '').split(':') : [undefined, raw];
    const beat = Number(timePart);
    const pid = pidPart === undefined ? undefined : Number(pidPart);
    const age = Date.now() - beat;

    if (Number.isFinite(beat) && age < HEARTBEAT_STALE_MS && pid !== process.pid) {
      // Liveness beats recency. pm2 hard-kills on Windows, so a graceful
      // shutdown never runs and the heartbeat stays fresh for a process that
      // no longer exists - which turned every restart into a storm of refusals
      // until the stale window expired.
      if (pid !== undefined && !isProcessAlive(pid)) {
        log.warn(`reclaiming the lock from dead pid ${pid} (heartbeat ${Math.round(age / 1000)}s old)`);
      } else {
        throw new Error(
          `another poly-bot is already running against ${this.cfg.dbPath} ` +
            `(pid ${pid ?? 'unknown'}, heartbeat ${Math.round(age / 1000)}s ago).\n` +
            '  Stop it first - `pm2 list` / `pm2 delete poly-bot` - or point this one at a different DB_PATH.',
        );
      }
    }
    this.beat();
  }

  private beat(): void {
    this.store.setMeta(HEARTBEAT_KEY, `${process.pid}:${Date.now()}`);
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
    this.initGlobalWatermark();
    // Always - a wallet can be added to the watchlist at any time, so this is
    // not a first-run-only concern.
    await this.adoptNewWallets();
    this.restoreLiveAlerts();
  }

  /** Forget a provisional alert, in memory and on disk together. */
  private dropLive(groupKey: string): void {
    this.live.delete(groupKey);
    this.store.forgetLiveAlert(groupKey);
  }

  /**
   * Re-adopt provisional alerts posted before a restart.
   *
   * Their fills were never marked seen, so the next poll re-reads them and
   * rebuilds the same group under the same key. Without the message id the
   * flush would post a *second*, complete alert and leave the first stuck on
   * "still filling" forever. With it, the restart simply finishes the message
   * it started.
   */
  private restoreLiveAlerts(): void {
    const rows = this.store.liveAlerts(LIVE_ALERT_TTL_MS);
    for (const row of rows) this.live.set(row.groupKey, { messageId: row.messageId, size: row.size });
    if (rows.length > 0) log.info(`resumed ${rows.length} in-progress alert(s) from before the restart`);
  }

  private initGlobalWatermark(): void {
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
    }
  }

  /**
   * Suppress the existing history of any wallet this database has not seen
   * before - on a first run that is all of them, and later it is whichever
   * addresses were just added to TARGET_WALLETS.
   *
   * This runs on EVERY start, because "new" is a property of the wallet, not
   * of the run. The global watermark alone cannot help here: it is old, so a
   * freshly added address looks like a wallet with hours of brand-new activity
   * and its whole recent history goes out as alerts.
   */
  private async adoptNewWallets(): Promise<void> {
    const fresh = this.cfg.targetWallets.filter((w) => this.store.getWalletSince(w) === undefined);
    if (fresh.length === 0) return;

    const since = this.cfg.backfillOnStart ? 0 : Date.now();

    // Recorded before any network call, so a failed sweep cannot let history
    // through - same ordering rule as the global watermark.
    for (const wallet of fresh) this.store.setWalletSince(wallet, since);

    if (this.cfg.backfillOnStart) {
      log.warn(`BACKFILL_ON_START=true - history for ${fresh.length} wallet(s) WILL be alerted on`);
      return;
    }

    log.info(`${fresh.length} wallet(s) new to this database - suppressing their history (no alerts)`);
    let marked = 0;

    await mapLimit(fresh, WALLET_CONCURRENCY, async (wallet) => {
      try {
        const rows = await fetchTrades(wallet, this.cfg.tradesPageLimit);
        this.store.markSeen(rows.map(tradeKey));
        marked += rows.length;
        log.info(`  ${walletLabel(wallet, this.cfg)}: ${rows.length} historical trades suppressed`);
      } catch (err) {
        // Harmless - the per-wallet watermark already covers this wallet.
        log.warn(`  history sweep failed for ${walletLabel(wallet, this.cfg)}, watermark still applies`, err);
      }
    });

    log.info(`${marked} historical trades suppressed; tracking these wallets from now on`);
  }

  /** Oldest trade timestamp still eligible to alert, for one wallet. */
  private cutoff(wallet: string, now = Date.now()): number {
    const base = alertCutoffMs({
      trackingSince: this.trackingSince,
      walletSince: this.store.getWalletSince(wallet) ?? 0,
      maxTradeAgeMs: this.cfg.maxTradeAgeMs,
      backfillOnStart: this.cfg.backfillOnStart,
      now,
    });
    return Math.max(base, this.resumedAt);
  }

  /**
   * Post the boot banner - but collapse it to one line when the bot has just
   * restarted.
   *
   * A crash loop or a run of manual restarts otherwise reprints the whole
   * roster every time, which reads like a bug in the alerting rather than what
   * it is. The streak count is the useful signal, so that is what gets sent.
   */
  async announceStartup(state?: StartupState): Promise<void> {
    const now = Date.now();
    const lastBoot = Number(this.store.getMeta(LAST_BOOT_KEY) ?? 0);
    const rapid = lastBoot > 0 && now - lastBoot < RESTART_QUIET_MS;
    const streak = rapid ? Number(this.store.getMeta(BOOT_STREAK_KEY) ?? 1) + 1 : 1;

    this.store.setMeta(LAST_BOOT_KEY, String(now));
    this.store.setMeta(BOOT_STREAK_KEY, String(streak));

    if (!rapid) {
      await this.notifier.send(renderStartup(this.cfg, state));
      return;
    }

    const minutes = Math.round(RESTART_QUIET_MS / 60_000);
    log.warn(`restarted ${streak} times within ${minutes}m - sending a short notice instead of the banner`);
    await this.notifier.send(
      renderNotice({
        icon: '🔄',
        title: 'Poly tracker restarted',
        fields: [{ label: 'Starts', value: `${streak} in the last ${minutes} min` }],
        notes: ['If this keeps repeating, the process is crash-looping.'],
      }),
    );
  }

  /**
   * Pull new fills for one wallet, oldest first, paging back only as far as
   * needed to reach trades already on record.
   */
  private async collectWallet(wallet: string, cutoff: number): Promise<RawTrade[]> {
    const fresh: RawTrade[] = [];
    const label = walletLabel(wallet, this.cfg);

    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES_PER_POLL; page++) {
      const { rows, next } = await fetchTradesPage(wallet, this.cfg.tradesPageLimit, cursor, { retry429: false });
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
      if (newOnPage < rows.length || !next) break;
      cursor = next;
      log.debug(`${label}: page ${page + 1} was entirely new, paging further back`);
    }

    // The API returns newest first; replay chronologically.
    return fresh.reverse();
  }

  /**
   * Fold one fill into the aggregator, from whichever feed found it.
   *
   * Two keys, not one. `tradeKey` is the historical REST identity and is kept
   * so a database full of already-seen rows still suppresses them - switching
   * to a new scheme alone would re-alert everything inside the age cutoff. The
   * canonical `fillKey` is what the two feeds share, and is what stops the same
   * fill being counted once by the chain and again by the poller behind it.
   */
  private async ingest(trade: RawTrade): Promise<void> {
    const key = tradeKey(trade);
    const canonical = restFillKey(trade);

    if (this.store.hasSeenTrade(canonical) || this.aggregator.isInFlight(canonical)) return;

    if (trade.side === 'SELL' && !this.cfg.trackSells) {
      this.store.markSeen([key, canonical]);
      return;
    }

    const info = await this.classifier.classify(trade);

    if (!inScope(this.cfg.marketScope, info)) {
      // Retire it permanently - this market will never become interesting.
      this.store.markSeen([key, canonical]);
      return;
    }

    // Both keys ride with the group so the flush retires the fill for either
    // feed at once.
    this.aggregator.add(trade, canonical, info);
    this.aggregator.markAlias(canonical, key);
  }


  /**
   * Start the chain feed for ALL tracked wallets.
   *
   * The REST poller keeps running behind it. That is deliberate redundancy,
   * not indecision: the chain is ~3s where REST is ~11s, but it is a single
   * subscription that can silently stop delivering, and a dropped filter looks
   * exactly like a quiet market. The poller is the floor under that, and the
   * canonical fill key means a trade found twice is still alerted once.
   *
   * A wrong-chain RPC disables the feed rather than the bot: alerts still work
   * on REST alone, just slower.
   */
  async startChainFeed(): Promise<{ live: boolean; transport: string }> {
    const transport = this.chain.transport;
    if (!this.cfg.chainAlerts || this.cfg.targetWallets.length === 0) {
      return { live: false, transport };
    }
    // With alerts off nothing reads this feed, and every event on it is billed
    // by the RPC a second time - the copy module runs its own subscription.
    if (!this.modules.alerts) {
      log.info('alert chain feed off while alerts are off · /alerts on starts it');
      return { live: false, transport };
    }
    if (this.chainLive) return { live: true, transport };

    const chain = await this.chain.verifyChain();
    if (!chain.ok) {
      log.error(`alert chain feed disabled: ${chain.detail}`);
      return { live: false, transport };
    }
    this.chain.start();
    this.chainLive = true;
    log.info(
      `alert chain feed live · ${this.cfg.targetWallets.length} wallet(s) · ${transport} · ` +
        'REST poller retained as backfill',
    );
    return { live: true, transport };
  }

  /** Follows `/alerts on|off`: the chain feed exists only to make alerts fast. */
  async setChainFeed(on: boolean): Promise<void> {
    if (on) {
      await this.startChainFeed();
      return;
    }
    if (!this.chainLive) return;
    this.chain.stop();
    this.chainLive = false;
    log.info('alert chain feed stopped with alerts');
  }

  /**
   * Turn one on-chain fill into the same shape the REST path produces.
   *
   * The chain carries amounts and a token id and nothing else - no outcome
   * name, no market question, no event. Those come from one cached lookup per
   * token, so the first fill in a market pays for it and the rest are free.
   *
   * A fill whose market cannot be resolved is dropped rather than guessed at:
   * an alert naming the wrong market is worse than one that is late, and the
   * REST poller carries it a few seconds later with full metadata.
   */
  private async onChainFill(signal: CopySignal): Promise<void> {
    if (!this.modules.alerts) return;

    const key = fillKey(signal.txHash, signal.wallet, signal.tokenId, signal.side, signal.shares);
    if (this.store.hasSeenTrade(key) || this.aggregator.isInFlight(key)) return;

    // The per-wallet watermark still applies: a wallet added to the watchlist
    // today must not have its back catalogue announced just because the chain
    // feed can see it.
    if (signal.seenAt < this.cutoff(signal.wallet)) return;

    const market = await this.resolveToken(signal.tokenId);
    if (!market) {
      log.debug(`chain fill on unresolvable token ${signal.tokenId.slice(0, 14)}… - leaving it to REST`);
      return;
    }

    const trade: RawTrade = {
      proxyWallet: signal.wallet,
      side: signal.side,
      asset: signal.tokenId,
      conditionId: market.conditionId,
      size: signal.shares,
      price: signal.price,
      // The block is seconds old; our own clock keeps it inside the age cutoff
      // and is close enough for a timestamp nobody reconciles.
      timestamp: Math.floor(signal.seenAt / 1000),
      title: market.question,
      slug: '',
      icon: '',
      eventSlug: market.eventSlug,
      outcome: market.outcome,
      outcomeIndex: market.outcomeIndex,
      name: '',
      pseudonym: '',
      transactionHash: signal.txHash,
    };

    await this.ingest(trade);
  }

  /** tokenId -> market, cached: one lookup per market rather than per fill. */
  private async resolveToken(tokenId: string): Promise<TokenMarket | null> {
    const cached = this.tokenCache.get(tokenId);
    if (cached !== undefined) return cached;

    let meta: TokenMarket | null = null;
    try {
      const m = await fetchMarketByTokenId(tokenId);
      if (m && m.outcomeIndex >= 0) meta = m;
    } catch (err) {
      log.debug(`token lookup failed for ${tokenId.slice(0, 14)}…`, err);
      // NOT cached: a transient failure must not blind this market forever.
      return null;
    }
    this.tokenCache.set(tokenId, meta);
    trimOldest(this.tokenCache, TOKEN_CACHE_MAX);
    return meta;
  }

  private async pollWallets(): Promise<void> {
    // Pinned once per tick so every wallet is judged against the same clock,
    // but resolved per wallet because each carries its own join watermark.
    const now = Date.now();

    // Nothing reads the poll while alerts are off - copying runs on the chain
    // feeds - yet it was 24 wallets every 10 s, ~207k Data API reads a day
    // (152,530 calls on 2026-11-03), and it is what the manual review's reads
    // tipped into 429s. So it stands down, and alerts come back from the
    // moment they are turned on: the trades in between were never going to
    // be announced, and a backlog of them would be stale news.
    if (!this.modules.alerts) {
      if (!this.pollIdle) log.info('alerts off - wallet polling stands down (copying runs on the chain feeds) · /alerts on resumes it');
      this.pollIdle = true;
      return;
    }
    if (this.pollIdle) {
      this.pollIdle = false;
      this.resumedAt = now;
      log.info('alerts on - wallet polling resumed; trades from before now are not alerted');
    }
    if (now < this.rateLimitedUntil) return;

    let limited = 0;
    let skipped = 0;
    await mapLimit(this.cfg.targetWallets, WALLET_CONCURRENCY, async (wallet) => {
      // One 429 stands the round down: the other reads would only add to the load.
      if (Date.now() < this.rateLimitedUntil) {
        skipped++;
        return;
      }
      try {
        const trades = await this.collectWallet(wallet, this.cutoff(wallet, now));
        if (trades.length === 0) return;
        log.debug(`${walletLabel(wallet, this.cfg)}: ${trades.length} new fill(s)`);
        for (const trade of trades) await this.ingest(trade);
      } catch (err) {
        if (isRateLimited(err)) {
          limited++;
          const pause = Math.min(RATE_LIMIT_PAUSE_MAX_MS, Math.max(RATE_LIMIT_PAUSE_MS, err.retryAfterMs ?? 0));
          this.rateLimitedUntil = Math.max(this.rateLimitedUntil, Date.now() + pause);
          return;
        }
        // One wallet erroring must not stall the others or kill the loop.
        log.error(`poll failed for ${walletLabel(wallet, this.cfg)} (${wallet})`, err);
      }
    });
    if (limited > 0) {
      const secs = Math.round((this.rateLimitedUntil - Date.now()) / 1000);
      log.warn(`Data API rate-limited (429) on ${limited} read(s), ${skipped} skipped - polling paused ${secs}s; the next round catches up`);
    }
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
      // Same rule the provisional path uses, so a fast alert can never promise
      // something the completed one silently drops.
      const rejection = this.disqualify(event);
      if (rejection) {
        log.debug(`skipping ${event.eventTitle} - ${rejection}`);
        this.store.markSeen(event.tradeKeys);
        this.dropLive(event.key);
        continue;
      }

      await this.resolveOutcomeIndex(event);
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

      const posted = this.live.get(event.key);
      this.dropLive(event.key);

      // Activity is recorded above whatever happens here, so consensus history
      // stays intact and unmuting is seamless.
      const plan = planAlert({
        alertsOn: this.modules.alerts,
        muted: this.isMuted(event.wallet),
        hasProvisional: posted !== undefined,
      });
      if (plan === 'suppress') {
        log.debug(`${walletLabel(event.wallet, this.cfg)} silenced - alert suppressed`);
        continue;
      }

      // Everything past this line costs a positions lookup.
      const ctx = await this.positionContext(event);
      const text = renderAlert(event, consensus, this.cfg, ctx);

      if (plan === 'complete') {
        void this.notifier
          .edit(posted!.messageId, text)
          .catch((err) => log.warn('could not complete a silenced alert', err));
        continue;
      }

      void this.deliverAlert(text, posted).catch((err) => log.warn('alert failed to send', err));
    }
  }

  /**
   * Put a completed alert in the channel, finishing the provisional one if
   * there is one.
   *
   * NOT awaited by the caller. `send` resolves only once Telegram has actually
   * taken the message, and the channel accepts 20 a minute - so awaiting it
   * inside the dispatch loop parked the whole tick, `pollWallets` included,
   * behind the alert budget. A minute spent waiting on the rate limiter is a
   * minute of fills not being read, which is a far worse trade than an alert
   * landing a few seconds late. The copy path was fixed this way already; this
   * is the same bug on the alert side.
   *
   * Enqueue order still matches dispatch order: the first call into the
   * notifier happens synchronously, before this function's first await.
   */
  private async deliverAlert(
    text: string,
    posted: { messageId: number; size: number } | undefined,
  ): Promise<void> {
    // Completing the message already in the channel keeps this to one
    // notification. Only if that edit fails does a fresh message go out, so a
    // failed edit costs a duplicate rather than a lost alert.
    if (posted) {
      if (await this.notifier.edit(posted.messageId, text)) return;
      log.warn('final edit failed, sending the completed alert as a new message');
    }
    await this.notifier.send(text);
  }

  /**
   * Give an event a real outcome index before it is written to the database.
   *
   * A trade the API has not finished resolving carries index 999, and storing
   * that would quietly break everything keyed on it: consensus would not match
   * the same outcome traded by anyone else, and the add counter would restart.
   * Grouping by asset already merges such fills with their resolved siblings;
   * this covers the case where an entire order arrives unresolved.
   */
  private async resolveOutcomeIndex(event: PositionEvent): Promise<void> {
    if (isKnownOutcomeIndex(event.outcomeIndex)) {
      // Record the mapping so a later unresolved sighting is free to repair.
      this.store.putAssetOutcome(event.asset, event.outcomeIndex);
      return;
    }

    const cached = this.store.getAssetOutcome(event.asset);
    if (cached !== undefined) {
      log.debug(`repaired outcome index for ${event.outcome} from cache -> ${cached}`);
      event.outcomeIndex = cached;
      return;
    }

    const resolved = await this.positions.outcomeIndexForAsset(event.wallet, event.conditionId, event.asset);
    if (resolved !== null) {
      log.debug(`resolved outcome index for ${event.outcome} via positions -> ${resolved}`);
      event.outcomeIndex = resolved;
      this.store.putAssetOutcome(event.asset, resolved);
      return;
    }

    log.warn(`could not resolve outcome index for ${event.outcome} (asset ${event.asset.slice(0, 12)}…)`);
  }

  /**
   * The live picture around a trade: the wallet's whole position, how many
   * times it has traded this outcome, and - on a sell - who else is still in.
   *
   * The wallet's own cache entry is dropped first so the position reflects the
   * trade that triggered this alert. The aggregation window means we are
   * already ~45s behind the fill, which is ample for the positions API to have
   * caught up.
   */
  private async positionContext(event: PositionEvent): Promise<PositionContext> {
    this.positions.invalidate(event.wallet, event.conditionId);

    // Both sides: a running total built from buys alone reported a wallet as
    // holding what it had already sold.
    const history = this.store.tradeHistory(event.wallet, event.conditionId, event.outcomeIndex);

    const holding = await this.positions.remaining(event.wallet, event.conditionId, event.asset);

    if (event.side === 'BUY' && history.length > 1) {
      const total = history.reduce((sum, e) => sum + e.size, 0);
      log.info(
        `${walletLabel(event.wallet, this.cfg)} add #${history.length} on ${event.outcome} · ` +
          `${total.toFixed(2)} sh across ${history.length} orders`,
      );
    }

    return { holding, history };
  }

  /**
   * Why this group must not be alerted on, or null when it qualifies.
   *
   * The single source of truth for both paths: the provisional send checks it
   * so a fill that will ultimately be filtered never reaches the channel, and
   * the flush checks it again because a group can grow past - or into - a
   * threshold between the two. Written once because two copies of a rule that
   * gate the same decision drift, and the symptom is a "still filling" message
   * that never completes.
   */
  private disqualify(event: PositionEvent): string | null {
    if (event.usd < this.cfg.minTradeUsd) {
      return `$${event.usd.toFixed(2)} below MIN_TRADE_USD ($${this.cfg.minTradeUsd})`;
    }
    // Buying at 97c is a near-settled market with almost no upside left, so
    // following it carries no signal. Judged on the merged average, not the
    // individual fills, so scaling in from 40c to 98c is still reported on its
    // blended price. Sells are exempt: exiting into a high price is exactly the
    // move worth seeing.
    if (event.side === 'BUY' && event.avgPrice > this.cfg.maxBuyPrice) {
      return `BUY at ${event.avgPrice.toFixed(3)} above MAX_BUY_PRICE (${this.cfg.maxBuyPrice})`;
    }
    return null;
  }

  /**
   * Stage one: alert on orders that are still filling.
   *
   * Waiting for the merge debounce costs ~30s before the channel hears
   * anything. Posting now and editing the same message as the rest of the
   * order lands gives the signal immediately without a second notification -
   * Telegram edits update silently.
   */
  private async announcePending(): Promise<void> {
    if (!this.cfg.fastAlerts || !this.modules.alerts) return;
    let budget = MAX_FAST_ALERTS_PER_TICK;

    for (const event of this.aggregator.pendingSnapshot()) {
      const existing = this.live.get(event.key);

      if (!existing) {
        if (this.disqualify(event)) continue;
        if (this.isMuted(event.wallet)) continue;
        // Provisional alerts share the channel's ~20 messages/minute with real
        // ones. Capping them per tick stops a burst from spending the whole
        // budget and stalling the completed alerts behind a rate-limit hold.
        if (budget-- <= 0) continue;
        const messageId = await this.notifier.send(renderProvisionalAlert(event, this.cfg));
        if (messageId === null) continue; // fall back to a normal send on flush
        this.live.set(event.key, { messageId, size: event.size });
        this.store.rememberLiveAlert(event.key, messageId, event.size);
        log.info(
          `fast alert: ${event.side} ${event.outcome} · ${event.size.toFixed(2)} sh ` +
            `(still filling) · ${walletLabel(event.wallet, this.cfg)}`,
        );
        continue;
      }

      // Already announced: refresh only when the numbers actually moved, so a
      // quiet group costs no API calls.
      if (Math.abs(event.size - existing.size) < 1e-9) continue;
      // Not awaited - the result is not used, and a growing order can refresh
      // several times a tick. Awaiting each one put the poll behind the edit
      // budget for no gain. The send below still is: it needs the message id.
      void this.notifier
        .edit(existing.messageId, renderProvisionalAlert(event, this.cfg))
        .catch((err) => log.warn('could not refresh a provisional alert', err));
      existing.size = event.size;
      this.store.updateLiveAlertSize(event.key, event.size);
    }
  }

  /** Lets `/alerts off` silence notifications without stopping the poller. */
  setModules(modules: { alerts: boolean }): void {
    this.modules = modules;
  }

  async tick(): Promise<void> {
    await this.pollWallets();
    // Completed orders first. They carry the full picture and may be edits
    // finishing messages already in the channel, so they outrank provisional
    // alerts for the limited send budget. It also means a batch of trades that
    // is already settled - catching up after a restart - flushes as ordinary
    // single alerts instead of being announced twice.
    await this.dispatch();
    await this.announcePending();

    // Keeps the lock alive; a process that dies leaves it to go stale so the
    // next start is not blocked forever.
    this.beat();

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
    this.chain.stop();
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

    // Release the lock so an immediate restart is not blocked.
    try {
      this.store.setMeta(HEARTBEAT_KEY, '0');
    } catch (err) {
      log.warn('could not clear the instance heartbeat', err);
    }
  }
}
