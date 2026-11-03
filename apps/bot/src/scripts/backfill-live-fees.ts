/**
 * Book the taker fee a live bot's past fills paid but its ledger left out.
 *
 * The exchange takes the fee in USDC - on top of a buy, out of a sell's
 * proceeds - not in shares as the paper book models it, and live rows booked
 * price × shares alone. Slot 100's first 75 buys and 5 sells (2026-10-21..25)
 * paid $2.09 that way, so its realised P&L read that much better than the
 * account. The copier now books it (feeOn); this restates the rows before.
 *
 * Exact, not estimated: each (token, side) takes what the account's own trade
 * activity says it paid (`usdcSize`), split over the bot's rows by shares. A
 * token whose booked shares disagree with the account's is reported and left
 * alone. Settlement and exit details are restated by the fee they now carry.
 * Idempotent - a second run finds nothing to change.
 *
 *   npx tsx src/scripts/backfill-live-fees.ts --bot=100            dry run
 *   npx tsx src/scripts/backfill-live-fees.ts --bot=100 --apply    writes it (stop the bot first)
 */
import Database from 'better-sqlite3';
import { resolve } from 'node:path';
import { loadConfig } from '../config.js';
import { RESYNC_CURSOR_KEY } from '../dashboard.js';
import { fromV2Activity, v2Walk, type V2Activity } from '../dataapi.js';

const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');
const BOT = Number(argv.find((a) => a.startsWith('--bot='))?.slice(6));
/** Booked and on-chain share counts agree within this, per token and side. */
const SHARE_TOLERANCE = 0.05;

interface Activity {
  type: string;
  side?: string;
  asset?: string;
  size: number;
  price: number;
  usdcSize: number;
  timestamp: number;
}

interface Row {
  id: number;
  token_id: string;
  side: string;
  source_wallet: string;
  usd: number;
  shares: number;
  fee: number;
  detail: string | null;
}

async function fetchActivity(user: string): Promise<Activity[]> {
  const walk = await v2Walk<V2Activity, Activity>(
    async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`activity ${res.status}`);
      return res.json();
    },
    'activity',
    { user, type: 'TRADE', limit: 1000, start: 1 },
    { maxPages: 100, map: fromV2Activity },
  );
  return walk.rows;
}

/** Shift the first signed dollar amount in a detail ("+$1.56") by delta. */
function restatePnl(detail: string, delta: number): string {
  return detail.replace(/([+−-])\$([\d.]+)/, (_m, sign: string, amount: string) => {
    const next = (sign === '+' ? 1 : -1) * Number(amount) + delta;
    return `${next >= 0 ? '+' : '−'}$${Math.abs(next).toFixed(2)}`;
  });
}

async function main(): Promise<void> {
  if (!Number.isInteger(BOT)) throw new Error('Usage: backfill-live-fees.ts --bot=N [--apply]');
  const cfg = loadConfig();
  const bot = cfg.copyBots.find((b) => b.id === BOT);
  if (!bot || bot.paper || !bot.funder) throw new Error(`bot ${BOT} is not a configured live bot with a funder`);

  const db = new Database(resolve(cfg.dbPath), { fileMustExist: true });
  const rows = db
    .prepare(
      `SELECT id, token_id, side, source_wallet, usd, shares, fee, detail FROM copy_positions
        WHERE bot = ? AND paper = 0 AND status = 'filled' ORDER BY id`,
    )
    .all(BOT) as Row[];
  const trades = (await fetchActivity(bot.funder)).filter((a) => a.type === 'TRADE' && a.asset && a.side);
  const first = (db.prepare('SELECT MIN(created_at) AS t FROM copy_positions WHERE bot = ? AND paper = 0').get(BOT) as { t: number }).t;

  // What the account paid (buys) or received (sells) per token, and the fee in it.
  const chain = new Map<string, { shares: number; usdc: number; fee: number }>();
  for (const t of trades) {
    if (t.timestamp * 1000 < first - 60_000) continue;
    const key = `${t.asset}|${t.side}`;
    const c = chain.get(key) ?? { shares: 0, usdc: 0, fee: 0 };
    c.shares += t.size;
    c.usdc += t.usdcSize;
    c.fee += Math.abs(t.usdcSize - t.size * t.price);
    chain.set(key, c);
  }

  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    if (r.source_wallet === 'resolution') continue;
    const key = `${r.token_id}|${r.side}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  const updates: Array<{ id: number; usd: number; fee: number; detail: string | null }> = [];
  /** Per token: dollars this run adds to its buys, and the shares they bought. */
  const buyAdded = new Map<string, { usd: number; shares: number }>();
  let delta = 0;
  for (const [key, list] of groups) {
    const c = chain.get(key);
    const shares = list.reduce((s, r) => s + r.shares, 0);
    if (!c || Math.abs(c.shares - shares) > SHARE_TOLERANCE) {
      console.log(`skip ${key.slice(0, 18)}… ${list[0]!.side}: booked ${shares.toFixed(2)} sh, account ${c ? c.shares.toFixed(2) : 'none'}`);
      continue;
    }
    const [tokenId, side] = key.split('|') as [string, string];
    for (const r of list) {
      const share = r.shares / shares;
      const usd = c.usdc * share;
      const fee = c.fee * share;
      if (Math.abs(usd - r.usd) < 1e-6 && Math.abs(fee - r.fee) < 1e-6) continue;
      const change = side === 'BUY' ? r.usd - usd : usd - r.usd; // P&L effect
      updates.push({ id: r.id, usd, fee, detail: r.detail });
      delta += change;
      if (side === 'BUY') {
        const a = buyAdded.get(tokenId) ?? { usd: 0, shares };
        a.usd += usd - r.usd;
        buyAdded.set(tokenId, a);
      }
    }
  }

  // Exits and settlements quote their P&L in the detail: restate it by the fee.
  const changed = new Map(updates.map((u) => [u.id, u]));
  for (const r of rows) {
    if (r.side !== 'SELL' || !r.detail) continue;
    // The buy cost this run adds, pro rata to what this row sold.
    const added = buyAdded.get(r.token_id);
    const addedBuyFee = added ? added.usd * Math.min(1, r.shares / added.shares) : 0;
    const u = changed.get(r.id);
    const sellChange = u ? u.usd - r.usd : 0;
    const shift = sellChange - addedBuyFee;
    if (Math.abs(shift) < 0.005) continue;
    const detail = restatePnl(r.detail, shift);
    if (u) u.detail = detail;
    else updates.push({ id: r.id, usd: r.usd, fee: r.fee, detail });
  }

  console.log(`bot ${BOT}: ${rows.length} filled rows · ${updates.length} to restate · realised P&L ${delta >= 0 ? '+' : '−'}$${Math.abs(delta).toFixed(2)}`);
  if (!APPLY) {
    console.log('Nothing written. Stop the bot, back up data/poly-bot.db*, then re-run with --apply.');
    return;
  }

  db.transaction(() => {
    const set = db.prepare('UPDATE copy_positions SET usd = ?, fee = ?, detail = ? WHERE id = ?');
    for (const u of updates) set.run(u.usd, u.fee, u.detail, u.id);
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
