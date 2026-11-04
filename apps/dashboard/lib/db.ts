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
import { sql, type Sql } from './sql';
import { categoryRanges, type CategoryFilter } from './category';
import type { BotMode } from './mode';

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
  /** Alias or short address; absent from bots older than 2026-10-22. */
  name?: string;
  entries: number;
  staked: number;
  closed: number;
  wins: number;
  realized: number;
  open: number;
  /** The gates the copier applies to this target; null for a former target, absent from older bots. */
  gates?: {
    minCopyUsd: number;
    maxSlippageCents: number;
    sizeUsd: number;
    maxBuyPrice: number;
    /** 0 = no limit of its own. */
    dailyLimitUsd: number;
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
 * One position per row - what the bot bought of an outcome and what it got
 * back - for the bot page's Activity tab.
 *
 * Grouped by event_slug + title + outcome (same key as getClosedRecords).
 * Title alone is not enough: prop markets reuse the question across matches
 * ("Total Kills Over/Under 27.5 in Game 1?", "Games Total: O/U 2.5"), and
 * grouping without the slug merged those into one Activity row with the wrong
 * link, bet, and P&L (slot 8, 2026-10-26).
 */
export interface ActivityRow {
  title: string;
  outcome: string;
  event_slug: string;
  buy_shares: number;
  sell_shares: number;
  bet: number;
  amount: number;
  fee: number;
  first_entry: string;
  final_exit: string | null;
  sources: string[];
}

export async function getActivityPage(bot: number, page: number, perPage = 100): Promise<{ rows: ActivityRow[]; total: number }> {
  await ensureSchema();
  const db = sql();
  const offset = Math.max(0, page - 1) * perPage;
  const [rows, count] = await Promise.all([
    db`
      SELECT title, outcome, event_slug,
             COALESCE(SUM(shares) FILTER (WHERE side = 'BUY'), 0) AS buy_shares,
             COALESCE(SUM(shares) FILTER (WHERE side = 'SELL'), 0) AS sell_shares,
             COALESCE(SUM(usd) FILTER (WHERE side = 'BUY'), 0) AS bet,
             COALESCE(SUM(usd) FILTER (WHERE side = 'SELL'), 0) AS amount,
             COALESCE(SUM(fee), 0) AS fee,
             MIN(at) FILTER (WHERE side = 'BUY') AS first_entry,
             MAX(at) FILTER (WHERE side = 'SELL') AS final_exit,
             COALESCE(ARRAY_AGG(DISTINCT source_wallet) FILTER (WHERE side = 'BUY' AND source_wallet <> ''), '{}') AS sources
        FROM trades
       WHERE bot = ${bot} AND status = 'filled'
       GROUP BY event_slug, title, outcome
      HAVING COUNT(*) FILTER (WHERE side = 'BUY') > 0
       ORDER BY COALESCE(MAX(at) FILTER (WHERE side = 'SELL'), MAX(at)) DESC
       LIMIT ${perPage} OFFSET ${offset}`,
    db`SELECT COUNT(*)::int AS n FROM (SELECT 1 FROM trades WHERE bot = ${bot} AND status = 'filled' AND side = 'BUY' GROUP BY event_slug, title, outcome) g`,
  ]);
  const list = (rows as unknown as ActivityRow[]).map((r) => ({
    ...r,
    buy_shares: Number(r.buy_shares),
    sell_shares: Number(r.sell_shares),
    bet: Number(r.bet),
    amount: Number(r.amount),
    fee: Number(r.fee),
    first_entry: toIso(r.first_entry) ?? String(r.first_entry),
    final_exit: toIso(r.final_exit),
    sources: Array.isArray(r.sources) ? r.sources : [],
  }));
  return { rows: list, total: (count as unknown as Array<{ n: number }>)[0]?.n ?? 0 };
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
