import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { logger } from './logger.js';
import type { EventInfo, PeerActivity, PositionEvent, Side } from './types.js';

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
