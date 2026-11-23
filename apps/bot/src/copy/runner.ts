import { closeSync, existsSync, openSync } from 'node:fs';
import { join } from 'node:path';
import type { ModuleState } from '../commands.js';
import { mapLimit, trimOldest } from '../concurrency.js';
import { shouldCopyNotify, copyNotifyBotKey } from '../copy-notify.js';
import {
  autoBotConfig,
  botTiming,
  autoRange,
  type Config,
  type CopyBotConfig,
  formatCopyScope,
  gatesFor,
  isTargetPaused,
  livePortfolios,
  type MarketCategory,
  marketCategoryOf,
  parseTargetKey,
  portfolioFor,
  type TargetSettings,
} from '../config.js';
import { MarketClassifier } from '../markets.js';
import { formatMarketFilter, sameMarketFilter } from '../market-filter.js';
import { formatLeagueFilter, sameLeagueFilter } from '../league-filter.js';
import { botName, escapeHtml, eventUrl, shortAddress, walletLabel } from '../format.js';
import { formatPortfolioTag } from '../portfolio-meta.js';
import { logger } from '../logger.js';
import { fetchMarketByTokenId, fetchMarketState, fetchResolution, fetchTrades, type MarketState } from '../polymarket.js';
import type { Store } from '../store.js';
import type { TelegramNotifier } from '../telegram.js';
import type { RawTrade } from '../types.js';
import { checkTradingAllowed, fetchBookInfo, OrderPlacer, prefetchBook, UNCONFIRMED_MAX_AGE_MS, type OrderOutcome } from './clob.js';
import { TakeProfit } from './exit999.js';
import { Copier, feeOn, limitNote, type CopyDecision, type MarketMeta } from './copier.js';
import { decisionKind } from './decisions.js';
import { CollateralReader } from './collateral.js';
import { OutcomeBalances } from './ctf.js';
import {
  allocateMissingShares,
  estimateManualExitPrice,
  fetchFunderHoldings,
  fetchRedeemedConditions,
  HOLDINGS_DUST,
  MANUAL_EXIT_GRACE_MS,
  unbookedSales,
} from './holdings.js';
import { type LedgerSnapshot, PaperLedger } from './ledger.js';
import { checkLivePromotion, formatPromotion, liveTargetScope, twinOf } from './promotion.js';
import { type BreakerState, breakerTrips, lossWindow, noteResume, watchChanges } from './guards.js';
import {
  applyControl,
  approvalCallback,
  type ControlOutcome,
  decideApproval,
  expireApprovals,
  KIND_TITLES,
  livePortfolioRef,
  type RegistryHost,
  requestNotice,
  setTargetInConfig,
  takeAbandonedReviewLock,
} from '../registry.js';
import { actorName, botRef, categoryName, type Notice, portfolioRef, renderNotice } from '../notice.js';
import type { ControlItem } from '../store.js';
import { spawnOrphan } from '../orphan.js';
import { formatDateTime } from '../time.js';
import { TradeLog } from './tradelog.js';
import { DORMANCY_RULE, DormancyWatch, type FollowedWallet, readWalletFunds } from './dormancy.js';
import { type CopySignal, OnChainWatcher } from './onchain.js';
import { FeedRace, PolynodeWatcher } from './polynode.js';

const log = logger('copy');

/**
 * Live Confirm/Reject in flight, by control id. Telegram can deliver the same
 * callback twice before the first finishes; without this both saw awaiting and
 * the channel got ✅ then ⛔ (2026-11-12 #301/#302).
 */
const liveDecisionsInFlight = new Set<number>();

/** How often unconfirmed live orders are read back from the exchange. */
const RECONCILE_INTERVAL_MS = 60_000;
/** A timer tick may find up to this much less than the settle interval elapsed and still sweep. */
const SETTLE_SLACK_MS = 30_000;
/**
 * How often live open positions are checked against the funder's real holdings.
 * Manual sells on Polymarket leave a phantom book row until this catches them.
 */
const HOLDINGS_SYNC_INTERVAL_MS = 120_000;
/**
 * How often the 99.9c take-profit sells are read back and new ones posted
 * (copy/exit999.ts). A minute: the tick narrows to 0.001 as a match is being
 * decided, and an early sell stands nearer the front of the 99.9c queue.
 */
const TAKE_PROFIT_INTERVAL_MS = 60_000;
/** After a live buy fills, its take-profit is tried this soon rather than on the next minute. */
const TAKE_PROFIT_AFTER_BUY_MS = 3_000;
/** How often an idle run records a mark-to-market line. */
const MARK_INTERVAL_MS = 60 * 60_000;
/** A deferred entry's fresh market state is shared this long across bots (one sweep). */
const MARKET_STATE_TTL_MS = 60_000;
/**
 * Positions whose resolution is checked at once during a settlement sweep.
 *
 * The sweep runs off the signal queue, so this is throughput rather than copy
 * latency - wide enough that a few hundred open positions is seconds instead of
 * minutes, narrow enough not to read as a burst to gamma.
 */
// 4, not 8: the forced startup sweep over a few hundred positions at 8 drew 657
// Gamma 429s on the copy path (10-21 restarts), each one a stalled or skipped
// signal. A sweep of 300 positions still takes well under a tick.
const RESOLUTION_CONCURRENCY = 4;
/**
 * Markets remembered by token id. Well past a busy day's distinct outcomes, so
 * eviction is a safety net against a long run rather than a working limit.
 */
const MARKET_CACHE_MAX = 20_000;

const money = (v: number): string => `$${v.toFixed(2)}`;
const signedMoney = (v: number): string => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;
const signedPctText = (v: number): string => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
const truncate = (t: string, max: number): string => (t.length > max ? `${t.slice(0, max - 1)}…` : t);
/**
 * Telegram renders <pre> monospaced, which is what keeps the columns aligned.
 * The open tag hugs the first line: a newline after it renders as a blank row
 * inside the block.
 */
const pre = (rows: string[]): string => `<pre>${rows.join('\n')}</pre>`;

/**
 * "12ms after detection · 0.6s after block": our own processing, then the whole
 * delay since their fill landed on chain. Block timestamps are whole seconds,
 * so the second figure is accurate to about ±1s; a deferred entry shows hours.
 */
/** A duration as people read it: 840ms, 1.2s, 14m, 1h 34m. */
export function formatDuration(ms: number | undefined): string {
  const v = Math.max(0, ms ?? 0);
  if (v < 1_000) return `${Math.round(v)}ms`;
  if (v < 120_000) return `${(v / 1000).toFixed(1)}s`;
  const m = Math.round(v / 60_000);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function decisionTiming(signal: CopySignal, latencyMs: number | undefined): string {
  const own = `${formatDuration(latencyMs)} after detection`;
  if (!signal.blockTimeMs) return own;
  const sinceBlock = (signal.seenAt + (latencyMs ?? 0) - signal.blockTimeMs) / 1000;
  return `${own} · ${sinceBlock < 120 ? `${sinceBlock.toFixed(1)}s` : `${(sinceBlock / 60).toFixed(0)}m`} after block`;
}

/**
 * How long an unreadable order waits before the account's own trades decide it.
 * The data-api indexes trades ~2.5 minutes late, so sooner would read "no trade"
 * for a fill that simply has not appeared yet.
 */
export const ACCOUNT_CHECK_AFTER_MS = 5 * 60_000;
/** A delayed order matches within seconds of being placed, or not at all. */
const ACCOUNT_MATCH_WINDOW_MS = 120_000;

/**
 * What the account's trade history says about a buy the exchange will not describe.
 *
 * Polymarket holds orders on in-play markets ("delayed") and, once one expires
 * unmatched, getOrder stops returning it - so a miss was left "unconfirmed" for
 * the 24h retry window, holding the entry claim on an outcome that was never
 * bought (slot 100, order 0x0aa5c8df48…, 2026-10-21). The account's own buys of
 * that token right after the order are the ground truth either way.
 */
export function settleFromAccountTrades(
  order: { tokenId: string; createdAt: number },
  trades: Pick<RawTrade, 'asset' | 'side' | 'size' | 'price' | 'timestamp'>[],
): { filled: false } | { filled: true; shares: number; price: number; usd: number } {
  const ours = trades.filter(
    (t) =>
      t.asset === order.tokenId &&
      t.side === 'BUY' &&
      t.timestamp * 1000 >= order.createdAt - 5_000 &&
      t.timestamp * 1000 <= order.createdAt + ACCOUNT_MATCH_WINDOW_MS,
  );
  const shares = ours.reduce((sum, t) => sum + t.size, 0);
  if (!(shares > 0)) return { filled: false };
  const usd = ours.reduce((sum, t) => sum + t.size * t.price, 0);
  return { filled: true, shares, price: usd / shares, usd };
}

/**
 * Settle several unconfirmed live buys of ONE token whose account-trade windows
 * overlap (two targets bought it together, or a deferred flush fired them at
 * the same readyAt). The account's buys cannot be told apart per order, so the
 * group is settled together: whatever it bought in the joint window, less what
 * the group's filled rows already booked, is split over the pending orders by
 * the dollars each sent. Before this they were skipped on every sweep, aged
 * out of the 24h window and stayed "unconfirmed" with their claims held.
 *
 * Exported for the selftest.
 */
export function settleGroupFromAccountTrades(
  group: Array<{ id: number; status: string; usd: number; shares: number; createdAt: number }>,
  tokenId: string,
  trades: Pick<RawTrade, 'asset' | 'side' | 'size' | 'price' | 'timestamp'>[],
): Map<number, { filled: false } | { filled: true; shares: number; price: number; usd: number }> {
  const from = Math.min(...group.map((g) => g.createdAt)) - 5_000;
  const to = Math.max(...group.map((g) => g.createdAt)) + ACCOUNT_MATCH_WINDOW_MS;
  const bought = trades.filter(
    (t) => t.asset === tokenId && t.side === 'BUY' && t.timestamp * 1000 >= from && t.timestamp * 1000 <= to,
  );
  const totalShares = bought.reduce((s, t) => s + t.size, 0);
  const totalUsd = bought.reduce((s, t) => s + t.size * t.price, 0);
  const booked = group.filter((g) => g.status === 'filled').reduce((s, g) => s + g.shares, 0);
  const pending = group.filter((g) => g.status === 'unconfirmed');
  const remainder = totalShares - booked;
  const sent = pending.reduce((s, g) => s + g.usd, 0);
  const out = new Map<number, { filled: false } | { filled: true; shares: number; price: number; usd: number }>();
  const price = totalShares > 0 ? totalUsd / totalShares : 0;
  for (const g of pending) {
    const shares = remainder > 1e-6 && sent > 0 ? remainder * (g.usd / sent) : 0;
    out.set(g.id, shares > 1e-6 ? { filled: true, shares, price, usd: shares * price } : { filled: false });
  }
  return out;
}

/**
 * Owns the copy module: the chain watcher, the decision engine, and reporting.
 *
 * Kept separate from the alert tracker so either can be switched off without
 * touching the other - they share only the database and the Telegram queue.
 */
/** One configured bot and the machinery it owns. */
export interface BotRuntime {
  readonly cfg: CopyBotConfig;
  readonly copier: Copier;
  readonly ledger: PaperLedger;
  /** Its own file, so runs stay separable and a live bot never shares one. */
  readonly tradeLog: TradeLog;
  /** Wallets it watches, lowercased, for routing signals. */
  readonly wallets: Set<string>;
  /**
   * Serialises this bot's trade-log lines and alerts, off the signal queue.
   *
   * Per bot rather than global: reporting must keep each bot's own log in
   * order, and must not be a place where one bot's slow book delays another's.
   */
  reportQueue: Promise<void>;
}

/**
 * One chain subscription and the wallets it watches.
 *
 * One per distinct RPC URL, so bots given their own `COPY<N>_RPC_URL` are
 * watched on their own socket. A wallet followed by bots on two URLs is on both
 * feeds; `claimFill` makes the second delivery a no-op, and the first is
 * handed to every bot following the wallet, whichever feed it came in on.
 */
interface ChainFeed {
  url: string;
  watcher: OnChainWatcher;
  /** Last health state reported, so a persistent outage warns once. */
  lastHealthy: boolean;
}

/** An Alchemy-style URL carries its API key in the path. Never show it. */
const redactRpc = (url: string): string => url.replace(/\/v2\/.+$/, '/v2/…');

/** A meta value written by this module; anything unreadable counts as unset. */
function parseJson<T>(raw: string | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export class CopyRunner {
  private readonly feeds: ChainFeed[];
  /** Pending-fill feed for bots with `polynode` (the live block). Null when not configured. */
  private polynode: PolynodeWatcher | null;
  /** Wallets watched on polynode - only their chain reports join the race. */
  private readonly polynodeWallets: Set<string>;
  /** Which feed reported each fill first, and by how much. */
  private readonly race = new FeedRace();
  private lastPolynodeHealthy = true;
  /** When polynode was started: a socket still opening is not reported DOWN. */
  private polynodeStartedAt = 0;
  private polynodeOffNotified = false;
  private lastRaceReportAt = Date.now();
  private readonly bots: BotRuntime[];
  /** Per-bot order placer (shared instance when bots share credentials). */
  private readonly placers = new Map<number, OrderPlacer>();
  private readonly classifier: MarketClassifier;
  /** Per-bot collateral reader, keyed by bot id. Shared funder → shared reader. */
  private readonly collaterals = new Map<number, CollateralReader>();
  /** Targets' on-chain outcome balances, for flip exits and deferred entries. */
  private readonly outcomeBalances: OutcomeBalances;
  /** tokenId -> market, so repeated signals on one market cost no lookups. */
  private readonly marketCache = new Map<string, MarketMeta | null>();
  private readonly marketInFlight = new Map<string, Promise<MarketMeta | null>>();
  private readonly stateCache = new Map<string, { at: number; state: Promise<MarketState | null> }>();
  /** Wallets followed by an enabled-or-not LIVE bot, for prewarming their buys. */
  private readonly liveWallets = new Set<string>();
  /** Live buys being confirmed in the background: order id -> who and what. */
  private readonly pendingOrders = new Map<string, { bot: BotRuntime; signal: CopySignal }>();
  /**
   * Two signal lanes: live wallets never wait behind paper bots' book reads
   * (project review 2026-11-19 §4.4 #7). One serial queue per lane, so gates
   * still see each other's writes inside the lane.
   */
  private queue: Promise<void> = Promise.resolve();
  private liveQueue: Promise<void> = Promise.resolve();
  private maintaining: Promise<void> | null = null;
  /**
   * The settlement sweep and the take-profit both book SELLs on live positions;
   * run one at a time, so neither books a position the other just closed.
   */
  private bookLock: Promise<unknown> = Promise.resolve();
  private readonly takeProfit: TakeProfit;
  private takeProfitTimer: ReturnType<typeof setInterval> | null = null;
  /** Dormant followed wallets and retired ones worth watching (copy/dormancy.ts). */
  private readonly dormancy: DormancyWatch;
  private takeProfitQueued = false;
  private lastMarkAt = 0;
  private lastSettleAt = 0;
  /** When the sweep timer next runs maintain(); set by its owner once a sweep is done. */
  private nextSweepAt = 0;
  private lastReconcileAt = 0;
  private lastHoldingsSyncAt = 0;
  /** Live bots booked on attributed (shared-funder) cash, as decided at boot. */
  private readonly sharedAccountBots = new Set<number>();

  constructor(
    private readonly cfg: Config,
    private readonly store: Store,
    private readonly notifier: TelegramNotifier,
    private readonly modules: ModuleState,
  ) {
    this.classifier = new MarketClassifier(cfg, store);
    this.outcomeBalances = new OutcomeBalances(cfg.polygonRpcUrl);

    // One OrderPlacer / CollateralReader per distinct account. Bots that share
    // the same key+funder+sigType reuse the same instances; separate accounts
    // get their own.
    const accounts = new Map<string, { placer: OrderPlacer; collateral: CollateralReader }>();
    for (const bot of cfg.copyBots) {
      if (bot.paper) continue;
      if (!bot.privateKey || !bot.funder) continue;
      const key = accountKey(bot.privateKey, bot.funder, bot.signatureType);
      let account = accounts.get(key);
      if (!account) {
        account = {
          placer: new OrderPlacer(bot.privateKey, bot.funder, bot.signatureType),
          collateral: new CollateralReader(cfg.polygonRpcUrl, bot.funder),
        };
        accounts.set(key, account);
      }
      this.placers.set(bot.id, account.placer);
      this.collaterals.set(bot.id, account.collateral);
    }

    // How many LIVE bots sit on each funder — decides dedicated vs shared P&L.
    // A live slot switched off at boot does not count: slot 102 took retired
    // slot 100's account on 2026-11-18 (100 kept, switched off, read-only), and
    // counting 100 put 102 on a notional bankroll instead of the account's real
    // cash. Switching such a slot back on gives both the real cash, which an
    // order cannot overspend - restart to return them to shared attribution.
    const livePerFunder = new Map<string, number>();
    for (const bot of cfg.copyBots) {
      if (bot.paper || !bot.funder) continue;
      if (!store.isModuleEnabled(`copy${bot.id}`, bot.enabled)) {
        const others = cfg.copyBots.filter((b) => b.id !== bot.id && !b.paper && b.funder?.toLowerCase() === bot.funder!.toLowerCase());
        if (others.length > 0) {
          log.info(`bot ${bot.id} is off and shares its funder with ${others.map((b) => b.id).join(', ')} - not counted as sharing it`);
        }
        continue;
      }
      const f = bot.funder.toLowerCase();
      livePerFunder.set(f, (livePerFunder.get(f) ?? 0) + 1);
    }

    this.bots = cfg.copyBots.map((bot) => {
      const shared = !bot.paper && !!bot.funder && (livePerFunder.get(bot.funder.toLowerCase()) ?? 0) > 1;
      if (shared) this.sharedAccountBots.add(bot.id);
      return this.buildRuntime(bot, shared);
    });

    for (const b of this.bots) if (!b.cfg.paper) for (const w of b.wallets) this.liveWallets.add(w);
    // Dormant wallets (copy/dormancy.ts): read once a day, a comeback reported on its first fill.
    this.dormancy = new DormancyWatch({
      store,
      send: (html) => this.notifier.send(html),
      followed: () => this.followedWallets(),
      retired: () =>
        this.store
          .listAutoBots()
          .filter((b) => b.status === 'retired')
          .map((b) => {
            const closed = this.store.closedTrades(b.id, true);
            return { wallet: b.wallet, bot: { id: b.id, label: b.label }, closed: closed.length, pnl: closed.reduce((a, t) => a + t.pnl, 0) };
          })
          .filter((r) => r.closed >= DORMANCY_RULE.retiredMinClosed && r.pnl > 0),
      pause: (bot, wallet, category, reason) => {
        const id = this.store.enqueueControl('dormancy', 'live_pause', { bot: bot.id, wallet, ...(category ? { category } : {}), reason });
        this.syncRegistry();
        const done = this.store.getControl(id);
        return { ok: done?.status === 'applied', result: done?.result ?? 'not applied yet' };
      },
      read: (wallet) => readWalletFunds(cfg.polygonRpcUrl, wallet),
      alias: (w) => walletLabel(w, cfg),
    });
    this.takeProfit = new TakeProfit({
      store,
      placer: (id) => this.placers.get(id),
      market: (tokenId) => this.resolveMarket(tokenId),
      book: (tokenId) => fetchBookInfo(tokenId),
      canTrade: (b) => {
        const runtime = this.find(b.cfg.id);
        return runtime !== undefined && this.isEnabled(runtime);
      },
      record: async (b, decision) => {
        const runtime = this.find(b.cfg.id);
        if (runtime) await this.recordDecision(runtime, decision);
      },
    });
    for (const placer of new Set(this.placers.values())) {
      placer.onDelayedSettled = (orderId, outcome) => this.settleDelayedSafe(orderId, outcome);
    }

    const walletsByUrl = new Map<string, Set<string>>();
    for (const bot of cfg.copyBots) {
      const url = this.feedUrl(bot);
      const wallets = walletsByUrl.get(url) ?? new Set<string>();
      for (const w of bot.wallets) wallets.add(w.toLowerCase());
      walletsByUrl.set(url, wallets);
    }
    this.feeds = [...walletsByUrl].map(([url, wallets]) => ({
      url,
      watcher: new OnChainWatcher(url, [...wallets], (signal) => this.onChainSignal(signal)),
      lastHealthy: true,
    }));

    const pnWallets = this.polynodeWalletsOf(cfg);
    this.polynodeWallets = new Set(pnWallets);
    this.polynode =
      cfg.polynodeApiKey && pnWallets.length > 0
        ? new PolynodeWatcher(cfg.polynodeApiKey, pnWallets, (signal) => this.onPolynodeSignal(signal))
        : null;
    if (!cfg.polynodeApiKey && pnWallets.length > 0) {
      log.warn('POLYNODE_API_KEY is not set - live-block bots are detected on the chain alone');
    }
  }

  /** One bot's runtime: its ledger, trade log and copier. Used at boot and by the registry. */
  private buildRuntime(bot: CopyBotConfig, sharedAccount: boolean): BotRuntime {
    const { cfg, store } = this;
    {
      const collateral = this.collaterals.get(bot.id);
      // Dedicated live: feed the on-chain reader into the ledger.
      // Shared live: ledger attributes via PAPER_START_BALANCE; collateral is
      // only for liveCash() status.
      const ledger = new PaperLedger(
        store,
        bot.id,
        bot.paperStartBalance,
        bot.paper,
        sharedAccount || bot.paper ? undefined : collateral,
        sharedAccount,
      );
      const placer = this.placers.get(bot.id);
      const tradeLog = new TradeLog(cfg.logDir, bot.label, bot.paper);
      tradeLog.writeSession({
        botId: bot.id,
        label: bot.label,
        paper: bot.paper,
        mode: bot.mode,
        sizeUsd: bot.sizeUsd,
        exitMode: bot.exitMode,
        wallets: bot.wallets,
        startBalance: bot.paperStartBalance,
      });
      const runtime: BotRuntime = {
        cfg: bot,
        ledger,
        tradeLog,
        wallets: new Set(bot.wallets.map((w) => w.toLowerCase())),
        reportQueue: Promise.resolve(),
        copier: new Copier(
          cfg,
          bot,
          store,
          ledger,
          (tokenId: string) => this.resolveMarket(tokenId),
          async (tokenId: string, usd: number, maxPrice: number) => {
            if (!placer) return { ok: false, detail: 'live trading not configured (missing key or funder)' };
            return placer.buy(tokenId, usd, maxPrice);
          },
          async (tokenId: string, shares: number, minPrice: number) => {
            if (!placer) return { ok: false, detail: 'live trading not configured (missing key or funder)' };
            return placer.sell(tokenId, shares, minPrice);
          },
          async (tokenId: string, shares: number, limitPrice: number) => {
            if (!placer) return { ok: false, detail: 'live trading not configured (missing key or funder)' };
            return placer.buyLimit(tokenId, shares, limitPrice, cfg.limitFillWaitMs);
          },
          (wallet: string, tokenId: string) => this.outcomeBalances.of(wallet, tokenId),
          (tokenId: string) => this.marketState(tokenId),
        ),
      };
      runtime.copier.setWakeHandler(() => this.enqueueDeferredFlush(runtime));
      const { restored, expired } = runtime.copier.restoreDeferred();
      if (restored + expired > 0) {
        log.info(`[${bot.label}] deferred entries restored: ${restored}${expired ? ` · ${expired} dropped (kickoff passed while down)` : ''}`);
      }
      return runtime;
    }
  }

  // ── registry: automatic paper bots, added and paused without a restart ──

  /**
   * Apply queued registry changes, then bring the automatic bots in line with
   * the registry. Runs at boot (before the feeds start) and every minute.
   * The running bot is the registry's only writer, so the weekly review and
   * the dashboard queue requests rather than change anything themselves.
   */
  syncRegistry(): void {
    try {
      for (const item of this.store.pendingControls()) {
        const outcome = applyControl(this.store, this.registryHost(), item);
        // An awaiting request was marked so by applyControl, with its nonce.
        if (outcome.status !== 'awaiting') this.store.finishControl(item.id, outcome.status, outcome.result);
        const icon = outcome.status === 'applied' ? '✅' : outcome.status === 'awaiting' ? '🔐' : '⛔';
        const line = `${icon} registry ${item.kind} (${item.actor}): ${outcome.result}`;
        if (outcome.status === 'rejected') log.warn(line);
        else log.info(line);
        // Fav: preference only. Awaiting live_set/live_resume: the admin DM is
        // enough — posting "waiting for confirm" to the alert channel next to
        // the later ✅ made duplicate-callback ⛔ look like a failed add.
        if (item.kind !== 'live_fav' && outcome.status !== 'awaiting') {
          void this.notifier.send(renderNotice(this.outcomeNotice(item, outcome)));
        }
      }
      for (const item of expireApprovals(this.store)) {
        const line = `⌛ live request #${item.id} (${item.kind}) expired - no admin confirmed it`;
        log.warn(line);
        const notice = requestNotice(this.store, this.registryHost(), item, '⌛', 'Live request expired', ['No admin confirmed it within 30 minutes. Nothing changed.']);
        void this.notifier.send(renderNotice(notice));
        void this.closeApprovalDms(item.id, renderNotice(notice));
      }
      this.loadAutoBots();
    } catch (err) {
      log.warn('registry sync failed - nothing changed this round', err);
    }
  }

  /** The Telegram message for a registry outcome: its own notice, else a plain one naming the request. */
  private outcomeNotice(item: ControlItem, outcome: ControlOutcome): Notice {
    if (outcome.notice) return outcome.notice;
    if (outcome.status === 'rejected') {
      return requestNotice(this.store, this.registryHost(), item, '⛔', 'Request refused', [`Why: ${outcome.result}`, 'Nothing changed.']);
    }
    return requestNotice(this.store, this.registryHost(), item, '✅', KIND_TITLES[item.kind] ?? item.kind, [outcome.result]);
  }

  private registryHost(): RegistryHost {
    return {
      bots: () => this.bots.map((b) => b.cfg),
      setEnabled: (id, on) => {
        const b = this.find(id);
        if (b) this.setEnabled(b, on);
      },
      runReview: (actor, category) => this.startReview(actor, category),
      isEnabled: (id) => {
        const b = this.find(id);
        return b ? this.isEnabled(b) : false;
      },
      setLiveTarget: (id, wallet, category, change) => this.setLiveTarget(id, wallet, category, change),
      requestApproval: (item, nonce, notice) => this.requestApproval(item.id, nonce, notice),
      marketScope: this.cfg.marketScope,
    };
  }

  // ── live: approved targets, confirmed by an admin's Telegram DM ─────────

  /**
   * DM every admin the request with Confirm / Reject buttons. Returns false
   * when there is nobody to ask. Delivery runs in the background; if no DM
   * gets through (an admin who never started a chat with the bot cannot be
   * messaged), the request is rejected instead of waiting out its 30 minutes.
   */
  private requestApproval(controlId: number, nonce: string, notice: Notice): boolean {
    const admins = [...this.cfg.telegramAdminIds];
    if (admins.length === 0) return false;
    const text = renderNotice(notice);
    const buttons = [
      { text: '✅ Confirm', data: approvalCallback(controlId, nonce, true) },
      { text: '✖ Reject', data: approvalCallback(controlId, nonce, false) },
    ];
    void (async () => {
      const sent: Array<{ chat: number; id: number }> = [];
      for (const chat of admins) {
        const id = await this.notifier.direct(chat, text, buttons).catch(() => null);
        if (id !== null) sent.push({ chat, id });
      }
      this.store.setApprovalMessages(controlId, sent);
      if (sent.length > 0 || !this.store.decideApproval(controlId, 'undeliverable')) return;
      const result = 'the confirmation DM reached no admin - each admin must open a chat with the bot (/start) once';
      this.store.finishControl(controlId, 'rejected', result);
      log.warn(`live request #${controlId}: ${result}`);
      const item = this.store.getControl(controlId);
      if (item) void this.notifier.send(renderNotice(requestNotice(this.store, this.registryHost(), item, '⛔', 'Live request refused', [`Why: ${result}`, 'Nothing changed.'])));
    })();
    return true;
  }

  /**
   * An admin's Confirm / Reject from the DM (commands.ts checks it is an admin,
   * in a private chat). Returns the toast / DM line. Only a fresh decision is
   * posted to the alert channel: a duplicate callback after Confirm used to
   * post ⛔ "no longer waiting" next to the real ✅ (2026-11-12).
   */
  async decideLive(controlId: number, nonce: string, approve: boolean, who: string): Promise<string> {
    if (liveDecisionsInFlight.has(controlId)) {
      log.info(`live request #${controlId}: duplicate callback ignored (already confirming)`);
      return 'Already confirming — wait for the result';
    }
    liveDecisionsInFlight.add(controlId);
    try {
      const out = decideApproval(this.store, this.registryHost(), controlId, nonce, approve, who);
      if (!out.fresh) {
        // Toast / log only — never a second channel ⛔ after a real ✅.
        log.info(`live request #${controlId}: stale button ignored (${out.result})`);
        return out.result;
      }
      const icon = out.status === 'applied' ? '✅' : '⛔';
      const line = `${icon} live request #${controlId}: ${out.result}`;
      if (out.status === 'applied') log.warn(line);
      else log.info(line);
      const notice = out.notice ?? (out.item ? this.outcomeNotice(out.item, out) : null);
      const html = notice ? renderNotice(notice) : escapeHtml(line);
      // Strip buttons before the channel post so a twin tap has nothing left to press.
      await this.closeApprovalDms(controlId, html);
      void this.notifier.send(html);
      return line;
    } finally {
      liveDecisionsInFlight.delete(controlId);
    }
  }

  /** Rewrite a request's DMs to its outcome (Telegram HTML), removing the buttons. */
  private async closeApprovalDms(controlId: number, html: string): Promise<void> {
    for (const m of this.store.getApproval(controlId)?.messages ?? []) {
      await this.notifier.editDirect(m.chat, m.id, html).catch(() => false);
    }
  }

  /**
   * Telegram's /stoplive: every live bot stops buying, through the same queue
   * as the dashboard's button so it is logged the same way. Paper bots and
   * open positions are untouched.
   */
  stopLive(who: string): void {
    this.store.enqueueControl(`telegram:${who}`, 'live_stop', { reason: 'Telegram /stoplive' });
    this.syncRegistry();
  }

  /**
   * The live rails between weekly reviews (see guards.ts): the loss breaker
   * and the target watch, for every live bot. Each failure is logged and
   * left to the next sweep - a guard must never stop the maintenance loop.
   */
  /** Every wallet an enabled bot copies: its live portfolios and its paper bots (dormancy.ts). */
  private followedWallets(): FollowedWallet[] {
    const by = new Map<string, FollowedWallet>();
    const get = (w: string): FollowedWallet => {
      const k = w.toLowerCase();
      let f = by.get(k);
      if (!f) by.set(k, (f = { wallet: k, live: [], paper: [] }));
      return f;
    };
    for (const b of this.bots) {
      if (!this.isEnabled(b)) continue;
      if (b.cfg.paper) {
        for (const w of b.cfg.wallets) get(w).paper.push(b.cfg);
        continue;
      }
      for (const p of livePortfolios(b.cfg, this.cfg.marketScope)) {
        get(p.wallet).live.push({ bot: b.cfg, key: p.key, category: p.category, paused: isTargetPaused(b.cfg, p.key) });
      }
    }
    return [...by.values()];
  }

  private async guardLive(now = Date.now()): Promise<void> {
    for (const bot of this.bots.filter((b) => !b.cfg.paper)) {
      try {
        await this.lossBreaker(bot, now);
      } catch (err) {
        log.error(`[${bot.cfg.label}] loss breaker check failed`, err);
      }
      try {
        await this.watchTargets(bot, now);
      } catch (err) {
        log.error(`[${bot.cfg.label}] target watch failed`, err);
      }
    }
  }

  private async lossBreaker(bot: BotRuntime, now: number): Promise<void> {
    const limit = bot.cfg.maxLossUsd;
    if (!(limit > 0)) return;
    const key = `loss_breaker_${bot.cfg.id}`;
    const before = parseJson<BreakerState>(this.store.getMeta(key)) ?? {};
    const enabled = this.isEnabled(bot);
    const st = noteResume(before, enabled, now);
    if (st !== before) {
      this.store.setMeta(key, JSON.stringify(st));
      log.info(`[${bot.cfg.label}] resumed after the loss breaker - its window restarts now`);
    }
    if (!enabled) return;
    const w = lossWindow(this.store.closedTrades(bot.cfg.id, false), now, bot.cfg.lossWindowDays, st.resetAt);
    if (!breakerTrips(w.pnl, limit)) return;
    const since = w.from > now - bot.cfg.lossWindowDays * 86_400_000 ? 'since the last resume' : `over ${bot.cfg.lossWindowDays} days`;
    const reason = `loss breaker: realised ${w.pnl < 0 ? '−' : ''}$${Math.abs(w.pnl).toFixed(2)} on ${w.closed} closed ${since} (limit −$${limit})`;
    this.store.enqueueControl('loss-breaker', 'live_stop', { bot: bot.cfg.id, reason });
    this.syncRegistry();
    if (this.isEnabled(bot)) {
      // Not stamped: the next sweep tries again rather than taking the bot for resumed.
      log.error(`[${bot.cfg.label}] ${reason} - but the stop did not apply; retrying next sweep`);
      return;
    }
    this.store.setMeta(key, JSON.stringify({ trippedAt: now }));
    log.error(`[${bot.cfg.label}] ${reason} - live buying stopped`);
    await this.notifier.send(
      renderNotice({
        icon: '🛑',
        title: 'Loss breaker tripped',
        bot: botRef(bot.cfg),
        changes: [{ label: 'Status', from: 'Buying', to: 'Stopped' }],
        fields: [
          { label: 'Realised', value: `${w.pnl < 0 ? '−' : ''}${Math.abs(w.pnl).toFixed(2)} on ${w.closed} closed trade(s) ${since}` },
          { label: 'Limit', value: `−${limit}` },
        ],
        notes: [
          'Open positions are held to resolution; paper bots keep running.',
          'Resume from the dashboard (bot page or Pipeline) with a Telegram confirmation; the loss window then starts again.',
        ],
      }),
    );
  }

  private async watchTargets(bot: BotRuntime, now: number): Promise<void> {
    const key = `target_watch_${bot.cfg.id}`;
    const stored = parseJson<Record<string, boolean>>(this.store.getMeta(key));
    const bots = this.bots.map((b) => b.cfg);
    // Per portfolio (config.ts targetKey), each on its own twin: a wallet live
    // in esports and sports can be above the bar in one and below in the other.
    const ports = livePortfolios(bot.cfg, this.cfg.marketScope);
    const gaps = new Map(ports.map((p) => [p.key, twinOf(bots, this.store, p.wallet, now, p.scope).gaps] as const));
    // Checks recorded before portfolios (keyed by wallet) carry over, so the
    // upgrade itself announces nothing.
    const prev = stored && Object.fromEntries(ports.map((p) => [p.key, stored[p.key] ?? stored[p.wallet]]).filter(([, v]) => v !== undefined));
    const next = Object.fromEntries([...gaps].map(([k, g]) => [k, g.length === 0]));
    this.store.setMeta(key, JSON.stringify(next));
    const name = (k: string) => {
      const { wallet, category } = parseTargetKey(k);
      return livePortfolioRef(this.store, bot.cfg.id, wallet, category, this.cfg.walletAliases.get(wallet) ?? '');
    };
    if (!prev) {
      // First check ever: one summary, so a target already below the bar is said once.
      const below = [...gaps].filter(([, g]) => g.length > 0);
      if (below.length === 0) return;
      await this.notifier.send(
        renderNotice({
          icon: '👀',
          title: 'Target watch on',
          bot: botRef(bot.cfg),
          fields: [
            { label: 'Below the paper bar', value: `${below.length} of ${gaps.size} portfolio(s)` },
            ...below.map(([w, g]) => ({ label: name(w), value: g.join(', ') })),
          ],
          notes: [
            `From here on you are told when a portfolio falls below the bar or clears it again${bot.cfg.targetWatch === 'alert' ? '' : `, and one that falls is ${bot.cfg.targetWatch === 'pause' ? 'paused' : 'removed'}`}.`,
          ],
        }),
      );
      return;
    }
    for (const c of watchChanges(prev, next)) {
      // c.wallet is the portfolio key here: the request names its wallet and category.
      const g = gaps.get(c.wallet) ?? [];
      const port = parseTargetKey(c.wallet);
      const target = { bot: bot.cfg.id, wallet: port.wallet, ...(port.category ? { category: port.category } : {}) };
      const plain = `${walletLabel(port.wallet, this.cfg)}${port.category ? ` (${port.category})` : ''}`;
      if (c.became === 'back') {
        log.info(`[${bot.cfg.label}] live target ${plain} clears the paper bar again`);
        await this.notifier.send(
          renderNotice({
            icon: '✅',
            title: 'Live portfolio back above the paper bar',
            bot: botRef(bot.cfg),
            portfolio: name(c.wallet),
            changes: [{ label: 'Paper bar', from: 'Below', to: 'Clears' }],
            notes: ['Its paper twin clears the promotion bar again.'],
          }),
        );
        continue;
      }
      log.warn(`[${bot.cfg.label}] live target ${plain} fell below the paper bar: ${g.join(', ')}`);
      let action = 'Still copied. Pause or remove it on the Pipeline page (Live card) if you agree.';
      let status: { from: string; to: string } | null = null;
      if (bot.cfg.targetWatch === 'pause') {
        const reason = `target watch: paper twin below the bar (${g.join(', ')})`;
        const id = this.store.enqueueControl('target-watch', 'live_pause', { ...target, reason });
        this.syncRegistry();
        const done = this.store.getControl(id);
        action =
          done?.status === 'applied'
            ? 'Paused: no new buys from it; its gates and open positions are kept. Resume it from the dashboard (Telegram confirmation).'
            : `Not paused: ${done?.result ?? 'not applied yet'}.`;
        if (done?.status === 'applied') status = { from: 'Active', to: 'Paused' };
      } else if (bot.cfg.targetWatch === 'remove') {
        const reason = `target watch: paper twin below the bar (${g.join(', ')})`;
        const id = this.store.enqueueControl('target-watch', 'live_remove', { ...target, reason });
        this.syncRegistry();
        const done = this.store.getControl(id);
        action = done?.status === 'applied' ? 'Removed from the bot: no new buys from it; its open positions are held.' : `Not removed: ${done?.result ?? 'not applied yet'}.`;
        if (done?.status === 'applied') status = { from: 'Active', to: 'Removed' };
      }
      await this.notifier.send(
        renderNotice({
          icon: '⚠️',
          title: 'Live portfolio below the paper bar',
          bot: botRef(bot.cfg),
          portfolio: name(c.wallet),
          changes: [{ label: 'Paper bar', from: 'Clears', to: 'Below' }, ...(status ? [{ label: 'Status', ...status }] : [])],
          fields: [{ label: 'Missing', value: g.join(', ') }],
          notes: [action],
        }),
      );
    }
  }

  /**
   * Put a confirmed live target change into the running bot: its config (as
   * at boot, see applyLiveOverlay), its wallet set, the live prewarm list,
   * the chain feed and the single polynode subscription.
   */
  private setLiveTarget(
    id: number,
    wallet: string,
    category: MarketCategory | null,
    change: { gates: TargetSettings; label: string } | null,
  ): void {
    const bot = this.find(id);
    if (!bot || bot.cfg.paper) throw new Error(`bot ${id} is not a live bot`);
    setTargetInConfig(this.cfg, bot.cfg, wallet, category, change);
    if (change) {
      bot.wallets.add(wallet);
      this.store.ensureLivePortfolio(id, wallet, category ?? '');
    } else if (!bot.cfg.wallets.includes(wallet)) {
      // Its last portfolio went: the wallet leaves the feeds. A wallet still
      // copied in its other category stays on them (one subscription per wallet).
      bot.wallets.delete(wallet);
    }
    this.liveWallets.clear();
    for (const b of this.bots) if (!b.cfg.paper) for (const w of b.wallets) this.liveWallets.add(w);
    this.refreshPolynode();
    this.refreshFeeds();
    const what = `${change?.label || wallet}${category ? ` (${category})` : ''}`;
    log.warn(
      `[${bot.cfg.label}] live target ${change ? `set: ${what}` : `removed: ${what}`} · now ${livePortfolios(bot.cfg, this.cfg.marketScope).length} portfolio(s) on ${bot.wallets.size} wallet(s)`,
    );
  }

  /** polynode follows the live block's wallets as they are now - on its one socket. */
  private refreshPolynode(): void {
    const wallets = this.polynodeWalletsOf(this.cfg);
    this.polynodeWallets.clear();
    for (const w of wallets) this.polynodeWallets.add(w);
    if (!this.polynode) {
      if (!this.cfg.polynodeApiKey || wallets.length === 0) return;
      this.polynode = new PolynodeWatcher(this.cfg.polynodeApiKey, wallets, (signal) => this.onPolynodeSignal(signal));
      if (this.modules.copy && this.feeds.some((f) => f.watcher.isRunning)) {
        this.polynode.start();
        this.polynodeStartedAt = Date.now();
      }
      return;
    }
    if (this.polynode.setWallets(wallets)) {
      this.polynodeStartedAt = Date.now();
      log.info(`polynode now watches ${wallets.length} wallet(s) - resubscribed on the same connection`);
    }
  }

  /**
   * Start the weekly review (with --apply) as its own process, for the
   * dashboard's "run review now". It takes an hour or two and only reads
   * public data, so it runs beside the bot, never inside it; its paper actions
   * come back through the queue like the scheduled run's. Its own lock
   * (review_running) stops a second run, whoever starts it. Started through
   * spawnOrphan so a bot restart does not kill it (see orphan.ts).
   */
  /**
   * At boot: a review whose process is gone but whose lock is still set was
   * killed before it finished (its failure handler clears the lock and alerts
   * on its own), so nobody was told. Says so once, and drops the lock.
   */
  reportInterruptedReview(): void {
    const lock = takeAbandonedReviewLock(this.store);
    if (!lock) return;
    // The lock names who started the run but not its kind, so the title stays neutral.
    const line = `the ${lock.category ?? 'esports'} review started ${formatDateTime(lock.startedAt)} (${lock.actor}) stopped before it finished - its process is gone and no report was written`;
    log.warn(line);
    void this.notifier.send(
      renderNotice({
        icon: '⚠️',
        title: 'Review interrupted',
        changes: [{ label: 'Status', from: 'Running', to: 'Stopped (no report)' }],
        fields: [
          { label: 'Category', value: categoryName(lock.category ?? 'esports') },
          { label: 'Started', value: `${formatDateTime(lock.startedAt)} by ${actorName(lock.actor)}` },
        ],
        notes: ['Its process is gone and no report was written. Run it again from Pipeline → Review.'],
      }),
    );
  }

  private startReview(actor: string, category: 'esports' | 'sports'): ControlOutcome {
    const root = process.cwd();
    const tsx = join(root, '..', '..', 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const script = join(root, 'src', 'scripts', 'weekly-review.ts');
    if (!existsSync(tsx) || !existsSync(script)) return { status: 'rejected', result: `cannot find tsx or the review script under ${root}` };
    const log = openSync(join(this.cfg.logDir, 'review-manual.log'), 'a');
    try {
      // The bot's own trust flag (pm2 node_args) - the review talks to the same hosts.
      const node = process.execArgv.filter((a) => a === '--use-system-ca');
      spawnOrphan(process.execPath, [...node, tsx, script, '--apply', '--telegram', `--category=${category}`, `--actor=${actor}`], {
        cwd: root,
        stdout: log,
      });
      return {
        status: 'applied',
        result: `${category} review started - results in about 1-2 hours, log: review-manual.log`,
        notice: {
          icon: '🔎',
          title: 'Review started',
          changes: [{ label: 'Status', from: 'Idle', to: 'Running' }],
          fields: [
            { label: 'Category', value: categoryName(category) },
            { label: 'Expected', value: 'results in about 1-2 hours' },
          ],
          footer: actorName(actor),
        },
      };
    } finally {
      closeSync(log);
    }
  }

  /** New registry rows become bots; changed gates are taken over in place. */
  private loadAutoBots(): void {
    for (const row of this.store.listAutoBots()) {
      const existing = this.find(row.id);
      if (!existing) {
        let bot: CopyBotConfig;
        try {
          bot = autoBotConfig(row);
        } catch (err) {
          log.warn(`registry bot ${row.id} skipped: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        this.addBot(bot);
        continue;
      }
      // The copier reads its gates from this object on every signal.
      const c = existing.cfg as { -readonly [K in keyof CopyBotConfig]: CopyBotConfig[K] };
      if (c.minCopyUsd !== row.minCopyUsd || c.maxSlippageCents !== row.maxSlippageCents) {
        log.info(`[${c.label}] gates ${c.minCopyUsd}/${c.maxSlippageCents}¢ → ${row.minCopyUsd}/${row.maxSlippageCents}¢ (registry)`);
        c.minCopyUsd = row.minCopyUsd;
        c.maxSlippageCents = row.maxSlippageCents;
      }
      let fresh: CopyBotConfig;
      try {
        fresh = autoBotConfig(row);
      } catch (err) {
        log.warn(`registry bot ${row.id} not updated: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      // Its own max price, or back to the shared one when cleared.
      const maxBuy = fresh.maxBuyPrice;
      if (c.maxBuyPrice !== maxBuy) {
        log.info(`[${c.label}] max buy price ${Math.round(c.maxBuyPrice * 100)}¢ → ${Math.round(maxBuy * 100)}¢ (registry)`);
        c.maxBuyPrice = maxBuy;
      }
      // Its own market filter (set_markets, or synced from its live portfolio).
      if (!sameMarketFilter(c.markets, fresh.markets)) {
        const show = (f: CopyBotConfig['markets']) => (f ? formatMarketFilter(f) : 'all');
        log.info(`[${c.label}] markets ${show(c.markets)} → ${show(fresh.markets)} (registry)`);
        c.markets = fresh.markets;
      }
      // Its own entry timing (entry-timing.ts; synced from a live timing:
      // portfolio). Until 2026-11-20 pregame_only was read only when a bot was
      // first loaded, so a change waited for a restart.
      if (c.pregameOnly !== fresh.pregameOnly || c.inplayOnly !== fresh.inplayOnly) {
        log.info(`[${c.label}] timing ${botTiming(c)} → ${botTiming(fresh)} (registry)`);
        c.pregameOnly = fresh.pregameOnly;
        c.inplayOnly = fresh.inplayOnly;
      }
      // Its own league filter (league-filter.ts; synced from a live leagues: portfolio).
      if (!sameLeagueFilter(c.leagues, fresh.leagues)) {
        const show = (f: CopyBotConfig['leagues']) => (f ? formatLeagueFilter(f) : 'all');
        log.info(`[${c.label}] leagues ${show(c.leagues)} → ${show(fresh.leagues)} (registry)`);
        c.leagues = fresh.leagues;
      }
      c.enabled = row.status === 'active';
    }
    this.refreshFeeds();
  }

  /** Register a bot built after boot. Paper only - live bots never arrive this way. */
  private addBot(bot: CopyBotConfig): void {
    if (!bot.paper) throw new Error(`bot ${bot.id} is live - the registry only adds paper bots`);
    this.bots.push(this.buildRuntime(bot, false));
    // Kept in the config too: promotion twins, the startup roster and the
    // maintenance gate on copyWallets all read it.
    if (!this.cfg.copyBots.some((b) => b.id === bot.id)) this.cfg.copyBots.push(bot);
    for (const w of bot.wallets) {
      if (!this.cfg.copyWallets.includes(w)) this.cfg.copyWallets.push(w);
      if (!this.cfg.walletAliases.has(w)) this.cfg.walletAliases.set(w, bot.label);
    }
    log.info(`[registry] ${bot.label} (bot ${bot.id}) loaded · ${bot.wallets.join(', ')} · min ${bot.minCopyUsd} / ${bot.maxSlippageCents}¢`);
  }

  /**
   * Point every chain feed at the wallets it should watch now. .env bots are
   * watched as at boot; an automatic bot only while it is active, so paused and
   * retired ones cost the Alchemy feed nothing. A URL seen for the first time
   * gets its own feed, started if the module is running.
   */
  private refreshFeeds(): void {
    const byUrl = new Map<string, Set<string>>();
    for (const b of this.bots) {
      const url = this.feedUrl(b.cfg);
      const set = byUrl.get(url) ?? new Set<string>();
      byUrl.set(url, set);
      if (autoRange(b.cfg.id) && !this.store.isModuleEnabled(`copy${b.cfg.id}`, b.cfg.enabled)) continue;
      for (const w of b.wallets) set.add(w);
    }
    const running = this.modules.copy && this.feeds.some((f) => f.watcher.isRunning);
    for (const [url, wallets] of byUrl) {
      const feed = this.feeds.find((f) => f.url === url);
      if (!feed) {
        const added: ChainFeed = {
          url,
          watcher: new OnChainWatcher(url, [...wallets], (signal) => this.onChainSignal(signal)),
          lastHealthy: true,
        };
        this.feeds.push(added);
        log.info(`[registry] new chain feed ${redactRpc(url)} · ${wallets.size} wallet(s)`);
        if (running) void this.startFeed(added);
        continue;
      }
      if (feed.watcher.setWallets([...wallets])) {
        log.info(`[registry] chain feed ${redactRpc(url)} now watches ${wallets.size} wallet(s)`);
        if (running && !feed.watcher.isRunning && wallets.size > 0) void this.startFeed(feed);
      }
    }
  }

  private async startFeed(feed: ChainFeed): Promise<void> {
    const check = await feed.watcher.verifyChain();
    if (!check.ok) {
      log.error(`chain feed ${redactRpc(feed.url)} refused: ${check.detail}`);
      return;
    }
    feed.watcher.start();
  }

  /** Construct-time half of the polynode wiring; called from the constructor. */
  private polynodeWalletsOf(cfg: Config): string[] {
    return [...new Set(cfg.copyBots.filter((b) => b.polynode).flatMap((b) => b.wallets.map((w) => w.toLowerCase())))];
  }

  /**
   * A chain report. Wallets also watched on polynode race it: in primary mode
   * a fill polynode already reported is dropped here; in shadow mode the
   * chain always acts and the race is only measured.
   */
  /**
   * Start a live target's buy lookups the moment the fill arrives, before the
   * serial queue reaches it: market metadata and the book run in parallel here
   * instead of one after the other in the handler (~250ms -> ~50ms on a new
   * market). Both are shared with the handler, so nothing is fetched twice.
   * Also warm each live placer's CLOB market-info cache: the first order on a
   * token otherwise pays two GETs inside createAndPost* (review §4.4 #6).
   */
  private prewarm(signal: CopySignal): void {
    if (signal.side !== 'BUY' || !this.liveWallets.has(signal.wallet.toLowerCase())) return;
    void this.resolveMarket(signal.tokenId).catch(() => undefined);
    prefetchBook(signal.tokenId);
    const warmed = new Set<OrderPlacer>();
    for (const bot of this.bots) {
      if (bot.cfg.paper || !bot.wallets.has(signal.wallet.toLowerCase())) continue;
      const placer = this.placers.get(bot.cfg.id);
      if (!placer || warmed.has(placer)) continue;
      warmed.add(placer);
      void placer.warmToken(signal.tokenId);
    }
  }

  private onChainSignal(signal: CopySignal): void {
    this.prewarm(signal);
    if (this.polynode && this.polynodeWallets.has(signal.wallet.toLowerCase())) {
      const owns = this.race.claim('chain', signal);
      if (this.cfg.polynodeMode === 'primary' && !owns) return;
    }
    this.enqueue(signal);
  }

  /** A polynode report: acted on only in primary mode, and only if it is first. */
  private onPolynodeSignal(signal: CopySignal): void {
    this.prewarm(signal);
    const owns = this.race.claim('polynode', signal);
    if (this.cfg.polynodeMode === 'primary' && owns) this.enqueue(signal);
  }

  /**
   * Book a delayed live buy once its background confirmation answers, and
   * report it as the fill (or the miss) it turned out to be. Still unconfirmed
   * after the wait is left to the reconciliation sweep, as before.
   */
  private settleDelayedSafe(orderId: string, outcome: OrderOutcome, attempt = 0): void {
    this.settleDelayed(orderId, outcome, attempt).catch((err) => log.warn('could not book a delayed order', err));
  }

  private async settleDelayed(orderId: string, outcome: OrderOutcome, attempt: number): Promise<void> {
    const row = this.store.findUnconfirmedByOrder(orderId);
    if (!row) {
      // Not booked yet - the copier records the row as soon as the POST returns
      // - or already settled by the sweep.
      if (attempt < 5 && this.pendingOrders.has(orderId)) {
        setTimeout(() => this.settleDelayedSafe(orderId, outcome, attempt + 1), 400).unref?.();
      } else {
        this.pendingOrders.delete(orderId);
      }
      return;
    }
    const ctx = this.pendingOrders.get(orderId);
    this.pendingOrders.delete(orderId);
    if (outcome.unconfirmed) return;
    const bot = ctx?.bot ?? this.find(row.bot);

    if (outcome.ok && (outcome.shares ?? 0) > 0) {
      const shares = outcome.shares as number;
      const price = outcome.price ?? row.fillPrice;
      const fee = await this.liveFee(row.tokenId, shares, price);
      const usd = price * shares + fee;
      if (!this.store.confirmUnconfirmed(row.id, { fillPrice: price, usd, shares, detail: outcome.detail, fee })) return;
      if (bot && ctx) {
        const slip = (price - ctx.signal.price) * 100;
        void this.recordDecision(bot, {
          action: 'filled',
          reason: `bought at ${(price * 100).toFixed(1)}¢ (slip ${slip.toFixed(1)}¢) after a delayed accept`,
          signal: ctx.signal,
          fillPrice: price,
          shares,
          usd,
          latencyMs: Date.now() - ctx.signal.seenAt,
        }).catch((err) => log.warn('could not report a delayed fill', err));
      }
      return;
    }

    const botCfg = bot?.cfg;
    const note = botCfg ? limitNote(botCfg, row.sourceWallet, row.fillPrice, row.sourcePrice) : '';
    const released = this.store.failUnconfirmed(row.id, outcome.detail + note);
    if (released) {
      this.store.releaseEntry(released.bot, released.tokenId, released.paper, released.sourceWallet);
      this.store.releaseEntry(released.bot, released.tokenId, released.paper, '');
    }
    if (bot && ctx) {
      void this.recordDecision(bot, { action: 'failed', reason: outcome.detail, signal: ctx.signal, latencyMs: Date.now() - ctx.signal.seenAt })
        .catch((err) => log.warn('could not report a delayed miss', err));
    }
  }

  private feedUrl(bot: CopyBotConfig): string {
    return bot.rpcUrl ?? this.cfg.polygonRpcUrl;
  }

  /** Labels of the bots a feed serves, for the operator messages about it. */
  private feedBots(feed: ChainFeed): string {
    const on = this.bots.filter((b) => this.feedUrl(b.cfg) === feed.url);
    const live = on.filter((b) => !b.cfg.paper).map((b) => botRef(b.cfg));
    const paper = on.length - live.length;
    return [...live, ...(paper > 0 ? [`${paper} paper bot${paper === 1 ? '' : 's'}`] : [])].join(', ') || 'none';
  }

  /** Every configured bot, for status and per-bot commands. */
  get roster(): BotRuntime[] {
    return this.bots;
  }

  /**
   * Chain + polynode up/down for the short `/status`. Counts only — the
   * dashboard holds per-bot books, and a blind feed is the thing Telegram still
   * needs to surface at a glance.
   */
  feedsHealth(): {
    chain: { up: number; total: number };
    polynode: { state: 'off' | 'up' | 'down' | 'opening'; mode: 'shadow' | 'primary' } | null;
  } {
    const up = this.feeds.filter((f) => f.watcher.health().healthy).length;
    let polynode: { state: 'off' | 'up' | 'down' | 'opening'; mode: 'shadow' | 'primary' } | null = null;
    if (this.polynode || this.polynodeWallets.size > 0) {
      if (!this.polynode) {
        polynode = { state: 'off', mode: this.cfg.polynodeMode };
      } else {
        const h = this.polynode.health();
        const opening = !h.connected && Date.now() - this.polynodeStartedAt < 30_000;
        polynode = {
          // healthy (not merely connected): an open-but-silent socket is down.
          state: h.healthy ? 'up' : opening ? 'opening' : 'down',
          mode: this.cfg.polynodeMode,
        };
      }
    }
    return { chain: { up, total: this.feeds.length }, polynode };
  }

  /** Record when the sweep timer fires next - called after each sweep finishes. */
  noteNextSweep(at: number): void {
    this.nextSweepAt = at;
  }

  /**
   * The settlement sweep's schedule, for the dashboard's countdown ring.
   *
   * `nextAt` only moves forward once a sweep has finished and its results are
   * in the book, so a dashboard that sees a past `nextAt` knows the sweep is
   * still running and keeps waiting for the push that follows it.
   */
  get settleSchedule(): { lastAt: number; nextAt: number; intervalMs: number } {
    return { lastAt: this.lastSettleAt, nextAt: this.nextSweepAt, intervalMs: this.cfg.copySettleIntervalMs };
  }

  find(id: number): BotRuntime | undefined {
    return this.bots.find((b) => b.cfg.id === id);
  }

  /**
   * Is this bot running? The copy module's own switch gates all of them, and
   * each bot then has its own, so `/copy off` stops everything while
   * `/copy2 off` stops only the one.
   */
  isEnabled(bot: BotRuntime): boolean {
    return this.modules.copy && this.store.isModuleEnabled(`copy${bot.cfg.id}`, bot.cfg.enabled);
  }

  setEnabled(bot: BotRuntime, on: boolean): void {
    this.store.setModuleEnabled(`copy${bot.cfg.id}`, on);
  }

  isNotifyEnabled(bot: BotRuntime): boolean {
    return shouldCopyNotify(this.modules, this.store, bot.cfg.id, bot.cfg.paper);
  }

  setNotifyEnabled(bot: BotRuntime, on: boolean): void {
    this.store.setModuleEnabled(copyNotifyBotKey(bot.cfg.id), on);
  }

  /**
   * Bring the chain feeds up, verifying each endpoint first.
   *
   * Safe to call repeatedly - a feed already running is skipped - which is what
   * lets `/copy on` reach it after a boot with copy off or after `/kill`.
   * Without that the module would report itself enabled while nothing was
   * actually listening. A feed whose endpoint fails verification stays down on
   * its own; the bots on the other feeds start regardless.
   */
  async start(): Promise<void> {
    if (this.bots.length === 0) {
      log.warn('no copy bots configured - set COPY1_WALLETS (or COPY_WALLETS) to enable copying');
      return;
    }
    if (this.polynode && !this.polynode.isRunning) {
      this.polynode.start();
      this.polynodeStartedAt = Date.now();
      log.info(
        `polynode ${this.cfg.polynodeMode} · ${this.polynode.walletCount} wallet(s)` +
          (this.cfg.polynodeMode === 'shadow' ? ' - measured only, the chain acts' : ' - first feed to report a fill acts'),
      );
    }
    // Empty feeds (every bot on that URL paused) stay down on purpose - do not
    // verify or page them as COPY FEED DOWN (weather + off bilberry, 2026-11-12).
    const idle = this.feeds.filter((f) => !f.watcher.isRunning && f.watcher.watching.length > 0);
    if (idle.length === 0) return;

    const verified: ChainFeed[] = [];
    for (const feed of idle) {
      const chain = await feed.watcher.verifyChain();
      if (!chain.ok) {
        log.error(`${chain.detail} (${redactRpc(feed.url)})`);
        await this.notifier.send(
          renderNotice({
            icon: '⛔',
            title: 'Copy feed refused to start',
            fields: [
              { label: 'Why', value: chain.detail },
              { label: 'Feed', value: redactRpc(feed.url) },
              ...(this.feeds.length > 1 ? [{ label: 'Bots on it', value: this.feedBots(feed) }] : []),
            ],
            notes: ['The bots on this feed copy nothing until it starts.'],
          }),
        );
        continue;
      }
      log.info(`rpc verified: ${chain.detail} · ${feed.watcher.transport} · ${redactRpc(feed.url)}`);
      verified.push(feed);
    }
    if (verified.length === 0) return;

    // Can this host place a CLOB order? Only worth asking when something would
    // actually try. A truly API-blocked host reads every public endpoint
    // normally and 403s on orders alone — that is how two rejected orders were
    // recorded as fills before anyone knew why. The website geoblock flag also
    // covers frontend-only countries (IE/JP/NL/KR/MT) where the API still
    // accepts orders; those must not page as a hard block (Dublin VPS, 2026-11-12).
    if (this.bots.some((b) => !b.cfg.paper)) {
      const geo = await checkTradingAllowed();
      if (geo?.status === 'api_blocked') {
        const where = [geo.region, geo.country].filter(Boolean).join(', ') || 'this location';
        log.error(`TRADING BLOCKED: Polymarket refuses CLOB orders from ${where} — every live order will return 403`);
        await this.notifier.send(
          renderNotice({
            icon: '⛔',
            title: 'Live trading blocked',
            fields: [{ label: 'Server location', value: where }],
            notes: [
              'Polymarket does not accept orders from here: every live order will fail with HTTP 403.',
              'Market data, alerts and paper bots are unaffected.',
            ],
          }),
        );
      } else if (geo?.status === 'frontend_only') {
        const where = [geo.region, geo.country].filter(Boolean).join(', ') || 'this location';
        log.info(
          `geoblock: ${where} is close-only on the Polymarket website; CLOB API orders are still allowed`,
        );
      } else if (geo === null) {
        log.warn('could not check whether this host is allowed to trade - proceeding');
      }
    }

    // Ready before the first order: client import, API-key derivation and the
    // allowance sync took 0.7-2.6s on the first live order after each restart.
    for (const placer of new Set(this.placers.values())) {
      void placer
        .init()
        .then(() => log.info('order client ready'))
        .catch((err) => log.warn(`order client not ready yet - the first order retries: ${err instanceof Error ? err.message : String(err)}`));
    }
    for (const collateral of new Set(this.collaterals.values())) collateral.keepFresh();

    // A live bot with no credentials is disabled on its own rather than taking
    // the module down - the paper bots beside it have nothing to do with it.
    for (const b of this.bots) {
      if (!b.cfg.paper && !this.placers.has(b.cfg.id)) {
        log.error(
          `${b.cfg.label} is LIVE but COPY${b.cfg.id}_PRIVATE_KEY/COPY${b.cfg.id}_FUNDER ` +
            `(or shared COPY_PRIVATE_KEY/COPY_FUNDER) are missing - disabling it`,
        );
        this.setEnabled(b, false);
      }
    }

    for (const feed of verified) feed.watcher.start();
    const live = this.bots.filter((b) => !b.cfg.paper).length;
    if (live > 0 && !this.takeProfitTimer) {
      this.takeProfitTimer = setInterval(() => void this.takeProfitTick(), TAKE_PROFIT_INTERVAL_MS);
      this.takeProfitTimer.unref?.();
    }
    const accounts = new Set(
      this.bots.filter((b) => !b.cfg.paper && b.cfg.funder).map((b) => b.cfg.funder!.toLowerCase()),
    );
    log.info(
      `copy module started · ${this.bots.length} bot(s)` +
        `${live > 0 ? ` · ${live} LIVE across ${accounts.size} account(s)` : ' · all paper'}` +
        `${this.feeds.length > 1 ? ` · ${this.feeds.length} chain feeds` : ''}`,
    );
    for (const b of this.bots) {
      const account =
        b.cfg.paper || !b.cfg.funder
          ? ''
          : ` · funder ${b.cfg.funder.slice(0, 10)}…`;
      const bankrollNote = b.cfg.paper
        ? ` · bankroll ${b.cfg.paperStartBalance}`
        : // The ledger's own decision (livePerFunder), not a recount that includes switched-off slots.
          this.sharedAccountBots.has(b.cfg.id)
          ? ` · shared bankroll ${b.cfg.paperStartBalance}`
          : '';
      log.info(
        `  ${b.cfg.label} [${b.cfg.paper ? 'paper' : 'LIVE'}]: ${b.cfg.mode}${b.cfg.mode === 'consensus' ? ` (${b.cfg.consensusCount}+ of ${b.cfg.wallets.length})` : ''} · ` +
          `${b.cfg.wallets.length} wallet(s) · ${b.cfg.sizeUsd}/entry${bankrollNote}${account} · ` +
          `${b.cfg.scope ? `scope ${formatCopyScope(b.cfg.scope)} · ` : ''}` +
          `${b.cfg.rpcUrl ? `feed ${redactRpc(b.cfg.rpcUrl)} · ` : ''}` +
          `${this.isEnabled(b) ? 'on' : 'off'} · ${b.tradeLog.file}`,
      );
    }
    // Every restart restates which live targets went in below the paper bar
    // (see promotion.ts), so one added in a hurry is not forgotten.
    try {
      for (const c of checkLivePromotion(this.cfg, this.store)) {
        if (c.gaps.length > 0) log.warn(formatPromotion(c, (w) => walletLabel(w, this.cfg)));
      }
    } catch (err) {
      log.warn('could not check live targets against their paper twins', err);
    }
  }

  stop(): void {
    for (const feed of this.feeds) feed.watcher.stop();
    this.polynode?.stop();
    if (this.takeProfitTimer) clearInterval(this.takeProfitTimer);
    this.takeProfitTimer = null;
    log.info('copy module stopped');
  }

  /**
   * Serialise handling so the open-position and daily-spend gates see each
   * other's writes. A sweep across many maker orders arrives as a burst of
   * logs in one block; processing those concurrently would let several slip
   * past the same limit.
   *
   * Live wallets ride `liveQueue` so they never wait behind paper bots' book
   * reads on an unrelated signal (project review 2026-11-19 §4.4 #7).
   */
  private enqueue(signal: CopySignal): void {
    const live = this.liveWallets.has(signal.wallet.toLowerCase());
    const run = () => this.handle(signal);
    if (live) {
      this.liveQueue = this.liveQueue.then(run).catch((err) => log.error('copy handler failed', err));
    } else {
      this.queue = this.queue.then(run).catch((err) => log.error('copy handler failed', err));
    }
  }

  /** Wake from a Copier timer: flush due deferred entries on the right lane. */
  private enqueueDeferredFlush(bot: BotRuntime): void {
    const run = () => this.flushDeferredFor(bot);
    const onErr = (err: unknown) => log.error(`[${bot.cfg.label}] deferred flush failed`, err);
    if (bot.cfg.paper) this.queue = this.queue.then(run).catch(onErr);
    else this.liveQueue = this.liveQueue.then(run).catch(onErr);
  }

  private async flushDeferredFor(bot: BotRuntime): Promise<void> {
    if (!this.isEnabled(bot)) return;
    const decisions = await bot.copier.flushDeferred();
    for (const decision of decisions) {
      await this.recordDecision(bot, decision);
    }
  }

  private async handle(signal: CopySignal): Promise<void> {
    if (!this.modules.copy) return;

    // Exactly-once, before anything folds this fill into state. A reorg or a
    // resubscribe replays logs, and every delivery would otherwise be counted
    // again in the copied wallet's book. Claimed for the module rather than per
    // bot: the fill is one real-world event, and the source book it updates is
    // shared - what differs between bots is only what they DO about it.
    // polynode fills carry no log index (they are pending); their order hash
    // is the per-fill key, kept apart from the chain's so neither shadows the
    // other - which feed acts at all was settled by the race on arrival.
    //
    // Keyed by (tx, order hash) whenever the feed carries it - both do: each
    // order has one own log per transaction, so the key is the same whichever
    // feed reports it, and it is persisted. FeedRace's in-memory claim alone let
    // a restart between polynode's pending report and the chain log (~1.5s), or
    // a chain log later than its 30 min TTL, fold one fill in twice.
    const orderHash = signal.orderHash?.toLowerCase();
    const fillKey = orderHash
      ? `oh:${signal.txHash}:${orderHash}`
      : signal.feed === 'polynode'
        ? `pn:${signal.txHash}:${signal.tokenId}`
        : signal.txHash;
    if (signal.txHash && !this.store.claimFill(fillKey, orderHash || signal.feed === 'polynode' ? 0 : signal.logIndex)) {
      log.debug(`duplicate fill ${signal.txHash.slice(0, 12)}…#${signal.logIndex} ignored`);
      return;
    }
    // A dormant wallet's first fill is reported at once (in-memory check; live stays paused).
    this.dormancy.onFill(signal.wallet, signal);

    // Fold the fill into our picture of what the copied wallet holds - ONCE,
    // whatever the bots do next. This is a property of them, not of us, and
    // applying it per interested bot would multiply the denominator that a
    // proportional exit is measured against.
    const sourceHeld = this.store.applySourceFill(signal.tokenId, signal.side, signal.shares);
    // And per wallet: whether THIS target sold out of an outcome (EXIT_MODE=flip).
    this.store.applySourceWalletFill(signal.wallet, signal.tokenId, signal.side, signal.shares);

    // One wallet can feed several bots, and each decides independently - one
    // entering does not consume the signal for the others.
    const interested = this.bots.filter((b) => b.wallets.has(signal.wallet.toLowerCase()) && this.isEnabled(b));
    if (interested.length === 0) return;
    // Live bots first: slot 100 sat last in the roster, so every live order
    // waited behind its paper twins' book reads (55-240ms measured).
    interested.sort((a, b) => Number(a.cfg.paper) - Number(b.cfg.paper));

    for (const bot of interested) {
      await this.handleForBot(bot, signal, sourceHeld);
    }
  }

  private async handleForBot(bot: BotRuntime, signal: CopySignal, sourceHeld: number): Promise<void> {
    // A flip closes the old side first, so the new buy is gated with that cash back.
    for (const exit of await bot.copier.flipExits(signal)) await this.recordDecision(bot, exit);
    const decision = await bot.copier.handle(signal, sourceHeld);
    await this.recordDecision(bot, decision);
  }

  /**
   * Log / alert a decision already taken (live signal or deferred flush).
   */
  private async recordDecision(bot: BotRuntime, decision: CopyDecision): Promise<void> {
    const signal = decision.signal;
    const label = walletLabel(signal.wallet, this.cfg);
    const market = await this.resolveMarket(signal.tokenId);
    this.storeDecision(bot, decision, market);

    // A live buy accepted as delayed: its outcome arrives from the background
    // confirmation (settleDelayed), which reports it as the fill or the miss.
    if (decision.action === 'pending') {
      log.info(
        `[${bot.cfg.label}] PENDING ${label} BUY · ${decision.usd?.toFixed(2) ?? '?'} · ${decision.reason} · ` +
          `${decisionTiming(signal, decision.latencyMs)}`,
      );
      if (decision.orderId) this.pendingOrders.set(decision.orderId, { bot, signal });
      return;
    }

    if (decision.action === 'skipped' || decision.action === 'deferred') {
      const kind = decision.action === 'deferred' ? 'defer' : 'skip';
      log.info(`[${bot.cfg.label}] ${kind} ${label} ${signal.side} @ ${(signal.price * 100).toFixed(1)}¢ — ${decision.reason}`);
      bot.tradeLog.write({
        action: decision.action === 'deferred' ? 'DEFER' : 'SKIP',
        outcome: market?.outcome ?? '?',
        market: market?.title ?? signal.tokenId.slice(0, 20),
        price: decision.fillPrice,
        sourcePrice: signal.price,
        sourceShares: signal.shares,
        sourceUsd: signal.usd,
        sourceWallet: signal.wallet,
        tokenId: signal.tokenId,
        conditionId: market?.conditionId,
        eventSlug: market?.eventSlug,
        latencyMs: decision.latencyMs,
        detail: decision.reason,
      });
      return;
    }

    log.info(
      `[${bot.cfg.label}] ${decision.action.toUpperCase()} ${label} ${signal.side} · $${decision.usd?.toFixed(2) ?? '0'} · ` +
        `${decision.reason} · ${decisionTiming(signal, decision.latencyMs)}`,
    );

    // A live buy of a sell999 portfolio: its 99.9c sell goes up now, not on the next minute.
    if (!bot.cfg.paper && decision.action === 'filled' && signal.side === 'BUY' && gatesFor(bot.cfg, portfolioFor(bot.cfg, signal.wallet, market ? marketCategoryOf(market) : null) ?? signal.wallet).exitMode === 'sell999') {
      setTimeout(() => void this.takeProfitTick(), TAKE_PROFIT_AFTER_BUY_MS).unref?.();
    }

    // Reporting only, and deliberately off the critical section.
    //
    // The order is already placed by this point; what remains is a balance line
    // in the trade log and a message. Taking a snapshot to draw them means
    // pricing every open position - up to seventy of them, at 6 concurrent -
    // and this runs INSIDE the serialised queue, so it was costing the next
    // signal ~1.8s of a live bot's latency to render a paper bot's log line.
    void this.report(bot, decision, signal, market).catch((err) =>
      log.warn(`[${bot.cfg.label}] could not record the trade`, err),
    );
  }

  /**
   * Keep the decision for the dashboard's target cards (copy/decisions.ts). A
   * write that fails costs that card one line, never the signal queue.
   */
  private storeDecision(bot: BotRuntime, decision: CopyDecision, market: MarketMeta | null): void {
    const s = decision.signal;
    try {
      this.store.recordDecision({
        bot: bot.cfg.id,
        paper: bot.cfg.paper,
        // The token too: a flip exit answers the target's buy with a sell of the other side.
        fillKey: `${s.txHash}:${s.logIndex}:${s.tokenId}`,
        sourceWallet: s.wallet,
        // Target fill time (block) when the feed has it - for the card's clock.
        at: s.blockTimeMs ?? s.seenAt,
        // When we saw the signal (server clock). Latency stats must use this,
        // not `at`: chain blockTime is a median ~0.86 s later (review §4.4 #8).
        seenAt: s.seenAt,
        decidedAt: Date.now(),
        side: s.side,
        tokenId: s.tokenId,
        outcome: market?.outcome ?? '?',
        title: market?.title ?? '',
        eventSlug: market?.eventSlug ?? '',
        sourcePrice: s.price,
        sourceUsd: s.usd,
        action: decision.action,
        kind: decisionKind(decision),
        reason: decision.reason,
        price: decision.fillPrice ?? null,
        usd: decision.usd ?? null,
      });
    } catch (err) {
      log.debug(`[${bot.cfg.label}] could not store a decision`, err);
    }
  }

  /**
   * Draw the trade log line and the alert for a decision already acted on.
   *
   * Serialised per bot rather than globally, so one bot's slow book cannot
   * reorder another's log, and a burst of fills on the same bot still lands in
   * the order it happened.
   */
  private report(
    bot: BotRuntime,
    decision: CopyDecision,
    signal: CopySignal,
    market: MarketMeta | null,
  ): Promise<void> {
    bot.reportQueue = bot.reportQueue.then(() => this.writeReport(bot, decision, signal, market));
    return bot.reportQueue;
  }

  private async writeReport(
    bot: BotRuntime,
    decision: CopyDecision,
    signal: CopySignal,
    market: MarketMeta | null,
  ): Promise<void> {
    const snapshot = await bot.ledger.snapshot();
    bot.tradeLog.write(
      {
        action: decision.action === 'failed' ? 'FAIL' : signal.side === 'SELL' ? 'SELL' : 'BUY',
        outcome: market?.outcome ?? '?',
        market: market?.title ?? '',
        price: decision.fillPrice,
        shares: decision.shares,
        usd: decision.usd,
        cost: decision.realizedPnl !== undefined && decision.usd !== undefined
          ? decision.usd - decision.realizedPnl
          : undefined,
        realizedPnl: decision.realizedPnl,
        sourcePrice: signal.price,
        sourceShares: signal.shares,
        sourceUsd: signal.usd,
        sourceWallet: signal.wallet,
        tokenId: signal.tokenId,
        conditionId: market?.conditionId,
        eventSlug: market?.eventSlug,
        latencyMs: decision.latencyMs,
        detail: `${walletLabel(signal.wallet, this.cfg)} · ${decision.latencyMs}ms · ${decision.reason}`,
      },
      decision.action === 'failed' ? undefined : snapshot,
    );

    // NOT awaited. `send` resolves only once Telegram has actually taken the
    // message, and the channel accepts 20 a minute - so awaiting it here put
    // the whole serialised signal queue behind the alert budget. Fifteen paper
    // bots reporting fills could stall a LIVE bot's next entry for a minute,
    // by which time the slippage gate rejects it and the trade is simply
    // missed. Paper bots cost nothing in money and exactly as much as a live
    // one in alert budget, which is what made this bite at scale.
    if (this.isNotifyEnabled(bot)) {
      void this.notifier
        .send(this.render(bot, decision, snapshot, market))
        .catch((err) => log.warn('copy alert failed to send', err));
    }
  }

  /**
   * The real money behind a LIVE bot, for anything that would otherwise print
   * its configured bankroll.
   *
   * null for a paper bot, which HAS no real account, and null when the chain
   * cannot be read - a caller must say "unknown" rather than show a zero that
   * reads as an empty wallet.
   *
   * This is the funder's on-chain cash (possibly shared with other bots). The
   * bot's own P&L statement uses attributed cash from its trade book instead.
   */
  async liveCash(bot: BotRuntime): Promise<number | null> {
    if (bot.cfg.paper) return null;
    const collateral = this.collaterals.get(bot.cfg.id);
    if (!collateral) return null;
    return collateral.balance();
  }

  /** One bot's bankroll state, for /status and the periodic mark. */
  async snapshot(bot: BotRuntime): Promise<LedgerSnapshot> {
    return bot.ledger.snapshot();
  }

  /**
   * Periodic upkeep: book any positions whose markets have resolved, then mark
   * the rest to market.
   *
   * Without settlement a finished position sits at whatever the last bid was
   * forever, so the run never produces a final answer - which is the only
   * number a paper test exists to produce.
   *
   * The settlement sweep is paced by COPY_SETTLE_INTERVAL_MS rather than by
   * how often this is called, so the caller can tick as often as it likes
   * without turning every position into a gamma request each time.
   */
  maintain(force = false): Promise<void> {
    // One sweep at a time. A sweep longer than the tick (slow Gamma, the startup
    // backlog) let the next start a second settleResolved over the same
    // positions - both read a position before either booked it, so it could be
    // settled twice. A tick that finds one running joins it.
    this.maintaining ??= this.locked(() => this.maintainOnce(force)).finally(() => {
      this.maintaining = null;
    });
    return this.maintaining;
  }

  /** Run `fn` once the settlement sweep / take-profit before it is done. */
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.bookLock.then(fn, fn);
    this.bookLock = run.catch(() => undefined);
    return run;
  }

  /**
   * One take-profit sweep (copy/exit999.ts): book what the resting 99.9c sells
   * matched, post the ones now possible. At most one waits behind a running one.
   */
  takeProfitTick(): Promise<void> {
    if (this.takeProfitQueued || !this.bots.some((b) => !b.cfg.paper)) return Promise.resolve();
    this.takeProfitQueued = true;
    return this.locked(async () => {
      this.takeProfitQueued = false;
      await this.takeProfit.sweep(this.bots);
    }).catch((err) => log.warn('take-profit sweep failed', err));
  }

  private async maintainOnce(force: boolean): Promise<void> {
    if (this.cfg.copyWallets.length === 0) return;

    await this.reportHealth();

    // Deferred entries arm their own timers, but also flush here so a missed
    // wake (restart, clock skew) still clears within one mark tick - after
    // their markets are re-read, so a moved kickoff or a closed market is seen
    // within 5 minutes rather than only when the entry comes due.
    // On the serial queue, not beside it: a flush running concurrently with a
    // live signal could overshoot the daily and open-position gates by one.
    for (const bot of this.bots) {
      if (!this.isEnabled(bot) || bot.copier.deferredCount === 0) continue;
      this.queue = this.queue
        .then(async () => {
          for (const decision of await bot.copier.recheckDeferred()) await this.recordDecision(bot, decision);
        })
        .catch((err) => log.error(`[${bot.cfg.label}] deferred recheck failed`, err));
      this.enqueueDeferredFlush(bot);
    }

    const dueReconcile = force || Date.now() - this.lastReconcileAt >= RECONCILE_INTERVAL_MS;
    if (dueReconcile) {
      this.lastReconcileAt = Date.now();
      await this.reconcileUnconfirmed();
    }

    const dueHoldings = force || Date.now() - this.lastHoldingsSyncAt >= HOLDINGS_SYNC_INTERVAL_MS;
    const syncedBots = dueHoldings ? await this.syncManualExits() : new Set<number>();
    if (dueHoldings) this.lastHoldingsSyncAt = Date.now();

    // Slack, because lastSettleAt is stamped only after the health, reconcile
    // and holdings steps above have awaited the network: a timer firing every
    // interval then always found a few seconds LESS than the interval elapsed,
    // and the sweep ran on every other tick - every 10 minutes, not 5.
    const due = force || Date.now() - this.lastSettleAt >= this.cfg.copySettleIntervalMs - SETTLE_SLACK_MS;
    if (due) this.lastSettleAt = Date.now();
    const dueForMark = Date.now() - this.lastMarkAt >= MARK_INTERVAL_MS;
    if (dueForMark) this.lastMarkAt = Date.now();

    // Each bot settles and marks its own book; one bot's quiet day must not
    // suppress another's mark line.
    for (const bot of this.bots) {
      const settled = due ? await this.settleResolved(bot) : 0;
      const manual = syncedBots.has(bot.cfg.id);
      if (settled > 0 || manual || dueForMark) {
        const { snapshot, positions } = await bot.ledger.valuation();
        bot.tradeLog.writeSnapshot(
          snapshot,
          settled > 0 ? `${settled} settled` : manual ? 'manual exit' : 'mark-to-market',
          positions,
        );
      }
    }
    for (const b of this.bots) b.tradeLog.flush();
    // Right after the settlement sweep - when a live trade or a twin's closes.
    if (due) await this.guardLive();
    // Once a day (it gates itself), detached: ~150 wallets' balances take a
    // minute or two and must not hold up the next sweep.
    if (due) void this.dormancy.tick().catch((err) => log.error('dormancy check failed', err));
  }

  /**
   * Close live book rows the funder no longer holds (sold on Polymarket by hand).
   *
   * Paper is untouched — there is no on-chain book to compare. Shared funders
   * split the missing size across bots that still book the token. Resolved
   * markets are left for {@link settleResolved} so redemption pricing wins.
   */
  private async syncManualExits(): Promise<Set<number>> {
    const touched = new Set<number>();
    const byFunder = new Map<string, BotRuntime[]>();
    for (const bot of this.bots) {
      if (bot.cfg.paper || !bot.cfg.funder) continue;
      const f = bot.cfg.funder.toLowerCase();
      const list = byFunder.get(f) ?? [];
      list.push(bot);
      byFunder.set(f, list);
    }
    if (byFunder.size === 0) return touched;

    for (const [funder, bots] of byFunder) {
      let held: Map<string, number>;
      try {
        held = await fetchFunderHoldings(funder);
      } catch (err) {
        log.warn(`holdings sync skipped for ${shortAddress(funder)} — could not read positions`, err);
        continue;
      }

      let redeemed: Set<string> | null | undefined;
      let recentTrades: RawTrade[] | undefined;
      const loadTrades = async () => {
        if (!recentTrades) {
          recentTrades = await fetchTrades(funder, 80).catch(() => [] as RawTrade[]);
        }
        return recentTrades;
      };

      type OpenRow = { bot: BotRuntime; pos: ReturnType<Store['openPositions']>[number] };
      const byToken = new Map<string, OpenRow[]>();
      for (const bot of bots) {
        for (const pos of this.store.openPositions(bot.cfg.id, false)) {
          const list = byToken.get(pos.tokenId) ?? [];
          list.push({ bot, pos });
          byToken.set(pos.tokenId, list);
        }
      }

      // Our own 99.9c sells are booked by the take-profit from their order, not
      // read here as a sale on the site (that would book them twice).
      const resting = new Set(bots.flatMap((b) => this.store.openExitOrders(b.cfg.id).map((o) => o.tokenId)));
      for (const [tokenId, rows] of byToken) {
        if (resting.has(tokenId)) continue;
        const onChain = held.get(tokenId) ?? 0;
        const booked = rows.reduce((s, r) => s + r.pos.shares, 0);
        if (onChain >= booked - HOLDINGS_DUST) continue;
        // Just bought: the positions list has not caught up with the fill yet.
        const last = this.store.lastLiveBuy(rows.map((r) => r.bot.cfg.id), tokenId);
        if (Date.now() - last.at < MANUAL_EXIT_GRACE_MS) continue;

        try {
          if (await fetchResolution(tokenId)) continue;
        } catch {
          // Ambiguous resolution must not invent a manual exit.
          continue;
        }
        // Gamma lags auto-redemption by minutes; the account's own REDEEM says
        // the position settled. Left open here, the settlement sweep books the
        // real result once Gamma catches up. An unreadable feed is ambiguous too.
        redeemed ??= await fetchRedeemedConditions(funder);
        if (redeemed === null || redeemed.has(rows[0]!.pos.conditionId.toLowerCase())) continue;

        // Only what the account's own history shows it sold is a manual exit;
        // an unreadable history (loadTrades gives []) shows nothing, so books nothing.
        const trades = await loadTrades();
        const sold = unbookedSales(trades, tokenId, last.at, last.soldSince);
        if (sold <= HOLDINGS_DUST) {
          log.debug(`holdings: ${shortAddress(funder)} shows ${(booked - onChain).toFixed(2)} sh short on ${tokenId.slice(0, 12)}… with no sale in its history - not booked`);
          continue;
        }
        const cuts = allocateMissingShares(
          rows.map((r) => ({ botId: r.bot.cfg.id, shares: r.pos.shares })),
          Math.max(onChain, booked - sold),
        );
        if (cuts.length === 0) continue;

        const priced = await estimateManualExitPrice(funder, tokenId, trades);
        for (const cut of cuts) {
          const row = rows.find((r) => r.bot.cfg.id === cut.botId);
          if (!row) continue;
          const price = priced?.price ?? row.pos.entryPrice;
          const source = priced?.source ?? 'entry';
          const fee = await this.liveFee(tokenId, cut.sellShares, price);
          this.bookManualExit(row.bot, row.pos, cut.sellShares, price, source, fee);
          touched.add(row.bot.cfg.id);
        }
      }
    }
    return touched;
  }

  /** Book a SELL the exchange already did — accounting only, no order placed. */
  private bookManualExit(
    bot: BotRuntime,
    pos: ReturnType<Store['openPositions']>[number],
    sellShares: number,
    price: number,
    priceSource: string,
    fee: number,
  ): void {
    const fraction = Math.min(1, sellShares / pos.shares);
    const costSold = pos.cost * fraction;
    // A sale on the site pays the taker fee out of its proceeds, like ours.
    const proceeds = price * sellShares - fee;
    const pnl = proceeds - costSold;
    const detail =
      `manual exit · off-book · ${priceSource} ${(price * 100).toFixed(1)}¢ · ` +
      `${pnl >= 0 ? '+' : '−'}$${Math.abs(pnl).toFixed(2)}`;

    bot.ledger.credit(proceeds);
    this.store.recordCopy({
      bot: bot.cfg.id,
      tokenId: pos.tokenId,
      conditionId: pos.conditionId,
      outcome: pos.outcome,
      title: pos.title,
      eventSlug: pos.eventSlug,
      sourceWallet: 'manual',
      side: 'SELL',
      sourcePrice: price,
      fillPrice: price,
      usd: proceeds,
      shares: sellShares,
      paper: false,
      status: 'filled',
      detail,
      fee,
    });

    log.info(
      `[${bot.cfg.label}] manual exit ${pos.outcome} · ${sellShares.toFixed(2)} sh @ ` +
        `${(price * 100).toFixed(1)}¢ · ${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)}`,
    );

    bot.reportQueue = bot.reportQueue
      .then(async () => {
        const snap = await bot.ledger.snapshot();
        bot.tradeLog.write(
          {
            action: 'SELL',
            outcome: pos.outcome,
            market: pos.title,
            price,
            shares: sellShares,
            usd: proceeds,
            cost: costSold,
            realizedPnl: pnl,
            tokenId: pos.tokenId,
            conditionId: pos.conditionId,
            eventSlug: pos.eventSlug,
            detail,
          },
          snap,
        );
        if (this.isNotifyEnabled(bot)) {
          const money = (v: number) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;
          const url = eventUrl(pos.eventSlug);
          await this.notifier.send(
            [
              `🖐️ <b>MANUAL EXIT DETECTED</b> <i>· ${escapeHtml(botName(bot.cfg))}</i>`,
              '',
              ...(pos.title ? [escapeHtml(pos.title), ''] : []),
              `<b>Outcome:</b> ${escapeHtml(pos.outcome)}`,
              `<b>Closed:</b> ${sellShares.toFixed(2)} sh @ ${(price * 100).toFixed(1)}¢ = $${proceeds.toFixed(2)}`,
              `<b>Result:</b> ${money(pnl)} <i>(priced from ${escapeHtml(priceSource)})</i>`,
              ...(url ? ['', `📈 <a href="${url}">View market</a>`] : []),
            ].join('\n'),
          );
        }
      })
      .catch((err) => log.warn('manual-exit report failed', err));
  }

  /**
   * Read back live orders that were accepted as "delayed" but not confirmed in
   * time. Confirmed fills are booked; terminal misses release the entry claim.
   */
  private async reconcileUnconfirmed(): Promise<void> {
    // Past the window nothing reads a row again, so it would hold its entry
    // claim forever (bot 10 had 16 such rows from 2026-09). Fail and release.
    for (const old of this.store.listExpiredUnconfirmed(UNCONFIRMED_MAX_AGE_MS)) {
      const released = this.store.failUnconfirmed(old.id, 'never confirmed within the reconciliation window');
      if (released) {
        this.store.releaseEntry(released.bot, released.tokenId, released.paper, released.sourceWallet);
        this.store.releaseEntry(released.bot, released.tokenId, released.paper, '');
        log.info(`[bot ${old.bot}] unconfirmed order ${(old.orderId ?? '').slice(0, 12)}… expired -> failed`);
      }
    }

    const rows = this.store.listUnconfirmed(UNCONFIRMED_MAX_AGE_MS);
    if (rows.length === 0) return;

    const settled = new Set<number>();
    let accountTrades: Map<string, Awaited<ReturnType<typeof fetchTrades>>> | null = null;
    for (const row of rows) {
      if (settled.has(row.id)) continue;
      const placer = this.placers.get(row.bot);
      if (!placer) continue;

      let result: OrderOutcome;
      try {
        // No order id: the POST got no answer, so there is nothing to read back.
        result = row.orderId
          ? await placer.reconcileOrder(row.orderId, row.fillPrice, row.usd)
          : { ok: false, unconfirmed: true, detail: 'order POST got no answer' };
      } catch (err) {
        log.warn(`reconcile read failed for order ${(row.orderId ?? '(no id)').slice(0, 12)}…`, err);
        continue;
      }

      if (result.ok && result.shares !== undefined && result.shares > 0) {
        const gotPrice = result.price ?? row.fillPrice;
        const fee = await this.liveFee(row.tokenId, result.shares, gotPrice);
        const gotUsd = (result.usdSent ?? gotPrice * result.shares) + fee;
        if (
          this.store.confirmUnconfirmed(row.id, {
            fillPrice: gotPrice,
            usd: gotUsd,
            shares: result.shares,
            detail: result.detail,
            fee,
          })
        ) {
          log.info(
            `[bot ${row.bot}] reconciled ${row.outcome} · ${result.shares.toFixed(2)} sh @ ${(gotPrice * 100).toFixed(1)}¢`,
          );
        }
        continue;
      }

      let detail = result.detail;
      if (result.unconfirmed) {
        if (Date.now() - row.createdAt < ACCOUNT_CHECK_AFTER_MS) continue;
        const funder = this.find(row.bot)?.cfg.funder;
        if (!funder) continue;
        let trades: Awaited<ReturnType<typeof fetchTrades>>;
        try {
          accountTrades ??= new Map();
          trades = accountTrades.get(funder) ?? (await fetchTrades(funder, 100));
          accountTrades.set(funder, trades);
        } catch (err) {
          log.warn(`account-trade check failed for order ${(row.orderId ?? '(no id)').slice(0, 12)}…`, err);
          continue;
        }
        // Other live buys of this token in the same window make the account's
        // trades unattributable per order: settle the group together.
        const group = this.store.liveBuysBetween(
          row.bot,
          row.tokenId,
          row.createdAt - ACCOUNT_MATCH_WINDOW_MS,
          row.createdAt + ACCOUNT_MATCH_WINDOW_MS,
        );
        if (group.length > 1) {
          if (group.some((g) => g.status === 'unconfirmed' && Date.now() - g.createdAt < ACCOUNT_CHECK_AFTER_MS)) continue;
          for (const [id, got] of settleGroupFromAccountTrades(group, row.tokenId, trades)) {
            settled.add(id);
            if (got.filled) {
              const fee = await this.liveFee(row.tokenId, got.shares, got.price);
              this.store.confirmUnconfirmed(id, {
                fillPrice: got.price,
                usd: got.usd + fee,
                fee,
                shares: got.shares,
                detail: `filled ${got.shares.toFixed(2)} sh per the account's trades (shared with ${group.length - 1} other buy(s) of this outcome)`,
              });
              log.info(`[bot ${row.bot}] reconciled ${row.outcome} from account trades (grouped) · ${got.shares.toFixed(2)} sh`);
            } else {
              const released = this.store.failUnconfirmed(id, 'the account bought nothing beyond the other orders of this outcome');
              if (released) {
                this.store.releaseEntry(released.bot, released.tokenId, released.paper, released.sourceWallet);
                this.store.releaseEntry(released.bot, released.tokenId, released.paper, '');
              }
            }
          }
          continue;
        }
        const account = settleFromAccountTrades(row, trades);
        if (account.filled) {
          const fee = await this.liveFee(row.tokenId, account.shares, account.price);
          if (
            this.store.confirmUnconfirmed(row.id, {
              fillPrice: account.price,
              usd: account.usd + fee,
              fee,
              shares: account.shares,
              detail: `filled ${account.shares.toFixed(2)} sh per the account's trades (order unreadable on the exchange)`,
            })
          ) {
            log.info(
              `[bot ${row.bot}] reconciled ${row.outcome} from account trades · ` +
                `${account.shares.toFixed(2)} sh @ ${(account.price * 100).toFixed(1)}¢`,
            );
          }
          continue;
        }
        detail = 'order not confirmed on the exchange and the account bought nothing on it - the delayed order expired unmatched';
      }

      const cfgOf = this.find(row.bot)?.cfg;
      const released = this.store.failUnconfirmed(
        row.id,
        detail + (cfgOf ? limitNote(cfgOf, row.sourceWallet, row.fillPrice, row.sourcePrice) : ''),
      );
      if (released) {
        // Release exactly the claim this order made: the target's own, or the
        // bot-wide '' claim of a consensus bot. Releasing both is harmless -
        // only one of them exists.
        this.store.releaseEntry(released.bot, released.tokenId, released.paper, released.sourceWallet);
        this.store.releaseEntry(released.bot, released.tokenId, released.paper, '');
        log.info(`[bot ${row.bot}] unconfirmed order ${(row.orderId ?? '(no id)').slice(0, 12)}… -> failed: ${detail}`);
      }
    }
  }

  /**
   * Wait for in-flight trade reporting to finish.
   *
   * Reporting is deliberately off the signal queue, which means a fill's log
   * line and alert can still be pending when a shutdown starts. The order
   * itself is already placed and already in the database - what would be lost
   * is the record of it, which is the thing a paper run exists to produce.
   * Bounded, because a hung book request must not stop the process exiting.
   */
  async drainReports(timeoutMs = 5_000): Promise<void> {
    const pending = Promise.all(this.bots.map((b) => b.reportQueue.catch(() => undefined)));
    let timer: NodeJS.Timeout | undefined;
    const expiry = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    try {
      if ((await Promise.race([pending.then(() => 'done' as const), expiry])) === 'timeout') {
        log.warn('gave up waiting for trade reporting to finish');
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Emit any collapsed skip lines. Called on shutdown so none are lost. */
  flushLog(): void {
    for (const b of this.bots) b.tradeLog.flush();
  }

  /** What a reset would discard, for the confirmation prompt. */
  resetPreview(bot: BotRuntime): { positions: number; closed: number; startBalance: number; realized: number } {
    return {
      positions: this.store.openPositions(bot.cfg.id, bot.cfg.paper).length,
      closed: this.store.closedTrades(bot.cfg.id, bot.cfg.paper).length,
      startBalance: this.store.getPaperStart(bot.cfg.id, bot.cfg.paperStartBalance),
      realized: this.store.realizedPnl(bot.cfg.id, bot.cfg.paper),
    };
  }

  /**
   * Start a new paper run.
   *
   * The closing numbers of the run being discarded are read first and reported
   * back, because a reset is the one moment that record is about to stop
   * existing and it is usually the reason the reset is being done.
   */
  async resetPaper(bot: BotRuntime, to: number): Promise<string> {
    const before = this.resetPreview(bot);
    const cleared = bot.ledger.reset(to);
    bot.tradeLog.startNewRun({
      botId: bot.cfg.id,
      label: bot.cfg.label,
      paper: bot.cfg.paper,
      mode: bot.cfg.mode,
      sizeUsd: bot.cfg.sizeUsd,
      exitMode: bot.cfg.exitMode,
      wallets: bot.cfg.wallets,
      startBalance: to,
    });
    bot.tradeLog.writeSnapshot(await bot.ledger.snapshot(), `reset to ${to.toFixed(2)}`);

    return [
      `♻️ <b>PAPER RUN RESET — ${escapeHtml(botName(bot.cfg))}</b>`,
      '',
      '<b>Previous run — final</b>',
      `Realised P&amp;L: ${before.realized >= 0 ? '+' : '-'}$${Math.abs(before.realized).toFixed(2)} ` +
        `<i>(from $${before.startBalance.toFixed(2)})</i>`,
      `${before.closed} closed trade${before.closed === 1 ? '' : 's'} · ` +
        `${before.positions} open position${before.positions === 1 ? '' : 's'} discarded`,
      '',
      '<b>New run</b>',
      `Bankroll: $${to.toFixed(2)} · realised $0.00 · no positions · running age reset`,
      `${cleared.entries} outcome${cleared.entries === 1 ? '' : 's'} released for re-entry`,
      '',
      '<i>P&amp;L, win rate, staked, entries, daily chart and trade history cleared.</i>',
    ].join('\n');
  }

  /**
   * polynode up/down to the channel, and an hourly race summary to the log:
   * how many fills both feeds saw, how much earlier polynode was, and any
   * disagreement on side or outcome - the check before primary mode.
   */
  private async reportPolynode(): Promise<void> {
    if (!this.polynode) {
      // Live bots without a key still copy, ~3s later, from the chain - say so
      // once on the channel, not only in a log line nobody reads.
      if (this.polynodeWallets.size > 0 && !this.polynodeOffNotified) {
        this.polynodeOffNotified = true;
        await this.notifier.send(
          renderNotice({
            icon: '📡',
            title: 'Polynode off',
            fields: [{ label: 'Why', value: 'POLYNODE_API_KEY is not set' }],
            notes: ['Live bots copy from the Alchemy chain feed instead, about 3 s later.'],
          }),
        );
      }
      return;
    }
    // Open-but-silent first: reconnect before the status notice so the next
    // minute can recover without waiting for a close that never comes.
    const silenced = this.polynode.nudgeIfSilent();
    const h = this.polynode.health();
    // The first 30s are the socket opening; a refused key shows up after that.
    if (!h.connected && !silenced && Date.now() - this.polynodeStartedAt < 30_000) return;
    const up = h.healthy;
    if (silenced && this.lastPolynodeHealthy !== false) {
      this.lastPolynodeHealthy = false;
      await this.notifier.send(
        renderNotice({
          icon: '📡',
          title: 'Polynode silent',
          changes: [{ label: 'Status', from: 'Connected', to: 'Silent' }],
          notes: [
            'Socket was open but delivered no frame; reconnecting this one connection.',
            'Live bots fall back to the Alchemy chain feed (~3 s slower) until it recovers.',
          ],
        }),
      );
    } else if (up !== this.lastPolynodeHealthy) {
      this.lastPolynodeHealthy = up;
      await this.notifier.send(
        renderNotice(
          up
            ? { icon: '✅', title: 'Polynode back', changes: [{ label: 'Status', from: 'Down', to: 'Connected' }], notes: ['Live bots take pending fills from it again.'] }
            : {
                icon: '📡',
                title: 'Polynode down',
                changes: [{ label: 'Status', from: 'Connected', to: 'Down' }],
                notes: ['Live bots fall back to the Alchemy chain feed; fills arrive about 3 s later until it reconnects.'],
              },
        ),
      );
    }
    if (Date.now() - this.lastRaceReportAt >= 3_600_000) {
      this.lastRaceReportAt = Date.now();
      const r = this.race.drain();
      log.info(
        `feed race (${this.cfg.polynodeMode}): ${r.matched} fill(s) on both · polynode earlier by ` +
          `median ${(r.medianLeadMs / 1000).toFixed(1)}s, p90 ${(r.p90LeadMs / 1000).toFixed(1)}s · ` +
          `side/outcome mismatches ${r.sideMismatch} · price/size mismatches ${r.amountMismatch} · polynode-only ${r.polynodeOnly} · chain-only ${r.chainOnly}`,
      );
      // Chain-only with nothing matched: the open socket is not delivering
      // fills the chain feed is seeing - reconnect this one watcher.
      if (!silenced && r.chainOnly >= 3 && r.matched === 0) {
        this.polynode.reconnect(`hourly race: ${r.chainOnly} chain-only fills, 0 matched`);
        this.lastPolynodeHealthy = false;
        await this.notifier.send(
          renderNotice({
            icon: '📡',
            title: 'Polynode miss',
            fields: [{ label: 'Chain-only', value: String(r.chainOnly) }, { label: 'Matched', value: '0' }],
            notes: ['Hourly race saw chain fills with no polynode pair; reconnecting this one connection.'],
          }),
        );
      }
    }
  }

  /**
   * Tell the channel when the chain feed dies, and when it comes back.
   *
   * A blind copy module is indistinguishable from a quiet one: no positions, no
   * errors, no alerts - the process looks perfectly healthy and simply stops
   * trading. Nothing else in the system would ever surface that, so it is
   * announced explicitly, once per transition rather than every tick.
   */
  private async reportHealth(): Promise<void> {
    if (!this.modules.copy) return;
    await this.reportPolynode();
    for (const feed of this.feeds) {
      // Idle URL (no wallets left after pause/retire): stay quiet, not DOWN.
      if (feed.watcher.watching.length === 0) {
        feed.lastHealthy = true;
        continue;
      }
      const h = feed.watcher.health();
      if (h.healthy === feed.lastHealthy) continue;
      feed.lastHealthy = h.healthy;
      const which = this.feeds.length > 1 ? ` (${this.feedBots(feed)})` : '';

      if (!h.healthy) {
        const mins = h.lastBlockAt > 0 ? Math.round((Date.now() - h.lastBlockAt) / 60_000) : 0;
        log.error(`chain feed is blind - no RPC response for ${mins}m · ${redactRpc(feed.url)}`);
        await this.notifier.send(
          renderNotice({
            icon: '🔌',
            title: 'Copy feed down',
            changes: [{ label: 'Status', from: 'Responding', to: `No response for ${mins} min` }],
            fields: [
              { label: 'Feed', value: redactRpc(feed.url) },
              ...(this.feeds.length > 1 ? [{ label: 'Bots on it', value: this.feedBots(feed) }] : []),
              { label: 'Resubscribe attempts', value: String(h.resubscribes) },
            ],
            notes: [
              this.feeds.length > 1
                ? 'The bots on this feed see trades only through it, so they copy nothing until it is back.'
                : 'The copy module sees trades only through this feed, so it copies nothing until it is back.',
            ],
          }),
        );
        continue;
      }

      log.info(`chain feed recovered · ${redactRpc(feed.url)}`);
      await this.notifier.send(
        renderNotice({
          icon: '✅',
          title: 'Copy feed back',
          changes: [{ label: 'Status', from: 'No response', to: 'Responding' }],
          fields: this.feeds.length > 1 ? [{ label: 'Bots on it', value: this.feedBots(feed) }] : [],
        }),
      );
    }
  }

  /**
   * Full account statement: where the money is, what it did, and what is still
   * at risk.
   *
   * Deliberately more than a balance. A paper run exists to answer "does
   * copying this wallet make money after slippage", and a single equity figure
   * cannot answer it - a run can sit at break-even with one large winner
   * hiding nine losers, which is the shape the wallet being copied actually
   * has. The record and the open book are what make the number readable.
   */
  async renderBalance(bot: BotRuntime): Promise<string> {
    const snap = await bot.ledger.snapshot();
    const open = await bot.ledger.positions();
    const closed = this.store.closedTrades(bot.cfg.id, bot.cfg.paper);
    const accountCash = bot.cfg.paper ? null : await this.liveCash(bot);

    const wins = closed.filter((t) => t.pnl > 0);
    const losses = closed.filter((t) => t.pnl < 0);
    const deployed = open.reduce((s, p) => s + p.cost, 0);
    const returnPct = snap.startBalance > 0 ? (snap.totalPnl / snap.startBalance) * 100 : 0;
    // Turnover, not bankroll: "what did a dollar through this strategy return"
    // is the number that transfers to a different account size.
    const staked = closed.reduce((s, t) => s + t.cost, 0);
    const edge = staked > 0 ? (closed.reduce((s, t) => s + t.pnl, 0) / staked) * 100 : 0;

    const lines = [
      `💰 <b>${bot.cfg.paper ? 'PAPER' : 'LIVE'} ACCOUNT — ${escapeHtml(botName(bot.cfg))}</b>`,
      `<i>${bot.cfg.mode}${bot.cfg.mode === 'consensus' ? ` · ${bot.cfg.consensusCount}+ of ${bot.cfg.wallets.length} wallets` : `  · ${bot.cfg.wallets.length} wallet(s)`} · ${this.isEnabled(bot) ? 'on' : 'OFF'}</i>`,
      '',
      pre([
        `Start        ${money(snap.startBalance).padStart(10)}`,
        `Cash         ${money(snap.balance).padStart(10)}`,
        `Positions    ${money(snap.equity - snap.balance).padStart(10)}`,
        '─────────────────────',
        `Equity       ${money(snap.equity).padStart(10)}`,
        `Return       ${signedPctText(returnPct).padStart(10)}`,
      ]),
      '<b>P&amp;L</b>',
      pre([
        `Realised     ${signedMoney(snap.realized).padStart(10)}`,
        `Unrealised   ${signedMoney(snap.unrealized).padStart(10)}`,
        `Total        ${signedMoney(snap.totalPnl).padStart(10)}`,
      ]),
    ];

    if (!bot.cfg.paper) {
      const sharing =
        this.bots.filter(
          (b) => !b.cfg.paper && b.cfg.funder && bot.cfg.funder && b.cfg.funder === bot.cfg.funder,
        ).length > 1;
      if (sharing) {
        const funder = bot.cfg.funder ? shortAddress(bot.cfg.funder) : '?';
        const cashLine = accountCash === null ? 'unreadable' : money(accountCash);
        lines.push(
          '',
          `<i>Wallet ${escapeHtml(funder)}: ${cashLine} on-chain · shared — P&amp;L above is this bot's book</i>`,
        );
      }
    }

    if (closed.length > 0) {
      const best = closed.reduce((a, b) => (b.pnl > a.pnl ? b : a));
      const worst = closed.reduce((a, b) => (b.pnl < a.pnl ? b : a));
      const decided = wins.length + losses.length;
      const rate = decided > 0 ? (wins.length / decided) * 100 : 0;
      const rateText = decided > 0 ? `${rate.toFixed(0)}% win rate` : 'win rate —';
      lines.push(
        `<b>Record</b> — ${closed.length} closed · ${wins.length}W ${losses.length}L · ${rateText}`,
        `Staked ${money(staked)} → returned ${signedMoney(closed.reduce((s, t) => s + t.pnl, 0))} · <b>edge ${signedPctText(edge)}</b> of turnover`,
        `🏆 ${signedMoney(best.pnl)} ${escapeHtml(best.outcome)}`,
        `💀 ${signedMoney(worst.pnl)} ${escapeHtml(worst.outcome)}`,
        '',
      );
    } else {
      lines.push('<b>Record</b> — nothing closed yet', '');
    }

    if (open.length > 0) {
      const pctOfBankroll = snap.startBalance > 0 ? (deployed / snap.startBalance) * 100 : 0;
      lines.push(
        `<b>Open (${open.length})</b> — ${money(deployed)} at risk, ${pctOfBankroll.toFixed(0)}% of bankroll`,
        pre(
          open
            .slice()
            .sort((a, b) => b.value - a.value)
            .map((p) => {
              // null / no bid: unpriced (held to resolution), not a −100% loss.
              const unmarked = p.mark === null;
              const move = unmarked ? '   ?' : `${(p.mark! * 100).toFixed(0)}¢`.padStart(4);
              const pnl = unmarked ? '      —' : signedMoney(p.unrealized).padStart(7);
              const pct = unmarked
                ? '     —'
                : signedPctText(p.cost > 0 ? (p.unrealized / p.cost) * 100 : 0).padStart(8);
              return (
                `${escapeHtml(truncate(p.outcome, 18)).padEnd(18)} ` +
                `${`${(p.entryPrice * 100).toFixed(0)}¢`.padStart(4)}→${move} ` +
                `${pnl} ${pct}`
              );
            }),
        ),
      );
    } else {
      lines.push('<b>Open</b> — no positions');
    }

    if (bot.cfg.paper && snap.balance < bot.cfg.sizeUsd) {
      lines.push('', `⚠️ <i>Cash is below ${bot.cfg.sizeUsd} — no further entries until something settles.</i>`);
    }
    return lines.join('\n');
  }

  /**
   * Virtual redemption: close out positions whose markets have resolved.
   *
   * A winning outcome pays $1.00 a share and a losing one $0.00, so this is a
   * sale at the settlement price, booked through the same credit path as an
   * ordinary exit to keep realised P&L in one place.
   *
   * Deliberately independent of COPY_EXIT_MODE. Under `manual` the bot never
   * sells, so redemption is the ONLY way a position is ever closed - without
   * it a manual-mode paper run would hold every position forever, slowly fill
   * COPY_MAX_OPEN_POSITIONS, and never report a result.
   */
  private async settleResolved(bot: BotRuntime): Promise<number> {
    const open = this.store.openPositions(bot.cfg.id, bot.cfg.paper);
    let settled = 0;

    // Asked all at once rather than one position after another. Every open
    // position costs a gamma request whether or not it has resolved, and the
    // answer for one says nothing about the next, so walking them in series
    // made a sweep take (positions x round-trip) - at the configured caps,
    // minutes of wall clock for a handful of settlements.
    const resolutions = await mapLimit(open, RESOLUTION_CONCURRENCY, async (pos) => {
      try {
        return await fetchResolution(pos.tokenId);
      } catch (err) {
        log.debug(`resolution check failed for ${pos.outcome}`, err);
        return null;
      }
    });

    if (!resolutions.some(Boolean)) return 0;

    // One valuation for the sweep; each settlement drops its own row from it.
    const marked = new Map((await bot.ledger.positions()).map((p) => [p.tokenId, p]));

    for (const [index, listed] of open.entries()) {
      const resolution = resolutions[index];
      if (!resolution) continue;
      // Its 99.9c sells first: what they matched is booked and the rest closed,
      // so only the shares still held are redeemed.
      let pos = listed;
      if (!bot.cfg.paper && this.store.openExitOrders(bot.cfg.id).some((o) => o.tokenId === pos.tokenId)) {
        await this.takeProfit.closeToken(bot, pos.tokenId);
        const left = this.store.findOpenPosition(bot.cfg.id, pos.tokenId, false);
        if (!left) {
          marked.delete(pos.tokenId);
          continue;
        }
        pos = left;
      }

      const proceeds = pos.shares * resolution.price;
      const pnl = proceeds - pos.cost;
      const won = resolution.price >= 0.99;
      const verdict = won ? 'WON' : resolution.price <= 0.01 ? 'LOST' : `SPLIT ${(resolution.price * 100).toFixed(0)}¢`;

      bot.ledger.credit(proceeds);
      this.store.recordCopy({
        bot: bot.cfg.id,
        tokenId: pos.tokenId,
        conditionId: pos.conditionId,
        outcome: pos.outcome,
        title: resolution.question || pos.title,
        eventSlug: pos.eventSlug,
        sourceWallet: 'resolution',
        side: 'SELL',
        sourcePrice: resolution.price,
        fillPrice: resolution.price,
        usd: proceeds,
        shares: pos.shares,
        paper: bot.cfg.paper,
        status: 'filled',
        detail: `settled ${verdict} · ${pnl >= 0 ? '+' : '−'}$${Math.abs(pnl).toFixed(2)}`,
      });
      settled++;

      // Priced once for the whole sweep, not once per settlement. Matches
      // resolve in clusters, so a sweep that books twenty positions was
      // pricing the remaining book twenty times over. Cash and realised P&L
      // are still re-read inside, so the running balance stays honest - it is
      // only the marks that are reused, and a mark does not move because a
      // different market settled.
      marked.delete(pos.tokenId);
      const snap = await bot.ledger.snapshotFrom([...marked.values()]);
      const slug = pos.eventSlug || (await this.resolveMarket(pos.tokenId))?.eventSlug || '';
      bot.tradeLog.write(
        {
          action: 'REDEEM',
          outcome: pos.outcome,
          market: resolution.question || pos.title,
          price: resolution.price,
          shares: pos.shares,
          usd: proceeds,
          cost: pos.cost,
          realizedPnl: pnl,
          tokenId: pos.tokenId,
          conditionId: pos.conditionId,
          eventSlug: slug,
          detail: `${verdict} · ${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)}`,
        },
        snap,
      );

      log.info(`settled ${verdict}: ${pos.outcome} · ${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)}`);
      // Also unawaited, and for a sharper reason than the entry path: matches
      // resolve in clusters, so one sweep across a dozen bots can produce
      // thirty settlements at once. The book and the ledger are already
      // updated above; only the telling of it is queued.
      if (this.isNotifyEnabled(bot)) {
        void this.notifier
          .send(this.renderSettlement(bot, pos, resolution.price, pnl, verdict, snap, slug))
          .catch((err) => log.warn('settlement alert failed to send', err));
      }
    }

    return settled;
  }

  private renderSettlement(
    bot: BotRuntime,
    pos: { tokenId: string; outcome: string; shares: number; cost: number; title: string },
    price: number,
    pnl: number,
    verdict: string,
    snap: LedgerSnapshot,
    eventSlug: string,
  ): string {
    const money = (v: number) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;
    const icon = pnl >= 0 ? '🏆' : '💀';
    const url = eventUrl(eventSlug);
    const portfolio = this.portfolioLine(bot, this.store.positionSources(bot.cfg.id, bot.cfg.paper).get(pos.tokenId) ?? [], eventSlug);
    return [
      `${icon} <b>MARKET RESOLVED — ${escapeHtml(verdict)}</b> <i>· ${escapeHtml(botName(bot.cfg))}</i>`,
      '',
      ...(pos.title ? [escapeHtml(pos.title), ''] : []),
      `<b>Outcome:</b> ${escapeHtml(pos.outcome)}`,
      ...(portfolio ? [`<b>Portfolio:</b> ${portfolio}`] : []),
      `<b>Settled at:</b> ${(price * 100).toFixed(0)}¢ × ${pos.shares.toFixed(2)} sh = $${(price * pos.shares).toFixed(2)}`,
      `<b>Cost:</b> $${pos.cost.toFixed(2)}`,
      `<b>Result:</b> ${money(pnl)}`,
      ...(url ? ['', `📈 <a href="${url}">View market</a>`] : []),
      '',
      '━━━━━━━━━━━━━━━━━━━━',
      `<b>${bot.cfg.paper ? 'Paper balance' : 'Balance'}:</b> $${snap.balance.toFixed(2)}`,
      `<b>Equity:</b> $${snap.equity.toFixed(2)} <i>(from $${snap.startBalance.toFixed(2)})</i>`,
      `<b>Realised:</b> ${money(snap.realized)} · <b>total P&amp;L:</b> ${money(snap.totalPnl)}`,
      `<b>Record:</b> ${this.recordSummary(bot)}`,
      ...(bot.cfg.paper
        ? []
        : ['', '<i>Winnings must still be claimed on Polymarket — settlement here is accounting only.</i>']),
    ].join('\n');
  }

  /**
   * Mark (+ fav when set) for live Telegram lines; empty for paper / unknown.
   * By the market's category: one wallet can be two portfolios, each its own mark.
   */
  private portfolioTag(bot: BotRuntime, wallet: string, category: MarketCategory | null = null): string {
    if (bot.cfg.paper) return '';
    const key = portfolioFor(bot.cfg, wallet, category);
    if (!key) return '';
    const cat = parseTargetKey(key).category ?? '';
    const row = this.store.getLivePortfolio(bot.cfg.id, wallet, cat) ?? this.store.ensureLivePortfolio(bot.cfg.id, wallet, cat);
    return formatPortfolioTag(row.mark, row.fav);
  }

  /** One or more portfolio tags for a settled position's source wallets. */
  private portfolioLine(bot: BotRuntime, wallets: string[], eventSlug = ''): string {
    if (bot.cfg.paper || wallets.length === 0) return '';
    const info = eventSlug ? this.store.eventCategories([eventSlug]).get(eventSlug) : undefined;
    const category = info ? marketCategoryOf(info) : null;
    const tags = [...new Set(wallets.map((w) => w.toLowerCase()).filter((w) => w.startsWith('0x')))]
      .map((w) => this.portfolioTag(bot, w, category))
      .filter(Boolean);
    return tags.map((t) => `<code>${escapeHtml(t)}</code>`).join(' · ');
  }

  /** Kickoff for a token, via the shared market cache. 0 when unknown. */
  async gameStartMs(tokenId: string): Promise<number> {
    const meta = await this.resolveMarket(tokenId);
    return meta?.gameStartMs ?? 0;
  }

  /** Resolve the market behind a token id, using the on-chain condition id. */
  /**
   * Market metadata for a token. Concurrent callers share one lookup (a
   * prewarm on a live target's fill, then the handler for it).
   */
  /**
   * The taker fee on a live fill, from the market's schedule (see feeOn). Zero
   * when the market cannot be read - the token was just traded, so it is
   * almost always in the cache.
   */
  private async liveFee(tokenId: string, shares: number, price: number): Promise<number> {
    return feeOn(await this.resolveMarket(tokenId), shares, price);
  }

  private resolveMarket(tokenId: string): Promise<MarketMeta | null> {
    const cached = this.marketCache.get(tokenId);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = this.marketInFlight.get(tokenId);
    if (pending) return pending;
    const p = this.lookupMarket(tokenId).finally(() => this.marketInFlight.delete(tokenId));
    this.marketInFlight.set(tokenId, p);
    return p;
  }

  /**
   * A deferred entry's market as Gamma has it now (see Copier.recheckDeferred),
   * past marketCache. Shared for a minute, so one sweep asks once per token
   * however many bots queued it; a failed read is not kept.
   */
  private marketState(tokenId: string): Promise<MarketState | null> {
    const hit = this.stateCache.get(tokenId);
    if (hit && Date.now() - hit.at < MARKET_STATE_TTL_MS) return hit.state;
    const state = fetchMarketState(tokenId);
    this.stateCache.set(tokenId, { at: Date.now(), state });
    state.catch(() => this.stateCache.delete(tokenId));
    for (const [k, v] of this.stateCache) if (Date.now() - v.at >= MARKET_STATE_TTL_MS) this.stateCache.delete(k);
    return state;
  }

  private async lookupMarket(tokenId: string): Promise<MarketMeta | null> {

    let meta: MarketMeta | null = null;
    try {
      // Fast budget: this sits on the copy decision path.
      const market = await fetchMarketByTokenId(tokenId, true);
      if (market) {
        // Reuse the alert module's tag cache so the esports verdict is
        // identical across both modules.
        const info = await this.classifier.classify(
          {
            conditionId: market.conditionId,
            eventSlug: market.eventSlug,
            title: market.question,
          } as RawTrade,
          // Strict: a failed event lookup throws (and is not cached below)
          // instead of reading as "out of scope" for the life of the process.
          true,
        );
        meta = {
          conditionId: market.conditionId,
          outcome: market.outcome,
          title: market.question,
          eventSlug: info.slug || market.eventSlug,
          isEsports: info.isEsports,
          isSport: info.isSport,
          isWeather: info.isWeather,
          gameStartMs: market.gameStartMs,
          endMs: market.endMs,
          sportsMarketType: market.sportsMarketType,
          eventTitle: info.title,
          takerFeeRate: market.takerFeeRate,
          takerFeeExponent: market.takerFeeExponent,
        };
      }
    } catch (err) {
      log.warn(`market lookup failed for token ${tokenId.slice(0, 14)}…`, err);
      // NOT cached. A timeout is a statement about the network, not about the
      // market: caching it meant one bad request permanently blacklisted that
      // outcome, and every later fill on it was skipped for the life of the
      // process with "could not resolve the market".
      return null;
    }

    // An empty answer is not cached either: a market Gamma has not indexed yet
    // when its first fill lands would otherwise be skipped until a restart.
    if (meta) {
      this.marketCache.set(tokenId, meta);
      this.trimMarketCache();
    }
    return meta;
  }

  /**
   * Keep the market cache bounded.
   *
   * It is keyed by token id and a busy month is tens of thousands of them, so
   * "cache forever" is a slow leak. Oldest-first eviction is right here because
   * a market that has not been traded in a long time has resolved.
   */
  private trimMarketCache(): void {
    trimOldest(this.marketCache, MARKET_CACHE_MAX);
  }

  /**
   * Closed-trade record for Telegram footers.
   *
   * Same definition as /status: a fully closed outcome is a win if P&L > 0.
   * Scratch trades (exactly $0, e.g. 50¢ SPLIT settlements) are ignored for
   * the win-rate %, so the rate is wins / (wins + losses).
   */
  private recordSummary(bot: BotRuntime): string {
    const closed = this.store.closedTrades(bot.cfg.id, bot.cfg.paper);
    if (closed.length === 0) return 'nothing closed yet';
    const wins = closed.filter((t) => t.pnl > 0).length;
    const losses = closed.filter((t) => t.pnl < 0).length;
    const decided = wins + losses;
    if (decided === 0) return `${wins}W ${losses}L · — (${closed.length} closed)`;
    const rate = (wins / decided) * 100;
    return `${wins}W ${losses}L · ${rate.toFixed(0)}% (${closed.length} closed)`;
  }

  private render(bot: BotRuntime, d: CopyDecision, snap?: LedgerSnapshot, market?: MarketMeta | null): string {
    const paper = bot.cfg.paper;
    const isExit = d.signal.side === 'SELL';
    const money = (v: number) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;

    // A failure has no fill to describe. Run through the normal template it
    // printed "We paid: 0.0¢ · Size: $0.00 · Slippage: +0.0¢" and buried the
    // one fact that matters — WHY — in small italics at the bottom, under a
    // balance block describing money that never moved.
    if (d.action === 'failed') return this.renderFailure(bot, d, market);

    // Our own 99.9c sell (copy/exit999.ts): no target fill to compare it with.
    const takeProfit = d.signal.txHash.startsWith('exit999:');
    const head = takeProfit
      ? '🎯 <b>TAKE PROFIT · 99.9¢</b>'
      : isExit
      ? paper
        ? '📝 <b>PAPER EXIT</b>'
        : '💰 <b>EXITED</b>'
      : paper
        ? '📝 <b>PAPER COPY</b>'
        : '🤖 <b>COPIED</b>';

    const slip = d.fillPrice !== undefined ? (d.fillPrice - d.signal.price) * 100 : 0;

    const lines = [
      `${head} <i>· ${escapeHtml(botName(bot.cfg))}</i>`,
      '',
      ...(market?.title ? [escapeHtml(market.title), ''] : []),
      // WHICH SIDE they took. The market title alone names the fixture but not
      // the bet - "Iron Wing vs Team Liquid" says nothing about who was backed,
      // and that is the single most important fact in the message.
      ...(market?.outcome ? [`<b>Outcome:</b> ${escapeHtml(market.outcome)}`] : []),
      `<b>Source:</b> ${this.sourceWithMark(bot, d.signal.wallet, market)}`,
      ...(takeProfit
        ? []
        : [`<b>They ${isExit ? 'sold' : 'paid'}:</b> ${(d.signal.price * 100).toFixed(1)}¢ for ${d.signal.shares.toFixed(0)} sh ($${d.signal.usd.toFixed(0)})`]),
      '',
      `<b>We ${paper ? 'would' : ''} ${isExit ? 'sold at' : 'paid'}:</b> ${((d.fillPrice ?? 0) * 100).toFixed(1)}¢`,
      `<b>Size:</b> ${isExit ? `${(d.shares ?? 0).toFixed(1)} sh → $${(d.usd ?? 0).toFixed(2)}` : `$${(d.usd ?? 0).toFixed(2)} · ${(d.shares ?? 0).toFixed(1)} sh`}`,
    ];

    if (isExit && d.realizedPnl !== undefined) {
      lines.push(`<b>Realised:</b> ${money(d.realizedPnl)}`);
    } else {
      lines.push(`<b>Slippage:</b> ${slip >= 0 ? '+' : ''}${slip.toFixed(1)}¢`);
    }
    // Measured from when we SAW their fill (not the block). A deferred entry
    // waited on purpose, so it says so instead of reading as a slow copy.
    if (!takeProfit) lines.push(
      d.deferredMs !== undefined
        ? `<b>Deferred:</b> bought ${formatDuration(d.latencyMs)} after their fill` +
            (market?.gameStartMs ? `, ${formatDuration(market.gameStartMs - Date.now())} before kickoff` : '')
        : `<b>Copied:</b> ${formatDuration(d.latencyMs)} after we saw their fill`,
    );

    const url = eventUrl(market?.eventSlug ?? '');
    if (url) lines.push('', `📈 <a href="${url}">View market</a>`);

    if (snap) {
      lines.push(
        '',
        '━━━━━━━━━━━━━━━━━━━━',
        `<b>${paper ? 'Paper balance' : 'Balance'}:</b> $${snap.balance.toFixed(2)}`,
        `<b>Equity:</b> $${snap.equity.toFixed(2)} <i>(from $${snap.startBalance.toFixed(2)})</i>`,
        `<b>P&amp;L:</b> ${money(snap.totalPnl)} · realised ${money(snap.realized)} · open ${money(snap.unrealized)}`,
        `<b>Record:</b> ${this.recordSummary(bot)}`,
        `<b>Open positions:</b> ${snap.openPositions}`,
      );
    }

    lines.push('', `<i>${escapeHtml(d.reason)}</i>`);
    return lines.join('\n');
  }

  /**
   * A copy that did not happen, and exactly why.
   *
   * The reason is reproduced whole — the exchange's own rejection text, or the
   * pre-flight refusal that spared us sending it — because a paraphrased reason
   * is the difference between "fix the config" and another night of guessing.
   * `<code>` rather than `<i>`: it is a verbatim quote, not a remark.
   */
  private renderFailure(bot: BotRuntime, d: CopyDecision, market?: MarketMeta | null): string {
    const isExit = d.signal.side === 'SELL';
    // The portfolio's own size and order type (slot 102 mixes usd and share portfolios).
    const port = portfolioFor(bot.cfg, d.signal.wallet, market ? marketCategoryOf(market) : null);
    const tried = gatesFor(bot.cfg, port ?? d.signal.wallet);
    const lines = [
      `⚠️ <b>COPY ${isExit ? 'EXIT ' : ''}FAILED</b> <i>· ${escapeHtml(botName(bot.cfg))}${bot.cfg.paper ? ' · paper' : ''}</i>`,
      '',
      ...(market?.title ? [escapeHtml(market.title), ''] : []),
      ...(market?.outcome ? [`<b>Outcome:</b> ${escapeHtml(market.outcome)}`] : []),
      `<b>Source:</b> ${this.sourceWithMark(bot, d.signal.wallet, market)}`,
      `<b>They ${isExit ? 'sold' : 'paid'}:</b> ${(d.signal.price * 100).toFixed(1)}¢ for ${d.signal.shares.toFixed(0)} sh ($${d.signal.usd.toFixed(0)})`,
      `<b>We tried:</b> $${tried.sizeUsd.toFixed(2)} · mode ${tried.sizeMode}`,
      '',
      '<b>Reason:</b>',
      `<code>${escapeHtml(d.reason)}</code>`,
    ];

    const url = eventUrl(market?.eventSlug ?? '');
    if (url) lines.push('', `📈 <a href="${url}">View market</a>`);
    lines.push('', `<i>nothing was bought — no money moved · ${formatDuration(d.latencyMs)} after we saw their fill</i>`);
    return lines.join('\n');
  }

  /** Source wallet line with the live portfolio mark (and fav when set). */
  private sourceWithMark(bot: BotRuntime, wallet: string, market?: MarketMeta | null): string {
    const tag = this.portfolioTag(bot, wallet, market ? marketCategoryOf(market) : null);
    const name = `${escapeHtml(walletLabel(wallet, this.cfg))} <code>${escapeHtml(shortAddress(wallet))}</code>`;
    return tag ? `<code>${escapeHtml(tag)}</code> ${name}` : name;
  }
}

/** Stable identity for a trading account so bots with the same credentials share one placer. */
function accountKey(privateKey: string, funder: string, signatureType: number): string {
  const key = privateKey.startsWith('0x') ? privateKey.toLowerCase() : `0x${privateKey.toLowerCase()}`;
  return `${funder.toLowerCase()}|${signatureType}|${key}`;
}
