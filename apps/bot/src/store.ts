import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { logger } from './logger.js';
import { startOfDayMs } from './time.js';
import type { EventInfo, MarketPeer, PositionEvent, Side, TrackedEntry } from './types.js';

const log = logger('store');

/** Activity + seen-trade rows older than this are pruned on boot and hourly. */
const RETENTION_MS = 7 * 86_400_000;
/** Esports verdicts are re-checked after this long; tags rarely change. */
const EVENT_CACHE_TTL_MS = 14 * 86_400_000;
/** Below this a remaining position is rounding dust rather than a holding. */
const OPEN_DUST_SHARES = 0.01;
/** A ledger row's market category from `event_cache e`, as markets.ts decides it (esports wins); '' when uncategorised. */
const EVENT_CATEGORY_SQL = `CASE WHEN e.is_esports = 1 THEN 'esports' WHEN e.is_sport = 1 THEN 'sports' WHEN e.is_weather = 1 THEN 'weather' ELSE '' END`;
/** Copy decisions kept for the dashboard's target cards, which show the latest few. */
const DECISION_KEEP_DAYS = 14;

/** One bot's decision on one target fill, as stored and pushed (copy/decisions.ts). */
export interface DecisionRow {
  id: number;
  bot: number;
  paper: boolean;
  fillKey: string;
  sourceWallet: string;
  /** The target's fill (block time when the feed has it, else when we saw it). */
  at: number;
  /**
   * When the bot saw the signal (server clock). Latency stats must use this,
   * not `at`: chain blockTime is a median ~0.86 s later (review 2026-11-19 §4.4 #8).
   * 0 on rows written before the column existed.
   */
  seenAt: number;
  decidedAt: number;
  side: string;
  tokenId: string;
  outcome: string;
  title: string;
  eventSlug: string;
  sourcePrice: number;
  sourceUsd: number;
  action: string;
  kind: string;
  reason: string;
  price: number | null;
  usd: number | null;
  /** The market's category, read from the event cache ('' when unknown); not stored - recordDecision ignores it. */
  category?: string;
}

/** One wallet's settled result on one UTC day in one category (target-pnl.ts), as pushed to the dashboard. */
export interface TargetPnlDay {
  wallet: string;
  /** esports | sports | weather | other. */
  category: string;
  day: string;
  /** Sum of the positions' total P&L, net of their entry fees. */
  pnl: number;
  fees: number;
  wins: number;
  losses: number;
  positions: number;
  rev: number;
}

/** One automatic paper bot in the registry. `status`: active, paused or retired. */
export interface AutoBotRow {
  id: number;
  category: string;
  wallet: string;
  label: string;
  minCopyUsd: number;
  maxSlippageCents: number;
  /** Its own max buy price; null = the shared COPY_MAX_BUY_PRICE / MAX_BUY_PRICE. */
  maxBuyPrice: number | null;
  /** Its own min buy price; null = the shared COPY_MIN_BUY_PRICE (0 = off). */
  minBuyPrice: number | null;
  /** Skip in-play; null = the shared COPY_PREGAME_ONLY. */
  pregameOnly: number | null;
  /** Skip pre-game buys (entry-timing.ts timing:inplay); null = the shared COPY_INPLAY_ONLY. */
  inplayOnly: number | null;
  /** Its own market filter (`spreads+totals.under`, market-filter.ts); null = every market. */
  markets: string | null;
  /** Its own league filter (`itf+wta`, league-filter.ts); null = every league. */
  leagues: string | null;
  status: string;
  reason: string;
  createdAt: number;
  updatedAt: number;
}

export interface RegistryEvent {
  id: number;
  at: number;
  bot: number | null;
  wallet: string;
  action: string;
  detail: string;
  actor: string;
}

interface ControlRow {
  id: number;
  at: number;
  actor: string;
  kind: string;
  payload: string;
  status: string;
  result: string;
  done_at: number | null;
}

/** A requested registry change, waiting for the running bot (or already handled). */
export interface ControlItem {
  id: number;
  at: number;
  actor: string;
  kind: string;
  payload: Record<string, unknown>;
  status: string;
  result: string;
  doneAt: number | null;
}

/** A live request's Telegram confirmation: its nonce, deadline and the DMs that carry it. */
export interface ApprovalRow {
  controlId: number;
  nonce: string;
  expiresAt: number;
  messages: Array<{ chat: number; id: number }>;
  decidedBy: string | null;
  decidedAt: number | null;
}

/** A live target as approved: `gates` are TargetSettings, `status` active or removed. */
export interface LiveTargetRow {
  bot: number;
  wallet: string;
  /** The portfolio's category; '' = a target from before portfolios had one. */
  category?: string;
  label: string;
  /** Numbers, `scope` as a list of categories, `sizeMode` as usd / share, `markets` as a list of {type, side?} (market-filter.ts). */
  gates: Record<string, number | string | readonly string[] | ReadonlyArray<{ type: string; side?: string }>>;
  status: string;
  actor: string;
  controlId: number | null;
  updatedAt: number;
}

/**
 * Per-live-bot portfolio mark + fav. Kept after a target is removed so marks
 * are never reused; fav is the operator's ranking (0..13), default 0.
 */
export interface LivePortfolioRow {
  bot: number;
  wallet: string;
  /** '' = a portfolio from before they had a category. */
  category: string;
  mark: number;
  fav: number;
  updatedAt: number;
}

function toControl(r: ControlRow): ControlItem {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(r.payload) as Record<string, unknown>;
  } catch {
    // A malformed payload is rejected by the applier with the raw text in view.
    payload = { raw: r.payload };
  }
  return { id: r.id, at: r.at, actor: r.actor, kind: r.kind, payload, status: r.status, result: r.result, doneAt: r.done_at };
}

/** One 99.9c take-profit sell (exit_orders). */
export interface ExitOrderRow {
  orderId: string;
  bot: number;
  tokenId: string;
  sourceWallet: string;
  price: number;
  shares: number;
  /** Shares of it already booked as SELL rows. */
  booked: number;
  status: string;
  createdAt: number;
}

export interface OpenPosition {
  tokenId: string;
  conditionId: string;
  outcome: string;
  title: string;
  eventSlug: string;
  shares: number;
  cost: number;
  entryPrice: number;
}

/**
 * Net open position per token: shares bought minus shares sold.
 *
 * The existence of a SELL row is not enough to call a position closed. Exits
 * are scaled to what the copied wallet sold, so a wallet trimming a third of
 * its holding leaves two thirds that still has to be marked, settled and
 * reported - under the old "any sell closes it" rule that remainder became
 * invisible: never marked, never redeemed, silently dropped from equity.
 *
 * Cost is apportioned to the shares that remain, so a partial exit books its
 * own slice of P&L and the open remainder keeps the rest of the basis.
 * Placeholders are (paper, paper).
 */
/**
 * The same net-position question, answered from the incremental roll-up.
 *
 * Identical in meaning to NET_POSITION_SQL below, which stays as the reference
 * definition the selftest checks this against.
 */
const BOOK_POSITION_SQL = `
  SELECT token_id AS tokenId, condition_id AS conditionId, outcome, title, event_slug AS eventSlug,
         buy_shares - sell_shares AS shares,
         buy_usd * (buy_shares - sell_shares) / buy_shares AS cost,
         -- Fill VWAP (not buy_usd/shares): live usd includes the taker fee on
         -- top, so cost÷shares showed 60.2¢ when the exchange fill was 59¢
         -- (103 luckycat POR/NYK 2026-11-21). Paper takes the fee out of
         -- shares, so both land on the booked fill_price.
         buy_fill / buy_shares AS entryPrice
    FROM copy_book
   WHERE bot = ? AND paper = ?
     AND buy_shares > 0 AND buy_shares - sell_shares > ${OPEN_DUST_SHARES}`;

/**
 * Reference definition of a net position, derived from the trade rows.
 *
 * Superseded on the hot path by `copy_book` (see BOOK_POSITION_SQL) because it
 * groups over a bot's ENTIRE history rather than over what it holds: measured
 * on a synthetic book it went 3.7ms at 17k rows to 35ms at 215k, and
 * copy_positions is the P&L ledger, so it only ever grows. Kept because it is
 * the definition the roll-up has to agree with, and the selftest asserts they
 * do on every shape that matters - partial exits, dust, settlement.
 */
const NET_POSITION_SQL = `
  SELECT b.token_id AS tokenId, b.conditionId, b.outcome, b.title, b.eventSlug,
         b.shares - COALESCE(s.sold, 0) AS shares,
         b.cost * (b.shares - COALESCE(s.sold, 0)) / b.shares AS cost,
         b.fill / b.shares AS entryPrice
    FROM (SELECT token_id, MIN(condition_id) AS conditionId, MIN(outcome) AS outcome,
                 MIN(title) AS title, MIN(event_slug) AS eventSlug,
                 SUM(shares) AS shares, SUM(usd) AS cost,
                 SUM(fill_price * shares) AS fill
            FROM copy_positions
           WHERE status = 'filled' AND side = 'BUY' AND bot = ? AND paper = ?
           GROUP BY token_id) b
    LEFT JOIN (SELECT token_id, SUM(shares) AS sold
                 FROM copy_positions
                WHERE status = 'filled' AND side = 'SELL' AND bot = ? AND paper = ?
                GROUP BY token_id) s ON s.token_id = b.token_id
   WHERE b.shares > 0 AND b.shares - COALESCE(s.sold, 0) > ${OPEN_DUST_SHARES}`;

export class Store {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    const absolute = resolve(dbPath);
    mkdirSync(dirname(absolute), { recursive: true });

    this.db = new Database(absolute);
    // WAL keeps reads non-blocking; the bot writes in small bursts per poll.
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.migrate();
    log.info(`sqlite ready at ${absolute}`);
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS seen_trades (
        key TEXT PRIMARY KEY,
        seen_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_seen_trades_at ON seen_trades (seen_at);

      CREATE TABLE IF NOT EXISTS activity (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        wallet        TEXT    NOT NULL,
        condition_id  TEXT    NOT NULL,
        outcome_index INTEGER NOT NULL,
        side          TEXT    NOT NULL,
        outcome       TEXT    NOT NULL,
        title         TEXT    NOT NULL,
        event_slug    TEXT    NOT NULL,
        event_title   TEXT    NOT NULL,
        size          REAL    NOT NULL,
        avg_price     REAL    NOT NULL,
        usd           REAL    NOT NULL,
        ts            INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_activity_lookup
        ON activity (condition_id, ts);
      CREATE INDEX IF NOT EXISTS idx_activity_ts ON activity (ts);

      CREATE TABLE IF NOT EXISTS consensus_sent (
        key     TEXT PRIMARY KEY,
        sent_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_consensus_at ON consensus_sent (sent_at);

      CREATE TABLE IF NOT EXISTS event_cache (
        slug        TEXT PRIMARY KEY,
        title       TEXT    NOT NULL,
        is_esports  INTEGER NOT NULL,
        is_sport    INTEGER NOT NULL DEFAULT 0,
        is_weather  INTEGER NOT NULL DEFAULT 0,
        disciplines TEXT    NOT NULL,
        fetched_at  INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS meta (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      );

      -- asset (ERC-1155 token id) -> outcome index. Lets a trade the API
      -- returned unresolved be repaired from any earlier sighting of the same
      -- token, without another network call.
      CREATE TABLE IF NOT EXISTS asset_outcome (
        asset         TEXT PRIMARY KEY,
        outcome_index INTEGER NOT NULL
      );

      -- Every outcome the copy module has ever entered. Re-entry is refused
      -- forever, so this is an append-only ledger rather than open positions:
      -- closing a position must not make it eligible again.
      -- The paper flag is part of the key, not a detail. Without it a bot
      -- promoted from paper to real money inherits a permanent blocklist of
      -- every outcome it ever simulated, so its first live week is spent
      -- declining the very signals that earned it the promotion. The two books
      -- are separate ledgers and their claims are separate too.
      CREATE TABLE IF NOT EXISTS copy_entered (
        bot           INTEGER NOT NULL,
        token_id      TEXT    NOT NULL,
        condition_id  TEXT    NOT NULL,
        outcome       TEXT    NOT NULL,
        paper         INTEGER NOT NULL DEFAULT 1,
        entered_at    INTEGER NOT NULL,
        -- The target the entry copied. A mirror bot following several targets
        -- enters an outcome once PER TARGET: two targets backing the same
        -- outcome are two copies, each on its own target's book. '' = a claim
        -- for every target (consensus bots, and rows from before the column).
        source_wallet TEXT    NOT NULL DEFAULT '',
        PRIMARY KEY (bot, token_id, paper, source_wallet)
      );

      -- What the COPIED wallet holds of each outcome, accumulated from the
      -- fills we watch. Without it a sell carries no scale: a wallet trimming
      -- 1 share of a 2,400-share position and one closing out entirely look
      -- identical in the feed, and both would shut our position. Persisted
      -- rather than held in memory so a restart mid-position does not lose the
      -- denominator and fall back to closing in full.
      CREATE TABLE IF NOT EXISTS copy_source_book (
        token_id   TEXT PRIMARY KEY,
        shares     REAL    NOT NULL,
        updated_at INTEGER NOT NULL
      );

      -- The same, per copied wallet. copy_source_book sums every tracked wallet
      -- on a token, so it cannot say whether THIS target sold out of an outcome
      -- another target still holds - which is the question a flip exit asks.
      -- Buys waiting for the pre-kickoff window. Held only in memory until
      -- 2026-10-23, so every restart dropped them: 333 of 600 deferred entries
      -- across the bots were never bought or cancelled (slot 18: 273), and a
      -- target that buys Worlds matches days ahead (whatyouknow) was never
      -- copied at all.
      CREATE TABLE IF NOT EXISTS copy_deferred (
        bot        INTEGER NOT NULL,
        defer_key  TEXT    NOT NULL,
        entry      TEXT    NOT NULL,
        ready_at   INTEGER NOT NULL,
        PRIMARY KEY (bot, defer_key)
      );

      -- What each bot did with each of its targets' fills (copy/decisions.ts),
      -- for the dashboard's target cards. One row per (bot, fill, outcome): a
      -- deferred entry's later buy or cancel replaces its row, under a new id
      -- so the push cursor sends it again. Kept DECISION_KEEP_DAYS.
      CREATE TABLE IF NOT EXISTS copy_decisions (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        bot           INTEGER NOT NULL,
        paper         INTEGER NOT NULL,
        fill_key      TEXT    NOT NULL,
        source_wallet TEXT    NOT NULL,
        at            INTEGER NOT NULL,
        seen_at       INTEGER NOT NULL DEFAULT 0,
        decided_at    INTEGER NOT NULL,
        side          TEXT    NOT NULL,
        token_id      TEXT    NOT NULL,
        outcome       TEXT    NOT NULL,
        title         TEXT    NOT NULL,
        event_slug    TEXT    NOT NULL,
        source_price  REAL    NOT NULL,
        source_usd    REAL    NOT NULL,
        action        TEXT    NOT NULL,
        kind          TEXT    NOT NULL,
        reason        TEXT    NOT NULL,
        price         REAL,
        usd           REAL,
        UNIQUE (bot, fill_key)
      );
      CREATE INDEX IF NOT EXISTS copy_decisions_decided ON copy_decisions (decided_at);

      CREATE TABLE IF NOT EXISTS copy_source_wallet_book (
        wallet     TEXT    NOT NULL,
        token_id   TEXT    NOT NULL,
        shares     REAL    NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (wallet, token_id)
      );

      -- Chain logs are not delivered exactly once: a reorg re-emits them, and a
      -- resubscribe can replay a block already handled. Every delivery folds
      -- into the source book, so a duplicate inflates what we believe the
      -- copied wallet holds - which makes a genuine exit look like noise and be
      -- ignored. (txHash, logIndex) identifies a fill exactly.
      CREATE TABLE IF NOT EXISTS copy_seen_fills (
        tx_hash   TEXT    NOT NULL,
        log_index INTEGER NOT NULL,
        seen_at   INTEGER NOT NULL,
        PRIMARY KEY (tx_hash, log_index)
      );
      CREATE INDEX IF NOT EXISTS idx_copy_seen_fills_at ON copy_seen_fills (seen_at);

      -- Provisional ("still filling") alerts already posted to the channel.
      -- Held in the database rather than in memory so a restart can finish the
      -- message it started instead of orphaning it and posting a second one.
      CREATE TABLE IF NOT EXISTS live_alerts (
        group_key  TEXT PRIMARY KEY,
        message_id INTEGER NOT NULL,
        size       REAL    NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS copy_positions (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        bot           INTEGER NOT NULL,
        token_id      TEXT    NOT NULL,
        condition_id  TEXT    NOT NULL,
        outcome       TEXT    NOT NULL,
        title         TEXT    NOT NULL,
        event_slug    TEXT    NOT NULL,
        source_wallet TEXT    NOT NULL,
        side          TEXT    NOT NULL,
        /** Price the copied wallet got, for measuring slippage after the fact. */
        source_price  REAL    NOT NULL,
        fill_price    REAL    NOT NULL,
        usd           REAL    NOT NULL,
        shares        REAL    NOT NULL,
        paper         INTEGER NOT NULL,
        status        TEXT    NOT NULL,
        order_id      TEXT,
        detail        TEXT,
        created_at    INTEGER NOT NULL,
        /** Taker fee in dollars. Already inside usd/shares; recorded to be seen. */
        fee           REAL    NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_copy_positions_at ON copy_positions (created_at);
      CREATE INDEX IF NOT EXISTS idx_copy_positions_token ON copy_positions (token_id);
      -- The book index. Every hot-path question - what is open, what has been
      -- realised, what has been spent today - filters on exactly this prefix
      -- and then sums shares and usd, so carrying those two columns lets the
      -- whole answer come from the index without touching the table.
      --
      -- It matters because copy_positions is the P&L ledger and is therefore
      -- never pruned: it grows for the life of the deployment. Measured on a
      -- synthetic 100k-row book, the difference is not marginal -
      -- realisedPnl 110ms -> 2.4ms, openPositions 107ms -> 2.6ms - and those
      -- run inside the serialised signal queue, where every millisecond is
      -- latency on the next copy.
      CREATE INDEX IF NOT EXISTS idx_copy_positions_book
        ON copy_positions (bot, paper, status, side, token_id, shares, usd, created_at);

      -- Per-outcome roll-up of the filled rows above, maintained as they are
      -- written. One row per outcome a bot has ever traded, instead of one per
      -- fill, so "what do I hold" and "what have I realised" stop costing more
      -- every month the bot runs. The index carries every column those two
      -- answers need, so both are served without touching this table either.
      --
      -- It is a cache of copy_positions, never a second source of truth:
      -- rebuildBook() derives it from the rows, the migration runs that once,
      -- and the selftest asserts the two agree.
      CREATE TABLE IF NOT EXISTS copy_book (
        bot          INTEGER NOT NULL,
        paper        INTEGER NOT NULL,
        token_id     TEXT    NOT NULL,
        condition_id TEXT    NOT NULL DEFAULT '',
        outcome      TEXT    NOT NULL DEFAULT '',
        title        TEXT    NOT NULL DEFAULT '',
        event_slug   TEXT    NOT NULL DEFAULT '',
        buy_shares   REAL    NOT NULL DEFAULT 0,
        buy_usd      REAL    NOT NULL DEFAULT 0,
        -- SUM(fill_price × shares) on buys: entryPrice without the live fee in usd.
        buy_fill     REAL    NOT NULL DEFAULT 0,
        sell_shares  REAL    NOT NULL DEFAULT 0,
        sell_usd     REAL    NOT NULL DEFAULT 0,
        PRIMARY KEY (bot, paper, token_id)
      );
      CREATE INDEX IF NOT EXISTS idx_copy_book_bot
        ON copy_book (bot, paper, buy_shares, sell_shares, buy_usd, sell_usd, token_id);

      -- Per-wallet tracking watermark. A wallet added to TARGET_WALLETS after
      -- the bot has already run is new to THIS database even though the global
      -- watermark is old, and without its own row its whole recent history
      -- would look like fresh activity.
      CREATE TABLE IF NOT EXISTS wallet_state (
        wallet         TEXT PRIMARY KEY,
        tracking_since INTEGER NOT NULL
      );

      -- The registry (src/registry.ts). Automatic paper bots live here, not in
      -- .env: the weekly review creates them and the running bot picks them up
      -- without a restart. Numbered from AUTO_RANGES and never reused, so a
      -- retired bot keeps its number and its book for good.
      CREATE TABLE IF NOT EXISTS auto_bots (
        id                 INTEGER PRIMARY KEY,
        category           TEXT    NOT NULL,
        wallet             TEXT    NOT NULL,
        label              TEXT    NOT NULL,
        min_copy_usd       REAL    NOT NULL,
        max_slippage_cents REAL    NOT NULL,
        status             TEXT    NOT NULL,
        reason             TEXT    NOT NULL DEFAULT '',
        created_at         INTEGER NOT NULL,
        updated_at         INTEGER NOT NULL
      );
      -- Append-only: every change the registry makes, and who asked for it.
      CREATE TABLE IF NOT EXISTS registry_events (
        id     INTEGER PRIMARY KEY AUTOINCREMENT,
        at     INTEGER NOT NULL,
        bot    INTEGER,
        wallet TEXT    NOT NULL DEFAULT '',
        action TEXT    NOT NULL,
        detail TEXT    NOT NULL DEFAULT '',
        actor  TEXT    NOT NULL
      );
      -- Requested changes, applied by the running bot - the one writer of the
      -- registry - so the review and the dashboard never change it directly.
      CREATE TABLE IF NOT EXISTS control_queue (
        id      INTEGER PRIMARY KEY AUTOINCREMENT,
        at      INTEGER NOT NULL,
        actor   TEXT    NOT NULL,
        kind    TEXT    NOT NULL,
        payload TEXT    NOT NULL,
        status  TEXT    NOT NULL DEFAULT 'pending',
        result  TEXT    NOT NULL DEFAULT '',
        done_at INTEGER
      );
      -- Live targets changed through the approval flow (dashboard request +
      -- Telegram DM confirmation by an admin). Laid over COPY<N>_WALLETS and
      -- COPY<N>_TARGET_* at boot, so an approved change survives a restart
      -- without the bot ever writing .env. status: active | removed.
      -- One row per PORTFOLIO - a wallet in one category (config.ts targetKey);
      -- category '' = a target from before portfolios had one (the whole wallet).
      CREATE TABLE IF NOT EXISTS live_targets (
        bot        INTEGER NOT NULL,
        wallet     TEXT    NOT NULL,
        category   TEXT    NOT NULL DEFAULT '',
        label      TEXT    NOT NULL DEFAULT '',
        gates      TEXT    NOT NULL DEFAULT '{}',
        status     TEXT    NOT NULL,
        actor      TEXT    NOT NULL,
        control_id INTEGER,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (bot, wallet, category)
      );
      -- Live targets paused one by one (registry live_pause): the target and
      -- its gates stay, new buys from it stop. Kept apart from live_targets so
      -- pausing a .env target never turns its .env gates into stored ones.
      CREATE TABLE IF NOT EXISTS live_paused (
        bot      INTEGER NOT NULL,
        wallet   TEXT    NOT NULL,
        category TEXT    NOT NULL DEFAULT '',
        actor    TEXT    NOT NULL,
        reason   TEXT    NOT NULL DEFAULT '',
        at       INTEGER NOT NULL,
        PRIMARY KEY (bot, wallet, category)
      );
      -- Mark + fav for each live portfolio (target). Rows survive removal so a
      -- mark is never handed to a new wallet; fav is display/sort only.
      CREATE TABLE IF NOT EXISTS live_portfolio (
        bot        INTEGER NOT NULL,
        wallet     TEXT    NOT NULL,
        category   TEXT    NOT NULL DEFAULT '',
        mark       INTEGER NOT NULL,
        fav        INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (bot, wallet, category)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS live_portfolio_bot_mark
        ON live_portfolio (bot, mark);
      -- One per live request waiting for a Telegram confirmation. The nonce
      -- rides the DM's buttons, so a button from another request, an old
      -- message or a forged callback matches nothing.
      CREATE TABLE IF NOT EXISTS approvals (
        control_id INTEGER PRIMARY KEY,
        nonce      TEXT    NOT NULL,
        expires_at INTEGER NOT NULL,
        messages   TEXT    NOT NULL DEFAULT '[]',
        decided_by TEXT,
        decided_at INTEGER
      );

      -- Every copied wallet's settled positions (target-pnl.ts), one row per
      -- outcome token: its result and the UTC day it is booked on. Read once
      -- from Polymarket and kept, so the dashboard's target chart can be split
      -- by category without re-reading the wallet's history on every view.
      CREATE TABLE IF NOT EXISTS target_positions (
        wallet     TEXT    NOT NULL,
        token_id   TEXT    NOT NULL,
        event_slug TEXT    NOT NULL,
        category   TEXT    NOT NULL,
        status     TEXT    NOT NULL,
        pnl        REAL    NOT NULL,
        fees       REAL    NOT NULL,
        at         INTEGER NOT NULL,
        day        TEXT    NOT NULL,
        PRIMARY KEY (wallet, token_id)
      );
      CREATE INDEX IF NOT EXISTS idx_target_positions_day ON target_positions (wallet, category, day);
      CREATE INDEX IF NOT EXISTS idx_target_positions_event ON target_positions (wallet, event_slug);
      -- Their daily totals, which the dashboard receives. rev orders the
      -- changes: a push carries the rows after the last rev it delivered.
      CREATE TABLE IF NOT EXISTS target_pnl_days (
        wallet    TEXT    NOT NULL,
        category  TEXT    NOT NULL,
        day       TEXT    NOT NULL,
        pnl       REAL    NOT NULL,
        fees      REAL    NOT NULL,
        wins      INTEGER NOT NULL,
        losses    INTEGER NOT NULL,
        positions INTEGER NOT NULL,
        rev       INTEGER NOT NULL,
        PRIMARY KEY (wallet, category, day)
      );
      CREATE INDEX IF NOT EXISTS idx_target_pnl_days_rev ON target_pnl_days (rev);
      -- closed_after: the newest CLOSED last_event_at read (unix s), where the
      -- next sync's walk stops. synced_at 0 = never completed a whole read.
      CREATE TABLE IF NOT EXISTS target_sync (
        wallet       TEXT PRIMARY KEY,
        closed_after INTEGER NOT NULL,
        synced_at    INTEGER NOT NULL
      );
      -- The 99.9c take-profit sells resting on the exchange (copy/exit999.ts),
      -- one per live lot (bot, token, target). booked: shares already written
      -- to copy_positions as SELLs, so a fill is booked once across restarts.
      -- open = 1 until it can match no more and every match is booked.
      CREATE TABLE IF NOT EXISTS exit_orders (
        order_id      TEXT PRIMARY KEY,
        bot           INTEGER NOT NULL,
        token_id      TEXT NOT NULL,
        source_wallet TEXT NOT NULL,
        price         REAL NOT NULL,
        shares        REAL NOT NULL,
        booked        REAL NOT NULL DEFAULT 0,
        open          INTEGER NOT NULL DEFAULT 1,
        status        TEXT NOT NULL DEFAULT '',
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_exit_orders_open ON exit_orders (open, bot, token_id);
    `);

    this.migrateCopyToBots();
    this.migrateEventScope();
    this.migrateEventWeather();
    this.migrateEnteredSource();
    this.migrateEnteredPaper();
    this.migrateBook();
    this.migrateUnconfirmedStatus();
    this.migrateCopyFee();
    this.migrateModuleFlags();
    this.migrateLivePortfolioCategory();
    this.migrateTargetPnlDating();
    this.migrateAutoBotMaxBuy();
    this.migrateAutoBotMarkets();
    this.migrateAutoBotPaperRules();
    this.migrateDecisionSeenAt();
    this.migrateBookBuyFill();
  }

  /**
   * buy_fill on copy_book: SUM(fill_price × shares) so entryPrice is the
   * exchange fill VWAP, not cost÷shares (live usd includes the taker fee).
   */
  private migrateBookBuyFill(): void {
    const cols = this.db.prepare('PRAGMA table_info(copy_book)').all() as Array<{ name: string }>;
    if (cols.length === 0) return;
    const added = !cols.some((c) => c.name === 'buy_fill');
    if (added) {
      this.db.exec('ALTER TABLE copy_book ADD COLUMN buy_fill REAL NOT NULL DEFAULT 0');
    }
    // Fresh column is all zeros; also repair a book written before applyToBook
    // maintained buy_fill (priced buys exist but the roll-up still reads 0).
    const stale =
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM copy_book b
              WHERE b.buy_shares > 0 AND b.buy_fill = 0
                AND EXISTS (
                  SELECT 1 FROM copy_positions p
                   WHERE p.bot = b.bot AND p.paper = b.paper AND p.token_id = b.token_id
                     AND p.status = 'filled' AND p.side <> 'SELL' AND p.fill_price > 0
                )`,
          )
          .get() as { n: number }
      ).n > 0;
    if (!stale) return;
    const started = Date.now();
    this.rebuildBook();
    log.info(`restated copy_book buy_fill in ${Date.now() - started}ms`);
  }

  /** Server-clock signal time beside block `at` (review 2026-11-19 §4.4 #8). */
  private migrateDecisionSeenAt(): void {
    const cols = this.db.prepare('PRAGMA table_info(copy_decisions)').all() as Array<{ name: string }>;
    if (cols.length === 0) return;
    if (!cols.some((c) => c.name === 'seen_at')) {
      this.db.exec('ALTER TABLE copy_decisions ADD COLUMN seen_at INTEGER NOT NULL DEFAULT 0');
    }
  }

  /**
   * An automatic bot's own market filter (2026-11-19, market-filter.ts); NULL =
   * every market. So a live portfolio's `markets:` is measured on its paper
   * twin too (S-4049 for luckycat8888's spreads + Unders on 101).
   */
  private migrateAutoBotMarkets(): void {
    const cols = this.db.prepare('PRAGMA table_info(auto_bots)').all() as Array<{ name: string }>;
    if (cols.length === 0 || cols.some((c) => c.name === 'markets')) return;
    this.db.exec('ALTER TABLE auto_bots ADD COLUMN markets TEXT');
  }

  /**
   * An automatic bot's own max buy price (2026-11-17); NULL = the shared
   * COPY_MAX_BUY_PRICE / MAX_BUY_PRICE. Asked for so E-1026 could run the 49c
   * cap set on its live portfolio (d37d on 101), whose 49c buys on markets
   * settling 50/50 were copied at 50-51c and each lost the fee.
   */
  private migrateAutoBotMaxBuy(): void {
    const cols = this.db.prepare('PRAGMA table_info(auto_bots)').all() as Array<{ name: string }>;
    if (cols.length === 0 || cols.some((c) => c.name === 'max_buy_price')) return;
    this.db.exec('ALTER TABLE auto_bots ADD COLUMN max_buy_price REAL');
  }

  /**
   * Paper rule tests A/B/C (PROJECT-REVIEW-2026-11-19 Step 3): an automatic
   * bot can keep its own PREGAME_ONLY / MIN_BUY_PRICE without a shared toggle
   * that would hit the whole fleet.
   */
  private migrateAutoBotPaperRules(): void {
    const cols = this.db.prepare('PRAGMA table_info(auto_bots)').all() as Array<{ name: string }>;
    if (cols.length === 0) return;
    if (!cols.some((c) => c.name === 'min_buy_price')) this.db.exec('ALTER TABLE auto_bots ADD COLUMN min_buy_price REAL');
    if (!cols.some((c) => c.name === 'pregame_only')) this.db.exec('ALTER TABLE auto_bots ADD COLUMN pregame_only INTEGER');
    // 2026-11-20: a twin of a live timing:inplay portfolio copies in-play only too.
    if (!cols.some((c) => c.name === 'inplay_only')) this.db.exec('ALTER TABLE auto_bots ADD COLUMN inplay_only INTEGER');
    // 2026-11-21: a twin of a live leagues: portfolio (league-filter.ts) copies those leagues only too.
    if (!cols.some((c) => c.name === 'leagues')) this.db.exec('ALTER TABLE auto_bots ADD COLUMN leagues TEXT');
  }

  /**
   * Re-date every copied wallet's settled positions (2026-11-17): they were
   * booked on their last event, which for a redeemed one is the redemption -
   * 8c0b's batch redemption of 205 old losers put -$1.32M on 2026-07-17. The
   * positions and sync state are dropped so each wallet is read whole again
   * (target-pnl.ts `bookedAt`); the daily totals stay, and that whole read
   * recomputes each of them, so the dashboard receives every moved day.
   */
  private migrateTargetPnlDating(): void {
    if (this.getMeta('target_pnl_dating') === '2') return;
    this.db.transaction(() => {
      const n = this.db.prepare('DELETE FROM target_positions').run().changes;
      this.db.prepare('DELETE FROM target_sync').run();
      if (n > 0) log.warn(`target P&L: ${n} positions dropped to be re-read and re-dated by market end`);
      this.setMeta('target_pnl_dating', '2');
    })();
  }

  /**
   * Give live targets, pauses and marks a category (2026-11-16): one wallet
   * can be an esports and a sports portfolio of one live bot. Each existing
   * target becomes the portfolio of its own scope when that is one category
   * (all 36 were, on slots 100/101); its pause and mark follow it. Then the
   * dashboard re-receives the history, whose trades now carry a category.
   */
  private migrateLivePortfolioCategory(): void {
    const cols = this.db.prepare('PRAGMA table_info(live_targets)').all() as Array<{ name: string }>;
    if (cols.length === 0 || cols.some((c) => c.name === 'category')) return;
    log.warn('live targets: adding a category to each portfolio');
    this.db.transaction(() => {
      const targets = this.db.prepare('SELECT * FROM live_targets').all() as Array<Record<string, unknown> & { bot: number; wallet: string; gates: string }>;
      const categoryOf = new Map<string, string>();
      for (const t of targets) {
        let scope: unknown;
        try {
          scope = (JSON.parse(t.gates) as { scope?: unknown }).scope;
        } catch {
          // an unreadable row keeps no category, as before
        }
        const one = Array.isArray(scope) && scope.length === 1 && ['esports', 'sports', 'weather'].includes(String(scope[0])) ? String(scope[0]) : '';
        categoryOf.set(`${t.bot}:${t.wallet}`, one);
      }
      const cat = (bot: number, wallet: string): string => categoryOf.get(`${bot}:${wallet}`) ?? '';
      const paused = this.db.prepare('SELECT * FROM live_paused').all() as Array<{ bot: number; wallet: string; actor: string; reason: string; at: number }>;
      const marks = this.db.prepare('SELECT * FROM live_portfolio').all() as Array<{ bot: number; wallet: string; mark: number; fav: number; updated_at: number }>;
      this.db.exec(`
        DROP INDEX IF EXISTS live_portfolio_bot_mark;
        ALTER TABLE live_targets RENAME TO live_targets_old;
        ALTER TABLE live_paused RENAME TO live_paused_old;
        ALTER TABLE live_portfolio RENAME TO live_portfolio_old;
        CREATE TABLE live_targets (
          bot INTEGER NOT NULL, wallet TEXT NOT NULL, category TEXT NOT NULL DEFAULT '', label TEXT NOT NULL DEFAULT '',
          gates TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL, actor TEXT NOT NULL, control_id INTEGER,
          updated_at INTEGER NOT NULL, PRIMARY KEY (bot, wallet, category));
        CREATE TABLE live_paused (
          bot INTEGER NOT NULL, wallet TEXT NOT NULL, category TEXT NOT NULL DEFAULT '', actor TEXT NOT NULL,
          reason TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, PRIMARY KEY (bot, wallet, category));
        CREATE TABLE live_portfolio (
          bot INTEGER NOT NULL, wallet TEXT NOT NULL, category TEXT NOT NULL DEFAULT '', mark INTEGER NOT NULL,
          fav INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (bot, wallet, category));
        CREATE UNIQUE INDEX live_portfolio_bot_mark ON live_portfolio (bot, mark);
      `);
      const putT = this.db.prepare(
        'INSERT INTO live_targets (bot, wallet, category, label, gates, status, actor, control_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const t of targets) {
        putT.run(t.bot, t.wallet, cat(t.bot, t.wallet), t.label, t.gates, t.status, t.actor, t.control_id ?? null, t.updated_at);
      }
      const putP = this.db.prepare('INSERT INTO live_paused (bot, wallet, category, actor, reason, at) VALUES (?, ?, ?, ?, ?, ?)');
      for (const p of paused) putP.run(p.bot, p.wallet, cat(p.bot, p.wallet), p.actor, p.reason, p.at);
      const putM = this.db.prepare('INSERT INTO live_portfolio (bot, wallet, category, mark, fav, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
      for (const m of marks) putM.run(m.bot, m.wallet, cat(m.bot, m.wallet), m.mark, m.fav, m.updated_at);
      this.db.exec('DROP TABLE live_targets_old; DROP TABLE live_paused_old; DROP TABLE live_portfolio_old;');
      // Trades now reach the dashboard with their category: send the history
      // again (the cursor is a copy_positions id - every row below it is re-sent).
      const max = (this.db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM copy_positions').get() as { m: number }).m;
      this.db
        .prepare("INSERT INTO meta (k, v) VALUES ('dashboard_resync_before', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v")
        .run(String(max + 1));
      log.info(`live portfolios: ${targets.length} target(s), ${paused.length} pause(s), ${marks.length} mark(s) given a category`);
    })();
  }

  /**
   * Module switches are '1' / '0' (`setModuleEnabled`), and `isModuleEnabled`
   * reads anything but '1' as off. The 2026-11-12 .env migration wrote 'true' /
   * 'false', so its 16 active paper bots ran as switched off - loaded, marking,
   * but on no chain feed and copying nothing - until 2026-11-14, freezing the
   * paper twins of four live targets (8c0b, 061c, 7d3b, c49f). Spelled the
   * canonical way here so the value means what it says.
   */
  private migrateModuleFlags(): void {
    const res = this.db
      .prepare(
        `UPDATE meta SET v = CASE WHEN lower(v) = 'true' THEN '1' ELSE '0' END
          WHERE k LIKE 'module\\_%' ESCAPE '\\' AND lower(v) IN ('true', 'false')`,
      )
      .run();
    if (res.changes > 0) log.warn(`module switches: ${res.changes} 'true'/'false' value(s) rewritten as '1'/'0'`);
  }

  /**
   * Add `fee` to a ledger created before fees were recorded.
   *
   * Paper fills from the first fee-charging build carry the fee only in their
   * detail text ("fee $0.025"), so it is read back from there once. Older rows
   * paid none in the simulation and stay at 0.
   */
  private migrateCopyFee(): void {
    const cols = this.db.prepare('PRAGMA table_info(copy_positions)').all() as Array<{ name: string }>;
    if (cols.length === 0 || cols.some((c) => c.name === 'fee')) return;

    log.warn('adding fee to the copy ledger');
    this.db.transaction(() => {
      this.db.exec('ALTER TABLE copy_positions ADD COLUMN fee REAL NOT NULL DEFAULT 0');
      const rows = this.db
        .prepare("SELECT id, detail FROM copy_positions WHERE detail LIKE '%fee $%'")
        .all() as Array<{ id: number; detail: string }>;
      const set = this.db.prepare('UPDATE copy_positions SET fee = ? WHERE id = ?');
      for (const r of rows) {
        const m = /fee \$([\d.]+)/.exec(r.detail);
        if (m) set.run(Number(m[1]), r.id);
      }
      log.info(`fee backfilled from detail on ${rows.length} row(s)`);
    })();
  }

  /** Rows that timed out as "delayed" were stored as failed; relabel them. */
  private migrateUnconfirmedStatus(): void {
    this.db
      .prepare(
        `UPDATE copy_positions
            SET status = 'unconfirmed'
          WHERE status = 'failed'
            AND detail LIKE '%UNCONFIRMED%'`,
      )
      .run();
  }

  /**
   * Fill the roll-up in from the existing rows, once.
   *
   * Runs when copy_book is empty but copy_positions is not, which is exactly
   * the first start after this table was added. It is also the repair: the
   * table is derived, so deleting it and restarting rebuilds it.
   */
  private migrateBook(): void {
    const book = (this.db.prepare('SELECT COUNT(*) AS n FROM copy_book').get() as { n: number }).n;
    if (book > 0) return;
    const rows = (
      this.db.prepare("SELECT COUNT(*) AS n FROM copy_positions WHERE status = 'filled'").get() as { n: number }
    ).n;
    if (rows === 0) return;

    const started = Date.now();
    this.rebuildBook();
    const built = (this.db.prepare('SELECT COUNT(*) AS n FROM copy_book').get() as { n: number }).n;
    log.info(`built the position roll-up: ${built} outcome(s) from ${rows} filled row(s) in ${Date.now() - started}ms`);
  }

  /**
   * Split existing entry claims into paper and live.
   *
   * sqlite cannot add a column to a primary key in place, so the table is
   * rebuilt. The old rows do not say which book they belong to, and guessing
   * wrong in one direction is expensive: read a LIVE claim as paper and the bot
   * may re-enter an outcome it already holds with real money, doubling the
   * position. So the flag is recovered from `copy_positions` where a matching
   * row exists, and where none does the claim is written for BOTH books - which
   * preserves exactly the behaviour those rows have today (blocked either way)
   * rather than inventing a permission that was never granted.
   */
  private migrateEnteredPaper(): void {
    const cols = this.db.prepare('PRAGMA table_info(copy_entered)').all() as Array<{ name: string }>;
    if (cols.length === 0 || cols.some((c) => c.name === 'paper')) return;

    const before = (this.db.prepare('SELECT COUNT(*) AS n FROM copy_entered').get() as { n: number }).n;
    log.warn(`splitting ${before} entry claim(s) into paper and live books`);

    this.db.transaction(() => {
      this.db.exec(`
        ALTER TABLE copy_entered RENAME TO copy_entered_old;
        CREATE TABLE copy_entered (
          bot           INTEGER NOT NULL,
          token_id      TEXT    NOT NULL,
          condition_id  TEXT    NOT NULL,
          outcome       TEXT    NOT NULL,
          paper         INTEGER NOT NULL DEFAULT 1,
          entered_at    INTEGER NOT NULL,
          PRIMARY KEY (bot, token_id, paper)
        );

        -- Claims we can attribute: take the book(s) the positions are actually in.
        INSERT OR IGNORE INTO copy_entered (bot, token_id, condition_id, outcome, paper, entered_at)
        SELECT e.bot, e.token_id, e.condition_id, e.outcome, p.paper, e.entered_at
          FROM copy_entered_old e
          JOIN copy_positions p ON p.bot = e.bot AND p.token_id = e.token_id
         GROUP BY e.bot, e.token_id, p.paper;

        -- Claims with no position behind them (a released order, or an entry
        -- whose rows were pruned): keep both books barred, as they are now.
        INSERT OR IGNORE INTO copy_entered (bot, token_id, condition_id, outcome, paper, entered_at)
        SELECT e.bot, e.token_id, e.condition_id, e.outcome, 1, e.entered_at FROM copy_entered_old e
         WHERE NOT EXISTS (SELECT 1 FROM copy_positions p WHERE p.bot = e.bot AND p.token_id = e.token_id);
        INSERT OR IGNORE INTO copy_entered (bot, token_id, condition_id, outcome, paper, entered_at)
        SELECT e.bot, e.token_id, e.condition_id, e.outcome, 0, e.entered_at FROM copy_entered_old e
         WHERE NOT EXISTS (SELECT 1 FROM copy_positions p WHERE p.bot = e.bot AND p.token_id = e.token_id);

        DROP TABLE copy_entered_old;
      `);
    })();

    const after = (this.db.prepare('SELECT COUNT(*) AS n FROM copy_entered').get() as { n: number }).n;
    log.info(`entry claims migrated: ${before} row(s) -> ${after}`);
  }

  /**
   * Add `is_sport` to an event cache created before traditional sport was a
   * scope.
   *
   * `CREATE TABLE IF NOT EXISTS` does not add columns to an existing table, so
   * without this every cached event reads back as "not a sport" through a
   * column that is not there and the query throws. Rows written before the
   * split have no sport verdict to recover - the tag list was never stored -
   * so they are expired rather than guessed at, and the next lookup refetches
   * them. That costs one Gamma call per event, once.
   */
  private migrateEventScope(): void {
    const cols = this.db.prepare('PRAGMA table_info(event_cache)').all() as Array<{ name: string }>;
    if (cols.length === 0 || cols.some((c) => c.name === 'is_sport')) return;

    log.warn('adding is_sport to the event cache - cached verdicts are refetched once');
    this.db.transaction(() => {
      this.db.exec('ALTER TABLE event_cache ADD COLUMN is_sport INTEGER NOT NULL DEFAULT 0');
      // Force a refetch: a stale fetched_at is how getEvent already expires a row.
      this.db.exec('UPDATE event_cache SET fetched_at = 0');
    })();
  }

  /**
   * Key entry claims by target as well as by outcome.
   *
   * sqlite cannot change a primary key in place, so the table is rebuilt.
   * Existing claims keep source '' - a claim for every target - so nothing a
   * bot has already entered becomes enterable again.
   */
  private migrateEnteredSource(): void {
    const cols = this.db.prepare('PRAGMA table_info(copy_entered)').all() as Array<{ name: string }>;
    if (cols.length === 0 || cols.some((c) => c.name === 'source_wallet')) return;
    log.warn('keying entry claims by target as well as outcome');
    this.db.transaction(() => {
      this.db.exec(`
        ALTER TABLE copy_entered RENAME TO copy_entered_old;
        CREATE TABLE copy_entered (
          bot           INTEGER NOT NULL,
          token_id      TEXT    NOT NULL,
          condition_id  TEXT    NOT NULL,
          outcome       TEXT    NOT NULL,
          paper         INTEGER NOT NULL DEFAULT 1,
          entered_at    INTEGER NOT NULL,
          source_wallet TEXT    NOT NULL DEFAULT '',
          PRIMARY KEY (bot, token_id, paper, source_wallet)
        );
        INSERT INTO copy_entered (bot, token_id, condition_id, outcome, paper, entered_at, source_wallet)
          SELECT bot, token_id, condition_id, outcome, paper, entered_at, '' FROM copy_entered_old;
        DROP TABLE copy_entered_old;
      `);
    })();
  }

  /** The same again for `is_weather`: cached rows never stored the tags it needs. */
  private migrateEventWeather(): void {
    const cols = this.db.prepare('PRAGMA table_info(event_cache)').all() as Array<{ name: string }>;
    if (cols.length === 0 || cols.some((c) => c.name === 'is_weather')) return;

    log.warn('adding is_weather to the event cache - cached verdicts are refetched once');
    this.db.transaction(() => {
      this.db.exec('ALTER TABLE event_cache ADD COLUMN is_weather INTEGER NOT NULL DEFAULT 0');
      this.db.exec('UPDATE event_cache SET fetched_at = 0');
    })();
  }

  /**
   * Bring a pre-multi-bot database up to the per-bot schema.
   *
   * The copy tables gained a `bot` column and `copy_entered` a composite key,
   * neither of which `CREATE TABLE IF NOT EXISTS` applies to a table that
   * already exists - and sqlite cannot alter a primary key in place. The old
   * rows describe a single unnamed bot with one shared bankroll, which has no
   * faithful translation into per-bot books, so they are dropped and every bot
   * starts clean. The run they describe is preserved in the trade log, which is
   * append-only and never touched here.
   */
  private migrateCopyToBots(): void {
    const cols = this.db.prepare('PRAGMA table_info(copy_positions)').all() as Array<{ name: string }>;
    if (cols.length === 0 || cols.some((c) => c.name === 'bot')) return;

    const held = (this.db.prepare('SELECT COUNT(*) AS n FROM copy_positions').get() as { n: number }).n;
    log.warn(`migrating ${held} copy row(s) to the per-bot schema - paper history is reset, trade log kept`);

    this.db.transaction(() => {
      this.db.exec(`
        DROP TABLE IF EXISTS copy_positions;
        DROP TABLE IF EXISTS copy_entered;
        CREATE TABLE copy_entered (
          bot           INTEGER NOT NULL,
          token_id      TEXT    NOT NULL,
          condition_id  TEXT    NOT NULL,
          outcome       TEXT    NOT NULL,
          entered_at    INTEGER NOT NULL,
          PRIMARY KEY (bot, token_id)
        );
        CREATE TABLE copy_positions (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          bot           INTEGER NOT NULL,
          token_id      TEXT    NOT NULL,
          condition_id  TEXT    NOT NULL,
          outcome       TEXT    NOT NULL,
          title         TEXT    NOT NULL,
          event_slug    TEXT    NOT NULL,
          source_wallet TEXT    NOT NULL,
          source_price  REAL    NOT NULL,
          side          TEXT    NOT NULL,
          fill_price    REAL    NOT NULL,
          usd           REAL    NOT NULL,
          shares        REAL    NOT NULL,
          paper         INTEGER NOT NULL,
          status        TEXT    NOT NULL,
          order_id      TEXT,
          detail        TEXT,
          created_at    INTEGER NOT NULL
        );
        CREATE INDEX idx_copy_positions_at ON copy_positions (created_at);
        CREATE INDEX idx_copy_positions_token ON copy_positions (token_id);
        DELETE FROM meta WHERE k IN ('paper_balance', 'paper_start_balance', 'paper_realized_pnl');
      `);
    })();
  }

  // ── registry (src/registry.ts) ────────────────────────────────────────

  listAutoBots(): AutoBotRow[] {
    return this.db
      .prepare(
        `SELECT id, category, wallet, label, min_copy_usd AS minCopyUsd, max_slippage_cents AS maxSlippageCents,
                max_buy_price AS maxBuyPrice, min_buy_price AS minBuyPrice, pregame_only AS pregameOnly,
                inplay_only AS inplayOnly, markets, leagues, status, reason, created_at AS createdAt, updated_at AS updatedAt
           FROM auto_bots ORDER BY id`,
      )
      .all() as AutoBotRow[];
  }

  /**
   * Insert an automatic bot at the next number of its block, never reusing one:
   * the next id is past the highest ever issued there, retired bots included.
   * Null when the block is full.
   */
  insertAutoBot(
    row: Omit<AutoBotRow, 'id' | 'createdAt' | 'updatedAt' | 'maxBuyPrice' | 'minBuyPrice' | 'pregameOnly' | 'inplayOnly' | 'markets' | 'leagues'>,
    block: { first: number; last: number },
    now = Date.now(),
  ): number | null {
    return this.db.transaction(() => {
      const top = this.db
        .prepare('SELECT MAX(id) AS id FROM auto_bots WHERE id BETWEEN ? AND ?')
        .get(block.first, block.last) as { id: number | null };
      const id = top.id === null ? block.first : top.id + 1;
      if (id > block.last) return null;
      this.db
        .prepare(
          `INSERT INTO auto_bots (id, category, wallet, label, min_copy_usd, max_slippage_cents, status, reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, row.category, row.wallet, row.label, row.minCopyUsd, row.maxSlippageCents, row.status, row.reason, now, now);
      return id;
    })();
  }

  updateAutoBot(id: number, change: { status?: string; minCopyUsd?: number; maxSlippageCents?: number; reason?: string }, now = Date.now()): void {
    this.db
      .prepare(
        `UPDATE auto_bots SET status = COALESCE(?, status), min_copy_usd = COALESCE(?, min_copy_usd),
                max_slippage_cents = COALESCE(?, max_slippage_cents), reason = COALESCE(?, reason), updated_at = ?
          WHERE id = ?`,
      )
      .run(change.status ?? null, change.minCopyUsd ?? null, change.maxSlippageCents ?? null, change.reason ?? null, now, id);
  }

  /** Set an automatic bot's own max buy price, or clear it (null) back to the shared one. */
  setAutoBotMaxBuy(id: number, maxBuyPrice: number | null, now = Date.now()): void {
    this.db.prepare('UPDATE auto_bots SET max_buy_price = ?, updated_at = ? WHERE id = ?').run(maxBuyPrice, now, id);
  }

  /** Set an automatic bot's own min buy price, or clear it (null) back to the shared one. */
  setAutoBotMinBuy(id: number, minBuyPrice: number | null, now = Date.now()): void {
    this.db.prepare('UPDATE auto_bots SET min_buy_price = ?, updated_at = ? WHERE id = ?').run(minBuyPrice, now, id);
  }

  /** Set an automatic bot's own PREGAME_ONLY, or clear it (null) back to the shared one. */
  setAutoBotPregame(id: number, pregameOnly: boolean | null, now = Date.now()): void {
    this.db
      .prepare('UPDATE auto_bots SET pregame_only = ?, updated_at = ? WHERE id = ?')
      .run(pregameOnly === null ? null : pregameOnly ? 1 : 0, now, id);
  }

  /**
   * Set an automatic bot's own entry timing (entry-timing.ts) through its two
   * flags. `any` stores both as 0, so a shared COPY_PREGAME_ONLY / INPLAY_ONLY
   * cannot reach it; null clears both back to the shared ones.
   */
  setAutoBotTiming(id: number, timing: 'any' | 'pregame' | 'inplay' | null, now = Date.now()): void {
    const pre = timing === null ? null : timing === 'pregame' ? 1 : 0;
    const inplay = timing === null ? null : timing === 'inplay' ? 1 : 0;
    this.db.prepare('UPDATE auto_bots SET pregame_only = ?, inplay_only = ?, updated_at = ? WHERE id = ?').run(pre, inplay, now, id);
  }

  /** Set an automatic bot's own market filter (checked by the caller), or clear it (null) back to every market. */
  setAutoBotMarkets(id: number, markets: string | null, now = Date.now()): void {
    this.db.prepare('UPDATE auto_bots SET markets = ?, updated_at = ? WHERE id = ?').run(markets, now, id);
  }

  /** Set an automatic bot's own league filter (checked by the caller), or clear it (null) back to every league. */
  setAutoBotLeagues(id: number, leagues: string | null, now = Date.now()): void {
    this.db.prepare('UPDATE auto_bots SET leagues = ?, updated_at = ? WHERE id = ?').run(leagues, now, id);
  }

  addRegistryEvent(e: { bot?: number; wallet?: string; action: string; detail?: string; actor: string }, now = Date.now()): void {
    this.db
      .prepare('INSERT INTO registry_events (at, bot, wallet, action, detail, actor) VALUES (?, ?, ?, ?, ?, ?)')
      .run(now, e.bot ?? null, e.wallet ?? '', e.action, e.detail ?? '', e.actor);
  }

  registryEvents(limit = 200): RegistryEvent[] {
    return this.db
      .prepare('SELECT id, at, bot, wallet, action, detail, actor FROM registry_events ORDER BY id DESC LIMIT ?')
      .all(limit) as RegistryEvent[];
  }

  enqueueControl(actor: string, kind: string, payload: unknown, now = Date.now()): number {
    return Number(
      this.db
        .prepare('INSERT INTO control_queue (at, actor, kind, payload) VALUES (?, ?, ?, ?)')
        .run(now, actor, kind, JSON.stringify(payload)).lastInsertRowid,
    );
  }

  /** Whether a request with this `ref` (a dashboard command id) was ever queued. */
  hasControlRef(ref: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM control_queue WHERE json_extract(payload, '$.ref') = ? LIMIT 1`).get(ref);
  }

  pendingControls(): ControlItem[] {
    return (this.db.prepare(`SELECT * FROM control_queue WHERE status = 'pending' ORDER BY id`).all() as ControlRow[]).map(toControl);
  }

  recentControls(limit = 100): ControlItem[] {
    return (this.db.prepare('SELECT * FROM control_queue ORDER BY id DESC LIMIT ?').all(limit) as ControlRow[]).map(toControl);
  }

  finishControl(id: number, status: 'applied' | 'rejected' | 'failed' | 'expired', result: string, now = Date.now()): void {
    this.db.prepare('UPDATE control_queue SET status = ?, result = ?, done_at = ? WHERE id = ?').run(status, result, now, id);
  }

  getControl(id: number): ControlItem | null {
    const row = this.db.prepare('SELECT * FROM control_queue WHERE id = ?').get(id) as ControlRow | undefined;
    return row ? toControl(row) : null;
  }

  /** A live request now waiting for its Telegram confirmation. */
  awaitControl(id: number, nonce: string, expiresAt: number, result: string): void {
    this.db.transaction(() => {
      this.db.prepare(`UPDATE control_queue SET status = 'awaiting', result = ? WHERE id = ?`).run(result, id);
      this.db.prepare('INSERT OR REPLACE INTO approvals (control_id, nonce, expires_at) VALUES (?, ?, ?)').run(id, nonce, expiresAt);
    })();
  }

  awaitingControls(): ControlItem[] {
    return (this.db.prepare(`SELECT * FROM control_queue WHERE status = 'awaiting' ORDER BY id`).all() as ControlRow[]).map(toControl);
  }

  getApproval(controlId: number): ApprovalRow | null {
    const row = this.db
      .prepare('SELECT control_id AS controlId, nonce, expires_at AS expiresAt, messages, decided_by AS decidedBy, decided_at AS decidedAt FROM approvals WHERE control_id = ?')
      .get(controlId) as (Omit<ApprovalRow, 'messages'> & { messages: string }) | undefined;
    if (!row) return null;
    let messages: ApprovalRow['messages'] = [];
    try {
      messages = JSON.parse(row.messages) as ApprovalRow['messages'];
    } catch {
      // the DMs just will not be edited
    }
    return { ...row, messages };
  }

  setApprovalMessages(controlId: number, messages: ApprovalRow['messages']): void {
    this.db.prepare('UPDATE approvals SET messages = ? WHERE control_id = ?').run(JSON.stringify(messages), controlId);
  }

  /**
   * Record who decided. False when someone already did: two admins pressing at
   * once, or one pressing twice, decide once.
   */
  decideApproval(controlId: number, by: string, now = Date.now()): boolean {
    return (
      this.db.prepare('UPDATE approvals SET decided_by = ?, decided_at = ? WHERE control_id = ? AND decided_at IS NULL').run(by, now, controlId)
        .changes === 1
    );
  }

  listLiveTargets(): LiveTargetRow[] {
    return (
      this.db
        .prepare(
          'SELECT bot, wallet, category, label, gates, status, actor, control_id AS controlId, updated_at AS updatedAt FROM live_targets ORDER BY bot, updated_at',
        )
        .all() as Array<Omit<LiveTargetRow, 'gates'> & { gates: string }>
    ).map((r) => {
      let gates: Record<string, number> = {};
      try {
        gates = JSON.parse(r.gates) as Record<string, number>;
      } catch {
        // validated on the way in; an unreadable row is skipped by the overlay
      }
      return { ...r, gates };
    });
  }

  upsertLiveTarget(row: Omit<LiveTargetRow, 'updatedAt'>, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO live_targets (bot, wallet, category, label, gates, status, actor, control_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (bot, wallet, category) DO UPDATE SET label = excluded.label, gates = excluded.gates, status = excluded.status,
                actor = excluded.actor, control_id = excluded.control_id, updated_at = excluded.updated_at`,
      )
      .run(row.bot, row.wallet, row.category ?? '', row.label, JSON.stringify(row.gates), row.status, row.actor, row.controlId, now);
  }

  listPausedTargets(): Array<{ bot: number; wallet: string; category: string; actor: string; reason: string; at: number }> {
    return this.db.prepare('SELECT bot, wallet, category, actor, reason, at FROM live_paused ORDER BY bot, at').all() as Array<{
      bot: number;
      wallet: string;
      category: string;
      actor: string;
      reason: string;
      at: number;
    }>;
  }

  /** One portfolio's pause (category '' = a whole-wallet pause from before portfolios had one). */
  setTargetPaused(bot: number, wallet: string, category: string, paused: boolean, actor = '', reason = '', now = Date.now()): void {
    if (paused) {
      this.db
        .prepare(
          `INSERT INTO live_paused (bot, wallet, category, actor, reason, at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (bot, wallet, category) DO UPDATE SET actor = excluded.actor, reason = excluded.reason, at = excluded.at`,
        )
        .run(bot, wallet, category, actor, reason, now);
    } else {
      this.db.prepare('DELETE FROM live_paused WHERE bot = ? AND wallet = ? AND category = ?').run(bot, wallet, category);
    }
  }

  getLivePortfolio(bot: number, wallet: string, category = ''): LivePortfolioRow | undefined {
    return this.db
      .prepare(
        `SELECT bot, wallet, category, mark, fav, updated_at AS updatedAt FROM live_portfolio
          WHERE bot = ? AND wallet = ? AND category = ?`,
      )
      .get(bot, wallet.toLowerCase(), category) as LivePortfolioRow | undefined;
  }

  listLivePortfolios(bot?: number): LivePortfolioRow[] {
    if (bot === undefined) {
      return this.db
        .prepare('SELECT bot, wallet, category, mark, fav, updated_at AS updatedAt FROM live_portfolio ORDER BY bot, mark')
        .all() as LivePortfolioRow[];
    }
    return this.db
      .prepare(
        'SELECT bot, wallet, category, mark, fav, updated_at AS updatedAt FROM live_portfolio WHERE bot = ? ORDER BY mark',
      )
      .all(bot) as LivePortfolioRow[];
  }

  /**
   * Guarantee a mark for this live portfolio. Existing rows (including removed
   * ones that kept their row) are returned as-is; a new portfolio takes
   * max(mark)+1 for that bot so numbers never go backwards - a wallet's second
   * category is a new portfolio with its own mark.
   */
  ensureLivePortfolio(bot: number, wallet: string, category = '', now = Date.now()): LivePortfolioRow {
    const w = wallet.toLowerCase();
    const existing = this.getLivePortfolio(bot, w, category);
    if (existing) return existing;
    const next =
      (
        this.db.prepare('SELECT COALESCE(MAX(mark), 0) + 1 AS n FROM live_portfolio WHERE bot = ?').get(bot) as {
          n: number;
        }
      ).n ?? 1;
    this.db
      .prepare('INSERT INTO live_portfolio (bot, wallet, category, mark, fav, updated_at) VALUES (?, ?, ?, ?, 0, ?)')
      .run(bot, w, category, next, now);
    return { bot, wallet: w, category, mark: next, fav: 0, updatedAt: now };
  }

  /** Operator fav 0..13; applies at once. False when the portfolio has no mark yet. */
  setLiveFav(bot: number, wallet: string, category: string, fav: number, now = Date.now()): boolean {
    return (
      this.db
        .prepare('UPDATE live_portfolio SET fav = ?, updated_at = ? WHERE bot = ? AND wallet = ? AND category = ?')
        .run(fav, now, bot, wallet.toLowerCase(), category).changes === 1
    );
  }

  // ── meta ──────────────────────────────────────────────────────────────

  getMeta(key: string): string | undefined {
    const row = this.db.prepare('SELECT v FROM meta WHERE k = ?').get(key) as { v: string } | undefined;
    return row?.v;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(key, value);
  }

  deleteMeta(key: string): void {
    this.db.prepare('DELETE FROM meta WHERE k = ?').run(key);
  }

  // ── copy trading ──────────────────────────────────────────────────────

  /** Has this outcome ever been entered? Re-entry is permanently refused. */
  /**
   * Has this bot entered the outcome for this target - or for every target?
   *
   * `sourceWallet` '' asks about the bot as a whole (consensus bots enter an
   * outcome once, whoever voted). A target's own claim never blocks another
   * target; a '' claim blocks all of them.
   */
  hasEnteredBefore(bot: number, tokenId: string, paper: boolean, sourceWallet = ''): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM copy_entered WHERE bot = ? AND token_id = ? AND paper = ?
             AND (source_wallet = ? OR source_wallet = '')`,
        )
        .get(bot, tokenId, paper ? 1 : 0, sourceWallet.toLowerCase()) !== undefined
    );
  }

  /**
   * Claim an outcome for a copy, returning false if it was already claimed.
   *
   * The insert IS the claim, so two signals arriving in the same tick cannot
   * both pass the check and open two positions in one market. Per target: a
   * second target backing the same outcome gets its own claim.
   */
  claimEntry(
    bot: number,
    tokenId: string,
    conditionId: string,
    outcome: string,
    paper: boolean,
    sourceWallet = '',
  ): boolean {
    const p = paper ? 1 : 0;
    const w = sourceWallet.toLowerCase();
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO copy_entered (bot, token_id, condition_id, outcome, paper, entered_at, source_wallet)
         SELECT ?, ?, ?, ?, ?, ?, ?
          WHERE NOT EXISTS (SELECT 1 FROM copy_entered WHERE bot = ? AND token_id = ? AND paper = ? AND source_wallet = '')`,
      )
      .run(bot, tokenId, conditionId, outcome, p, Date.now(), w, bot, tokenId, p);
    return res.changes > 0;
  }

  /** Undo a claim when the order never actually went through. */
  releaseEntry(bot: number, tokenId: string, paper: boolean, sourceWallet = ''): void {
    this.db
      .prepare('DELETE FROM copy_entered WHERE bot = ? AND token_id = ? AND paper = ? AND source_wallet = ?')
      .run(bot, tokenId, paper ? 1 : 0, sourceWallet.toLowerCase());
  }

  /**
   * One bot's results split by the target each entry copied.
   *
   * Every BUY row carries its source wallet, and a settled outcome pays the
   * same price per share whichever target bought it, so each target's lots
   * are scored exactly even when several targets held the same outcome.
   *
   * A lot is closed when the bot's position on that outcome is - by ANY sell:
   * settlement, a manual sale the holdings sync booked, or a flip exit - and is
   * valued at the position's average exit price per share. Counting only
   * settlement rows (until 2026-10-23) left manually sold positions showing as
   * open in the dashboard's portfolio table, with their P&L missing.
   *
   * The same dust rule as the open-position list (OPEN_DUST_SHARES). A live
   * fill sells whole shares and leaves a few thousandths, which the list
   * hides. Counting those as open put 3 on slot 100's portfolio (8c0b's T1
   * Game 3, and a797's Villa and Manchester United) on 2026-11-09 while Open
   * positions was empty.
   */
  targetBreakdown(
    bot: number,
    paper: boolean,
  ): Array<{
    wallet: string;
    category: string;
    entries: number;
    staked: number;
    /** Filled BUY shares — with fillNotional, the volume-weighted fill price. */
    shares: number;
    /** SUM(fill_price × shares) — VWAP numerator (not staked: live usd includes fee). */
    fillNotional: number;
    /** Sum of fill_price over BUY fills — with entries, the unweighted mean buy price. */
    priceSum: number;
    closed: number;
    wins: number;
    realized: number;
    open: number;
  }> {
    const p = paper ? 1 : 0;
    // Per portfolio (wallet and its market's category, from the event cache,
    // which holds every ledger row's event): one wallet can be an esports and
    // a sports portfolio of one bot. '' = an event never categorised.
    return this.db
      .prepare(
        `SELECT b.source_wallet AS wallet,
                ${EVENT_CATEGORY_SQL} AS category,
                COUNT(*) AS entries,
                COALESCE(SUM(b.usd), 0) AS staked,
                COALESCE(SUM(b.shares), 0) AS shares,
                COALESCE(SUM(b.fill_price * b.shares), 0) AS fillNotional,
                COALESCE(SUM(b.fill_price), 0) AS priceSum,
                COALESCE(SUM(CASE WHEN s.closed = 1 THEN 1 ELSE 0 END), 0) AS closed,
                COALESCE(SUM(CASE WHEN s.closed = 1 AND b.shares * s.price > b.usd THEN 1 ELSE 0 END), 0) AS wins,
                COALESCE(SUM(CASE WHEN s.closed = 1 THEN b.shares * s.price - b.usd ELSE 0 END), 0) AS realized,
                COALESCE(SUM(CASE WHEN s.closed = 1 THEN 0 ELSE 1 END), 0) AS open
           FROM copy_positions b
           LEFT JOIN (SELECT token_id,
                             CASE WHEN buy_shares - sell_shares <= ${OPEN_DUST_SHARES} THEN 1 ELSE 0 END AS closed,
                             CASE WHEN sell_shares > 0 THEN sell_usd / sell_shares ELSE 0 END AS price
                        FROM copy_book WHERE bot = ? AND paper = ?) s ON s.token_id = b.token_id
           LEFT JOIN event_cache e ON e.slug = b.event_slug
          WHERE b.bot = ? AND b.paper = ? AND b.side = 'BUY' AND b.status = 'filled'
          GROUP BY b.source_wallet, category
          ORDER BY realized DESC`,
      )
      .all(bot, p, bot, p) as ReturnType<Store['targetBreakdown']>;
  }

  recordCopy(row: {
    bot: number;
    tokenId: string;
    conditionId: string;
    outcome: string;
    title: string;
    eventSlug: string;
    sourceWallet: string;
    side: string;
    sourcePrice: number;
    fillPrice: number;
    usd: number;
    shares: number;
    paper: boolean;
    status: string;
    orderId?: string;
    detail?: string;
    /** Taker fee in dollars, already reflected in usd/shares. */
    fee?: number;
  }): void {
    // The row and its roll-up go in together or not at all - a book that has
    // counted a fill the ledger has not is worse than no book.
    this.db.transaction(() => {
      this.insertCopyRow(row);
      if (row.status === 'filled') {
        this.ensureRunStartedAt(row.bot, row.paper);
        this.applyToBook(row);
      }
    })();
  }

  private insertCopyRow(row: {
    bot: number;
    tokenId: string;
    conditionId: string;
    outcome: string;
    title: string;
    eventSlug: string;
    sourceWallet: string;
    side: string;
    sourcePrice: number;
    fillPrice: number;
    usd: number;
    shares: number;
    paper: boolean;
    status: string;
    orderId?: string;
    detail?: string;
    fee?: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO copy_positions
           (bot, token_id, condition_id, outcome, title, event_slug, source_wallet, side,
            source_price, fill_price, usd, shares, paper, status, order_id, detail, created_at, fee)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.bot,
        row.tokenId,
        row.conditionId,
        row.outcome,
        row.title,
        row.eventSlug,
        row.sourceWallet,
        row.side,
        row.sourcePrice,
        row.fillPrice,
        row.usd,
        row.shares,
        row.paper ? 1 : 0,
        row.status,
        row.orderId ?? null,
        row.detail ?? null,
        Date.now(),
        row.fee ?? 0,
      );
  }

  /**
   * Dollars spent on entries since midnight, for the daily cap.
   *
   * BUY only: sell rows carry their proceeds in the same column, and counting
   * those as spending would let a round trip burn the daily budget twice.
   */
  /** Dollars spent on entries today - by the whole bot, or one of its targets. */
  /** `category`: one portfolio's spend only - a wallet's esports and sports portfolios each have their own daily limit. */
  spentToday(bot: number, paper: boolean, sourceWallet?: string, category?: string): number {
    const row = this.db
      .prepare(
        'SELECT COALESCE(SUM(p.usd), 0) AS usd FROM copy_positions p' +
          (category ? ' LEFT JOIN event_cache e ON e.slug = p.event_slug' : '') +
          // Unconfirmed too: a delayed order being confirmed in the background
          // carries the dollars it sent, and must count before it is booked.
          " WHERE p.status IN ('filled', 'unconfirmed') AND p.side = 'BUY' AND p.bot = ? AND p.paper = ? AND p.created_at >= ?" +
          (sourceWallet ? ' AND p.source_wallet = ?' : '') +
          (category ? ` AND ${EVENT_CATEGORY_SQL} = ?` : ''),
      )
      // Scoped to the book, so simulated spending cannot eat a real daily
      // limit on the day a bot is promoted - and midnight is the operator's,
      // not the host's.
      .get(
        ...[bot, paper ? 1 : 0, startOfDayMs(), ...(sourceWallet ? [sourceWallet.toLowerCase()] : []), ...(category ? [category] : [])],
      ) as {
      usd: number;
    };
    return row?.usd ?? 0;
  }

  /** Positions currently held - closed ones free a slot again. */
  openCopyPositions(bot: number, paper: boolean): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM (${BOOK_POSITION_SQL})`)
      .get(bot, paper ? 1 : 0) as { n: number };
    // Plus outcomes with a buy still unconfirmed and nothing booked yet: they
    // are positions-to-be, and the cap must see them before they land.
    const pending = this.db
      .prepare(
        `SELECT COUNT(DISTINCT p.token_id) AS n FROM copy_positions p
          WHERE p.bot = ? AND p.paper = ? AND p.side = 'BUY' AND p.status = 'unconfirmed'
            AND NOT EXISTS (SELECT 1 FROM copy_book b WHERE b.bot = p.bot AND b.paper = p.paper AND b.token_id = p.token_id
                              AND b.buy_shares - b.sell_shares > 1e-9)`,
      )
      .get(bot, paper ? 1 : 0) as { n: number };
    return (row?.n ?? 0) + (pending?.n ?? 0);
  }

  /**
   * Which targets each of a bot's positions was bought from: the source wallets
   * of its filled buys, per token. For the dashboard's Source column.
   */
  positionSources(bot: number, paper: boolean): Map<string, string[]> {
    const rows = this.db
      .prepare(
        `SELECT token_id AS tokenId, GROUP_CONCAT(DISTINCT source_wallet) AS wallets FROM copy_positions
          WHERE bot = ? AND paper = ? AND side = 'BUY' AND status = 'filled' AND source_wallet <> ''
          GROUP BY token_id`,
      )
      .all(bot, paper ? 1 : 0) as Array<{ tokenId: string; wallets: string | null }>;
    return new Map(rows.map((r) => [r.tokenId, (r.wallets ?? '').split(',').filter(Boolean)]));
  }

  /** Dollars of unconfirmed buys on one outcome - counted by MAX_USD_PER_OUTCOME. */
  pendingUsd(bot: number, tokenId: string, paper: boolean): number {
    const row = this.db
      .prepare("SELECT COALESCE(SUM(usd), 0) AS usd FROM copy_positions WHERE bot = ? AND token_id = ? AND paper = ? AND side = 'BUY' AND status = 'unconfirmed'")
      .get(bot, tokenId, paper ? 1 : 0) as { usd: number };
    return row?.usd ?? 0;
  }

  /** The unconfirmed row an exchange order was booked as, if it still is. */
  findUnconfirmedByOrder(
    orderId: string,
  ): { id: number; bot: number; tokenId: string; fillPrice: number; sourcePrice: number; sourceWallet: string; usd: number } | undefined {
    return this.db
      .prepare(
        "SELECT id, bot, token_id AS tokenId, fill_price AS fillPrice, source_price AS sourcePrice, source_wallet AS sourceWallet, usd FROM copy_positions WHERE order_id = ? AND status = 'unconfirmed' LIMIT 1",
      )
      .get(orderId) as
      | { id: number; bot: number; tokenId: string; fillPrice: number; sourcePrice: number; sourceWallet: string; usd: number }
      | undefined;
  }

  /**
   * Fold one filled row into the roll-up.
   *
   * Called from `recordCopy` inside its transaction, so the roll-up and the row
   * it summarises can never be written apart. Only `filled` rows count - a skip
   * or a failure moved no shares.
   *
   * Metadata uses min() to match the reference query's `MIN(outcome)` exactly,
   * and only BUY rows carry it, because that is the side the reference
   * aggregates. Without that the two definitions could disagree on a title and
   * the selftest would be asserting something weaker than it looks.
   */
  private applyToBook(row: {
    bot: number;
    paper: boolean;
    tokenId: string;
    conditionId: string;
    outcome: string;
    title: string;
    eventSlug: string;
    side: string;
    usd: number;
    shares: number;
    fillPrice?: number;
  }): void {
    const buy = row.side !== 'SELL';
    const fill = buy ? (row.fillPrice ?? 0) * row.shares : 0;
    this.db
      .prepare(
        `INSERT INTO copy_book (bot, paper, token_id, condition_id, outcome, title, event_slug,
                                buy_shares, buy_usd, buy_fill, sell_shares, sell_usd)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (bot, paper, token_id) DO UPDATE SET
           buy_shares  = copy_book.buy_shares  + excluded.buy_shares,
           buy_usd     = copy_book.buy_usd     + excluded.buy_usd,
           buy_fill    = copy_book.buy_fill    + excluded.buy_fill,
           sell_shares = copy_book.sell_shares + excluded.sell_shares,
           sell_usd    = copy_book.sell_usd    + excluded.sell_usd,
           condition_id = CASE WHEN excluded.buy_shares > 0 OR excluded.buy_usd > 0
                               THEN min(copy_book.condition_id, excluded.condition_id)
                               ELSE copy_book.condition_id END,
           outcome      = CASE WHEN excluded.buy_shares > 0 OR excluded.buy_usd > 0
                               THEN min(copy_book.outcome, excluded.outcome)
                               ELSE copy_book.outcome END,
           title        = CASE WHEN excluded.buy_shares > 0 OR excluded.buy_usd > 0
                               THEN min(copy_book.title, excluded.title)
                               ELSE copy_book.title END,
           event_slug   = CASE WHEN excluded.buy_shares > 0 OR excluded.buy_usd > 0
                               THEN min(copy_book.event_slug, excluded.event_slug)
                               ELSE copy_book.event_slug END`,
      )
      .run(
        row.bot,
        row.paper ? 1 : 0,
        row.tokenId,
        row.conditionId,
        row.outcome,
        row.title,
        row.eventSlug,
        buy ? row.shares : 0,
        buy ? row.usd : 0,
        fill,
        buy ? 0 : row.shares,
        buy ? 0 : row.usd,
      );
  }

  /**
   * Rebuild the roll-up for one book, or every book, from the rows.
   *
   * The recovery path for any doubt about the cache: it is derived, so throwing
   * it away and recomputing is always safe. Used by the migration and by
   * `resetPaperRun`, and available to the selftest to prove the incremental
   * path lands in the same place as a rebuild.
   */
  rebuildBook(bot?: number, paper?: boolean): void {
    const scoped = bot !== undefined && paper !== undefined;
    const args = scoped ? [bot, paper ? 1 : 0] : [];
    const where = scoped ? 'WHERE bot = ? AND paper = ?' : '';

    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM copy_book ${where}`).run(...args);
      this.db
        .prepare(
          `INSERT INTO copy_book (bot, paper, token_id, condition_id, outcome, title, event_slug,
                                  buy_shares, buy_usd, buy_fill, sell_shares, sell_usd)
           SELECT bot, paper, token_id,
                  COALESCE(MIN(CASE WHEN side <> 'SELL' THEN condition_id END), ''),
                  COALESCE(MIN(CASE WHEN side <> 'SELL' THEN outcome      END), ''),
                  COALESCE(MIN(CASE WHEN side <> 'SELL' THEN title        END), ''),
                  COALESCE(MIN(CASE WHEN side <> 'SELL' THEN event_slug   END), ''),
                  COALESCE(SUM(CASE WHEN side <> 'SELL' THEN shares END), 0),
                  COALESCE(SUM(CASE WHEN side <> 'SELL' THEN usd    END), 0),
                  COALESCE(SUM(CASE WHEN side <> 'SELL' THEN fill_price * shares END), 0),
                  COALESCE(SUM(CASE WHEN side  = 'SELL' THEN shares END), 0),
                  COALESCE(SUM(CASE WHEN side  = 'SELL' THEN usd    END), 0)
             FROM copy_positions
            WHERE status = 'filled' ${scoped ? 'AND bot = ? AND paper = ?' : ''}
            GROUP BY bot, paper, token_id`,
        )
        .run(...args);
    })();
  }

  copyStats(bot: number): { filled: number; skipped: number; failed: number; unconfirmed: number; usd: number } {
    const rows = this.db
      .prepare('SELECT status, COUNT(*) n, COALESCE(SUM(usd),0) usd FROM copy_positions WHERE bot = ? GROUP BY status')
      .all(bot) as Array<{ status: string; n: number; usd: number }>;
    const get = (s: string) => rows.find((r) => r.status === s)?.n ?? 0;
    return {
      filled: get('filled'),
      skipped: get('skipped'),
      failed: get('failed'),
      unconfirmed: get('unconfirmed'),
      usd: rows.find((r) => r.status === 'filled')?.usd ?? 0,
    };
  }

  /**
   * Virtual bankroll. Seeded from PAPER_START_BALANCE the first time and
   * persisted after, so a restart resumes the run instead of topping the
   * balance back up and losing the drawdown.
   */
  getPaperBalance(bot: number, initial: number): number {
    const v = this.getMeta(`paper_balance_${bot}`);
    if (v === undefined) {
      this.setMeta(`paper_balance_${bot}`, String(initial));
      this.setMeta(`paper_start_balance_${bot}`, String(initial));
      this.ensureRunStartedAt(bot, true);
      return initial;
    }
    return Number(v);
  }

  setPaperBalance(bot: number, value: number): void {
    this.setMeta(`paper_balance_${bot}`, String(value));
  }

  /** What the bankroll started at, for reporting total return. */
  getPaperStart(bot: number, fallback: number): number {
    return Number(this.getMeta(`paper_start_balance_${bot}`) ?? fallback);
  }

  /** When this bot's current paper or live run began (unix ms). */
  getRunStartedAt(bot: number, paper: boolean): number | undefined {
    const v = this.getMeta(this.runStartedKey(bot, paper));
    return v === undefined ? undefined : Number(v);
  }

  /** Record a run start once — first trade, first bankroll seed, etc. */
  ensureRunStartedAt(bot: number, paper: boolean, now = Date.now()): number {
    const key = this.runStartedKey(bot, paper);
    const v = this.getMeta(key);
    if (v !== undefined) return Number(v);
    this.setMeta(key, String(now));
    return now;
  }

  /** Reset the run clock — used after /paper reset. */
  setRunStartedAt(bot: number, paper: boolean, now = Date.now()): void {
    this.setMeta(this.runStartedKey(bot, paper), String(now));
  }

  private runStartedKey(bot: number, paper: boolean): string {
    return `run_started_${bot}_${paper ? 'paper' : 'live'}`;
  }

  /**
   * Whether this bot made another live buy of the token within `windowMs` of
   * `at`, filled or still unconfirmed - when it did, the account's trades on
   * that token cannot be attributed to one order.
   */
  hasLiveBuyNear(bot: number, tokenId: string, at: number, windowMs: number, excludeId: number): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM copy_positions
            WHERE bot = ? AND token_id = ? AND paper = 0 AND side = 'BUY' AND id <> ?
              AND status IN ('filled', 'unconfirmed') AND created_at BETWEEN ? AND ?
            LIMIT 1`,
        )
        .get(bot, tokenId, excludeId, at - windowMs, at + windowMs) !== undefined
    );
  }

  /** Every live BUY of a token placed within [from, to] - the rows an account-trade window cannot tell apart. */
  liveBuysBetween(
    bot: number,
    tokenId: string,
    from: number,
    to: number,
  ): Array<{ id: number; status: string; usd: number; shares: number; createdAt: number }> {
    return this.db
      .prepare(
        `SELECT id, status, usd, shares, created_at AS createdAt FROM copy_positions
          WHERE bot = ? AND token_id = ? AND paper = 0 AND side = 'BUY'
            AND status IN ('filled', 'unconfirmed') AND created_at BETWEEN ? AND ?
          ORDER BY created_at ASC`,
      )
      .all(bot, tokenId, from, to) as Array<{ id: number; status: string; usd: number; shares: number; createdAt: number }>;
  }

  /** Unconfirmed live rows older than the reconciliation window - nothing reads them again. */
  listExpiredUnconfirmed(maxAgeMs = 24 * 60 * 60_000): Array<{ id: number; bot: number; orderId: string | null }> {
    return this.db
      .prepare(
        `SELECT id, bot, order_id AS orderId FROM copy_positions
          WHERE status = 'unconfirmed' AND paper = 0 AND created_at < ?`,
      )
      .all(Date.now() - maxAgeMs) as Array<{ id: number; bot: number; orderId: string | null }>;
  }

  /** Live orders accepted as delayed but not yet confirmed. Newest first. */
  listUnconfirmed(maxAgeMs = 24 * 60 * 60_000): Array<{
    id: number;
    bot: number;
    tokenId: string;
    conditionId: string;
    outcome: string;
    title: string;
    eventSlug: string;
    sourceWallet: string;
    sourcePrice: number;
    fillPrice: number;
    usd: number;
    paper: boolean;
    /** Null when the POST got no answer: only the account trades can settle it. */
    orderId: string | null;
    detail: string | null;
    createdAt: number;
  }> {
    const since = Date.now() - maxAgeMs;
    return this.db
      .prepare(
        `SELECT id, bot, token_id AS tokenId, condition_id AS conditionId, outcome, title,
                event_slug AS eventSlug, source_wallet AS sourceWallet, source_price AS sourcePrice,
                fill_price AS fillPrice, usd, paper, order_id AS orderId, detail, created_at AS createdAt
           FROM copy_positions
          WHERE status = 'unconfirmed' AND paper = 0 AND created_at >= ?
          ORDER BY created_at ASC`,
      )
      .all(since) as ReturnType<Store['listUnconfirmed']>;
  }

  /**
   * Book a row the reconciliation sweep confirmed on the exchange. `usd` is
   * what the account paid, fee included; `fee` is that fee, for the record.
   */
  confirmUnconfirmed(
    id: number,
    fill: { fillPrice: number; usd: number; shares: number; detail: string; fee?: number },
  ): boolean {
    return this.db.transaction(() => {
      const row = this.db
        .prepare(
          `SELECT bot, token_id AS tokenId, condition_id AS conditionId, outcome, title,
                  event_slug AS eventSlug, side, paper, order_id AS orderId
             FROM copy_positions
            WHERE id = ? AND status = 'unconfirmed'`,
        )
        .get(id) as
        | {
            bot: number;
            tokenId: string;
            conditionId: string;
            outcome: string;
            title: string;
            eventSlug: string;
            side: string;
            paper: number;
            orderId: string | null;
          }
        | undefined;
      if (!row) return false;

      this.db
        .prepare(
          `UPDATE copy_positions
              SET status = 'filled', fill_price = ?, usd = ?, shares = ?, detail = ?, fee = ?
            WHERE id = ?`,
        )
        .run(fill.fillPrice, fill.usd, fill.shares, fill.detail, fill.fee ?? 0, id);

      this.ensureRunStartedAt(row.bot, row.paper === 1);
      this.applyToBook({
        bot: row.bot,
        paper: row.paper === 1,
        tokenId: row.tokenId,
        conditionId: row.conditionId,
        outcome: row.outcome,
        title: row.title,
        eventSlug: row.eventSlug,
        side: row.side,
        usd: fill.usd,
        shares: fill.shares,
        fillPrice: fill.fillPrice,
      });
      return true;
    })();
  }

  /** Mark an unconfirmed row as a true miss and release its entry claim. */
  failUnconfirmed(
    id: number,
    detail: string,
  ): { bot: number; tokenId: string; paper: boolean; sourceWallet: string } | null {
    const row = this.db
      .prepare(
        `SELECT bot, token_id AS tokenId, paper, source_wallet AS sourceWallet
           FROM copy_positions WHERE id = ? AND status = 'unconfirmed'`,
      )
      .get(id) as { bot: number; tokenId: string; paper: number; sourceWallet: string } | undefined;
    if (!row) return null;
    this.db
      .prepare(`UPDATE copy_positions SET status = 'failed', detail = ?, usd = 0, shares = 0, fill_price = 0 WHERE id = ?`)
      .run(detail, id);
    return { bot: row.bot, tokenId: row.tokenId, paper: row.paper === 1, sourceWallet: row.sourceWallet };
  }

  /** The latest copy rows across every bot, newest first. For the dashboard. */
  recentCopies(limit: number): Array<{
    id: number;
    bot: number;
    tokenId: string;
    outcome: string;
    title: string;
    eventSlug: string;
    sourceWallet: string;
    side: string;
    fillPrice: number;
    usd: number;
    shares: number;
    paper: number;
    status: string;
    detail: string | null;
    createdAt: number;
    fee: number;
    /** The market's category - with source_wallet, the portfolio a row belongs to. */
    category: string;
  }> {
    return this.db
      .prepare(
        `SELECT p.id, p.bot, p.token_id AS tokenId, p.outcome, p.title, p.event_slug AS eventSlug,
                p.source_wallet AS sourceWallet, p.side, p.fill_price AS fillPrice, p.usd, p.shares,
                p.paper, p.status, p.detail, p.created_at AS createdAt, p.fee, ${EVENT_CATEGORY_SQL} AS category
           FROM copy_positions p LEFT JOIN event_cache e ON e.slug = p.event_slug
          ORDER BY p.created_at DESC LIMIT ?`,
      )
      .all(limit) as ReturnType<Store['recentCopies']>;
  }

  /**
   * Keep one decision per (bot, fill): a later one - the deferred entry
   * bought or cancelled, the delayed order filled or missed - replaces the
   * earlier under a new id, so the dashboard push sends it again.
   */
  recordDecision(row: Omit<DecisionRow, 'id'>): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM copy_decisions WHERE bot = ? AND fill_key = ?').run(row.bot, row.fillKey);
      this.db
        .prepare(
          `INSERT INTO copy_decisions (bot, paper, fill_key, source_wallet, at, seen_at, decided_at, side, token_id, outcome,
             title, event_slug, source_price, source_usd, action, kind, reason, price, usd)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          row.bot, row.paper ? 1 : 0, row.fillKey, row.sourceWallet.toLowerCase(), row.at, row.seenAt || 0, row.decidedAt, row.side,
          row.tokenId, row.outcome, row.title, row.eventSlug, row.sourcePrice, row.sourceUsd, row.action, row.kind,
          row.reason, row.price, row.usd,
        );
    })();
  }

  /** Decisions after `afterId`, oldest first - what the next dashboard push carries. */
  decisionsAfter(afterId: number, limit: number): DecisionRow[] {
    const rows = this.db
      .prepare(
        `SELECT d.id, d.bot, d.paper, d.fill_key AS fillKey, d.source_wallet AS sourceWallet, d.at, d.seen_at AS seenAt,
                d.decided_at AS decidedAt, d.side,
                d.token_id AS tokenId, d.outcome, d.title, d.event_slug AS eventSlug, d.source_price AS sourcePrice,
                d.source_usd AS sourceUsd, d.action, d.kind, d.reason, d.price, d.usd, ${EVENT_CATEGORY_SQL} AS category
           FROM copy_decisions d LEFT JOIN event_cache e ON e.slug = d.event_slug
          WHERE d.id > ? ORDER BY d.id LIMIT ?`,
      )
      .all(afterId, limit) as Array<Omit<DecisionRow, 'paper'> & { paper: number }>;
    return rows.map((r) => ({ ...r, paper: r.paper === 1 }));
  }

  /** Rows older than `beforeId`, newest first - one page of a history re-send. */
  copiesBefore(beforeId: number, limit: number): ReturnType<Store['recentCopies']> {
    return this.db
      .prepare(
        `SELECT p.id, p.bot, p.token_id AS tokenId, p.outcome, p.title, p.event_slug AS eventSlug,
                p.source_wallet AS sourceWallet, p.side, p.fill_price AS fillPrice, p.usd, p.shares,
                p.paper, p.status, p.detail, p.created_at AS createdAt, p.fee, ${EVENT_CATEGORY_SQL} AS category
           FROM copy_positions p LEFT JOIN event_cache e ON e.slug = p.event_slug
          WHERE p.id < ? ORDER BY p.id DESC LIMIT ?`,
      )
      .all(beforeId, limit) as ReturnType<Store['recentCopies']>;
  }

  /**
   * Every entry and every close since `sinceMs`, with the P&L each close booked.
   *
   * Returned as rows rather than pre-grouped by day because a "day" is the
   * OPERATOR's day, not UTC: bucketing here would split an evening of fixtures
   * across two dates for anyone east or west of Greenwich. The caller groups
   * using the configured zone.
   *
   * Cost basis is attributed proportionally - the same rule `realizedPnl` and
   * the exit path use - so the daily figures sum to the lifetime figure.
   */
  activitySince(
    bot: number,
    paper: boolean,
    sinceMs: number,
  ): Array<{ at: number; side: 'BUY' | 'SELL'; usd: number; realized: number }> {
    const p = paper ? 1 : 0;
    return this.db
      .prepare(
        `SELECT s.created_at AS at, 'SELL' AS side, s.usd AS usd,
                s.usd - (b.cost / b.shares) * s.shares AS realized
           FROM copy_positions s
           JOIN (SELECT token_id, SUM(usd) AS cost, SUM(shares) AS shares
                   FROM copy_positions
                  WHERE status = 'filled' AND side = 'BUY' AND bot = ? AND paper = ?
                  GROUP BY token_id) b ON b.token_id = s.token_id
          WHERE s.status = 'filled' AND s.side = 'SELL' AND s.bot = ? AND s.paper = ?
            AND s.created_at >= ? AND b.shares > 0
          UNION ALL
         SELECT created_at AS at, 'BUY' AS side, usd, 0 AS realized
           FROM copy_positions
          WHERE status = 'filled' AND side = 'BUY' AND bot = ? AND paper = ? AND created_at >= ?
          ORDER BY at`,
      )
      .all(bot, p, bot, p, sinceMs, bot, p, sinceMs) as Array<{
      at: number;
      side: 'BUY' | 'SELL';
      usd: number;
      realized: number;
    }>;
  }

  /**
   * Realised P&L for one book, derived from the trade rows themselves.
   *
   * This used to be a running counter in `meta`, keyed by bot alone - so it
   * summed paper and live together while `closedTrades` filtered them apart,
   * and the two disagreed the moment a bot was promoted: a live account that
   * had never traded opened reporting the paper profit that earned it the
   * promotion. One number cannot describe two ledgers.
   *
   * Deriving it removes the disagreement rather than patching it, because the
   * rows are the same rows `closedTrades` reads. Cost basis is attributed
   * proportionally - `cost x sold/bought` - which is exactly what the exit path
   * books at the time, so a position closed in several partial sales totals the
   * same either way. Settlement rows are ordinary SELLs, so redemptions count
   * without a special case.
   */
  realizedPnl(bot: number, paper: boolean): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(sell_usd - buy_usd * MIN(1.0, sell_shares / buy_shares)), 0) AS pnl
           FROM copy_book
          WHERE bot = ? AND paper = ? AND buy_shares > 0 AND sell_shares > 0`,
      )
      .get(bot, paper ? 1 : 0) as { pnl: number } | undefined;
    return row?.pnl ?? 0;
  }

  /**
   * The same figure derived straight from the trade rows.
   *
   * Not used in anger - it is the definition `realizedPnl` is a cache of, kept
   * so the selftest can assert the two agree rather than trusting that they do.
   */
  realizedPnlFromRows(bot: number, paper: boolean): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(s.proceeds - b.cost * MIN(1.0, s.sold / b.shares)), 0) AS pnl
           FROM (SELECT token_id, SUM(shares) AS shares, SUM(usd) AS cost
                   FROM copy_positions
                  WHERE status = 'filled' AND side = 'BUY' AND bot = ? AND paper = ?
                  GROUP BY token_id) b
           JOIN (SELECT token_id, SUM(shares) AS sold, SUM(usd) AS proceeds
                   FROM copy_positions
                  WHERE status = 'filled' AND side = 'SELL' AND bot = ? AND paper = ?
                  GROUP BY token_id) s ON s.token_id = b.token_id
          WHERE b.shares > 0`,
      )
      .get(bot, paper ? 1 : 0, bot, paper ? 1 : 0) as { pnl: number } | undefined;
    return row?.pnl ?? 0;
  }

  /** Our open position in one outcome, or undefined if we hold none. */
  findOpenPosition(bot: number, tokenId: string, paper: boolean): OpenPosition | undefined {
    return this.db
      .prepare(`${BOOK_POSITION_SQL} AND token_id = ? LIMIT 1`)
      .get(bot, paper ? 1 : 0, tokenId) as OpenPosition | undefined;
  }

  /**
   * When these live bots last bought `tokenId`, and the shares they sold of
   * it since then themselves (settlements excluded) - what the manual-exit
   * check compares the account's own trade history against.
   */
  lastLiveBuy(bots: number[], tokenId: string): { at: number; soldSince: number } {
    if (bots.length === 0) return { at: 0, soldSince: 0 };
    const ids = bots.map(() => '?').join(',');
    const at =
      (this.db
        .prepare(`SELECT MAX(created_at) AS at FROM copy_positions
                   WHERE paper = 0 AND status = 'filled' AND side = 'BUY' AND token_id = ? AND bot IN (${ids})`)
        .get(tokenId, ...bots) as { at: number | null }).at ?? 0;
    const sold =
      (this.db
        .prepare(`SELECT SUM(shares) AS s FROM copy_positions
                   WHERE paper = 0 AND status = 'filled' AND side = 'SELL' AND source_wallet != 'resolution'
                     AND token_id = ? AND created_at >= ? AND bot IN (${ids})`)
        .get(tokenId, at, ...bots) as { s: number | null }).s ?? 0;
    return { at, soldSince: sold };
  }

  /**
   * A live bot's open LOTS: what it still holds of each outcome per target
   * (its buys from that target less the sells booked against it), capped by
   * the position. The 99.9c take-profit sells per lot, because a lot belongs to
   * one portfolio and so to one sell mode.
   */
  openLots(bot: number): Array<OpenPosition & { sourceWallet: string }> {
    return this.db
      .prepare(
        `SELECT p.token_id AS tokenId, b.condition_id AS conditionId, b.outcome, b.title, b.event_slug AS eventSlug,
                p.source_wallet AS sourceWallet,
                MIN(SUM(CASE WHEN p.side = 'BUY' THEN p.shares ELSE -p.shares END), b.buy_shares - b.sell_shares) AS shares,
                SUM(CASE WHEN p.side = 'BUY' THEN p.usd ELSE 0 END) AS cost,
                b.buy_fill / b.buy_shares AS entryPrice
           FROM copy_positions p
           JOIN copy_book b ON b.bot = p.bot AND b.paper = p.paper AND b.token_id = p.token_id
          WHERE p.bot = ? AND p.paper = 0 AND p.status = 'filled' AND p.source_wallet LIKE '0x%'
            AND b.buy_shares > 0 AND b.buy_shares - b.sell_shares > ${OPEN_DUST_SHARES}
          GROUP BY p.token_id, p.source_wallet
         HAVING shares > ${OPEN_DUST_SHARES}`,
      )
      .all(bot) as Array<OpenPosition & { sourceWallet: string }>;
  }

  /** Take-profit sells still resting (or not yet fully booked), for one bot or all. */
  openExitOrders(bot?: number): ExitOrderRow[] {
    return this.db
      .prepare(
        `SELECT order_id AS orderId, bot, token_id AS tokenId, source_wallet AS sourceWallet, price, shares, booked, status, created_at AS createdAt
           FROM exit_orders WHERE open = 1${bot === undefined ? '' : ' AND bot = ?'} ORDER BY created_at`,
      )
      .all(...(bot === undefined ? [] : [bot])) as ExitOrderRow[];
  }

  addExitOrder(row: { orderId: string; bot: number; tokenId: string; sourceWallet: string; price: number; shares: number; status: string }, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO exit_orders (order_id, bot, token_id, source_wallet, price, shares, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(row.orderId, row.bot, row.tokenId, row.sourceWallet.toLowerCase(), row.price, row.shares, row.status, now, now);
  }

  /** Raise what is booked of an order (never lower it), and close it when it is done. */
  updateExitOrder(orderId: string, booked: number, open: boolean, status: string, now = Date.now()): void {
    this.db
      .prepare('UPDATE exit_orders SET booked = MAX(booked, ?), open = ?, status = ?, updated_at = ? WHERE order_id = ?')
      .run(booked, open ? 1 : 0, status, now, orderId);
  }

  /** What we still hold, net of any partial exits. */
  openPositions(bot: number, paper: boolean): OpenPosition[] {
    return this.db.prepare(BOOK_POSITION_SQL).all(bot, paper ? 1 : 0) as OpenPosition[];
  }

  /** The same list derived straight from the trade rows. See `realizedPnlFromRows`. */
  openPositionsFromRows(bot: number, paper: boolean): OpenPosition[] {
    const p = paper ? 1 : 0;
    return this.db.prepare(NET_POSITION_SQL).all(bot, p, bot, p) as OpenPosition[];
  }

  /**
   * Round trips that are fully closed, newest first.
   *
   * P&L is proceeds minus cost across every row for the outcome, so it covers
   * a position closed in several partial exits as naturally as one sold in a
   * single go. Settlement rows are ordinary SELLs - a loser is a sell for $0 -
   * which is what keeps redeemed positions in the record alongside traded ones.
   */
  closedTrades(bot: number, paper: boolean): Array<{
    tokenId: string;
    outcome: string;
    title: string;
    eventSlug: string;
    cost: number;
    pnl: number;
    closedAt: number;
  }> {
    return this.db
      .prepare(
        `SELECT token_id AS tokenId, MIN(outcome) AS outcome, MIN(title) AS title,
                MIN(event_slug) AS eventSlug,
                SUM(CASE WHEN side = 'BUY' THEN usd ELSE 0 END) AS cost,
                SUM(CASE WHEN side = 'SELL' THEN usd ELSE -usd END) AS pnl,
                MAX(created_at) AS closedAt
           FROM copy_positions
          WHERE status = 'filled' AND bot = ? AND paper = ?
          GROUP BY token_id
         HAVING SUM(CASE WHEN side = 'BUY' THEN shares ELSE -shares END) <= ?
            AND SUM(CASE WHEN side = 'BUY' THEN shares ELSE 0 END) > 0
          ORDER BY closedAt DESC`,
      )
      .all(bot, paper ? 1 : 0, OPEN_DUST_SHARES) as Array<{
      tokenId: string;
      outcome: string;
      title: string;
      eventSlug: string;
      cost: number;
      pnl: number;
      closedAt: number;
    }>;
  }

  /**
   * Wipe the paper trading record so a new run starts clean.
   *
   * Clears positions, entry claims, the roll-up book, and the run clock. That
   * zeroes realised P&amp;L, win rate, staked, entries and daily activity —
   * all of which are derived from those rows. Live rows are never touched.
   */
  resetPaperRun(bot: number): { positions: number; entries: number } {
    return this.db.transaction(() => {
      this.setRunStartedAt(bot, true);
      const positions = this.db.prepare('DELETE FROM copy_positions WHERE bot = ? AND paper = 1').run(bot).changes;
      // Only this bot's PAPER claims. The live book keeps its own rows now, so
      // a paper reset can no longer reach them at all - the `paper = 1` filter
      // is what the old NOT IN subquery was approximating.
      const entries = this.db.prepare('DELETE FROM copy_entered WHERE bot = ? AND paper = 1').run(bot).changes;
      // The roll-up summarises rows that no longer exist, so it goes too.
      this.db.prepare('DELETE FROM copy_book WHERE bot = ? AND paper = 1').run(bot);
      return { positions, entries };
    })();
  }

  /**
   * Claim one chain log. False means it has already been handled.
   *
   * The insert is the claim, so two deliveries racing cannot both win.
   */
  claimFill(txHash: string, logIndex: number, now = Date.now()): boolean {
    const res = this.db
      .prepare('INSERT OR IGNORE INTO copy_seen_fills (tx_hash, log_index, seen_at) VALUES (?, ?, ?)')
      .run(txHash, logIndex, now);
    return res.changes > 0;
  }

  // ── provisional alerts, so a restart can finish them ──────────────────

  rememberLiveAlert(groupKey: string, messageId: number, size: number, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO live_alerts (group_key, message_id, size, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(group_key) DO UPDATE SET message_id = excluded.message_id, size = excluded.size`,
      )
      .run(groupKey, messageId, size, now);
  }

  updateLiveAlertSize(groupKey: string, size: number): void {
    this.db.prepare('UPDATE live_alerts SET size = ? WHERE group_key = ?').run(size, groupKey);
  }

  forgetLiveAlert(groupKey: string): void {
    this.db.prepare('DELETE FROM live_alerts WHERE group_key = ?').run(groupKey);
  }

  /** Provisional alerts still awaiting completion, newer than `maxAgeMs`. */
  liveAlerts(maxAgeMs: number, now = Date.now()): Array<{ groupKey: string; messageId: number; size: number }> {
    const cutoff = now - maxAgeMs;
    // Anything older will never be completed - its fills were marked seen long
    // ago - so drop it rather than carrying it forever.
    this.db.prepare('DELETE FROM live_alerts WHERE created_at < ?').run(cutoff);
    return this.db
      .prepare('SELECT group_key AS groupKey, message_id AS messageId, size FROM live_alerts')
      .all() as Array<{ groupKey: string; messageId: number; size: number }>;
  }

  // ── the copied wallet's own book ──────────────────────────────────────

  /**
   * Fold one of their fills into our picture of what they hold.
   *
   * Returns the position size BEFORE this fill, which is the denominator a
   * sell needs: "they sold 1,454 of the 2,270 they held" is only answerable
   * against the holding as it stood when the sell arrived.
   */
  applySourceFill(tokenId: string, side: 'BUY' | 'SELL', shares: number, now = Date.now()): number {
    const before = this.getSourceShares(tokenId);
    const after = Math.max(0, side === 'BUY' ? before + shares : before - shares);
    this.db
      .prepare(
        `INSERT INTO copy_source_book (token_id, shares, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(token_id) DO UPDATE SET shares = excluded.shares, updated_at = excluded.updated_at`,
      )
      .run(tokenId, after, now);
    return before;
  }

  getSourceShares(tokenId: string): number {
    const row = this.db.prepare('SELECT shares FROM copy_source_book WHERE token_id = ?').get(tokenId) as
      | { shares: number }
      | undefined;
    return row?.shares ?? 0;
  }

  /** Persist one deferred entry (JSON), so a restart does not drop it. */
  putDeferred(bot: number, key: string, entry: string, readyAt: number): void {
    this.db
      .prepare(
        `INSERT INTO copy_deferred (bot, defer_key, entry, ready_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(bot, defer_key) DO UPDATE SET entry = excluded.entry, ready_at = excluded.ready_at`,
      )
      .run(bot, key, entry, readyAt);
  }

  deleteDeferred(bot: number, key: string): void {
    this.db.prepare('DELETE FROM copy_deferred WHERE bot = ? AND defer_key = ?').run(bot, key);
  }

  listDeferredRows(bot: number): Array<{ key: string; entry: string }> {
    return this.db
      .prepare('SELECT defer_key AS key, entry FROM copy_deferred WHERE bot = ? ORDER BY ready_at')
      .all(bot) as Array<{ key: string; entry: string }>;
  }

  /** {@link applySourceFill} for one wallet's own holding. Returns it BEFORE this fill. */
  applySourceWalletFill(wallet: string, tokenId: string, side: 'BUY' | 'SELL', shares: number, now = Date.now()): number {
    const w = wallet.toLowerCase();
    const known = this.getSourceWalletShares(w, tokenId);
    // A sell of something we never saw them buy, or of more than we saw, means
    // they held shares from before we watched: what is left is UNKNOWN, not 0.
    // Clamping it to 0 read a trim of an older position as "sold out".
    if (side === 'SELL' && (known === null || shares > known + 1e-6)) {
      this.db.prepare('DELETE FROM copy_source_wallet_book WHERE wallet = ? AND token_id = ?').run(w, tokenId);
      return known ?? 0;
    }
    const before = known ?? 0;
    const after = side === 'BUY' ? before + shares : before - shares;
    this.db
      .prepare(
        `INSERT INTO copy_source_wallet_book (wallet, token_id, shares, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(wallet, token_id) DO UPDATE SET shares = excluded.shares, updated_at = excluded.updated_at`,
      )
      .run(w, tokenId, after, now);
    return before;
  }

  /**
   * What one wallet holds of an outcome, by its fills since we began watching.
   * Null when we never saw it trade the outcome - unknown, which is not zero: a
   * position built before the book existed must not read as "sold out".
   */
  getSourceWalletShares(wallet: string, tokenId: string): number | null {
    const row = this.db
      .prepare('SELECT shares FROM copy_source_wallet_book WHERE wallet = ? AND token_id = ?')
      .get(wallet.toLowerCase(), tokenId) as { shares: number } | undefined;
    return row ? row.shares : null;
  }

  /**
   * Shares this bot still holds in a market that it bought FROM `wallet`, per
   * outcome: that target's filled buys less the exits booked against it. A
   * portfolio bot can hold one outcome from two targets; a flip by one sells
   * only its own part. Settlement rows close the whole position, so only
   * outcomes still open in the book are returned.
   */
  sharesFromTarget(bot: number, paper: boolean, conditionId: string, wallet: string): Array<{ tokenId: string; shares: number }> {
    return this.db
      .prepare(
        `SELECT p.token_id AS tokenId,
                MIN(SUM(CASE WHEN p.side = 'BUY' THEN p.shares ELSE -p.shares END), b.buy_shares - b.sell_shares) AS shares
           FROM copy_positions p
           JOIN copy_book b ON b.bot = p.bot AND b.paper = p.paper AND b.token_id = p.token_id
          WHERE p.bot = ? AND p.paper = ? AND p.condition_id = ? AND p.source_wallet = ? AND p.status = 'filled'
            AND b.buy_shares - b.sell_shares > 1e-9
          GROUP BY p.token_id`,
      )
      .all(bot, paper ? 1 : 0, conditionId, wallet.toLowerCase()) as Array<{ tokenId: string; shares: number }>;
  }

  // ── module on/off, persisted across restarts ──────────────────────────

  isModuleEnabled(name: string, fallback: boolean): boolean {
    const v = this.getMeta(`module_${name}`);
    if (v === undefined) return fallback;
    return v === '1';
  }

  setModuleEnabled(name: string, on: boolean): void {
    this.setMeta(`module_${name}`, on ? '1' : '0');
  }

  // ── per-wallet alert mutes ────────────────────────────────────────────
  //
  // A mute silences ALERTS about one target. It deliberately does not touch
  // anything else: activity is still recorded, so the wallet keeps counting
  // toward other targets' consensus banners, and the copy module - which reads
  // the chain, not this feed - is unaffected. Muting is about how loud the
  // channel is, not about pretending a wallet stopped trading.

  /** Persisted so a mute survives a restart, like the module switches. */
  isWalletMuted(wallet: string, fallback = false): boolean {
    const v = this.getMeta(`alert_mute_${wallet.toLowerCase()}`);
    if (v === undefined) return fallback;
    return v === '1';
  }

  setWalletMuted(wallet: string, muted: boolean): void {
    this.setMeta(`alert_mute_${wallet.toLowerCase()}`, muted ? '1' : '0');
  }

  /** Every wallet currently muted, for /status and the boot banner. */
  mutedWallets(): string[] {
    const rows = this.db
      .prepare("SELECT k FROM meta WHERE k LIKE 'alert_mute_%' AND v = '1'")
      .all() as Array<{ k: string }>;
    return rows.map((r) => r.k.slice('alert_mute_'.length));
  }

  // ── asset -> outcome index ────────────────────────────────────────────

  getAssetOutcome(asset: string): number | undefined {
    const row = this.db
      .prepare('SELECT outcome_index AS i FROM asset_outcome WHERE asset = ?')
      .get(asset) as { i: number } | undefined;
    return row?.i;
  }

  putAssetOutcome(asset: string, outcomeIndex: number): void {
    this.db
      .prepare('INSERT OR IGNORE INTO asset_outcome (asset, outcome_index) VALUES (?, ?)')
      .run(asset, outcomeIndex);
  }

  // ── per-wallet watermarks ─────────────────────────────────────────────

  /** Unix ms this wallet started being tracked, or undefined if never seen. */
  getWalletSince(wallet: string): number | undefined {
    const row = this.db
      .prepare('SELECT tracking_since AS ts FROM wallet_state WHERE wallet = ?')
      .get(wallet.toLowerCase()) as { ts: number } | undefined;
    return row?.ts;
  }

  setWalletSince(wallet: string, ts: number): void {
    this.db
      .prepare(
        `INSERT INTO wallet_state (wallet, tracking_since) VALUES (?, ?)
         ON CONFLICT(wallet) DO UPDATE SET tracking_since = excluded.tracking_since`,
      )
      .run(wallet.toLowerCase(), ts);
  }

  // ── seen trades ───────────────────────────────────────────────────────

  hasSeenTrade(key: string): boolean {
    return this.db.prepare('SELECT 1 FROM seen_trades WHERE key = ?').get(key) !== undefined;
  }

  /** Bulk-mark trade keys as processed. Used for the silent first-run sweep. */
  markSeen(keys: string[]): void {
    if (keys.length === 0) return;
    const stmt = this.db.prepare('INSERT OR IGNORE INTO seen_trades (key, seen_at) VALUES (?, ?)');
    const now = Date.now();
    this.db.transaction((batch: string[]) => {
      for (const key of batch) stmt.run(key, now);
    })(keys);
  }

  // ── activity ──────────────────────────────────────────────────────────

  /**
   * Persist a flushed position event and retire its underlying trade keys in
   * ONE transaction.
   *
   * Trades are marked seen here rather than at read time on purpose: if the
   * process dies while fills are still buffered, the next boot re-reads them
   * and rebuilds the pending group instead of losing the alert entirely.
   */
  recordActivity(event: PositionEvent): void {
    const insertActivity = this.db.prepare(`
      INSERT INTO activity
        (wallet, condition_id, outcome_index, side, outcome, title, event_slug, event_title, size, avg_price, usd, ts)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertSeen = this.db.prepare('INSERT OR IGNORE INTO seen_trades (key, seen_at) VALUES (?, ?)');
    const now = Date.now();

    this.db.transaction(() => {
      insertActivity.run(
        event.wallet,
        event.conditionId,
        event.outcomeIndex,
        event.side,
        event.outcome,
        event.title,
        event.eventSlug,
        event.eventTitle,
        event.size,
        event.avgPrice,
        event.usd,
        event.lastFillAt,
      );
      for (const key of event.tradeKeys) insertSeen.run(key, now);
    })();
  }

  /**
   * Other tracked wallets active in the SAME market inside the window.
   *
   * Grouped by market and outcome rather than by outcome alone, because two
   * targets taking OPPOSITE sides of one market is the thing worth seeing -
   * "X backed A, Y backed B, same Game 1 winner" is a disagreement between
   * wallets you follow, and filtering it out hides that entirely.
   *
   * Deliberately does NOT reach across markets: the same team on Game 2, on
   * the moneyline, or on "to advance" is a different bet, and treating those
   * as the same call produced banners that read as agreement when the two
   * wallets had bought unrelated contracts.
   *
   * One wallet on one outcome is folded to a single row, so scaling in over
   * three orders counts once with its totals summed.
   */
  findMarketPeers(conditionId: string, excludeWallet: string, sinceTs: number): MarketPeer[] {
    const rows = this.db
      .prepare(
        `SELECT wallet,
                outcome,
                outcome_index      AS outcomeIndex,
                side,
                SUM(size)          AS size,
                SUM(usd)           AS usd,
                MAX(ts)            AS ts
           FROM activity
          WHERE condition_id  = ?
            AND wallet       != ?
            AND ts           >= ?
          GROUP BY wallet, outcome_index, side
          ORDER BY ts DESC`,
      )
      .all(conditionId, excludeWallet, sinceTs) as Array<{
      wallet: string;
      outcome: string;
      outcomeIndex: number;
      side: Side;
      size: number;
      usd: number;
      ts: number;
    }>;

    return rows.map((r) => ({
      wallet: r.wallet,
      outcome: r.outcome,
      outcomeIndex: r.outcomeIndex,
      side: r.side,
      size: r.size,
      usd: r.usd,
      // Reconstruct the blended price across that wallet's merged orders.
      avgPrice: r.size > 0 ? r.usd / r.size : 0,
      ts: r.ts,
    }));
  }

  /**
   * Every order this wallet has placed on one outcome, BOTH sides, oldest
   * first.
   *
   * Sells are included and carry their side, because a running total built
   * from buys alone is simply wrong the moment a wallet trims: a target that
   * bought 3,400 and sold 2,000 was being reported as holding 3,400. The
   * caller nets them.
   *
   * Covers everything still retained (7 days), including the event just
   * recorded, so the list is the running position including this trade.
   */
  tradeHistory(wallet: string, conditionId: string, outcomeIndex: number): TrackedEntry[] {
    return this.db
      .prepare(
        `SELECT size, avg_price AS avgPrice, usd, ts, side
           FROM activity
          WHERE wallet        = ?
            AND condition_id  = ?
            AND outcome_index = ?
          ORDER BY ts ASC, id ASC`,
      )
      .all(wallet, conditionId, outcomeIndex) as TrackedEntry[];
  }


  // ── consensus de-duplication ──────────────────────────────────────────

  /**
   * True the first time a given set of wallets is seen agreeing on an outcome.
   * Keyed by the sorted wallet set, so a *new* wallet joining fires a fresh
   * alert while further top-ups from the same group stay quiet.
   */
  claimConsensus(key: string): boolean {
    const res = this.db
      .prepare('INSERT OR IGNORE INTO consensus_sent (key, sent_at) VALUES (?, ?)')
      .run(key, Date.now());
    return res.changes > 0;
  }

  // ── event cache ───────────────────────────────────────────────────────

  getEvent(slug: string): EventInfo | undefined {
    const row = this.db.prepare('SELECT * FROM event_cache WHERE slug = ?').get(slug) as
      | {
          slug: string;
          title: string;
          is_esports: number;
          is_sport: number;
          is_weather: number;
          disciplines: string;
          fetched_at: number;
        }
      | undefined;
    if (!row) return undefined;
    if (Date.now() - row.fetched_at > EVENT_CACHE_TTL_MS) return undefined;
    return {
      slug: row.slug,
      title: row.title,
      isEsports: row.is_esports === 1,
      isSport: row.is_sport === 1,
      isWeather: row.is_weather === 1,
      disciplines: row.disciplines ? row.disciplines.split(',') : [],
    };
  }

  /**
   * The categories of past events, by slug, without getEvent's expiry.
   *
   * The TTL is there so a live decision re-reads Gamma's tags; an event that
   * was esports when the trade was made stays esports, so a look back over a
   * paper record can read rows of any age. Slugs never cached are absent.
   */
  eventCategories(slugs: readonly string[]): Map<string, { isEsports: boolean; isSport: boolean; isWeather: boolean }> {
    const out = new Map<string, { isEsports: boolean; isSport: boolean; isWeather: boolean }>();
    const read = this.db.prepare('SELECT is_esports, is_sport, is_weather FROM event_cache WHERE slug = ?');
    for (const slug of new Set(slugs)) {
      const row = read.get(slug) as { is_esports: number; is_sport: number; is_weather: number } | undefined;
      if (row) out.set(slug, { isEsports: row.is_esports === 1, isSport: row.is_sport === 1, isWeather: row.is_weather === 1 });
    }
    return out;
  }

  putEvent(info: EventInfo): void {
    this.db
      .prepare(
        `INSERT INTO event_cache (slug, title, is_esports, is_sport, is_weather, disciplines, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           title       = excluded.title,
           is_esports  = excluded.is_esports,
           is_sport    = excluded.is_sport,
           is_weather  = excluded.is_weather,
           disciplines = excluded.disciplines,
           fetched_at  = excluded.fetched_at`,
      )
      .run(
        info.slug,
        info.title,
        info.isEsports ? 1 : 0,
        info.isSport ? 1 : 0,
        info.isWeather ? 1 : 0,
        info.disciplines.join(','),
        Date.now(),
      );
  }

  // ── target P&L history (target-pnl.ts) ──────────────────────────────

  /** Where a wallet's last sync left off; undefined before its first complete one. */
  targetSyncState(wallet: string): { closedAfter: number; syncedAt: number } | undefined {
    const row = this.db.prepare('SELECT closed_after, synced_at FROM target_sync WHERE wallet = ?').get(wallet.toLowerCase()) as
      | { closed_after: number; synced_at: number }
      | undefined;
    return row ? { closedAfter: row.closed_after, syncedAt: row.synced_at } : undefined;
  }

  /** Every wallet synced at least once, with when. */
  targetSyncList(): Array<{ wallet: string; syncedAt: number }> {
    return (this.db.prepare('SELECT wallet, synced_at AS syncedAt FROM target_sync').all() as Array<{ wallet: string; syncedAt: number }>);
  }

  /**
   * Store one sync's positions and refresh the daily totals they touch, in one
   * transaction with the new sync state, so a crash leaves the old state and
   * the next sync reads the same rows again. Returns how many days changed.
   *
   * A position read as REDEEMABLE (settled, still held) keeps its day when it
   * later shows up CLOSED: redeeming a win days after the match moves its
   * last_event_at, not the day it was won.
   */
  saveTargetPositions(
    wallet: string,
    rows: ReadonlyArray<{ tokenId: string; eventSlug: string; category: string; status: string; pnl: number; fees: number; at: number }>,
    state: { closedAfter: number; syncedAt: number },
    /** A whole read: also recompute every day the wallet held before, so a day left empty goes to zero. */
    restate = false,
  ): number {
    const w = wallet.toLowerCase();
    const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    return this.db.transaction(() => {
      const touched = new Set<string>();
      if (restate) {
        for (const d of this.db.prepare('SELECT category, day FROM target_pnl_days WHERE wallet = ?').all(w) as Array<{ category: string; day: string }>) {
          touched.add(`${d.category}|${d.day}`);
        }
      }
      const prev = this.db.prepare('SELECT category, status, pnl, fees, at, day FROM target_positions WHERE wallet = ? AND token_id = ?');
      const put = this.db.prepare(
        `INSERT INTO target_positions (wallet, token_id, event_slug, category, status, pnl, fees, at, day)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(wallet, token_id) DO UPDATE SET
           event_slug = excluded.event_slug, category = excluded.category, status = excluded.status,
           pnl = excluded.pnl, fees = excluded.fees, at = excluded.at, day = excluded.day`,
      );
      for (const r of rows) {
        const old = prev.get(w, r.tokenId) as { category: string; status: string; pnl: number; fees: number; at: number; day: string } | undefined;
        const at = old && old.status === 'REDEEMABLE' ? old.at : r.at;
        const day = dayOf(at);
        if (old && old.category === r.category && old.status === r.status && old.pnl === r.pnl && old.fees === r.fees && old.at === at) continue;
        if (old) touched.add(`${old.category}|${old.day}`);
        touched.add(`${r.category}|${day}`);
        put.run(w, r.tokenId, r.eventSlug, r.category, r.status, r.pnl, r.fees, at, day);
      }
      const sum = this.db.prepare(
        `SELECT COALESCE(SUM(pnl), 0) AS pnl, COALESCE(SUM(fees), 0) AS fees,
                COALESCE(SUM(pnl > 0), 0) AS wins, COALESCE(SUM(pnl < 0), 0) AS losses, COUNT(*) AS positions
           FROM target_positions WHERE wallet = ? AND category = ? AND day = ?`,
      );
      const cur = this.db.prepare('SELECT pnl, fees, wins, losses, positions FROM target_pnl_days WHERE wallet = ? AND category = ? AND day = ?');
      const upsert = this.db.prepare(
        `INSERT INTO target_pnl_days (wallet, category, day, pnl, fees, wins, losses, positions, rev)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(wallet, category, day) DO UPDATE SET
           pnl = excluded.pnl, fees = excluded.fees, wins = excluded.wins, losses = excluded.losses,
           positions = excluded.positions, rev = excluded.rev`,
      );
      let rev = (this.db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM target_pnl_days').get() as { r: number }).r;
      let changed = 0;
      for (const key of touched) {
        const [category, day] = key.split('|') as [string, string];
        const s = sum.get(w, category, day) as { pnl: number; fees: number; wins: number; losses: number; positions: number };
        const c = cur.get(w, category, day) as typeof s | undefined;
        if (c && c.pnl === s.pnl && c.fees === s.fees && c.wins === s.wins && c.losses === s.losses && c.positions === s.positions) continue;
        // A day emptied (a position moved category) is kept at zero rather than
        // deleted, so the dashboard receives the change like any other.
        upsert.run(w, category, day, s.pnl, s.fees, s.wins, s.losses, s.positions, ++rev);
        changed++;
      }
      this.db
        .prepare(
          `INSERT INTO target_sync (wallet, closed_after, synced_at) VALUES (?, ?, ?)
           ON CONFLICT(wallet) DO UPDATE SET closed_after = excluded.closed_after, synced_at = excluded.synced_at`,
        )
        .run(w, state.closedAfter, state.syncedAt);
      return changed;
    })();
  }

  /** The category each of these slugs was stored under for this wallet (absent = never stored). */
  targetSlugCategories(wallet: string, slugs: readonly string[]): Map<string, string> {
    const read = this.db.prepare('SELECT category FROM target_positions WHERE wallet = ? AND event_slug = ? LIMIT 1');
    const out = new Map<string, string>();
    for (const slug of new Set(slugs)) {
      const row = read.get(wallet.toLowerCase(), slug) as { category: string } | undefined;
      if (row) out.set(slug, row.category);
    }
    return out;
  }

  /** Daily totals changed after `rev`, oldest change first. */
  targetPnlDaysAfter(rev: number, limit: number): TargetPnlDay[] {
    return this.db
      .prepare('SELECT wallet, category, day, pnl, fees, wins, losses, positions, rev FROM target_pnl_days WHERE rev > ? ORDER BY rev LIMIT ?')
      .all(rev, limit) as TargetPnlDay[];
  }

  /** Every daily total of these wallets (a resend to a dashboard that lacks them). */
  targetPnlDaysOf(wallets: readonly string[]): TargetPnlDay[] {
    const read = this.db.prepare('SELECT wallet, category, day, pnl, fees, wins, losses, positions, rev FROM target_pnl_days WHERE wallet = ?');
    return wallets.flatMap((w) => read.all(w.toLowerCase()) as TargetPnlDay[]);
  }

  /** Each wallet with daily totals, and its newest rev. */
  targetPnlWalletRevs(): Map<string, number> {
    const rows = this.db.prepare('SELECT wallet, MAX(rev) AS rev FROM target_pnl_days GROUP BY wallet').all() as Array<{ wallet: string; rev: number }>;
    return new Map(rows.map((r) => [r.wallet, r.rev]));
  }

  // ── maintenance ───────────────────────────────────────────────────────

  prune(): void {
    const cutoff = Date.now() - RETENTION_MS;
    const seen = this.db.prepare('DELETE FROM seen_trades WHERE seen_at < ?').run(cutoff);
    const acts = this.db.prepare('DELETE FROM activity WHERE ts < ?').run(cutoff);
    const cons = this.db.prepare('DELETE FROM consensus_sent WHERE sent_at < ?').run(cutoff);
    const fills = this.db.prepare('DELETE FROM copy_seen_fills WHERE seen_at < ?').run(cutoff);
    // Safe to drop: a market untouched for a week has long since resolved, so
    // no exit will ever need its denominator again.
    const book = this.db.prepare('DELETE FROM copy_source_book WHERE updated_at < ?').run(cutoff);
    const walletBook = this.db.prepare('DELETE FROM copy_source_wallet_book WHERE updated_at < ?').run(cutoff);
    const decisions = this.db
      .prepare('DELETE FROM copy_decisions WHERE decided_at < ?')
      .run(Date.now() - DECISION_KEEP_DAYS * 86_400_000);
    const total =
      seen.changes + acts.changes + cons.changes + fills.changes + book.changes + walletBook.changes + decisions.changes;
    if (total > 0) log.debug(`pruned ${total} rows older than 7d`);
  }

  close(): void {
    try {
      this.db.close();
    } catch (err) {
      log.warn('error closing sqlite', err);
    }
  }
}
