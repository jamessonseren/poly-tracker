/**
 * The watched wallets (Wallets page): the list in the dashboard's database and
 * their P&L from Polymarket. See lib/wallet-watch.ts for the pure part.
 */
import { sql } from './sql';
import { WATCH_PERIODS, type WalletPnl, type WatchEntry, type WatchPeriod } from './wallet-watch';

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
  })();
  return schemaReady;
}

export interface WatchedWallet {
  address: string;
  label: string;
  added_by: string;
  added_at: string;
}

export async function listWatched(): Promise<WatchedWallet[]> {
  await ensureWatchSchema();
  return (await sql()`SELECT * FROM watch_wallets ORDER BY added_at, address`) as unknown as WatchedWallet[];
}

/** Adds new wallets; one already on the list keeps its place and takes the new name only when one was given. */
export async function addWatched(username: string, entries: WatchEntry[]): Promise<void> {
  if (entries.length === 0) return;
  await ensureWatchSchema();
  const db = sql();
  await db.transaction(
    entries.map(
      (e) => db`
        INSERT INTO watch_wallets (address, label, added_by) VALUES (${e.address}, ${e.label}, ${username})
        ON CONFLICT (address) DO UPDATE
          SET label = CASE WHEN EXCLUDED.label <> '' THEN EXCLUDED.label ELSE watch_wallets.label END`,
    ),
  );
}

export async function removeWatched(address: string): Promise<boolean> {
  await ensureWatchSchema();
  const rows = (await sql()`DELETE FROM watch_wallets WHERE address = ${address} RETURNING address`) as unknown as unknown[];
  return rows.length > 0;
}

// ── P&L from Polymarket ───────────────────────────────────────────────────

const LEADERBOARD = 'https://data-api.polymarket.com/v2/leaderboard';
/** The page refreshes on its own; a minute keeps a reload from re-asking for every wallet. */
const CACHE_MS = 60_000;
/** Wallets read at once (each is 4 requests, one per window). */
const CONCURRENCY = 6;
const TIMEOUT_MS = 8_000;

const cache = new Map<string, { at: number; value: WalletPnl }>();

interface LbUser {
  pnl?: number;
  user_name?: string;
}

/**
 * One window of one wallet from `GET /v2/leaderboard?user=` - the figure
 * Polymarket's profile shows. `category=overall` covers every market.
 * `data: null` = no trading in that window (checked 2026-11-14), not an error.
 */
async function readWindow(address: string, period: WatchPeriod): Promise<LbUser | null> {
  const url = `${LEADERBOARD}?category=overall&time_period=${period}&sort_by=PNL&user=${address}`;
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Polymarket answered ${res.status}`);
  const body = (await res.json()) as { data?: LbUser | null };
  return body?.data ?? null;
}

async function readWallet(address: string): Promise<WalletPnl> {
  const results = await Promise.allSettled(WATCH_PERIODS.map((p) => readWindow(address, p)));
  const pnl = { day: null, week: null, month: null, all: null } as Record<WatchPeriod, number | null>;
  let name: string | null = null;
  let known = false;
  let error: string | null = null;
  results.forEach((r, i) => {
    const p = WATCH_PERIODS[i]!;
    if (r.status === 'rejected') {
      error ??= r.reason instanceof Error ? r.reason.message : String(r.reason);
      return;
    }
    if (r.value) {
      known = true;
      name ||= r.value.user_name || null;
    }
    const v = Number(r.value?.pnl ?? 0);
    pnl[p] = Number.isFinite(v) ? v : 0;
  });
  // Every window read and none on record: say so rather than show four $0s as fact.
  return { address, name, pnl, known: known || error !== null, error };
}

/** P&L for each address, from a minute-long cache; a failed read is not cached. */
export async function walletPnls(addresses: string[], now = Date.now()): Promise<Map<string, WalletPnl>> {
  const out = new Map<string, WalletPnl>();
  const todo: string[] = [];
  for (const a of addresses) {
    const hit = cache.get(a);
    if (hit && now - hit.at < CACHE_MS) out.set(a, hit.value);
    else todo.push(a);
  }
  let next = 0;
  async function worker() {
    while (next < todo.length) {
      const a = todo[next++]!;
      const value = await readWallet(a);
      out.set(a, value);
      if (!value.error) cache.set(a, { at: Date.now(), value });
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));
  return out;
}

/** Drops a wallet's cached figures (removed from the list). */
export function forgetPnl(address: string): void {
  cache.delete(address);
}
