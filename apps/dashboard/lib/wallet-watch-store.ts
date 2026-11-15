/**
 * The watched wallets (Wallets page): the list in the dashboard's database and
 * the Polymarket reads their P&L is worked out from. See lib/wallet-watch.ts
 * for the ledger rule and the pure part.
 */
import { sql } from './sql';
import {
  conditionsToResolve,
  fromStart,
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

export async function removeWatched(address: string): Promise<boolean> {
  await ensureWatchSchema();
  const rows = (await sql()`DELETE FROM watch_wallets WHERE address = ${address} RETURNING address`) as unknown as unknown[];
  return rows.length > 0;
}

// ── Polymarket reads ──────────────────────────────────────────────────────

const DATA_API = 'https://data-api.polymarket.com/v2';
const GAMMA = 'https://gamma-api.polymarket.com';
/** The page refreshes on its own; a minute keeps a reload from re-reading every wallet. */
const CACHE_MS = 60_000;
const CONCURRENCY = 3;
const TIMEOUT_MS = 15_000;
const PAGE = 500;
/** A history past this many rows is read newest first and cut (a whale's), and the row says so. */
const MAX_ROWS = 20_000;
/** A top-up re-reads from this far before the newest row held, so a row indexed late is not missed. */
const OVERLAP_S = 3_600;
const GAMMA_BATCH = 40;

async function getJson<T>(url: string, allow404 = false): Promise<T | null> {
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (allow404 && res.status === 404) return null;
  if (!res.ok) throw new Error(`Polymarket answered ${res.status}`);
  return (await res.json()) as T;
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

const rowKey = (r: ActivityRow & { transaction_hash?: string }) =>
  `${r.transaction_hash ?? ''}|${r.type}|${r.token_id}|${r.side ?? ''}|${r.size}|${r.usdc_size}|${r.timestamp}`;

/**
 * Each wallet's whole activity, kept in memory and topped up: after the first
 * full read, only the newest pages back to an hour before the newest row held.
 * A restart reads it again in full.
 */
const histories = new Map<string, { rows: Map<string, ActivityRow>; newest: number; cut: boolean }>();

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

function toRow(r: Record<string, unknown>): ActivityRow & { transaction_hash?: string } {
  return {
    type: String(r.type ?? ''),
    side: typeof r.side === 'string' ? r.side : undefined,
    token_id: String(r.token_id ?? ''),
    condition_id: String(r.condition_id ?? ''),
    size: num(r.size),
    usdc_size: num(r.usdc_size),
    price: num(r.price),
    timestamp: num(r.timestamp),
    transaction_hash: typeof r.transaction_hash === 'string' ? r.transaction_hash : undefined,
  };
}

async function readActivity(address: string): Promise<{ rows: ActivityRow[]; cut: boolean }> {
  const have = histories.get(address);
  const since = have ? have.newest - OVERLAP_S : -Infinity;
  const got = await walk<Record<string, unknown>>(
    'activity',
    { user: address },
    (page) => num(page[page.length - 1]?.timestamp) < since,
    MAX_ROWS,
  );
  const h = have ?? { rows: new Map<string, ActivityRow>(), newest: 0, cut: got.cut };
  for (const raw of got.rows) {
    const r = toRow(raw);
    h.rows.set(rowKey(r), r);
    if (r.timestamp > h.newest) h.newest = r.timestamp;
  }
  histories.set(address, h);
  return { rows: [...h.rows.values()], cut: h.cut };
}

/** Outcomes still held, with their price and whether the market has resolved. */
async function readHeld(address: string): Promise<Map<string, HeldPrice>> {
  const got = await walk<Record<string, unknown>>('positions', { user: address, status: 'OPEN' }, () => false, 5_000);
  return new Map(got.rows.map((p) => [String(p.token_id), { current_price: num(p.current_price), redeemable: p.redeemable === true }]));
}

/** When each market resolved (Gamma `closedTime`), kept for good once known - it never changes. */
const resolved = new Map<string, number>();

/** Gamma writes `2026-11-15 03:42:57.6183+00`. */
function parseClosedTime(s: unknown): number | null {
  if (typeof s !== 'string' || !s) return null;
  const t = Date.parse(s.replace(' ', 'T').replace(/\+00(:00)?$/, 'Z'));
  return Number.isFinite(t) ? t / 1000 : null;
}

async function readResolved(conditions: string[]): Promise<Map<string, number>> {
  const todo = conditions.filter((c) => !resolved.has(c));
  for (let i = 0; i < todo.length; i += GAMMA_BATCH) {
    const part = todo.slice(i, i + GAMMA_BATCH);
    const q = part.map((c) => `condition_ids=${c}`).join('&');
    const markets = (await getJson<Array<{ conditionId?: string; closedTime?: string }>>(`${GAMMA}/markets?${q}&closed=true&limit=${GAMMA_BATCH * 2}`)) ?? [];
    for (const m of markets) {
      const t = parseClosedTime(m.closedTime);
      if (m.conditionId && t !== null) resolved.set(m.conditionId.toLowerCase(), t);
    }
  }
  return resolved;
}

/** Polymarket name, else its generated pseudonym; a wallet with no profile has neither (404). */
const names = new Map<string, string | null>();
async function readName(address: string): Promise<string | null> {
  if (names.has(address)) return names.get(address)!;
  const p = await getJson<{ name?: string | null; pseudonym?: string | null }>(`${GAMMA}/public-profile?address=${address}`, true);
  const name = p?.name || p?.pseudonym || null;
  names.set(address, name);
  return name;
}

const cache = new Map<string, { at: number; value: WalletPnl }>();

async function readWallet(address: string, sinceMs: number | null, now: number): Promise<WalletPnl> {
  // The name is a nicety: a failed read costs the label, not the row.
  const name = await readName(address).catch(() => null);
  try {
    const [activity, held] = await Promise.all([readActivity(address), readHeld(address)]);
    const rows = fromStart(activity.rows, sinceMs === null ? null : sinceMs / 1000);
    const at = await readResolved(conditionsToResolve(rows, held));
    const ledger = walletLedger(rows, held, at, now / 1000);
    return { ...summarize(address, name, ledger, now), error: null, truncated: activity.cut };
  } catch (e) {
    return {
      address,
      name,
      pnl: { day: null, week: null, month: null, all: null },
      daily: [],
      known: true,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * P&L for each wallet (address and start, epoch ms or null), from a
 * minute-long cache keyed by both; a failed read is not cached.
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
      const value = await readWallet(w.address, w.sinceMs, now);
      out.set(w.address, value);
      if (!value.error) cache.set(key(w), { at: Date.now(), value });
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));
  return out;
}

/** Drops everything held for a wallet (removed from the list). */
export function forgetPnl(address: string): void {
  for (const k of [...cache.keys()]) if (k.startsWith(`${address}|`)) cache.delete(k);
  histories.delete(address);
}
