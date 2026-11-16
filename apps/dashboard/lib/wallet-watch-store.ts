/**
 * The watched wallets (Wallets page): the list in the dashboard's database,
 * and what is read from Polymarket for their P&L, kept in the database too. See
 * lib/wallet-watch.ts for the ledger rule and the pure part.
 *
 * Kept, since 2026-11-16, so a page view asks Polymarket only for what is new
 * (until then every read lived in memory, and each restart re-read every
 * wallet's whole history and every market's resolution):
 *  - watch_activity: each wallet's trades and redemptions, topped up from the
 *    newest row held, at most every FRESH_MS;
 *  - watch_sync: per wallet, how far the history goes, the last positions
 *    snapshot (asked for only while the wallet holds something) and its name;
 *  - watch_resolved: when each market resolved, which never changes.
 * All three are a cache of Polymarket, rebuilt by reading it again, so the
 * backup leaves them out.
 */
import { sql } from './sql';
import {
  conditionsToResolve,
  fromStart,
  holdsAny,
  summarize,
  walletLedger,
  type ActivityRow,
  type HeldPrice,
  type WalletPnl,
  type WatchEntry,
} from './wallet-watch';

let schemaReady: Promise<void> | null = null;

export function ensureWatchSchema(): Promise<void> {
  schemaReady ??= (async () => {
    await sql()`
      CREATE TABLE IF NOT EXISTS watch_wallets (
        address  TEXT PRIMARY KEY,
        label    TEXT NOT NULL DEFAULT '',
        added_by TEXT NOT NULL,
        added_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    // A wallet was briefly linked to a bot slot (2026-11-15) and shown that
    // bot's ledger; every wallet is now worked out from Polymarket alone.
    await sql()`ALTER TABLE watch_wallets DROP COLUMN IF EXISTS bot`;
    // "Count from": trades before it are ignored, as a bot's ledger holds only
    // its own run (2026-11-15). Null = from the wallet's first trade.
    await sql()`ALTER TABLE watch_wallets ADD COLUMN IF NOT EXISTS since_at TIMESTAMPTZ`;
    // Times as epoch seconds (float8), as Polymarket gives them, so nothing
    // converts on the way in or out.
    await sql()`
      CREATE TABLE IF NOT EXISTS watch_activity (
        address      TEXT NOT NULL,
        k            TEXT NOT NULL,
        type         TEXT NOT NULL,
        side         TEXT NOT NULL DEFAULT '',
        token_id     TEXT NOT NULL,
        condition_id TEXT NOT NULL,
        size         DOUBLE PRECISION NOT NULL,
        usdc_size    DOUBLE PRECISION NOT NULL,
        price        DOUBLE PRECISION NOT NULL,
        ts           DOUBLE PRECISION NOT NULL,
        PRIMARY KEY (address, k)
      )`;
    await sql()`
      CREATE TABLE IF NOT EXISTS watch_sync (
        address     TEXT PRIMARY KEY,
        newest      DOUBLE PRECISION NOT NULL DEFAULT 0,
        cut         BOOLEAN NOT NULL DEFAULT false,
        activity_at TIMESTAMPTZ,
        held        JSONB,
        held_at     TIMESTAMPTZ,
        name        TEXT,
        name_at     TIMESTAMPTZ
      )`;
    await sql()`
      CREATE TABLE IF NOT EXISTS watch_resolved (
        condition_id TEXT PRIMARY KEY,
        closed_at    DOUBLE PRECISION,
        checked_at   TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
  })();
  return schemaReady;
}

export interface WatchedWallet {
  address: string;
  label: string;
  added_by: string;
  added_at: string;
  since_at: string | null;
}

export async function listWatched(): Promise<WatchedWallet[]> {
  await ensureWatchSchema();
  return (await sql()`SELECT * FROM watch_wallets ORDER BY added_at, address`) as unknown as WatchedWallet[];
}

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

/**
 * Adds a wallet. One already on the list keeps its place, and takes the new
 * name and start only when they were given.
 */
export async function addWatched(username: string, entry: WatchEntry, sinceMs: number | null): Promise<void> {
  await ensureWatchSchema();
  await sql()`
    INSERT INTO watch_wallets (address, label, added_by, since_at)
    VALUES (${entry.address}, ${entry.label}, ${username}, ${iso(sinceMs)}::timestamptz)
    ON CONFLICT (address) DO UPDATE
      SET label = CASE WHEN EXCLUDED.label <> '' THEN EXCLUDED.label ELSE watch_wallets.label END,
          since_at = COALESCE(EXCLUDED.since_at, watch_wallets.since_at)`;
}

/** Edit: sets the name and the start exactly ('' / null clear them). */
export async function updateWatched(address: string, label: string, sinceMs: number | null): Promise<boolean> {
  await ensureWatchSchema();
  const rows = (await sql()`
    UPDATE watch_wallets SET label = ${label}, since_at = ${iso(sinceMs)}::timestamptz
     WHERE address = ${address} RETURNING address`) as unknown as unknown[];
  return rows.length > 0;
}

/** Removes a wallet and what was kept of its history (market resolutions stay: they are no wallet's). */
export async function removeWatched(address: string): Promise<boolean> {
  await ensureWatchSchema();
  const db = sql();
  const rows = (await db`DELETE FROM watch_wallets WHERE address = ${address} RETURNING address`) as unknown as unknown[];
  await db.transaction([
    db`DELETE FROM watch_activity WHERE address = ${address}`,
    db`DELETE FROM watch_sync WHERE address = ${address}`,
  ]);
  return rows.length > 0;
}

// ── Polymarket reads, kept in the database ────────────────────────────────

const DATA_API = 'https://data-api.polymarket.com/v2';
const GAMMA = 'https://gamma-api.polymarket.com';
/** A wallet's trades and positions are asked for again at most this often; page views in between read the database. */
export const FRESH_MS = 5 * 60_000;
/** The name changes rarely. */
const NAME_MS = 7 * 86_400_000;
/** A market Gamma did not report closed yet is asked about again after this long. */
const UNRESOLVED_MS = 3_600_000;
/** Figures worked out from the database are reused this long, so a burst of reloads does no work. */
const CACHE_MS = 60_000;
const CONCURRENCY = 3;
const TIMEOUT_MS = 15_000;
const PAGE = 500;
/** A history past this many rows is read newest first and cut (a whale's), and the row says so. */
const MAX_ROWS = 20_000;
/** A top-up re-reads from this far before the newest row held, so a row indexed late is not missed. */
const OVERLAP_S = 3_600;
const GAMMA_BATCH = 40;
/** Rows per INSERT when a history is stored. */
const INSERT_BATCH = 1_000;

/** Waits after a 429 before asking again; Polymarket's limits are per short window. */
const RETRY_429_MS = [1_500, 4_000];

async function getJson<T>(url: string, allow404 = false): Promise<T | null> {
  for (let attempt = 0; ; attempt++) {
    // Without a user-agent, /v2/positions answers Node's fetch with 429 on
    // every call (curl and a named client get 200; checked 2026-11-16) - the
    // bot names itself on every request too (polymarket.ts).
    const res = await fetch(url, {
      cache: 'no-store',
      headers: { accept: 'application/json', 'user-agent': 'poly-dashboard/1.0' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (allow404 && res.status === 404) return null;
    if (res.status === 429 && attempt < RETRY_429_MS.length) {
      const after = Number(res.headers.get('retry-after'));
      await new Promise((r) => setTimeout(r, Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 5_000) : RETRY_429_MS[attempt]));
      continue;
    }
    if (!res.ok) throw new Error(`Polymarket answered ${res.status}`);
    return (await res.json()) as T;
  }
}

interface Page<T> {
  data?: T[] | null;
  pagination?: { next_cursor?: string | null };
}

/** A v2 cursor walk, newest first, until `stop` says the page reached known ground. */
async function walk<T>(route: string, params: Record<string, string>, stop: (page: T[]) => boolean, max: number): Promise<{ rows: T[]; cut: boolean }> {
  const rows: T[] = [];
  let cursor: string | null = null;
  do {
    const q: URLSearchParams = new URLSearchParams({ ...params, limit: String(PAGE), ...(cursor ? { cursor } : {}) });
    const body: Page<T> | null = await getJson<Page<T>>(`${DATA_API}/${route}?${q}`);
    const page: T[] = body?.data ?? [];
    rows.push(...page);
    if (page.length === 0 || stop(page)) return { rows, cut: false };
    if (rows.length >= max) return { rows, cut: true };
    cursor = body?.pagination?.next_cursor ?? null;
  } while (cursor);
  return { rows, cut: false };
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** The only rows the ledger reads; rewards, splits and merges are not stored. */
const KEPT_TYPES = new Set(['TRADE', 'REDEEM']);

interface StoredRow extends ActivityRow {
  k: string;
}

function toRow(r: Record<string, unknown>): StoredRow {
  const row = {
    type: String(r.type ?? ''),
    side: typeof r.side === 'string' ? r.side : '',
    token_id: String(r.token_id ?? ''),
    condition_id: String(r.condition_id ?? ''),
    size: num(r.size),
    usdc_size: num(r.usdc_size),
    price: num(r.price),
    timestamp: num(r.timestamp),
  };
  // One fill per (tx, kind, outcome, side, size, amount): the overlap re-reads
  // rows already stored, and this key lets them land on themselves.
  const tx = typeof r.transaction_hash === 'string' ? r.transaction_hash : '';
  return { ...row, k: `${tx}|${row.type}|${row.token_id}|${row.side}|${row.size}|${row.usdc_size}|${row.timestamp}` };
}

interface SyncState {
  newest: number;
  cut: boolean;
  /** Epoch ms of the last activity read; null = never read. */
  activityAt: number | null;
  held: Map<string, HeldPrice> | null;
  heldAt: number | null;
  name: string | null;
  nameAt: number | null;
}

async function loadSync(address: string): Promise<SyncState | null> {
  const [r] = (await sql()`
    SELECT newest, cut, held, name,
           extract(epoch FROM activity_at) * 1000 AS activity_ms,
           extract(epoch FROM held_at) * 1000 AS held_ms,
           extract(epoch FROM name_at) * 1000 AS name_ms
      FROM watch_sync WHERE address = ${address}`) as Array<Record<string, unknown>>;
  if (!r) return null;
  const ms = (v: unknown) => (v === null || v === undefined ? null : num(v));
  const raw = typeof r.held === 'string' ? (JSON.parse(r.held) as unknown) : r.held;
  const held = raw && typeof raw === 'object' ? new Map(Object.entries(raw as Record<string, HeldPrice>)) : null;
  return {
    newest: num(r.newest),
    cut: r.cut === true,
    activityAt: ms(r.activity_ms),
    held,
    heldAt: ms(r.held_ms),
    name: typeof r.name === 'string' ? r.name : null,
    nameAt: ms(r.name_ms),
  };
}

/**
 * Asks Polymarket for the wallet's activity newer than what is stored (all of
 * it the first time) and stores it with the new high-water mark, in one
 * transaction so a failed write never moves the mark past rows it lost.
 * Returns how many rows came back.
 */
async function topUpActivity(address: string, st: SyncState | null): Promise<number> {
  const since = st?.activityAt != null ? st.newest - OVERLAP_S : -Infinity;
  const got = await walk<Record<string, unknown>>(
    'activity',
    { user: address },
    (page) => num(page[page.length - 1]?.timestamp) < since,
    MAX_ROWS,
  );
  const all = got.rows.map(toRow);
  const newest = all.reduce((m, r) => Math.max(m, r.timestamp), st?.newest ?? 0);
  // A batch that repeats a key would make the upsert touch one row twice.
  const kept = [...new Map(all.filter((r) => KEPT_TYPES.has(r.type)).map((r) => [r.k, r])).values()];
  const cut = st?.activityAt != null ? st.cut : got.cut;
  const db = sql();
  const writes = [];
  for (let i = 0; i < kept.length; i += INSERT_BATCH) {
    const part = kept.slice(i, i + INSERT_BATCH);
    writes.push(db`
      INSERT INTO watch_activity (address, k, type, side, token_id, condition_id, size, usdc_size, price, ts)
      SELECT ${address}, t.k, t.type, t.side, t.token_id, t.condition_id, t.size, t.usdc_size, t.price, t.ts
        FROM unnest(${part.map((r) => r.k)}::text[], ${part.map((r) => r.type)}::text[], ${part.map((r) => r.side ?? '')}::text[],
                    ${part.map((r) => r.token_id)}::text[], ${part.map((r) => r.condition_id)}::text[],
                    ${part.map((r) => r.size)}::float8[], ${part.map((r) => r.usdc_size)}::float8[],
                    ${part.map((r) => r.price ?? 0)}::float8[], ${part.map((r) => r.timestamp)}::float8[])
             AS t(k, type, side, token_id, condition_id, size, usdc_size, price, ts)
      ON CONFLICT (address, k) DO NOTHING`);
  }
  writes.push(db`
    INSERT INTO watch_sync (address, newest, cut, activity_at) VALUES (${address}, ${newest}, ${cut}, now())
    ON CONFLICT (address) DO UPDATE SET newest = EXCLUDED.newest, cut = EXCLUDED.cut, activity_at = EXCLUDED.activity_at`);
  await db.transaction(writes);
  return kept.length;
}

async function loadActivity(address: string): Promise<ActivityRow[]> {
  const rows = (await sql()`
    SELECT type, side, token_id, condition_id, size, usdc_size, price, ts
      FROM watch_activity WHERE address = ${address}`) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    type: String(r.type),
    side: String(r.side ?? ''),
    token_id: String(r.token_id),
    condition_id: String(r.condition_id),
    size: num(r.size),
    usdc_size: num(r.usdc_size),
    price: num(r.price),
    timestamp: num(r.ts),
  }));
}

/** Outcomes still held, with their price and whether the market has resolved; stored as the wallet's snapshot. */
async function readHeld(address: string): Promise<Map<string, HeldPrice>> {
  const got = await walk<Record<string, unknown>>('positions', { user: address, status: 'OPEN' }, () => false, 5_000);
  const held = new Map(got.rows.map((p) => [String(p.token_id), { current_price: num(p.current_price), redeemable: p.redeemable === true }]));
  await sql()`
    INSERT INTO watch_sync (address, held, held_at) VALUES (${address}, ${JSON.stringify(Object.fromEntries(held))}::jsonb, now())
    ON CONFLICT (address) DO UPDATE SET held = EXCLUDED.held, held_at = EXCLUDED.held_at`;
  return held;
}

/** Gamma writes `2026-11-15 03:42:57.6183+00`. */
function parseClosedTime(s: unknown): number | null {
  if (typeof s !== 'string' || !s) return null;
  const t = Date.parse(s.replace(' ', 'T').replace(/\+00(:00)?$/, 'Z'));
  return Number.isFinite(t) ? t / 1000 : null;
}

/**
 * When each market resolved, from the database; Gamma is asked only about the
 * markets never seen, and again about one it did not report closed once
 * UNRESOLVED_MS has passed. A failed Gamma read leaves those markets out (their
 * redemptions fall back to their own time) and reports the error.
 */
async function readResolved(conditions: string[], now: number): Promise<{ at: Map<string, number>; error: string | null }> {
  const at = new Map<string, number>();
  if (conditions.length === 0) return { at, error: null };
  const db = sql();
  const known = (await db`
    SELECT condition_id, closed_at, extract(epoch FROM checked_at) * 1000 AS checked_ms
      FROM watch_resolved WHERE condition_id = ANY(${conditions}::text[])`) as Array<Record<string, unknown>>;
  const fresh = new Set<string>();
  for (const r of known) {
    const c = String(r.condition_id);
    if (r.closed_at !== null && r.closed_at !== undefined) {
      at.set(c, num(r.closed_at));
      fresh.add(c);
    } else if (now - num(r.checked_ms) < UNRESOLVED_MS) fresh.add(c);
  }
  const todo = conditions.filter((c) => !fresh.has(c));
  try {
    for (let i = 0; i < todo.length; i += GAMMA_BATCH) {
      const part = todo.slice(i, i + GAMMA_BATCH);
      const q = part.map((c) => `condition_ids=${c}`).join('&');
      const markets = (await getJson<Array<{ conditionId?: string; closedTime?: string }>>(`${GAMMA}/markets?${q}&closed=true&limit=${GAMMA_BATCH * 2}`)) ?? [];
      const found = new Map<string, number>();
      for (const m of markets) {
        const t = parseClosedTime(m.closedTime);
        if (m.conditionId && t !== null) found.set(m.conditionId.toLowerCase(), t);
      }
      for (const [c, t] of found) at.set(c, t);
      const closed = part.map((c) => found.get(c) ?? null);
      await db`
        INSERT INTO watch_resolved (condition_id, closed_at, checked_at)
        SELECT t.c, t.at, now() FROM unnest(${part}::text[], ${closed}::float8[]) AS t(c, at)
        ON CONFLICT (condition_id) DO UPDATE SET closed_at = EXCLUDED.closed_at, checked_at = EXCLUDED.checked_at`;
    }
    return { at, error: null };
  } catch (e) {
    return { at, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Polymarket name, else its generated pseudonym; a wallet with no profile has neither (404). */
async function readName(address: string): Promise<string | null> {
  const p = await getJson<{ name?: string | null; pseudonym?: string | null }>(`${GAMMA}/public-profile?address=${address}`, true);
  const name = p?.name || p?.pseudonym || null;
  await sql()`
    INSERT INTO watch_sync (address, name, name_at) VALUES (${address}, ${name}, now())
    ON CONFLICT (address) DO UPDATE SET name = EXCLUDED.name, name_at = EXCLUDED.name_at`;
  return name;
}

const cache = new Map<string, { at: number; value: WalletPnl }>();
/** One top-up per wallet at a time: two page views at once share it. */
const inflight = new Map<string, Promise<WalletPnl>>();

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function readWallet(address: string, sinceMs: number | null, now: number): Promise<WalletPnl> {
  await ensureWatchSchema();
  const st = await loadSync(address);
  // Polymarket is asked only for what is due; a failed ask falls back to what
  // the database holds, and the row says how old that is.
  let stale: string | null = null;
  let added = 0;
  let syncedAt = st?.activityAt ?? null;
  if (syncedAt === null || now - syncedAt >= FRESH_MS) {
    try {
      added = await topUpActivity(address, st);
      syncedAt = now;
    } catch (e) {
      stale = message(e);
    }
  }
  // The name is a nicety: a failed read costs the label, not the row.
  let name = st?.name ?? null;
  if (st?.nameAt == null || now - st.nameAt >= NAME_MS) name = await readName(address).catch(() => name);

  if (syncedAt === null) {
    return { address, name, pnl: { day: null, week: null, month: null, all: null }, daily: [], known: true, error: stale ?? 'not read yet' };
  }
  try {
    const rows = fromStart(await loadActivity(address), sinceMs === null ? null : sinceMs / 1000);
    let held = st?.held ?? new Map<string, HeldPrice>();
    if (holdsAny(rows)) {
      // New trades can mean a new holding the stored snapshot lacks.
      if (st?.heldAt == null || now - st.heldAt >= FRESH_MS || added > 0) {
        try {
          held = await readHeld(address);
        } catch (e) {
          stale ??= message(e);
        }
      }
    } else held = new Map();
    const resolved = await readResolved(conditionsToResolve(rows, held), now);
    stale ??= resolved.error;
    const ledger = walletLedger(rows, held, resolved.at, now / 1000);
    return { ...summarize(address, name, ledger, now), error: null, truncated: st?.cut ?? false, stale, syncedAt };
  } catch (e) {
    return { address, name, pnl: { day: null, week: null, month: null, all: null }, daily: [], known: true, error: message(e) };
  }
}

/**
 * P&L for each wallet (address and start, epoch ms or null), from a
 * minute-long cache keyed by both; a failed or stale read is not cached, so
 * the next view tries Polymarket again.
 */
export async function walletPnls(wallets: Array<{ address: string; sinceMs: number | null }>, now = Date.now()): Promise<Map<string, WalletPnl>> {
  const out = new Map<string, WalletPnl>();
  const todo: Array<{ address: string; sinceMs: number | null }> = [];
  const key = (w: { address: string; sinceMs: number | null }) => `${w.address}|${w.sinceMs ?? ''}`;
  for (const w of wallets) {
    const hit = cache.get(key(w));
    if (hit && now - hit.at < CACHE_MS) out.set(w.address, hit.value);
    else todo.push(w);
  }
  let next = 0;
  async function worker() {
    while (next < todo.length) {
      const w = todo[next++]!;
      let run = inflight.get(key(w));
      if (!run) {
        run = readWallet(w.address, w.sinceMs, now).finally(() => inflight.delete(key(w)));
        inflight.set(key(w), run);
      }
      const value = await run;
      out.set(w.address, value);
      if (!value.error && !value.stale) cache.set(key(w), { at: Date.now(), value });
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));
  return out;
}

/** Drops the figures held in memory for a wallet (removed from the list). */
export function forgetPnl(address: string): void {
  for (const k of [...cache.keys()]) if (k.startsWith(`${address}|`)) cache.delete(k);
}
