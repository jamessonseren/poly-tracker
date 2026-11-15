/**
 * The watched wallets (Wallets page): the list in the dashboard's database and
 * their P&L from Polymarket. See lib/wallet-watch.ts for the pure part.
 */
import { sql } from './sql';
import { getBot, getDaily } from './db';
import { fromLedger, summarize, type PnlPoint, type WalletPnl, type WatchEntry } from './wallet-watch';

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
    // The live bot this wallet funds, if any (2026-11-15): its figures then
    // come from that bot's ledger, so they match the bot pages. The dashboard
    // is never told a bot's funder, so the user links it.
    await sql()`ALTER TABLE watch_wallets ADD COLUMN IF NOT EXISTS bot INTEGER`;
  })();
  return schemaReady;
}

export interface WatchedWallet {
  address: string;
  label: string;
  added_by: string;
  added_at: string;
  bot: number | null;
}

export async function listWatched(): Promise<WatchedWallet[]> {
  await ensureWatchSchema();
  return (await sql()`SELECT * FROM watch_wallets ORDER BY added_at, address`) as unknown as WatchedWallet[];
}

/**
 * Adds a wallet. One already on the list keeps its place, takes the new name
 * only when one was given, and its linked bot only when one was chosen.
 */
export async function addWatched(username: string, entry: WatchEntry, bot: number | null): Promise<void> {
  await ensureWatchSchema();
  await sql()`
    INSERT INTO watch_wallets (address, label, added_by, bot) VALUES (${entry.address}, ${entry.label}, ${username}, ${bot})
    ON CONFLICT (address) DO UPDATE
      SET label = CASE WHEN EXCLUDED.label <> '' THEN EXCLUDED.label ELSE watch_wallets.label END,
          bot = COALESCE(EXCLUDED.bot, watch_wallets.bot)`;
}

/** Edit: sets the name and the linked bot exactly ('' / null clear them). */
export async function updateWatched(address: string, label: string, bot: number | null): Promise<boolean> {
  await ensureWatchSchema();
  const rows = (await sql()`
    UPDATE watch_wallets SET label = ${label}, bot = ${bot} WHERE address = ${address} RETURNING address`) as unknown as unknown[];
  return rows.length > 0;
}

export async function removeWatched(address: string): Promise<boolean> {
  await ensureWatchSchema();
  const rows = (await sql()`DELETE FROM watch_wallets WHERE address = ${address} RETURNING address`) as unknown as unknown[];
  return rows.length > 0;
}

// ── P&L from Polymarket ───────────────────────────────────────────────────

/*
 * One request per wallet: its whole P&L history, /v2/user-pnl?interval=all
 * &fidelity=3h. The 3 h grid runs 00, 03 ... 15, 18, 21 UTC, so it holds
 * 15:00 UTC = 00:00 JST every day - each day's, Monday's and the 1st's
 * baseline - and ends with a live point. Checked 2026-11-15: identical to the
 * hourly series at all 30 JST midnights compared, and a third of its size
 * (169 KB for num1110, 1.2 MB for a seven-month whale; hourly was 3.6 MB).
 *
 * Tried before (see git history): the leaderboard (/v2/leaderboard?user=),
 * whose `all` is settled P&L only and whose windows follow no series; and the
 * profile's own reads (trade_pnl over rolling windows), which are before fees.
 */
const DATA_API = 'https://data-api.polymarket.com/v2';
const GAMMA = 'https://gamma-api.polymarket.com';
/** The page refreshes on its own; a minute keeps a reload from re-asking for every wallet. */
const CACHE_MS = 60_000;
/** Wallets read at once (each is 2 requests). */
const CONCURRENCY = 4;
const TIMEOUT_MS = 15_000;

const cache = new Map<string, { at: number; value: WalletPnl }>();

async function getJson<T>(url: string, allow404 = false): Promise<T | null> {
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (allow404 && res.status === 404) return null;
  if (!res.ok) throw new Error(`Polymarket answered ${res.status}`);
  return (await res.json()) as T;
}

/** The wallet's P&L history; no points = no record (never traded, or not a proxy address). */
async function readHistory(address: string): Promise<PnlPoint[]> {
  const body = await getJson<{ data?: { points?: PnlPoint[] } | null }>(
    `${DATA_API}/user-pnl?user=${address}&interval=all&fidelity=3h`,
  );
  return body?.data?.points ?? [];
}

/** Polymarket name, else its generated pseudonym; a wallet with no profile has neither (404). */
async function readName(address: string): Promise<string | null> {
  const p = await getJson<{ name?: string | null; pseudonym?: string | null }>(`${GAMMA}/public-profile?address=${address}`, true);
  return p?.name || p?.pseudonym || null;
}

async function readWallet(address: string, now: number): Promise<WalletPnl> {
  const [history, name] = await Promise.allSettled([readHistory(address), readName(address)]);
  // The name is a nicety: a failed read costs the label, not the row.
  const who = name.status === 'fulfilled' ? name.value : null;
  if (history.status === 'rejected') {
    const reason = history.reason;
    return {
      address,
      name: who,
      pnl: { day: null, week: null, month: null, all: null },
      fees: null,
      daily: [],
      known: true,
      error: reason instanceof Error ? reason.message : String(reason),
      source: { kind: 'polymarket' },
    };
  }
  return { ...summarize(address, who, history.value, now), error: null, source: { kind: 'polymarket' } };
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
      const value = await readWallet(a, now);
      out.set(a, value);
      if (!value.error) cache.set(a, { at: Date.now(), value });
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));
  return out;
}

/**
 * A linked wallet's figures from its bot, read as the Overview reads them:
 * the realised P&L the bot reports per JST day (bot_daily - the Overview's
 * Today / 7D / 30D) and its total (bot_state.total_pnl, the Overview's Total).
 * Not a replay of the trades (getBotChartDaily): that drifted from the bot's
 * own figures by cents - slot 100's all-time read +$254.50 against +$254.52
 * (2026-11-15). Null when the bot has never reported.
 */
export async function ledgerPnl(address: string, name: string | null, bot: number, now = Date.now()): Promise<WalletPnl | null> {
  const [state, days] = await Promise.all([getBot(bot), getDaily(null, bot)]);
  if (!state) return null;
  return fromLedger(
    address,
    name,
    { bot, label: state.label },
    days.map((d) => [d.day, Number(d.realized) || 0] as [string, number]),
    Number(state.total_pnl) || 0,
    now,
  );
}

/** Drops a wallet's cached figures (removed from the list). */
export function forgetPnl(address: string): void {
  cache.delete(address);
}
