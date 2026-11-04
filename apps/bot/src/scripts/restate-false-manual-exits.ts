/**
 * Restate live "manual exits" the account never made as the settlements they were.
 *
 * The holdings sync booked a manual exit whenever the positions list showed
 * fewer shares than the book, and that list lags a fill by seconds: slot 100's
 * only two manual exits (2026-10-26, 4 s after a buy; 2026-11-04, 5 s) were
 * shares the account held to resolution, and both lost. Booked at the mark,
 * they overstated realised P&L by $2.90. The sync now needs the account's own
 * sale (holdings.ts, unbookedSales); this fixes the rows from before.
 *
 * A row is restated only when the account's trade history shows no SELL of
 * that outcome from the bot's last buy before the row to the market's
 * settlement, and the bot booked that settlement (its price is taken from it).
 * The row keeps its id and shares and becomes a settlement at the settlement's
 * time. Idempotent - a restated row is no longer a manual exit.
 *
 *   npx tsx src/scripts/restate-false-manual-exits.ts --bot=100            dry run
 *   npx tsx src/scripts/restate-false-manual-exits.ts --bot=100 --apply    writes it (stop the bot first)
 */
import Database from 'better-sqlite3';
import { resolve } from 'node:path';
import { loadConfig } from '../config.js';
import { RESYNC_CURSOR_KEY } from '../dashboard.js';
import { fetchTradesPage } from '../polymarket.js';
import type { RawTrade } from '../types.js';

const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');
const BOT = Number(argv.find((a) => a.startsWith('--bot='))?.slice(6) ?? 100);

interface Row {
  id: number;
  token_id: string;
  title: string;
  outcome: string;
  shares: number;
  usd: number;
  detail: string;
  created_at: number;
}

/** The account's trades back to `sinceMs`, newest first. */
async function accountTrades(funder: string, sinceMs: number): Promise<RawTrade[]> {
  const out: RawTrade[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 200; page++) {
    const { rows, next } = await fetchTradesPage(funder, 100, cursor);
    out.push(...rows);
    if (!next || rows.length === 0 || rows[rows.length - 1]!.timestamp * 1000 < sinceMs) return out;
    cursor = next;
  }
  throw new Error(`more than 200 pages of trades since ${new Date(sinceMs).toISOString()} - not read in full`);
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const bot = cfg.copyBots.find((b) => b.id === BOT);
  if (!bot || bot.paper || !bot.funder) throw new Error(`bot ${BOT} is not a live bot with a funder`);
  const db = new Database(resolve(cfg.dbPath));

  const rows = db
    .prepare(`SELECT id, token_id, title, outcome, shares, usd, detail, created_at FROM copy_positions
               WHERE bot = ? AND paper = 0 AND status = 'filled' AND side = 'SELL' AND source_wallet = 'manual'
               ORDER BY created_at`)
    .all(BOT) as Row[];
  if (rows.length === 0) {
    console.log(`bot ${BOT}: no manual exits on the book - nothing to do`);
    return;
  }
  const trades = await accountTrades(bot.funder, Math.min(...rows.map((r) => r.created_at)) - 86_400_000);

  const updates: Array<{ id: number; price: number; usd: number; at: number; detail: string }> = [];
  let delta = 0;
  for (const r of rows) {
    const lastBuy = (db
      .prepare(`SELECT MAX(created_at) AS at FROM copy_positions WHERE bot = ? AND paper = 0 AND status = 'filled'
                 AND side = 'BUY' AND token_id = ? AND created_at <= ?`)
      .get(BOT, r.token_id, r.created_at) as { at: number | null }).at ?? 0;
    const settled = db
      .prepare(`SELECT fill_price AS price, created_at AS at FROM copy_positions WHERE bot = ? AND paper = 0
                 AND status = 'filled' AND side = 'SELL' AND source_wallet = 'resolution' AND token_id = ?
               ORDER BY created_at DESC LIMIT 1`)
      .get(BOT, r.token_id) as { price: number; at: number } | undefined;
    const label = `#${r.id} ${r.title} · ${r.outcome} · ${r.shares.toFixed(2)} sh`;
    if (!settled) {
      console.log(`  keep ${label}: the bot has no settlement for it`);
      continue;
    }
    const sold = trades.filter(
      (t) => t.asset === r.token_id && t.side === 'SELL' && t.timestamp * 1000 >= lastBuy - 10_000 && t.timestamp * 1000 <= settled.at,
    );
    if (sold.length > 0) {
      console.log(`  keep ${label}: the account sold ${sold.reduce((s, t) => s + t.size, 0).toFixed(2)} sh - a real manual exit`);
      continue;
    }
    const cost = db
      .prepare(`SELECT SUM(usd) AS usd, SUM(shares) AS shares FROM copy_positions WHERE bot = ? AND paper = 0
                 AND status = 'filled' AND side = 'BUY' AND token_id = ?`)
      .get(BOT, r.token_id) as { usd: number; shares: number };
    const usd = r.shares * settled.price;
    const pnl = usd - (cost.usd / cost.shares) * r.shares;
    const secs = Math.round((r.created_at - lastBuy) / 1000);
    const detail =
      `settled ${settled.price >= 0.5 ? 'WON' : 'LOST'} · ${pnl >= 0 ? '+' : '−'}$${Math.abs(pnl).toFixed(2)} ` +
      `(restated 2026-11-04: booked as a manual exit ${secs}s after a buy - the account never sold; was: ${r.detail})`;
    delta += usd - r.usd;
    updates.push({ id: r.id, price: settled.price, usd, at: settled.at, detail });
    console.log(`  restate ${label}: $${r.usd.toFixed(2)} at ${new Date(r.created_at).toISOString()} → settled $${usd.toFixed(2)} at ${new Date(settled.at).toISOString()}`);
  }

  console.log(`bot ${BOT}: ${rows.length} manual exit(s) · ${updates.length} to restate · realised P&L ${delta >= 0 ? '+' : '−'}$${Math.abs(delta).toFixed(2)}`);
  if (!APPLY || updates.length === 0) {
    if (updates.length > 0) console.log('Nothing written. Stop the bot, back up data/poly-bot.db*, then re-run with --apply.');
    db.close();
    return;
  }

  db.transaction(() => {
    const set = db.prepare(
      `UPDATE copy_positions SET source_wallet = 'resolution', source_price = ?, fill_price = ?, usd = ?, fee = 0,
                                 created_at = ?, detail = ? WHERE id = ? AND source_wallet = 'manual'`,
    );
    for (const u of updates) set.run(u.price, u.price, u.usd, u.at, u.detail, u.id);
    // Derived from copy_positions; the next Store open rebuilds it (migrateBook).
    db.exec('DELETE FROM copy_book');
    const max = (db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM copy_positions').get() as { m: number }).m;
    db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(RESYNC_CURSOR_KEY, String(max + 1));
  })();
  db.close();
  console.log('Written. The next start rebuilds the position roll-up and re-sends trade history to the dashboard.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
