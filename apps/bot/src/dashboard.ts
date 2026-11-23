/**
 * Pushes a snapshot of every bot to the dashboard.
 *
 * OUTBOUND ONLY, and deliberately so. The bot runs on a VPS that need not be
 * reachable from the internet, has no TLS certificate and should not be
 * listening on a port at all - so the dashboard cannot come and fetch. The bot
 * posts instead, which works from behind any NAT and keeps the trading host
 * unexposed.
 *
 * Nothing here may ever affect trading. Every failure is swallowed after a
 * warning: a dashboard that is down, slow or misconfigured must not delay a
 * copy decision or crash the process. It is telemetry, not a dependency.
 */
import { apiMeter, type ApiUsageSnapshot } from './apiusage.js';
import {
  type Config,
  type CopyBotConfig,
  formatTargetScope,
  gatesFor,
  isTargetPaused,
  type MarketCategory,
  parseTargetKey,
  portfolioFor,
  targetKey,
  walletPortfolios,
} from './config.js';
import { walletLabel } from './format.js';
import { formatMarketFilter } from './market-filter.js';
import { formatLeagueFilter } from './league-filter.js';
import { mapLimit } from './concurrency.js';
import { logger } from './logger.js';
import type { DecisionRow, Store, TargetPnlDay } from './store.js';
import { formatDay, startOfDayMs } from './time.js';
import type { CopyRunner } from './copy/runner.js';
import { acceptDashboardCommands, readReview, registrySnapshot, reviewFiles, type RegistrySnapshot, type ReviewRun } from './registry.js';

const log = logger('dashboard');

/** How far back the daily series is rebuilt on every push (chart "all" ceiling). */
const DAILY_WINDOW_DAYS = 365;
/** Recent trades carried with each snapshot. The dashboard dedupes on key. */
const RECENT_TRADES = 120;
/**
 * Meta key holding a copy_positions id: every row below it is still to be
 * re-sent. Set by whatever rewrote the ledger; absent in normal running.
 */
export const RESYNC_CURSOR_KEY = 'dashboard_resync_before';
/**
 * Meta key holding the id of the last copy decision the dashboard accepted.
 * Each push carries the decisions after it (copy/decisions.ts), oldest first.
 */
export const DECISIONS_CURSOR_KEY = 'dashboard_decisions_after';
/** Decisions per push: ~2,500 a day across the bots, so a backlog clears in a few pushes. */
const DECISIONS_PER_PUSH = 1000;
/**
 * Meta key holding the rev of the last target P&L day row the dashboard
 * accepted (target-pnl.ts). Each push carries the rows changed after it.
 */
export const TARGET_PNL_CURSOR_KEY = 'dashboard_target_pnl_after';
/** Day rows per push (~110 bytes each): a first sync of every wallet fills in over a few pushes. */
const TARGET_PNL_PER_PUSH = 3000;
/** Wallets re-sent whole per push to a dashboard that says it lacks them (a rebuilt store). */
const TARGET_PNL_RESEND_WALLETS = 5;
/** Older rows carried per push while a resync runs. */
const RESYNC_CHUNK = 400;
const REQUEST_TIMEOUT_MS = 15_000;

export interface DashboardBot {
  id: number;
  label: string;
  paper: boolean;
  enabled: boolean;
  mode: string;
  wallets: string[];
  sizeUsd: number;
  minCopyUsd: number;
  maxSlippageCents: number;
  maxOpenPositions: number;
  balance: number;
  equity: number;
  startBalance: number;
  realized: number;
  unrealized: number;
  totalPnl: number;
  openPositions: number;
  /** When the current paper or live run started (unix ms). */
  runStartedAt: number | null;
  /** On-chain cash behind a LIVE bot. Null for paper, or when unreadable. */
  liveCash: number | null;
  positions: Array<{
    tokenId: string;
    outcome: string;
    title: string;
    eventSlug: string;
    shares: number;
    cost: number;
    entryPrice: number;
    mark: number | null;
    /** Best bid; null when unmarked. */
    bid: number | null;
    /** Best ask; null when unmarked or nobody asks. */
    ask: number | null;
    unrealized: number;
    /** Unix ms kickoff; 0 / omitted when unknown. */
    gameStartMs?: number;
    /** The targets whose buys this position holds (lowercase wallets) - a portfolio bot's Source column. */
    sources?: string[];
  }>;
  /**
   * Buys waiting for the pre-kickoff window (DEFER_UNTIL_START_MS).
   * Empty when the bot enters immediately or has nothing queued.
   */
  deferred: Array<{
    tokenId: string;
    outcome: string;
    title: string;
    eventSlug: string;
    sourcePrice: number;
    sourceWallet: string;
    queuedAt: number;
    readyAt: number;
    gameStartMs: number;
  }>;
  /**
   * One row per copied target: its effective gates and its results. A
   * portfolio bot follows several with different settings; its total hides
   * which ones earn, and its bot-level config hides what each is held to.
   */
  targets: DashboardTarget[];
  /** Bot-wide rails over and above the per-target gates. */
  rails: { dailySpendLimitUsd: number; maxBuyPrice: number; maxDaysToEnd: number; maxUsdPerOutcome: number };
  /** Local-day buckets, oldest first. */
  daily: Array<{ day: string; realized: number; entries: number; spent: number }>;
}

type TargetResult = ReturnType<Store['targetBreakdown']>[number];

export interface DashboardTarget extends Omit<TargetResult, 'category'> {
  /**
   * The portfolio's key in its bot (config.ts targetKey): `<wallet>` or
   * `<wallet>:<category>`. One wallet can be two portfolios of one bot.
   */
  key: string;
  /** The portfolio's category; null = a wallet-wide one (a paper bot's, an unscoped .env line). */
  category: MarketCategory | null;
  /** WALLET_ALIASES name, or the short address. */
  name: string;
  /**
   * Volume-weighted average BUY fill (staked ÷ shares). Shown as X in Buy's
   * `X(Y)` cell. 0 when none.
   */
  avgBuy: number;
  /** Unweighted mean of BUY fill prices (sum of prices ÷ buys). Y in `X(Y)`. */
  avgBuyMean: number;
  /**
   * The gates this target is copied under, exactly as the copier applies them
   * (`gatesFor`). Null for a wallet the bot no longer follows, whose past
   * results are still shown.
   */
  gates: {
    minCopyUsd: number;
    maxSlippageCents: number;
    sizeUsd: number;
    maxBuyPrice: number;
    /** 0 = no limit of its own, only the bot's. */
    dailyLimitUsd: number;
    /** Its own scope: gate, e.g. `esports`; null = the bot's. */
    scope: string | null;
    /** Its order type: its own mode:, else the bot's SIZE_MODE (since 2026-11-18). */
    sizeMode: string;
    /** manual / auto / flip / sell999: its own exit:, else the bot's EXIT_MODE (since 2026-11-18). */
    exitMode: string;
    /** The market types it copies (`spreads+totals.under`): its own markets:, else the bot's; null = every market (since 2026-11-19). */
    markets: string | null;
    /** any / pregame / inplay: its own timing:, else the bot's (entry-timing.ts, since 2026-11-21). */
    timing: string;
    /** The leagues it copies (`itf+wta`): its own leagues:, else the bot's; null = every league (league-filter.ts, since 2026-11-21). */
    leagues: string | null;
    /** True when a COPY<N>_TARGET_ line overrides the bot's defaults. */
    custom: boolean;
  } | null;
  /** Paused on its own (live_pause): kept, with its gates, but no new buys. */
  paused?: boolean;
}

/**
 * Every followed target - traded or not yet - with its gates, then any former
 * target that still has results. Exported for the selftest: the page must show
 * the settings the copier actually trades with, not the bot's defaults.
 */
export function portfolioTargets(cfg: Config, bot: CopyBotConfig, results: TargetResult[]): DashboardTarget[] {
  const empty = { entries: 0, staked: 0, shares: 0, fillNotional: 0, priceSum: 0, closed: 0, wins: 0, realized: 0, open: 0 };
  const add = (a: typeof empty, b: typeof empty): typeof empty => ({
    entries: a.entries + b.entries,
    staked: a.staked + b.staked,
    shares: a.shares + b.shares,
    fillNotional: a.fillNotional + b.fillNotional,
    priceSum: a.priceSum + b.priceSum,
    closed: a.closed + b.closed,
    wins: a.wins + b.wins,
    realized: a.realized + b.realized,
    open: a.open + b.open,
  });
  // X = fill VWAP (fill_price × shares ÷ shares); Y = unweighted mean of fills.
  // Not staked÷shares: live usd includes the taker fee on top of the fill.
  const withAvg = <T extends typeof empty>(sum: T): T & { avgBuy: number; avgBuyMean: number } => ({
    ...sum,
    avgBuy: sum.shares > 0 ? sum.fillNotional / sum.shares : 0,
    avgBuyMean: sum.entries > 0 ? sum.priceSum / sum.entries : 0,
  });
  // Each result row (wallet, market category) goes to one portfolio: the
  // wallet's only one, else the one of its category, else its unkeyed one.
  // A row no portfolio takes is a former one, shown under its own key.
  const sums = new Map<string, typeof empty>();
  const former = new Map<string, { wallet: string; category: MarketCategory | null; sum: typeof empty }>();
  for (const r of results) {
    const wallet = r.wallet.toLowerCase();
    const category = (r.category || null) as MarketCategory | null;
    const followed = bot.wallets.some((w) => w.toLowerCase() === wallet);
    const key = followed ? portfolioFor(bot, wallet, category) : undefined;
    const { entries, staked, shares, fillNotional, priceSum, closed, wins, realized, open } = r;
    const row = {
      entries,
      staked,
      shares: Number(shares) || 0,
      fillNotional: Number(fillNotional) || 0,
      priceSum: Number(priceSum) || 0,
      closed,
      wins,
      realized,
      open,
    };
    if (key) sums.set(key, add(sums.get(key) ?? empty, row));
    else {
      const k = targetKey(wallet, category);
      const f = former.get(k) ?? { wallet, category, sum: empty };
      former.set(k, { ...f, sum: add(f.sum, row) });
    }
  }
  const followed = bot.wallets.flatMap((wallet) =>
    walletPortfolios(bot, wallet).map((key): DashboardTarget => {
      const g = gatesFor(bot, key);
      const category = parseTargetKey(key).category ?? (g.scope?.length === 1 ? g.scope[0]! : null);
      const sum = withAvg(sums.get(key) ?? empty);
      return {
        ...sum,
        wallet,
        key,
        category,
        name: walletLabel(wallet, cfg),
        gates: {
          minCopyUsd: g.minCopyUsd,
          maxSlippageCents: g.maxSlippageCents,
          sizeUsd: g.sizeUsd,
          maxBuyPrice: g.maxBuyPrice,
          dailyLimitUsd: g.targetDailyLimitUsd,
          scope: g.scope ? formatTargetScope(g.scope) : null,
          sizeMode: g.sizeMode,
          exitMode: g.exitMode,
          markets: g.markets ? formatMarketFilter(g.markets) : null,
          timing: g.timing,
          leagues: g.leagues ? formatLeagueFilter(g.leagues) : null,
          custom: bot.targets.has(key),
        },
        paused: isTargetPaused(bot, key),
      };
    }),
  );
  const gone = [...former].map(([key, f]): DashboardTarget => {
    const sum = withAvg(f.sum);
    return { ...sum, wallet: f.wallet, key, category: f.category, name: walletLabel(f.wallet, cfg), gates: null };
  });
  return [...followed, ...gone];
}

export interface DashboardSnapshot {
  at: number;
  timezone: string;
  /** The settlement sweep's schedule - what the header ring counts down to. */
  settle: { lastAt: number; nextAt: number; intervalMs: number };
  bots: DashboardBot[];
  trades: Array<{
    key: string;
    at: number;
    bot: number;
    label: string;
    paper: boolean;
    side: string;
    status: string;
    outcome: string;
    title: string;
    eventSlug: string;
    price: number;
    usd: number;
    shares: number;
    /** Taker fee in dollars, already inside usd/shares. */
    fee: number;
    sourceWallet: string;
    /** The market's category ('' unknown): with sourceWallet, the portfolio the row is in. */
    category: string;
    detail: string;
  }>;
  /**
   * What each bot did with its targets' fills since the last accepted push -
   * copied, deferred, or skipped and why. The dashboard keeps the latest per
   * target for the bot page's target cards.
   */
  decisions: Array<Omit<DecisionRow, 'id' | 'tokenId'> & { key: string; label: string }>;
  /** Automatic bots, event log, control queue and latest weekly review, for /pipeline. */
  registry: RegistrySnapshot;
  /**
   * Whole review reports the dashboard said it lacks, one per push (each is
   * ~250 KB at top 1000). It keeps them, so the Review tab can show every run
   * week by week; the bot keeps no record of what was sent - the reply says.
   */
  reviews?: ReviewRun[];
  /**
   * Copied wallets' settled P&L by category and UTC day (target-pnl.ts): the
   * day rows changed since the last accepted push, and the wallets whose
   * history the dashboard now holds whole - only those are shown from it; the
   * rest still read Polymarket's whole-wallet series. Absent with the sync off.
   */
  targetPnl?: {
    days: Array<Omit<TargetPnlDay, 'rev'>>;
    synced: Array<{ wallet: string; syncedAt: number }>;
  };
  /** Every outside service's usage (apiusage.ts), for the APIs page. */
  apis: ApiUsageSnapshot;
}

/** Reports per push: the history fills in over a few pushes rather than one large body. */
const REVIEWS_PER_PUSH = 1;

/** `2026-08-29` in the operator's zone, so an evening's fixtures stay on one day. */
function dayKey(ms: number): string {
  return formatDay(ms);
}

export class DashboardReporter {
  private lastSentAt = 0;
  private failures = 0;
  private polling = false;
  private pollFailures = 0;
  /** Where the resync cursor moves once this push lands; 'done' clears it. */
  private pendingCursor: string | null = null;
  /** Where the decisions cursor moves once this push lands. */
  private pendingDecisions: number | null = null;
  /** Review ids the dashboard holds, from its last reply; null until it has said (an older dashboard never does). */
  private dashboardReviews: Set<string> | null = null;
  /** Where the target P&L cursor moves once this push lands. */
  private pendingTargetPnl: number | null = null;
  /** Wallets the dashboard holds target P&L for, from its last reply; null until it has said. */
  private dashboardTargetWallets: Set<string> | null = null;
  /**
   * The push in flight, and the one forced push queued behind it. Two at once
   * raced on the dashboard: the 2-min timer and the post-sweep push met every
   * 10 minutes, both rewrote bot_daily, and one failed with a 500 (60 times on
   * 2026-10-22). They also share `pendingCursor`, and an older snapshot could
   * land after a newer one.
   */
  private current: Promise<void> | null = null;
  private forcedNext: Promise<void> | null = null;

  constructor(
    private readonly cfg: Config,
    private readonly store: Store,
    private readonly runner: CopyRunner,
  ) {}

  get configured(): boolean {
    return Boolean(this.cfg.dashboardUrl && this.cfg.dashboardSecret);
  }

  /** Gather the current state of every bot. Read-only. */
  async build(): Promise<DashboardSnapshot> {
    const since = startOfDayMs() - (DAILY_WINDOW_DAYS - 1) * 86_400_000;
    const bots: DashboardBot[] = [];

    for (const bot of this.runner.roster) {
      const snap = await this.runner.snapshot(bot);
      const positions = await bot.ledger.positions();
      const kickoffs = await mapLimit(positions, 8, async (p) => this.runner.gameStartMs(p.tokenId));
      const sources = this.store.positionSources(bot.cfg.id, bot.cfg.paper);

      const buckets = new Map<string, { realized: number; entries: number; spent: number }>();
      for (const row of this.store.activitySince(bot.cfg.id, bot.cfg.paper, since)) {
        const day = dayKey(row.at);
        const b = buckets.get(day) ?? { realized: 0, entries: 0, spent: 0 };
        if (row.side === 'SELL') b.realized += row.realized;
        else {
          b.entries += 1;
          b.spent += row.usd;
        }
        buckets.set(day, b);
      }

      bots.push({
        id: bot.cfg.id,
        label: bot.cfg.label,
        paper: bot.cfg.paper,
        enabled: this.runner.isEnabled(bot),
        mode: bot.cfg.mode,
        wallets: bot.cfg.wallets,
        sizeUsd: bot.cfg.sizeUsd,
        minCopyUsd: bot.cfg.minCopyUsd,
        maxSlippageCents: bot.cfg.maxSlippageCents,
        maxOpenPositions: bot.cfg.maxOpenPositions,
        balance: snap.balance,
        equity: snap.equity,
        startBalance: snap.startBalance,
        realized: snap.realized,
        unrealized: snap.unrealized,
        totalPnl: snap.totalPnl,
        openPositions: snap.openPositions,
        runStartedAt: this.store.getRunStartedAt(bot.cfg.id, bot.cfg.paper) ?? null,
        liveCash: await this.runner.liveCash(bot),
        positions: positions.map((p, i) => ({
          tokenId: p.tokenId,
          outcome: p.outcome,
          title: p.title,
          eventSlug: p.eventSlug,
          shares: p.shares,
          cost: p.cost,
          entryPrice: p.entryPrice,
          mark: p.mark,
          bid: p.bid,
          ask: p.ask,
          unrealized: p.unrealized,
          gameStartMs: kickoffs[i] ?? 0,
          sources: sources.get(p.tokenId) ?? [],
        })),
        deferred: bot.copier.listDeferred(),
        targets: portfolioTargets(this.cfg, bot.cfg, this.store.targetBreakdown(bot.cfg.id, bot.cfg.paper)),
        rails: {
          dailySpendLimitUsd: bot.cfg.dailySpendLimitUsd,
          maxBuyPrice: bot.cfg.maxBuyPrice,
          maxDaysToEnd: bot.cfg.maxDaysToEnd,
          maxUsdPerOutcome: bot.cfg.maxUsdPerOutcome,
        },
        // Dense calendar window so stopped / empty days ingest as 0, not gaps.
        daily: Array.from({ length: DAILY_WINDOW_DAYS }, (_, i) => {
          const day = dayKey(since + i * 86_400_000);
          const v = buckets.get(day) ?? { realized: 0, entries: 0, spent: 0 };
          return { day, ...v };
        }),
      });
    }

    const labels = new Map(this.runner.roster.map((b) => [b.cfg.id, b.cfg.label]));
    // A ledger rewrite (e.g. the fee backfill) leaves the dashboard holding the
    // old figures for every trade older than the recent window. It sets a
    // cursor, and each push carries one more chunk of older rows - upserted by
    // key - until the whole history has been re-sent.
    const cursor = this.store.getMeta(RESYNC_CURSOR_KEY);
    let chunk: ReturnType<Store['recentCopies']> = [];
    this.pendingCursor = null;
    if (cursor !== undefined) {
      chunk = this.store.copiesBefore(Number(cursor), RESYNC_CHUNK);
      this.pendingCursor = chunk.length > 0 ? String(Math.min(...chunk.map((t) => t.id))) : 'done';
    }
    const rows = new Map(this.store.recentCopies(RECENT_TRADES).map((t) => [t.id, t]));
    // Only configured slots: the ingest prunes every other bot's trades anyway.
    for (const t of chunk) if (labels.has(t.bot)) rows.set(t.id, t);
    const trades = [...rows.values()].map((t) => ({
      key: `${t.id}`,
      at: t.createdAt,
      bot: t.bot,
      label: labels.get(t.bot) ?? `bot${t.bot}`,
      paper: t.paper === 1,
      side: t.side,
      status: t.status,
      outcome: t.outcome,
      title: t.title,
      eventSlug: t.eventSlug,
      price: t.fillPrice,
      usd: t.usd,
      shares: t.shares,
      fee: t.fee,
      sourceWallet: t.sourceWallet,
      category: t.category ?? '',
      detail: t.detail ?? '',
    }));

    // Only configured slots, like the trades. A decision replaced since (a
    // deferred entry bought) was deleted with its id, so only its latest is sent.
    const fresh = this.store.decisionsAfter(Number(this.store.getMeta(DECISIONS_CURSOR_KEY) ?? 0), DECISIONS_PER_PUSH);
    this.pendingDecisions = fresh.length > 0 ? fresh[fresh.length - 1]!.id : null;
    const decisions = fresh
      .filter((d) => labels.has(d.bot))
      .map(({ id: _id, tokenId: _token, ...d }) => ({ ...d, key: `${d.bot}:${d.fillKey}`, label: labels.get(d.bot)! }));

    // Newest first, so a new report shows up on the next push even while old ones fill in.
    const reviews: ReviewRun[] = [];
    if (this.dashboardReviews) {
      for (const r of reviewFiles().reverse()) {
        if (reviews.length >= REVIEWS_PER_PUSH) break;
        if (this.dashboardReviews.has(r.id)) continue;
        const run = readReview(r.id);
        if (run) reviews.push(run);
      }
    }

    const targetPnl = this.cfg.targetPnlSyncMs > 0 ? this.targetPnlPart() : undefined;

    return {
      at: Date.now(),
      timezone: this.cfg.timezone,
      settle: this.runner.settleSchedule,
      bots,
      trades,
      decisions,
      registry: registrySnapshot(this.store, this.registryView()),
      ...(reviews.length ? { reviews } : {}),
      ...(targetPnl ? { targetPnl } : {}),
      apis: apiMeter.snapshot(),
    };
  }

  /** This push's share of the target P&L history; sets `pendingTargetPnl`. Public for the selftest. */
  targetPnlPart(): NonNullable<DashboardSnapshot['targetPnl']> {
    const cursor = Number(this.store.getMeta(TARGET_PNL_CURSOR_KEY) ?? 0);
    const fresh = this.store.targetPnlDaysAfter(cursor, TARGET_PNL_PER_PUSH);
    this.pendingTargetPnl = fresh.length > 0 ? fresh[fresh.length - 1]!.rev : null;
    const delivered = this.pendingTargetPnl ?? cursor;
    const revs = this.store.targetPnlWalletRevs();
    // A wallet whose rows were all delivered before, yet the dashboard says it
    // lacks (its store was rebuilt): re-sent whole, a few wallets a push.
    const lacking = this.dashboardTargetWallets
      ? [...revs].filter(([w, rev]) => rev <= cursor && !this.dashboardTargetWallets!.has(w)).map(([w]) => w)
      : [];
    const resend = lacking.slice(0, TARGET_PNL_RESEND_WALLETS);
    const rows = [...fresh, ...this.store.targetPnlDaysOf(resend)];
    const waiting = new Set(lacking.slice(TARGET_PNL_RESEND_WALLETS));
    // Synced = the dashboard holds the whole history once this push lands. A
    // wallet with no settled position has no rows and is synced as it is.
    const synced = this.store
      .targetSyncList()
      .filter((s) => s.syncedAt > 0 && (revs.get(s.wallet) ?? 0) <= delivered && !waiting.has(s.wallet));
    return { days: rows.map(({ rev: _rev, ...d }) => d), synced };
  }

  /** What the registry snapshot reads from the running bot: its bots and their switches. */
  private registryView() {
    return {
      bots: () => this.runner.roster.map((b) => b.cfg),
      isEnabled: (id: number) => {
        const b = this.runner.find(id);
        return b ? this.runner.isEnabled(b) : false;
      },
      marketScope: this.cfg.marketScope,
    };
  }

  /**
   * Ask the dashboard for queued commands (DASHBOARD_COMMAND_POLL_MS), so a
   * "stop live" from the dashboard waits seconds rather than a whole snapshot
   * interval. Sends the recent queue so the dashboard can show each command's
   * outcome; carries no trading state. Outbound like the push - the bot still
   * listens on no port. Never throws.
   */
  async pollCommands(): Promise<void> {
    if (!this.configured || this.polling) return;
    this.polling = true;
    try {
      const res = await fetch(`${this.cfg.dashboardUrl!.replace(/\/$/, '')}/api/commands/sync`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.dashboardSecret}` },
        body: JSON.stringify({ controls: this.store.recentControls(50) }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      this.pollFailures = 0;
      const reply = (await res.json().catch(() => null)) as { commands?: unknown } | null;
      const accepted = reply?.commands === undefined ? 0 : acceptDashboardCommands(this.store, reply.commands);
      if (accepted > 0) {
        log.info(`dashboard: ${accepted} command(s) queued`);
        this.runner.syncRegistry();
      }
    } catch (err) {
      // The push reports an unreachable dashboard; this only notes it rarely.
      if (++this.pollFailures % 40 === 1) log.debug('dashboard command poll failed - commands still ride the next push', err);
    } finally {
      this.polling = false;
    }
  }

  /**
   * Build and post one snapshot. Never throws.
   *
   * `force` bypasses the interval so a shutdown can flush a final state.
   */
  push(force = false): Promise<void> {
    if (!this.configured) return Promise.resolve();
    if (this.current) {
      // A routine push is covered by the one in flight. A forced one (a sweep
      // just finished, or shutdown) carries newer state, so it runs once after.
      if (!force) return this.current;
      this.forcedNext ??= this.current.then(() => {
        this.forcedNext = null;
        return this.push(true);
      });
      return this.forcedNext;
    }
    this.current = this.send(force).finally(() => {
      this.current = null;
    });
    return this.current;
  }

  private async send(force: boolean): Promise<void> {
    if (!force && Date.now() - this.lastSentAt < this.cfg.dashboardIntervalMs) return;
    this.lastSentAt = Date.now();

    try {
      const snapshot = await this.build();
      const res = await fetch(`${this.cfg.dashboardUrl!.replace(/\/$/, '')}/api/ingest`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.cfg.dashboardSecret}`,
        },
        body: JSON.stringify(snapshot),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`${res.status} ${res.statusText} ${body.slice(0, 200)}`);
      }
      if (this.failures > 0) {
        log.info(`dashboard reachable again after ${this.failures} failed push(es)`);
        this.failures = 0;
      }
      // Advanced only after the dashboard has accepted the chunk.
      if (this.pendingCursor === 'done') {
        this.store.deleteMeta(RESYNC_CURSOR_KEY);
        log.info('dashboard trade history resync complete');
      } else if (this.pendingCursor !== null) {
        this.store.setMeta(RESYNC_CURSOR_KEY, this.pendingCursor);
      }
      if (this.pendingDecisions !== null) this.store.setMeta(DECISIONS_CURSOR_KEY, String(this.pendingDecisions));
      log.debug(`pushed ${snapshot.bots.length} bot(s) to the dashboard`);

      // The dashboard answers with the commands people queued there (pause,
      // resume, run the review). This is the only way anything reaches the bot
      // from the dashboard: it rides the bot's own outbound push, so the bot
      // still listens on no port. They go into the registry queue like any
      // other request and are validated there; a bad body is ignored.
      const reply = (await res.json().catch(() => null)) as { commands?: unknown; reviews?: unknown; targetPnl?: { wallets?: unknown } } | null;
      if (Array.isArray(reply?.reviews)) {
        this.dashboardReviews = new Set(reply.reviews.filter((r): r is string => typeof r === 'string'));
      }
      // The reply lists the wallets held only when the rows were stored (the
      // ingest swallows a failed store), so only then does the cursor move.
      if (Array.isArray(reply?.targetPnl?.wallets)) {
        this.dashboardTargetWallets = new Set(reply.targetPnl.wallets.filter((w): w is string => typeof w === 'string').map((w) => w.toLowerCase()));
        if (this.pendingTargetPnl !== null) this.store.setMeta(TARGET_PNL_CURSOR_KEY, String(this.pendingTargetPnl));
      }
      if (reply?.commands !== undefined) {
        const accepted = acceptDashboardCommands(this.store, reply.commands);
        if (accepted > 0) {
          log.info(`dashboard: ${accepted} command(s) queued`);
          this.runner.syncRegistry();
        }
      }
    } catch (err) {
      this.failures++;
      // Loud once, then rarely. A dashboard outage is not a trading problem and
      // must not fill the log with the same line every few minutes.
      if (this.failures === 1 || this.failures % 20 === 0) {
        log.warn(`dashboard push failed (${this.failures}x) - trading is unaffected`, err);
      }
    }
  }
}
