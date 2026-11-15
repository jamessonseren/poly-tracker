/**
 * The watched wallets (Wallets page): the list in the dashboard's database and
 * their P&L from Polymarket. See lib/wallet-watch.ts for the pure part.
 */
import { sql } from './sql';
import { changeSince, jstMidnight, windowChange, type WalletPnl, type WatchEntry, type WatchPeriod } from './wallet-watch';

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

/*
 * Read the way polymarket.com/profile reads them (its JS, checked 2026-11-15):
 * the headline "Total PnL" is `all_time_pnl.trade_pnl` from /v2/user-stats, and
 * the Profit/Loss box for 1D / 1W / 1M is the last `trade_pnl` of
 * /v2/user-pnl?interval=… minus the first, at 1h / 3h / 18h fidelity. Both
 * matched the profile to the cent for two wallets.
 *
 * Not the leaderboard (/v2/leaderboard?user=), which this page used first:
 * its `all` is settled P&L only (open positions left out) and its day / week /
 * month figures follow neither series - one wallet's day read +$0.55 there
 * against -$45.42 on its profile.
 *
 * trade_pnl counts open positions at their price and is BEFORE trading fees
 * (economic_pnl = trade_pnl + fees, fees negative). It is shown because it is
 * the profile's figure; the fees are carried alongside.
 */
const DATA_API = 'https://data-api.polymarket.com/v2';
const GAMMA = 'https://gamma-api.polymarket.com';
/** The page refreshes on its own; a minute keeps a reload from re-asking for every wallet. */
const CACHE_MS = 60_000;
/** Wallets read at once (each is 5 small requests). */
const CONCURRENCY = 4;
const TIMEOUT_MS = 8_000;

/** The profile's own series step per window (1D → 1h, 1W → 3h, 1M → 18h). */
const SERIES: Record<RollingPeriod, { interval: string; fidelity: string }> = {
  day: { interval: '1d', fidelity: '1h' },
  week: { interval: '1w', fidelity: '3h' },
  month: { interval: '1m', fidelity: '18h' },
};

const cache = new Map<string, { at: number; value: WalletPnl }>();

async function getJson<T>(url: string, allow404 = false): Promise<T | null> {
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (allow404 && res.status === 404) return null;
  if (!res.ok) throw new Error(`Polymarket answered ${res.status}`);
  return (await res.json()) as T;
}

type RollingPeriod = 'day' | 'week' | 'month';

interface PnlPoint {
  timestamp: number;
  trade_pnl?: number | null;
  fees?: number | null;
}

/** All-time from /v2/user-stats; null `all_time_pnl` = no record of the wallet. */
async function readAllTime(address: string): Promise<{ pnl: number; fees: number } | null> {
  const body = await getJson<{ data?: { all_time_pnl?: PnlPoint | null } | null }>(`${DATA_API}/user-stats?user=${address}`);
  const p = body?.data?.all_time_pnl;
  return p ? { pnl: Number(p.trade_pnl ?? 0), fees: Number(p.fees ?? 0) } : null;
}

/** A rolling window's series; no points = a wallet that has not traded yet. */
async function readSeries(address: string, period: RollingPeriod): Promise<PnlPoint[]> {
  const { interval, fidelity } = SERIES[period];
  const body = await getJson<{ data?: { points?: PnlPoint[] } | null }>(
    `${DATA_API}/user-pnl?user=${address}&interval=${interval}&fidelity=${fidelity}`,
  );
  return body?.data?.points ?? [];
}

/** Polymarket name, else its generated pseudonym; a wallet with no profile has neither (404). */
async function readName(address: string): Promise<string | null> {
  const p = await getJson<{ name?: string | null; pseudonym?: string | null }>(`${GAMMA}/public-profile?address=${address}`, true);
  return p?.name || p?.pseudonym || null;
}

async function readWallet(address: string): Promise<WalletPnl> {
  const windows = ['day', 'week', 'month'] as const;
  const [all, name, ...series] = await Promise.allSettled([
    readAllTime(address),
    readName(address),
    ...windows.map((p) => readSeries(address, p)),
  ]);
  const pnl = { today: null, day: null, week: null, month: null, all: null } as Record<WatchPeriod, number | null>;
  let error: string | null = null;
  const fail = (r: PromiseRejectedResult) => {
    error ??= r.reason instanceof Error ? r.reason.message : String(r.reason);
  };
  const got: Partial<Record<RollingPeriod, PnlPoint[]>> = {};
  windows.forEach((p, i) => {
    const r = series[i] as PromiseSettledResult<PnlPoint[]>;
    if (r.status === 'rejected') return fail(r);
    got[p] = r.value;
    pnl[p] = windowChange(r.value);
  });
  // Today: the 1D series (hourly, ending at the last full hour, so its first
  // point is 23 h back - 00:00 JST exactly at 23:xx JST) carries the latest
  // figure. The 1W series backs up the baseline: its 3 h grid (UTC 00, 03 ...)
  // always holds 15:00 UTC = 00:00 JST, in case the hourly one lags.
  if (got.day) pnl.today = changeSince([...(got.week ?? []), ...got.day], jstMidnight(Date.now()));
  let fees: number | null = null;
  let known = true;
  if (all!.status === 'fulfilled') {
    const v = all!.value as { pnl: number; fees: number } | null;
    known = v !== null;
    pnl.all = v ? v.pnl : 0;
    fees = v ? v.fees : 0;
  } else fail(all as PromiseRejectedResult);
  // The name is a nicety: a failed read costs the label, not the row.
  const who = name!.status === 'fulfilled' ? (name!.value as string | null) : null;
  return { address, name: who, pnl, fees, known, error };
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
