/**
 * Postgres access for the dashboard.
 *
 * Driver is chosen from DATABASE_URL (see `lib/sql.ts`):
 * - Neon HTTP on Vercel (`*.neon.tech`)
 * - `pg` for a normal Postgres URL (local install, Railway, …)
 * - PGlite file DB for local-only (`pglite` / `pglite:./data/dashboard`)
 *
 * The schema is created on demand (`ensureSchema`) so a fresh empty store is
 * enough to start — there is no migration step before the first snapshot.
 */
import { buildActivityRows, type ActivityFill, type ActivityRow } from './activity';
import { sql, type Sql } from './sql';
import { categoryRanges, type CategoryFilter } from './category';
import { portfolioResolver, walletOfKey, type PortfolioCategory } from './portfolio-key';
import type { BotMode } from './mode';

export type { ActivityRow };

export type { Sql };
export { sql };

let schemaReady: Promise<void> | null = null;

/** Idempotent, and memoised per warm function instance so it costs one round trip. */
export function ensureSchema(): Promise<void> {
  schemaReady ??= (async () => {
    const db = sql();
    await db`
      CREATE TABLE IF NOT EXISTS bot_state (
        bot                INTEGER PRIMARY KEY,
        label              TEXT NOT NULL,
        paper              BOOLEAN NOT NULL,
        enabled            BOOLEAN NOT NULL,
        mode               TEXT NOT NULL,
        wallets            JSONB NOT NULL DEFAULT '[]',
        size_usd           DOUBLE PRECISION NOT NULL DEFAULT 0,
        min_copy_usd       DOUBLE PRECISION NOT NULL DEFAULT 0,
        max_slippage_cents DOUBLE PRECISION NOT NULL DEFAULT 0,
        max_open_positions INTEGER NOT NULL DEFAULT 0,
        balance            DOUBLE PRECISION NOT NULL DEFAULT 0,
        equity             DOUBLE PRECISION NOT NULL DEFAULT 0,
        start_balance      DOUBLE PRECISION NOT NULL DEFAULT 0,
        realized           DOUBLE PRECISION NOT NULL DEFAULT 0,
        unrealized         DOUBLE PRECISION NOT NULL DEFAULT 0,
        total_pnl          DOUBLE PRECISION NOT NULL DEFAULT 0,
        open_positions     INTEGER NOT NULL DEFAULT 0,
        run_started_at     TIMESTAMPTZ,
        live_cash          DOUBLE PRECISION,
        positions          JSONB NOT NULL DEFAULT '[]',
        updated_at         TIMESTAMPTZ NOT NULL
      )`;
    await db`
      CREATE TABLE IF NOT EXISTS bot_daily (
        bot      INTEGER NOT NULL,
        day      DATE NOT NULL,
        realized DOUBLE PRECISION NOT NULL DEFAULT 0,
        entries  INTEGER NOT NULL DEFAULT 0,
        spent    DOUBLE PRECISION NOT NULL DEFAULT 0,
        PRIMARY KEY (bot, day)
      )`;
    await db`
      CREATE TABLE IF NOT EXISTS trades (
        key           TEXT PRIMARY KEY,
        at            TIMESTAMPTZ NOT NULL,
        bot           INTEGER NOT NULL,
        label         TEXT NOT NULL,
        paper         BOOLEAN NOT NULL,
        side          TEXT NOT NULL,
        status        TEXT NOT NULL,
        outcome       TEXT NOT NULL,
        title         TEXT NOT NULL,
        event_slug    TEXT NOT NULL DEFAULT '',
        price         DOUBLE PRECISION NOT NULL DEFAULT 0,
        usd           DOUBLE PRECISION NOT NULL DEFAULT 0,
        shares        DOUBLE PRECISION NOT NULL DEFAULT 0,
        source_wallet TEXT NOT NULL DEFAULT '',
        detail        TEXT NOT NULL DEFAULT ''
      )`;
    await db`CREATE INDEX IF NOT EXISTS trades_at_idx ON trades (at DESC)`;
    await db`CREATE INDEX IF NOT EXISTS trades_bot_at_idx ON trades (bot, at DESC)`;
    // What each bot did with each of its targets' fills (bot copy/decisions.ts),
    // for the bot page's target cards. One row per bot and fill; a deferred
    // entry's later buy replaces its row. Kept DECISION_KEEP_DAYS.
    await db`
      CREATE TABLE IF NOT EXISTS decisions (
        key           TEXT PRIMARY KEY,
        bot           INTEGER NOT NULL,
        paper         BOOLEAN NOT NULL,
        source_wallet TEXT NOT NULL,
        at            TIMESTAMPTZ NOT NULL,
        decided_at    TIMESTAMPTZ NOT NULL,
        side          TEXT NOT NULL,
        outcome       TEXT NOT NULL,
        title         TEXT NOT NULL,
        event_slug    TEXT NOT NULL DEFAULT '',
        source_price  DOUBLE PRECISION NOT NULL,
        source_usd    DOUBLE PRECISION NOT NULL,
        action        TEXT NOT NULL,
        kind          TEXT NOT NULL,
        reason        TEXT NOT NULL DEFAULT '',
        price         DOUBLE PRECISION,
        usd           DOUBLE PRECISION
      )`;
    await db`CREATE INDEX IF NOT EXISTS decisions_bot_wallet_at_idx ON decisions (bot, source_wallet, at DESC)`;
    await db`
      CREATE TABLE IF NOT EXISTS meta (
        k TEXT PRIMARY KEY,
        v JSONB NOT NULL
      )`;
    await db`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint   TEXT PRIMARY KEY,
        p256dh     TEXT NOT NULL,
        auth       TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await db`ALTER TABLE bot_state ADD COLUMN IF NOT EXISTS run_started_at TIMESTAMPTZ`;
    await db`ALTER TABLE bot_state ADD COLUMN IF NOT EXISTS deferred JSONB NOT NULL DEFAULT '[]'`;
    await db`ALTER TABLE bot_state ADD COLUMN IF NOT EXISTS targets JSONB NOT NULL DEFAULT '[]'`;
    await db`ALTER TABLE bot_state ADD COLUMN IF NOT EXISTS rails JSONB`;
    await db`ALTER TABLE trades ADD COLUMN IF NOT EXISTS fee DOUBLE PRECISION NOT NULL DEFAULT 0`;
    // The market's category per row (2026-11-16): one wallet can be an esports
    // and a sports portfolio of the same live bot, and only the category tells
    // their trades and decisions apart. '' = unknown, or from before the bot sent it.
    await db`ALTER TABLE trades ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT ''`;
    await db`ALTER TABLE decisions ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT ''`;
    // When the bot saw the signal (server clock), beside `at` (block time).
    // Latency stats must use this (bot review 2026-11-19 §4.4 #8).
    await db`ALTER TABLE decisions ADD COLUMN IF NOT EXISTS seen_at TIMESTAMPTZ`;
    // Copied wallets' settled P&L by category and UTC day, from the bot's
    // target-pnl.ts (lib/target-pnl.ts). The target cards' chart and calendar
    // read it instead of Polymarket's whole-wallet series.
    await db`
      CREATE TABLE IF NOT EXISTS target_pnl_days (
        wallet    TEXT NOT NULL,
        category  TEXT NOT NULL,
        day       DATE NOT NULL,
        pnl       DOUBLE PRECISION NOT NULL,
        fees      DOUBLE PRECISION NOT NULL,
        wins      INTEGER NOT NULL,
        losses    INTEGER NOT NULL,
        positions INTEGER NOT NULL,
        PRIMARY KEY (wallet, category, day)
      )`;
    // A wallet is here once its whole history has been delivered.
    await db`
      CREATE TABLE IF NOT EXISTS target_pnl_sync (
        wallet    TEXT PRIMARY KEY,
        synced_at TIMESTAMPTZ NOT NULL
      )`;
  })();
  return schemaReady;
}

// ── read models ────────────────────────────────────────────────────────────

export interface BotRow {
  bot: number;
  label: string;
  paper: boolean;
  enabled: boolean;
  mode: string;
  wallets: string[];
  size_usd: number;
  min_copy_usd: number;
  max_slippage_cents: number;
  max_open_positions: number;
  balance: number;
  equity: number;
  start_balance: number;
  realized: number;
  unrealized: number;
  total_pnl: number;
  open_positions: number;
  run_started_at: string | null;
  live_cash: number | null;
  positions: PositionRow[];
  deferred: DeferredRow[];
  /** Gates and results per copied target (portfolio bots). */
  targets: TargetRow[];
  /** Bot-wide rails; null from bots older than the column. */
  rails: BotRails | null;
  updated_at: string;
}

export interface PositionRow {
  tokenId: string;
  outcome: string;
  title: string;
  eventSlug: string;
  shares: number;
  cost: number;
  entryPrice: number;
  mark: number | null;
  /** Best bid; absent from bots older than 2026-11-23. */
  bid?: number | null;
  /** Best ask; absent from bots older than 2026-11-23. */
  ask?: number | null;
  unrealized: number;
  /** Unix ms kickoff; 0 / missing when unknown. */
  gameStartMs?: number;
  /** Targets whose buys this position holds; absent from bots older than 2026-10-25. */
  sources?: string[];
}

/** Buy queued until near kickoff (DEFER_UNTIL_START_MS). */
export interface DeferredRow {
  tokenId: string;
  outcome: string;
  title: string;
  eventSlug: string;
  sourcePrice: number;
  sourceWallet: string;
  queuedAt: number;
  readyAt: number;
  gameStartMs: number;
}

export interface TargetRow {
  wallet: string;
  /**
   * The portfolio: `<wallet>:<category>`, or the bare wallet for one with no
   * category. Absent from bots older than 2026-11-16 - read it with keyOf
   * (lib/portfolio-key.ts). One wallet can appear twice, once per category.
   */
  key?: string;
  /** esports / sports / weather / crypto; null (or absent) = a legacy target that copies the bot's scope. */
  category?: PortfolioCategory | null;
  /** Alias or short address; absent from bots older than 2026-10-22. */
  name?: string;
  entries: number;
  staked: number;
  closed: number;
  wins: number;
  realized: number;
  open: number;
  /**
   * Buy cell `X(Y)`: X = fill VWAP (price×shares÷shares), Y = unweighted
   * mean of fill prices (sum÷buys). Not usd÷shares — live usd includes fee. Absent from bots older than 2026-11-18.
   */
  avgBuy?: number;
  avgBuyMean?: number;
  /** The gates the copier applies to this target; null for a former target, absent from older bots. */
  gates?: {
    minCopyUsd: number;
    maxSlippageCents: number;
    sizeUsd: number;
    maxBuyPrice: number;
    /** 0 = no limit of its own. */
    dailyLimitUsd: number;
    /** Its own scope: (esports, sports, esports+sports); null or absent = the bot's. */
    scope?: string | null;
    /** usd or share: its own mode:, else the bot's; absent from bots older than 2026-11-18. */
    sizeMode?: string;
    /** manual / auto / flip / sell999: its own exit:, else the bot's; absent from bots older than 2026-11-18. */
    exitMode?: string;
    /** The market types copied (`spreads+totals.under`); null or absent = every market (since 2026-11-19). */
    markets?: string | null;
    /** any / pregame / inplay (the bot's entry-timing.ts); absent from bots older than 2026-11-21 (= any). */
    timing?: string;
    /** The leagues copied (`itf+wta`, the bot's league-filter.ts); null or absent = every league (since 2026-11-21). */
    leagues?: string | null;
    /** Set by a COPY<N>_TARGET_ line rather than inherited from the bot. */
    custom: boolean;
  } | null;
}

export interface BotRails {
  dailySpendLimitUsd: number;
  maxBuyPrice: number;
  /** 0 = no limit. */
  maxDaysToEnd: number;
  /** 0 = no limit. */
  maxUsdPerOutcome: number;
}

export interface DailyRow {
  bot: number;
  day: string;
  realized: number;
  entries: number;
  spent: number;
}

export interface TradeRow {
  key: string;
  at: string;
  bot: number;
  label: string;
  paper: boolean;
  side: string;
  status: string;
  outcome: string;
  title: string;
  event_slug: string;
  price: number;
  usd: number;
  shares: number;
  /** Taker fee in dollars, already inside usd/shares (so inside every P&L figure). */
  fee: number;
  source_wallet: string;
  /** The market's category ('' unknown / before 2026-11-16), which picks the source's portfolio. */
  category: string;
  detail: string;
}

export async function getBots(): Promise<BotRow[]> {
  await ensureSchema();
  const db = sql();
  const rows = (await db`
    SELECT b.bot, b.label, b.paper, b.enabled, b.mode, b.wallets,
           b.size_usd, b.min_copy_usd, b.max_slippage_cents, b.max_open_positions,
           b.balance, b.equity, b.start_balance, b.realized, b.unrealized,
           b.total_pnl, b.open_positions,
           COALESCE(b.run_started_at, t.started) AS run_started_at,
           b.live_cash, b.positions, COALESCE(b.deferred, '[]'::jsonb) AS deferred,
           COALESCE(b.targets, '[]'::jsonb) AS targets, b.rails, b.updated_at
      FROM bot_state b
      LEFT JOIN (
        SELECT bot, MIN(at) AS started
          FROM trades
         GROUP BY bot
      ) t ON t.bot = b.bot
     ORDER BY b.bot
  `) as unknown as BotRow[];
  return rows.map(normalizeBot);
}

export async function getBot(id: number): Promise<BotRow | null> {
  await ensureSchema();
  const db = sql();
  const rows = (await db`
    SELECT b.bot, b.label, b.paper, b.enabled, b.mode, b.wallets,
           b.size_usd, b.min_copy_usd, b.max_slippage_cents, b.max_open_positions,
           b.balance, b.equity, b.start_balance, b.realized, b.unrealized,
           b.total_pnl, b.open_positions,
           COALESCE(b.run_started_at, t.started) AS run_started_at,
           b.live_cash, b.positions, COALESCE(b.deferred, '[]'::jsonb) AS deferred,
           COALESCE(b.targets, '[]'::jsonb) AS targets, b.rails, b.updated_at
      FROM bot_state b
      LEFT JOIN (
        SELECT bot, MIN(at) AS started
          FROM trades
         GROUP BY bot
      ) t ON t.bot = b.bot
     WHERE b.bot = ${id}
  `) as unknown as BotRow[];
  const row = rows[0];
  return row ? normalizeBot(row) : null;
}

export interface ClosedRecord {
  wins: number;
  losses: number;
  /**
   * Worst peak-to-trough drop on the bankroll equity curve
   * (`start_balance` + cumulative closed P&L), in dollars. Always ≥ 0.
   */
  maxDrawdown: number;
  /** Lifetime filled BUY notional for this run (traded / staked dollars). */
  staked: number;
}

const EMPTY_RECORD: ClosedRecord = { wins: 0, losses: 0, maxDrawdown: 0, staked: 0 };

export function emptyClosedRecord(): ClosedRecord {
  return { ...EMPTY_RECORD };
}

/**
 * Win/loss, max drawdown, and staked notional per bot, from filled trades of
 * the bot's current mode.
 *
 * @param sinceDay Inclusive JST `YYYY-MM-DD` — only closes whose last fill is
 *   on/after this day, and BUY notional on/after this day. `null` = full run.
 *
 * A position is closed when bought shares are gone (same dust rule as the
 * bot). Grouping by event, title and outcome matches grouping by token: each
 * outcome is one market. P&L above zero is a win, below zero a loss; a scratch
 * is omitted so the rate is wins / (wins + losses).
 *
 * Max drawdown walks closes in settlement order. Full-run uses
 * `start_balance + cum(pnl)`; a window starts the curve at 0 so the figure is
 * peak-to-trough *inside* that window.
 *
 * Staked is sum of filled BUY `usd` — the denominator for traded ROI.
 */
export async function getClosedRecords(sinceDay: string | null = null): Promise<Map<number, ClosedRecord>> {
  await ensureSchema();
  const db = sql();
  const [closeRows, stakeRows] = sinceDay
    ? await Promise.all([
        db`
          SELECT t.bot,
                 b.start_balance,
                 SUM(CASE WHEN t.side = 'SELL' THEN t.usd ELSE -t.usd END) AS pnl,
                 MAX(t.at) AS closed_at
            FROM trades t
            JOIN bot_state b ON b.bot = t.bot AND b.paper = t.paper
           WHERE t.status = 'filled'
             AND (b.run_started_at IS NULL OR t.at >= b.run_started_at)
           GROUP BY t.bot, b.start_balance, t.event_slug, t.title, t.outcome
          HAVING SUM(CASE WHEN t.side = 'BUY' THEN t.shares ELSE -t.shares END) <= 0.01
             AND SUM(CASE WHEN t.side = 'BUY' THEN t.shares ELSE 0 END) > 0
             AND (MAX(t.at) AT TIME ZONE 'Asia/Tokyo')::date >= ${sinceDay}::date
           ORDER BY t.bot, MAX(t.at)
        `,
        db`
          SELECT t.bot, COALESCE(SUM(t.usd), 0) AS staked
            FROM trades t
            JOIN bot_state b ON b.bot = t.bot AND b.paper = t.paper
           WHERE t.status = 'filled'
             AND t.side = 'BUY'
             AND (b.run_started_at IS NULL OR t.at >= b.run_started_at)
             AND (t.at AT TIME ZONE 'Asia/Tokyo')::date >= ${sinceDay}::date
           GROUP BY t.bot
        `,
      ])
    : await Promise.all([
        db`
          SELECT t.bot,
                 b.start_balance,
                 SUM(CASE WHEN t.side = 'SELL' THEN t.usd ELSE -t.usd END) AS pnl,
                 MAX(t.at) AS closed_at
            FROM trades t
            JOIN bot_state b ON b.bot = t.bot AND b.paper = t.paper
           WHERE t.status = 'filled'
             AND (b.run_started_at IS NULL OR t.at >= b.run_started_at)
           GROUP BY t.bot, b.start_balance, t.event_slug, t.title, t.outcome
          HAVING SUM(CASE WHEN t.side = 'BUY' THEN t.shares ELSE -t.shares END) <= 0.01
             AND SUM(CASE WHEN t.side = 'BUY' THEN t.shares ELSE 0 END) > 0
           ORDER BY t.bot, MAX(t.at)
        `,
        db`
          SELECT t.bot, COALESCE(SUM(t.usd), 0) AS staked
            FROM trades t
            JOIN bot_state b ON b.bot = t.bot AND b.paper = t.paper
           WHERE t.status = 'filled'
             AND t.side = 'BUY'
             AND (b.run_started_at IS NULL OR t.at >= b.run_started_at)
           GROUP BY t.bot
        `,
      ]);
  const closes = closeRows as unknown as Array<{
    bot: number;
    start_balance: number;
    pnl: number;
    closed_at: string;
  }>;
  const stakes = stakeRows as unknown as Array<{ bot: number; staked: number }>;

  /** Windowed curves start at 0; full-run starts at bankroll. */
  const bankrollBase = sinceDay == null;

  const out = new Map<number, ClosedRecord>();
  let cur: number | null = null;
  let wins = 0;
  let losses = 0;
  let equity = 0;
  let peak = 0;
  let dd = 0;

  const flush = () => {
    if (cur == null) return;
    out.set(cur, { wins, losses, maxDrawdown: dd, staked: 0 });
  };

  for (const r of closes) {
    const bot = Number(r.bot);
    const pnl = Number(r.pnl);
    if (bot !== cur) {
      flush();
      cur = bot;
      wins = 0;
      losses = 0;
      const start = Number(r.start_balance);
      equity = bankrollBase && Number.isFinite(start) && start > 0 ? start : 0;
      peak = equity;
      dd = 0;
    }
    if (pnl > 0) wins++;
    else if (pnl < 0) losses++;
    equity += pnl;
    if (equity > peak) peak = equity;
    const drop = peak - equity;
    if (drop > dd) dd = drop;
  }
  flush();

  for (const r of stakes) {
    const bot = Number(r.bot);
    const staked = Number(r.staked) || 0;
    const prev = out.get(bot) ?? emptyClosedRecord();
    out.set(bot, { ...prev, staked });
  }
  return out;
}

/** One JST day of a paper bot's settled positions. */
export interface SettledDay {
  bot: number;
  day: string;
  pnl: number;
  entries: number;
  /** Bought on those same positions: the ROI's denominator. */
  staked: number;
}

/**
 * Paper bots' closed positions per bot and JST day, for the Bots page. Same
 * closed rule and grouping as getClosedRecords, dated by the last fill.
 *
 * Not bot_daily: that dates P&L by settlement but entries by purchase, so
 * "P&L / entries" would pair a day's result with other days' bets. Here both
 * figures describe the same positions.
 */
export async function getSettledDays(): Promise<SettledDay[]> {
  await ensureSchema();
  const rows = await sql()`
    WITH closes AS (
      SELECT t.bot,
             SUM(CASE WHEN t.side = 'SELL' THEN t.usd ELSE -t.usd END) AS pnl,
             SUM(CASE WHEN t.side = 'BUY' THEN t.usd ELSE 0 END) AS staked,
             MAX(t.at) AS closed_at
        FROM trades t
        JOIN bot_state b ON b.bot = t.bot AND b.paper = t.paper
       WHERE t.status = 'filled'
         AND b.paper
         AND (b.run_started_at IS NULL OR t.at >= b.run_started_at)
       GROUP BY t.bot, t.event_slug, t.title, t.outcome
      HAVING SUM(CASE WHEN t.side = 'BUY' THEN t.shares ELSE -t.shares END) <= 0.01
         AND SUM(CASE WHEN t.side = 'BUY' THEN t.shares ELSE 0 END) > 0
    )
    SELECT bot,
           to_char(closed_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS day,
           SUM(pnl) AS pnl,
           COUNT(*)::int AS entries,
           SUM(staked) AS staked
      FROM closes
     GROUP BY 1, 2
     ORDER BY 2`;
  return (rows as unknown as SettledDay[]).map((r) => ({
    bot: Number(r.bot),
    day: r.day,
    pnl: Number(r.pnl),
    entries: Number(r.entries),
    staked: Number(r.staked),
  }));
}

/**
 * One target's JST day on a multi-wallet bot. Profit, entries and spent are all
 * dated by the position's final exit (same closed lots), so daily ROI is
 * realised ÷ what those same positions cost — not exit-day profit over buy-day
 * stake (which mixed unrelated trades until 2026-11-09).
 */
export interface TargetDailyRow {
  wallet: string;
  /** The lots' market category ('' unknown): with the wallet, which portfolio the day belongs to. */
  category: string;
  day: string;
  realized: number;
  entries: number;
  spent: number;
  /** Closed positions that day (one per outcome lot). */
  closed: number;
  /** Of those, how many finished green. */
  wins: number;
}

/** Per-portfolio average buy from this bot's trade history (filled BUYs). */
export type AvgBuyRow = { avgBuy: number; avgBuyMean: number; buys: number };

/**
 * Fill VWAP (price×shares÷shares) and unweighted (sum of prices ÷ buys) average
 * buy fill per portfolio key. Used for the Portfolio Buy column so the cell
 * fills from history even when a bot push has not yet sent avgBuy. Not
 * usd÷shares: live usd includes the taker fee on top of the fill.
 */
export async function getBotAvgBuys(
  bot: number,
  keys: string[],
): Promise<Record<string, AvgBuyRow>> {
  await ensureSchema();
  if (keys.length === 0) return {};
  const resolve = portfolioResolver(keys);
  const rows = (await sql()`
    SELECT lower(t.source_wallet) AS wallet,
           t.category,
           COUNT(*)::int AS buys,
           COALESCE(SUM(t.shares), 0)::float AS shares,
           COALESCE(SUM(t.price * t.shares), 0)::float AS fill_notional,
           COALESCE(SUM(t.price), 0)::float AS price_sum
      FROM trades t
      JOIN bot_state b ON b.bot = t.bot AND b.paper = t.paper
     WHERE t.bot = ${bot}
       AND t.status = 'filled'
       AND t.side = 'BUY'
       AND t.source_wallet LIKE '0x%'
       AND (b.run_started_at IS NULL OR t.at >= b.run_started_at)
     GROUP BY lower(t.source_wallet), t.category`) as unknown as Array<{
    wallet: string;
    category: string;
    buys: number;
    shares: number;
    fill_notional: number;
    price_sum: number;
  }>;
  const out: Record<string, { shares: number; fillNotional: number; priceSum: number; buys: number }> = {};
  for (const r of rows) {
    const key = resolve(r.wallet, r.category || null);
    if (!key) continue;
    const cur = out[key] ?? { shares: 0, fillNotional: 0, priceSum: 0, buys: 0 };
    cur.shares += Number(r.shares) || 0;
    cur.fillNotional += Number(r.fill_notional) || 0;
    cur.priceSum += Number(r.price_sum) || 0;
    cur.buys += Number(r.buys) || 0;
    out[key] = cur;
  }
  const result: Record<string, AvgBuyRow> = {};
  for (const [key, v] of Object.entries(out)) {
    if (!(v.buys > 0) || !(v.shares > 0)) continue;
    result[key] = {
      avgBuy: v.fillNotional / v.shares,
      avgBuyMean: v.priceSum / v.buys,
      buys: v.buys,
    };
  }
  return result;
}

export async function getBotTargetDaily(bot: number): Promise<TargetDailyRow[]> {
  await ensureSchema();
  const rows = await sql()`
    WITH closes AS (
      SELECT t.event_slug, t.title, t.outcome,
             SUM(CASE WHEN t.side = 'SELL' THEN t.usd ELSE 0 END)
               / NULLIF(SUM(CASE WHEN t.side = 'SELL' THEN t.shares ELSE 0 END), 0) AS exit_price,
             MAX(t.at) AS closed_at
        FROM trades t
        JOIN bot_state b ON b.bot = t.bot AND b.paper = t.paper
       WHERE t.bot = ${bot}
         AND t.status = 'filled'
         AND (b.run_started_at IS NULL OR t.at >= b.run_started_at)
       GROUP BY t.event_slug, t.title, t.outcome
      HAVING SUM(CASE WHEN t.side = 'BUY' THEN t.shares ELSE -t.shares END) <= 0.01
         AND SUM(CASE WHEN t.side = 'BUY' THEN t.shares ELSE 0 END) > 0
    ),
    lots AS (
      SELECT t.source_wallet, t.category,
             t.event_slug, t.title, t.outcome,
             SUM(t.usd) AS cost,
             SUM(t.shares) AS shares,
             COUNT(*)::int AS entries
        FROM trades t
        JOIN bot_state b ON b.bot = t.bot AND b.paper = t.paper
       WHERE t.bot = ${bot}
         AND t.status = 'filled'
         AND t.side = 'BUY'
         AND t.source_wallet LIKE '0x%'
         AND (b.run_started_at IS NULL OR t.at >= b.run_started_at)
       GROUP BY t.source_wallet, t.category, t.event_slug, t.title, t.outcome
    )
    SELECT lower(l.source_wallet) AS wallet,
           l.category,
           to_char(c.closed_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS day,
           SUM(l.shares * c.exit_price - l.cost) AS realized,
           SUM(l.entries)::int AS entries,
           SUM(l.cost) AS spent,
           COUNT(*)::int AS closed,
           SUM(CASE WHEN l.shares * c.exit_price - l.cost > 0 THEN 1 ELSE 0 END)::int AS wins
      FROM lots l
      JOIN closes c
        ON c.event_slug = l.event_slug AND c.title = l.title AND c.outcome = l.outcome
     GROUP BY 1, 2, 3
     ORDER BY 3, 1, 2`;
  return (rows as unknown as TargetDailyRow[]).map((r) => ({
    wallet: String(r.wallet),
    category: String(r.category ?? ''),
    day: r.day,
    realized: Number(r.realized) || 0,
    entries: Number(r.entries) || 0,
    spent: Number(r.spent) || 0,
    closed: Number(r.closed) || 0,
    wins: Number(r.wins) || 0,
  }));
}

/**
 * One bot's closed positions by final-exit JST day — Profit, entries and spent
 * on the same lots. Used by the bot page P&L history instead of bot_daily
 * (which dated entries by purchase and profit by exit).
 */
export async function getBotChartDaily(bot: number): Promise<Array<{ day: string; realized: number; entries: number; spent: number }>> {
  await ensureSchema();
  const rows = await sql()`
    WITH closes AS (
      SELECT SUM(CASE WHEN t.side = 'SELL' THEN t.usd ELSE -t.usd END) AS pnl,
             SUM(CASE WHEN t.side = 'BUY' THEN t.usd ELSE 0 END) AS staked,
             SUM(CASE WHEN t.side = 'BUY' THEN 1 ELSE 0 END)::int AS entries,
             MAX(t.at) AS closed_at
        FROM trades t
        JOIN bot_state b ON b.bot = t.bot AND b.paper = t.paper
       WHERE t.bot = ${bot}
         AND t.status = 'filled'
         AND (b.run_started_at IS NULL OR t.at >= b.run_started_at)
       GROUP BY t.event_slug, t.title, t.outcome
      HAVING SUM(CASE WHEN t.side = 'BUY' THEN t.shares ELSE -t.shares END) <= 0.01
         AND SUM(CASE WHEN t.side = 'BUY' THEN t.shares ELSE 0 END) > 0
    )
    SELECT to_char(closed_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS day,
           SUM(pnl) AS realized,
           SUM(entries)::int AS entries,
           SUM(staked) AS spent
      FROM closes
     GROUP BY 1
     ORDER BY 1`;
  return (rows as unknown as Array<{ day: string; realized: number; entries: number; spent: number }>).map((r) => ({
    day: r.day,
    realized: Number(r.realized) || 0,
    entries: Number(r.entries) || 0,
    spent: Number(r.spent) || 0,
  }));
}

/**
 * Daily realised / spent buckets. Pass `null` for every stored day (chart "all");
 * otherwise only the last `days` calendar days.
 */
export async function getDaily(days: number | null = 30, bot?: number): Promise<DailyRow[]> {
  await ensureSchema();
  if (days == null) {
    const rows =
      bot === undefined
        ? await sql()`SELECT bot, to_char(day,'YYYY-MM-DD') AS day, realized, entries, spent
                        FROM bot_daily ORDER BY day`
        : await sql()`SELECT bot, to_char(day,'YYYY-MM-DD') AS day, realized, entries, spent
                        FROM bot_daily WHERE bot = ${bot} ORDER BY day`;
    return rows as unknown as DailyRow[];
  }
  const rows =
    bot === undefined
      ? await sql()`SELECT bot, to_char(day,'YYYY-MM-DD') AS day, realized, entries, spent
                      FROM bot_daily WHERE day >= current_date - ${days}::int ORDER BY day`
      : await sql()`SELECT bot, to_char(day,'YYYY-MM-DD') AS day, realized, entries, spent
                      FROM bot_daily WHERE bot = ${bot} AND day >= current_date - ${days}::int ORDER BY day`;
  return rows as unknown as DailyRow[];
}

export async function getTrades(limit = 100, bot?: number): Promise<TradeRow[]> {
  await ensureSchema();
  if (bot !== undefined) return getTradesForBot(bot, limit);
  const rows = await sql()`SELECT * FROM trades ORDER BY at DESC LIMIT ${limit}`;
  return rows as unknown as TradeRow[];
}

/**
 * The newest trades under the Trades page's filters, filtered in the query.
 *
 * Until 2026-11-04 the page took the newest 200 trades of every bot and
 * filtered them afterwards. At ~370 trades a day, mostly automatic paper bots,
 * those 200 reached back only ~12 h, so "Live" hid slot 100's 08:53 JST flip
 * sell (272 trades back, 10 of them live) behind the paper bots' traffic.
 */
export async function getFilteredTrades(
  limit: number,
  mode: BotMode,
  cat: CategoryFilter,
): Promise<TradeRow[]> {
  await ensureSchema();
  const paper = mode === 'all' ? null : mode === 'paper';
  // Every category is at most two slot blocks; pad with an empty range.
  const [[lo1, hi1], [lo2, hi2] = [1, 0]] = categoryRanges(cat);
  const rows = await sql()`SELECT * FROM trades
    WHERE (${paper}::boolean IS NULL OR paper = ${paper}::boolean)
      AND (bot BETWEEN ${lo1}::int AND ${hi1}::int OR bot BETWEEN ${lo2}::int AND ${hi2}::int)
    ORDER BY at DESC LIMIT ${limit}`;
  return rows as unknown as TradeRow[];
}

/** Recent trades for one bot slot, newest first. */
export async function getTradesForBot(bot: number, limit = 100): Promise<TradeRow[]> {
  await ensureSchema();
  const rows =
    await sql()`SELECT * FROM trades WHERE bot = ${bot} ORDER BY at DESC LIMIT ${limit}`;
  return rows as unknown as TradeRow[];
}

/** One bot's decision on one of its target's fills (bot copy/decisions.ts). */
export interface DecisionRow {
  key: string;
  bot: number;
  paper: boolean;
  source_wallet: string;
  /** The market's category; '' when the copier skipped before reading the market, or from before 2026-11-16. */
  category: string;
  /** The target's fill. */
  at: string;
  /** When the bot saw the signal (server clock); null on rows from before 2026-11-19. */
  seen_at: string | null;
  decided_at: string;
  side: string;
  outcome: string;
  title: string;
  event_slug: string;
  source_price: number;
  source_usd: number;
  action: string;
  /** copied, deferred, floor, slippage, ... - lib/decisions.ts labels each. */
  kind: string;
  reason: string;
  /** Ours, when it bought or sold. */
  price: number | null;
  usd: number | null;
}

/** Decisions older than this are dropped on ingest; the bot keeps as long. */
export const DECISION_KEEP_DAYS = 14;

/** One decision as the bot pushes it (bot dashboard.ts); from 2026-11-06. */
export interface IncomingDecision {
  key: string; bot: number; paper: boolean; sourceWallet: string; at: number; decidedAt: number;
  side: string; outcome: string; title: string; eventSlug: string; sourcePrice: number; sourceUsd: number;
  action: string; kind: string; reason: string; price: number | null; usd: number | null;
  /** From 2026-11-16; absent from an older bot. */
  category?: string;
  /** When the bot saw the signal (server clock); from 2026-11-19. */
  seenAt?: number;
}

/**
 * Store a push's decisions; returns how many. Up to a thousand a push (a
 * backlog after an outage), so one statement rather than a row each. A later
 * decision on the same fill - a deferred entry bought or cancelled - replaces
 * the earlier.
 */
export async function storeDecisions(input: unknown): Promise<number> {
  const decisions = (Array.isArray(input) ? (input as IncomingDecision[]) : []).filter(
    (d) => d && typeof d.key === 'string' && Number.isFinite(d.bot) && Number.isFinite(d.at),
  );
  if (decisions.length === 0) return 0;
  await ensureSchema();
  const col = <T,>(f: (d: IncomingDecision) => T): T[] => decisions.map(f);
  const iso = (ms: number) => new Date(ms).toISOString();
  const num = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  const seenIso = (d: IncomingDecision) =>
    Number.isFinite(d.seenAt) && (d.seenAt as number) > 0 ? iso(d.seenAt as number) : null;
  await sql()`
    INSERT INTO decisions (key, bot, paper, source_wallet, at, seen_at, decided_at, side, outcome, title, event_slug,
      source_price, source_usd, action, kind, reason, price, usd, category)
    SELECT DISTINCT ON (t.key) * FROM unnest(
      ${col((d) => d.key)}::text[], ${col((d) => Math.trunc(d.bot))}::int[], ${col((d) => Boolean(d.paper))}::bool[],
      ${col((d) => String(d.sourceWallet ?? '').toLowerCase())}::text[], ${col((d) => iso(d.at))}::timestamptz[],
      ${col(seenIso)}::timestamptz[],
      ${col((d) => iso(d.decidedAt || d.at))}::timestamptz[], ${col((d) => String(d.side ?? ''))}::text[],
      ${col((d) => String(d.outcome ?? ''))}::text[], ${col((d) => String(d.title ?? ''))}::text[],
      ${col((d) => String(d.eventSlug ?? ''))}::text[], ${col((d) => Number(d.sourcePrice) || 0)}::float8[],
      ${col((d) => Number(d.sourceUsd) || 0)}::float8[], ${col((d) => String(d.action ?? ''))}::text[],
      ${col((d) => String(d.kind ?? 'skip'))}::text[], ${col((d) => String(d.reason ?? ''))}::text[],
      ${col((d) => num(d.price))}::float8[], ${col((d) => num(d.usd))}::float8[],
      ${col((d) => String(d.category ?? ''))}::text[]
    ) AS t(key, bot, paper, source_wallet, at, seen_at, decided_at, side, outcome, title, event_slug,
           source_price, source_usd, action, kind, reason, price, usd, category)
    ORDER BY t.key, t.decided_at DESC
    ON CONFLICT (key) DO UPDATE SET
      category = EXCLUDED.category, seen_at = EXCLUDED.seen_at,
      decided_at = EXCLUDED.decided_at, action = EXCLUDED.action, kind = EXCLUDED.kind,
      reason = EXCLUDED.reason, price = EXCLUDED.price, usd = EXCLUDED.usd,
      outcome = EXCLUDED.outcome, title = EXCLUDED.title, event_slug = EXCLUDED.event_slug`;
  return decisions.length;
}

export interface TargetDecisions {
  /** The latest, newest first. */
  recent: DecisionRow[];
  /** Every decision kept (DECISION_KEEP_DAYS), counted by kind. */
  counts: Record<string, number>;
}

/**
 * One bot's latest `limit` decisions for each of its portfolios (`keys`, see
 * lib/portfolio-key.ts), with the counts over everything kept, keyed by the
 * portfolio key as given. For the target cards. A wallet that is two
 * portfolios has its decisions split by market category (portfolioResolver).
 */
export async function getTargetDecisions(bot: number, keys: string[], limit: number): Promise<Map<string, TargetDecisions>> {
  const out = new Map(keys.map((k): [string, TargetDecisions] => [k.toLowerCase(), { recent: [], counts: {} }]));
  if (keys.length === 0) return out;
  await ensureSchema();
  const db = sql();
  const lower = [...new Set(keys.map(walletOfKey))];
  const resolve = portfolioResolver(keys);
  const of = (wallet: string, category: string) => {
    const k = resolve(wallet, category);
    return k ? out.get(k) : undefined;
  };
  // Per wallet AND category: a two-portfolio wallet gets `limit` rows for each.
  const [rows, counts] = await Promise.all([
    db`SELECT * FROM (
         SELECT d.*, row_number() OVER (PARTITION BY source_wallet, category ORDER BY at DESC, decided_at DESC) AS rn
           FROM decisions d WHERE bot = ${bot} AND source_wallet = ANY(${lower})
       ) x WHERE rn <= ${limit} ORDER BY at DESC`,
    db`SELECT source_wallet, category, kind, COUNT(*)::int AS n FROM decisions
        WHERE bot = ${bot} AND source_wallet = ANY(${lower}) GROUP BY source_wallet, category, kind`,
  ]);
  for (const r of rows as unknown as DecisionRow[]) of(r.source_wallet, r.category ?? '')?.recent.push(r);
  for (const c of counts as unknown as Array<{ source_wallet: string; category: string; kind: string; n: number }>) {
    const t = of(c.source_wallet, c.category ?? '');
    if (t) t.counts[c.kind] = (t.counts[c.kind] ?? 0) + Number(c.n);
  }
  // A one-portfolio wallet collects every category's partition: newest `limit` overall.
  for (const t of out.values()) {
    t.recent.sort((a, b) => Date.parse(String(b.at)) - Date.parse(String(a.at)) || Date.parse(String(b.decided_at)) - Date.parse(String(a.decided_at)));
    t.recent.splice(limit);
  }
  return out;
}

/** One page of a bot's trades, newest first, and how many there are in all. */
export async function getTradesPage(bot: number, page: number, perPage = 100): Promise<{ rows: TradeRow[]; total: number }> {
  await ensureSchema();
  const db = sql();
  const offset = Math.max(0, page - 1) * perPage;
  const [rows, count] = await Promise.all([
    db`SELECT * FROM trades WHERE bot = ${bot} ORDER BY at DESC LIMIT ${perPage} OFFSET ${offset}`,
    db`SELECT COUNT(*)::int AS n FROM trades WHERE bot = ${bot}`,
  ]);
  return { rows: rows as unknown as TradeRow[], total: (count as unknown as Array<{ n: number }>)[0]?.n ?? 0 };
}

/**
 * One position per row for the bot page's Activity tab. A flip exit of one
 * target is its own row; the other targets' shares of that outcome stay on
 * the row that redeems. See buildActivityRows.
 */
export async function getActivityPage(
  bot: number,
  page: number,
  perPage = 100,
): Promise<{ rows: ActivityRow[]; total: number }> {
  await ensureSchema();
  const db = sql();
  const offset = Math.max(0, page - 1) * perPage;
  const fills = (await db`
    SELECT title, outcome, event_slug, side, shares, usd, fee, at, source_wallet, category, detail
      FROM trades
     WHERE bot = ${bot} AND status = 'filled'`) as unknown as ActivityFill[];
  const all = buildActivityRows(fills);
  return { rows: all.slice(offset, offset + perPage), total: all.length };
}

export async function getMeta<T>(key: string): Promise<T | null> {
  await ensureSchema();
  const rows = (await sql()`SELECT v FROM meta WHERE k = ${key}`) as unknown as Array<{ v: T }>;
  return rows[0]?.v ?? null;
}

function normalizeBot(row: BotRow): BotRow {
  return {
    ...row,
    run_started_at: toIso(row.run_started_at),
    updated_at: toIso(row.updated_at) ?? row.updated_at,
    wallets: Array.isArray(row.wallets) ? row.wallets : [],
    positions: Array.isArray(row.positions) ? row.positions : [],
    deferred: Array.isArray(row.deferred) ? row.deferred : [],
    targets: Array.isArray(row.targets) ? row.targets : [],
  };
}

function toIso(v: string | Date | null | undefined): string | null {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  return v;
}
