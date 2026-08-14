import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { logger } from './logger.js';
import type { EventInfo, PeerActivity, PositionEvent, RelatedPeer, Side, TrackedEntry } from './types.js';

const log = logger('store');

/** Activity + seen-trade rows older than this are pruned on boot and hourly. */
const RETENTION_MS = 7 * 86_400_000;
/** Esports verdicts are re-checked after this long; tags rarely change. */
const EVENT_CACHE_TTL_MS = 14 * 86_400_000;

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
        ON activity (condition_id, outcome_index, side, ts);
      CREATE INDEX IF NOT EXISTS idx_activity_related
        ON activity (event_slug, outcome, side, ts);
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

      -- Per-wallet tracking watermark. A wallet added to TARGET_WALLETS after
      -- the bot has already run is new to THIS database even though the global
      -- watermark is old, and without its own row its whole recent history
      -- would look like fresh activity.
      CREATE TABLE IF NOT EXISTS wallet_state (
        wallet         TEXT PRIMARY KEY,
        tracking_since INTEGER NOT NULL
      );
    `);
  }

  // ── meta ──────────────────────────────────────────────────────────────

  getMeta(key: string): string | undefined {
    const row = this.db.prepare('SELECT v FROM meta WHERE k = ?').get(key) as { v: string } | undefined;
    return row?.v;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(key, value);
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
   * Other tracked wallets that hit the same outcome on the same side inside
   * the window. Multiple entries by one wallet are folded together so a wallet
   * that scaled in over three orders counts once, with its totals summed.
   */
  findPeers(
    conditionId: string,
    outcomeIndex: number,
    side: Side,
    excludeWallet: string,
    sinceTs: number,
  ): PeerActivity[] {
    const rows = this.db
      .prepare(
        `SELECT wallet,
                SUM(size)          AS size,
                SUM(usd)           AS usd,
                MAX(ts)            AS ts
           FROM activity
          WHERE condition_id  = ?
            AND outcome_index = ?
            AND side          = ?
            AND wallet       != ?
            AND ts           >= ?
          GROUP BY wallet
          ORDER BY ts DESC`,
      )
      .all(conditionId, outcomeIndex, side, excludeWallet, sinceTs) as Array<{
      wallet: string;
      size: number;
      usd: number;
      ts: number;
    }>;

    return rows.map((r) => ({
      wallet: r.wallet,
      size: r.size,
      usd: r.usd,
      // Reconstruct the blended price across that wallet's merged orders.
      avgPrice: r.size > 0 ? r.usd / r.size : 0,
      ts: r.ts,
    }));
  }

  /**
   * Everything this wallet has done on one outcome and side, across separate
   * orders.
   *
   * The fill aggregator only merges bursts inside its debounce window, so a
   * target that adds again an hour later produces a second position event.
   * This is what lets an alert say "4th buy, 3,400 shares total" instead of
   * reporting each tranche as though it stood alone.
   *
   * Counts everything still retained (7 days), and includes the event that was
   * just recorded - so the count is the running total including this trade.
   */
  tradeHistory(
    wallet: string,
    conditionId: string,
    outcomeIndex: number,
    side: Side,
  ): TrackedEntry[] {
    return this.db
      .prepare(
        `SELECT size, avg_price AS avgPrice, usd, ts
           FROM activity
          WHERE wallet        = ?
            AND condition_id  = ?
            AND outcome_index = ?
            AND side          = ?
          ORDER BY ts ASC, id ASC`,
      )
      .all(wallet, conditionId, outcomeIndex, side) as TrackedEntry[];
  }

  /**
   * Peers backing the SAME outcome name inside the same event through a
   * DIFFERENT market.
   *
   * A single esports match is listed as ~20 markets (Map 1 Winner, Map 2
   * Winner, series, handicaps, totals), so two targets can hold the same
   * directional view on a team and never share a conditionId. Grouping by
   * wallet and market keeps "which bet did they take" visible.
   *
   * Callers must exclude generic outcome names first - see `isGenericOutcome`.
   */
  findRelatedPeers(
    eventSlug: string,
    outcome: string,
    side: Side,
    excludeConditionId: string,
    excludeWallet: string,
    sinceTs: number,
  ): RelatedPeer[] {
    if (!eventSlug || !outcome) return [];

    const rows = this.db
      .prepare(
        `SELECT wallet,
                condition_id       AS conditionId,
                title,
                SUM(size)          AS size,
                SUM(usd)           AS usd,
                MAX(ts)            AS ts
           FROM activity
          WHERE event_slug    = ?
            AND outcome       = ?
            AND side          = ?
            AND condition_id != ?
            AND wallet       != ?
            AND ts           >= ?
          GROUP BY wallet, condition_id
          ORDER BY ts DESC`,
      )
      .all(eventSlug, outcome, side, excludeConditionId, excludeWallet, sinceTs) as Array<{
      wallet: string;
      conditionId: string;
      title: string;
      size: number;
      usd: number;
      ts: number;
    }>;

    return rows.map((r) => ({
      wallet: r.wallet,
      conditionId: r.conditionId,
      title: r.title,
      size: r.size,
      usd: r.usd,
      avgPrice: r.size > 0 ? r.usd / r.size : 0,
      ts: r.ts,
    }));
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
      | { slug: string; title: string; is_esports: number; disciplines: string; fetched_at: number }
      | undefined;
    if (!row) return undefined;
    if (Date.now() - row.fetched_at > EVENT_CACHE_TTL_MS) return undefined;
    return {
      slug: row.slug,
      title: row.title,
      isEsports: row.is_esports === 1,
      disciplines: row.disciplines ? row.disciplines.split(',') : [],
    };
  }

  putEvent(info: EventInfo): void {
    this.db
      .prepare(
        `INSERT INTO event_cache (slug, title, is_esports, disciplines, fetched_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           title       = excluded.title,
           is_esports  = excluded.is_esports,
           disciplines = excluded.disciplines,
           fetched_at  = excluded.fetched_at`,
      )
      .run(info.slug, info.title, info.isEsports ? 1 : 0, info.disciplines.join(','), Date.now());
  }

  // ── maintenance ───────────────────────────────────────────────────────

  prune(): void {
    const cutoff = Date.now() - RETENTION_MS;
    const seen = this.db.prepare('DELETE FROM seen_trades WHERE seen_at < ?').run(cutoff);
    const acts = this.db.prepare('DELETE FROM activity WHERE ts < ?').run(cutoff);
    const cons = this.db.prepare('DELETE FROM consensus_sent WHERE sent_at < ?').run(cutoff);
    const total = seen.changes + acts.changes + cons.changes;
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
