/**
 * Copied wallets' settled P&L by category and UTC day, as the bot keeps it
 * (bot src/target-pnl.ts) and pushes it.
 *
 * The target card's chart and calendar read Polymarket's `/v2/user-pnl`
 * until 2026-11-17: one series for the whole wallet, which ignores any
 * category, re-read on every page view. An esports card showed the wallet's
 * sports and politics too (lemickeyfries: +$7,956 all-time, of it esports
 * -$470). The bot now reads each wallet's settled positions once, splits them
 * by the same Gamma tags it copies by, tops them up hourly and sends only the
 * days that changed; the page reads this table and asks Polymarket nothing
 * for the history.
 *
 * Like the review history, the ingest reply says which wallets are held
 * (`targetPnlWallets`), so a rebuilt store is refilled by the bot.
 */
import { ensureSchema, sql } from './db';

/** One day row as the bot pushes it. */
interface IncomingDay {
  wallet: string;
  category: string;
  day: string;
  pnl: number;
  fees: number;
  wins: number;
  losses: number;
  positions: number;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const WALLET = /^0x[0-9a-f]{40}$/;

/** Store a push's target P&L: changed day rows (upserted) and the wallets now held whole. Returns rows stored. */
export async function storeTargetPnl(input: unknown): Promise<number> {
  if (!input || typeof input !== 'object') return 0;
  const { days: rawDays, synced: rawSynced } = input as { days?: unknown; synced?: unknown };
  const days = (Array.isArray(rawDays) ? (rawDays as IncomingDay[]) : [])
    .map((d) => ({ ...d, wallet: String(d?.wallet ?? '').toLowerCase() }))
    .filter((d) => WALLET.test(d.wallet) && typeof d.category === 'string' && DAY.test(String(d.day)));
  const synced = (Array.isArray(rawSynced) ? (rawSynced as Array<{ wallet: string; syncedAt: number }>) : [])
    .map((s) => ({ wallet: String(s?.wallet ?? '').toLowerCase(), at: Number(s?.syncedAt) }))
    .filter((s) => WALLET.test(s.wallet) && Number.isFinite(s.at) && s.at > 0);
  if (days.length === 0 && synced.length === 0) return 0;
  await ensureSchema();
  const db = sql();
  if (days.length > 0) {
    const col = <T,>(f: (d: (typeof days)[number]) => T): T[] => days.map(f);
    const n = (v: unknown) => Number(v) || 0;
    // DISTINCT ON: a key twice in one push (a resend beside a fresh change)
    // would make the upsert touch a row twice and fail; either copy is current.
    await db`
      INSERT INTO target_pnl_days (wallet, category, day, pnl, fees, wins, losses, positions)
      SELECT DISTINCT ON (t.wallet, t.category, t.day) * FROM unnest(
        ${col((d) => d.wallet)}::text[], ${col((d) => d.category)}::text[], ${col((d) => d.day)}::date[],
        ${col((d) => n(d.pnl))}::float8[], ${col((d) => n(d.fees))}::float8[],
        ${col((d) => Math.trunc(n(d.wins)))}::int[], ${col((d) => Math.trunc(n(d.losses)))}::int[],
        ${col((d) => Math.trunc(n(d.positions)))}::int[]
      ) AS t(wallet, category, day, pnl, fees, wins, losses, positions)
      ON CONFLICT (wallet, category, day) DO UPDATE SET
        pnl = EXCLUDED.pnl, fees = EXCLUDED.fees, wins = EXCLUDED.wins,
        losses = EXCLUDED.losses, positions = EXCLUDED.positions`;
  }
  if (synced.length > 0) {
    await db`
      INSERT INTO target_pnl_sync (wallet, synced_at)
      SELECT DISTINCT ON (t.wallet) * FROM unnest(
        ${synced.map((s) => s.wallet)}::text[], ${synced.map((s) => new Date(s.at).toISOString())}::timestamptz[]
      ) AS t(wallet, synced_at)
      ON CONFLICT (wallet) DO UPDATE SET synced_at = EXCLUDED.synced_at`;
  }
  return days.length;
}

/** Every wallet with day rows here - the ingest reply, so the bot re-sends any this store lacks. */
export async function targetPnlWallets(): Promise<string[]> {
  await ensureSchema();
  const rows = (await sql()`SELECT DISTINCT wallet FROM target_pnl_days`) as unknown as Array<{ wallet: string }>;
  return rows.map((r) => r.wallet);
}

export interface TargetPnlHistory {
  /** UTC day → [realised P&L net of fees, fees paid], as the card's calendar and chart take it. */
  days: Record<string, [number, number]>;
  /** Settled positions won / lost, all time. */
  wins: number;
  losses: number;
  /** When the bot last topped the wallet up (unix ms). */
  syncedAt: number;
}

/**
 * One portfolio's settled history: the wallet's days in `category`, or every
 * category for a portfolio with none. Null while the wallet's history has not
 * reached this store whole - the card then reads Polymarket's whole-wallet
 * series instead.
 */
export async function getTargetPnl(wallet: string, category: string | null): Promise<TargetPnlHistory | null> {
  await ensureSchema();
  const w = wallet.toLowerCase();
  const db = sql();
  const [sync] = (await db`SELECT synced_at FROM target_pnl_sync WHERE wallet = ${w}`) as unknown as Array<{ synced_at: string | Date }>;
  if (!sync) return null;
  const rows = (await db`
    SELECT to_char(day, 'YYYY-MM-DD') AS day, SUM(pnl) AS pnl, SUM(fees) AS fees,
           SUM(wins)::int AS wins, SUM(losses)::int AS losses
      FROM target_pnl_days
     WHERE wallet = ${w} AND (${category}::text IS NULL OR category = ${category})
     GROUP BY day`) as unknown as Array<{ day: string; pnl: number; fees: number; wins: number; losses: number }>;
  const days: TargetPnlHistory['days'] = {};
  let wins = 0;
  let losses = 0;
  for (const r of rows) {
    // A day emptied (its positions moved category) stays as a zero row; not a trading day.
    if (Number(r.wins) + Number(r.losses) === 0 && Number(r.pnl) === 0) continue;
    days[r.day] = [Number(r.pnl), Number(r.fees)];
    wins += Number(r.wins);
    losses += Number(r.losses);
  }
  return { days, wins, losses, syncedAt: new Date(sync.synced_at).getTime() };
}
