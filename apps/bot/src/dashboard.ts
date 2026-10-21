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
import type { Config } from './config.js';
import { mapLimit } from './concurrency.js';
import { logger } from './logger.js';
import type { Store } from './store.js';
import { formatDay, startOfDayMs } from './time.js';
import type { CopyRunner } from './copy/runner.js';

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
    unrealized: number;
    /** Unix ms kickoff; 0 / omitted when unknown. */
    gameStartMs?: number;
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
   * Results split by copied target - one row per wallet that has entries.
   * A portfolio bot follows several; its total hides which ones earn.
   */
  targets: Array<{ wallet: string; entries: number; staked: number; closed: number; wins: number; realized: number; open: number }>;
  /** Local-day buckets, oldest first. */
  daily: Array<{ day: string; realized: number; entries: number; spent: number }>;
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
    detail: string;
  }>;
}

/** `2026-08-29` in the operator's zone, so an evening's fixtures stay on one day. */
function dayKey(ms: number): string {
  return formatDay(ms);
}

export class DashboardReporter {
  private lastSentAt = 0;
  private failures = 0;
  /** Where the resync cursor moves once this push lands; 'done' clears it. */
  private pendingCursor: string | null = null;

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
          unrealized: p.unrealized,
          gameStartMs: kickoffs[i] ?? 0,
        })),
        deferred: bot.copier.listDeferred(),
        targets: this.store.targetBreakdown(bot.cfg.id, bot.cfg.paper),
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
      detail: t.detail ?? '',
    }));

    return { at: Date.now(), timezone: this.cfg.timezone, settle: this.runner.settleSchedule, bots, trades };
  }

  /**
   * Build and post one snapshot. Never throws.
   *
   * `force` bypasses the interval so a shutdown can flush a final state.
   */
  async push(force = false): Promise<void> {
    if (!this.configured) return;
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
      log.debug(`pushed ${snapshot.bots.length} bot(s) to the dashboard`);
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
