/**
 * Charge the taker fee on paper fills recorded before the bot simulated it.
 *
 * Paper fills before the fee build (2026-10-19 08:30 UTC) paid nothing, so
 * every bot's history read rate × (1 − p) of stake better than the same trades
 * placed live. This restates them the way the copier now books a fill:
 *
 *   BUY   fee = shares × rate × (p(1 − p))^exponent, taken out of the shares,
 *         so the same dollars bought fewer shares;
 *   SELL  the shares sold shrink by the same factor as the position they came
 *         from - a settlement then pays shares × price, and a market exit pays
 *         shares × price minus its own fee.
 *
 * The rate is each market's own Gamma fee schedule. Paper balances move by the
 * change in proceeds, the position roll-up is cleared so the next start
 * rebuilds it from the rewritten rows, and the dashboard is told to re-send
 * its whole trade history.
 *
 * Live rows are never touched here. The exchange charged their fee in USDC,
 * outside the shares; backfill-live-fees.ts books it from the account's trades.
 *
 *   npx tsx src/scripts/backfill-fees.ts            dry run - prints what would change
 *   npx tsx src/scripts/backfill-fees.ts --apply    writes it (stop the bot first)
 */
import Database from 'better-sqlite3';
import { takerFee } from '../polymarket.js';
import { RESYNC_CURSOR_KEY } from '../dashboard.js';

const APPLY = process.argv.includes('--apply');
const DB_PATH = process.argv.find((a) => a.startsWith('--db='))?.slice(5) ?? './data/poly-bot.db';
/** The first fee-charging build went live at this restart. */
const FEE_START_MS = Date.parse('2026-10-19T08:30:00Z');
const GAMMA = 'https://gamma-api.polymarket.com';

interface Schedule {
  rate: number;
  exponent: number;
}

async function fetchSchedules(conditionIds: string[]): Promise<Map<string, Schedule>> {
  const out = new Map<string, Schedule>();
  for (let i = 0; i < conditionIds.length; i += 50) {
    const qs = conditionIds.slice(i, i + 50).map((c) => `condition_ids=${c}`).join('&');
    for (const closed of ['true', 'false']) {
      const res = await fetch(`${GAMMA}/markets?${qs}&closed=${closed}&limit=100`);
      if (!res.ok) throw new Error(`gamma ${res.status}`);
      const rows = (await res.json()) as Array<{
        conditionId: string;
        feesEnabled?: boolean;
        feeSchedule?: { rate?: number; exponent?: number } | null;
      }>;
      for (const m of rows) {
        out.set(m.conditionId, {
          rate: m.feesEnabled ? Number(m.feeSchedule?.rate ?? 0) || 0 : 0,
          exponent: Number(m.feeSchedule?.exponent ?? 1) || 1,
        });
      }
    }
  }
  return out;
}

/** Replace the first signed dollar amount in a detail string. */
function restatePnl(detail: string, delta: number): string {
  return detail.replace(/([+−-])\$([\d.]+)(?: \(([+-]?[\d.]+)%\))?/, (_m, sign: string, amount: string, pct?: string) => {
    const old = (sign === '+' ? 1 : -1) * Number(amount);
    const next = old + delta;
    const signed = `${next >= 0 ? '+' : '−'}$${Math.abs(next).toFixed(2)}`;
    if (pct === undefined || Number(pct) === 0) return signed;
    const cost = old / (Number(pct) / 100);
    const nextPct = (next / cost) * 100;
    return `${signed} (${nextPct >= 0 ? '+' : ''}${nextPct.toFixed(1)}%)`;
  });
}

interface Row {
  id: number;
  bot: number;
  token_id: string;
  condition_id: string;
  side: string;
  source_wallet: string;
  fill_price: number;
  usd: number;
  shares: number;
  fee: number;
  detail: string | null;
  created_at: number;
}

async function main(): Promise<void> {
  const db = new Database(DB_PATH, { fileMustExist: true });
  const cols = db.prepare('PRAGMA table_info(copy_positions)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'fee')) throw new Error('copy_positions has no fee column - start the new build once first');

  const buys = db
    .prepare(
      `SELECT * FROM copy_positions
        WHERE paper = 1 AND side = 'BUY' AND status = 'filled' AND fee = 0 AND created_at < ?
        ORDER BY id`,
    )
    .all(FEE_START_MS) as Row[];
  const schedules = await fetchSchedules([...new Set(buys.map((b) => b.condition_id))]);

  // Per bot+token: how far the position shrank, and the market's schedule.
  const factor = new Map<string, { f: number; schedule: Schedule }>();
  const buyUpdates: Array<{ id: number; shares: number; fee: number; detail: string }> = [];
  const perBot = new Map<number, { buys: number; fees: number; delta: number; noSchedule: number }>();
  const stat = (bot: number) => {
    let s = perBot.get(bot);
    if (!s) perBot.set(bot, (s = { buys: 0, fees: 0, delta: 0, noSchedule: 0 }));
    return s;
  };

  const gross = new Map<string, { old: number; next: number; schedule: Schedule }>();
  for (const b of buys) {
    const schedule = schedules.get(b.condition_id);
    const s = stat(b.bot);
    if (!schedule) s.noSchedule++;
    const sch = schedule ?? { rate: 0, exponent: 1 };
    const fee = takerFee(b.shares, b.fill_price, sch.rate, sch.exponent);
    const next = b.shares - (b.fill_price > 0 ? fee / b.fill_price : 0);
    s.buys++;
    s.fees += fee;
    if (fee > 0) {
      buyUpdates.push({ id: b.id, shares: next, fee, detail: `${b.detail ?? ''} · fee $${fee.toFixed(3)} (backfilled)` });
    }
    const key = `${b.bot}|${b.token_id}`;
    const g = gross.get(key) ?? { old: 0, next: 0, schedule: sch };
    g.old += b.shares;
    g.next += next;
    gross.set(key, g);
  }
  for (const [key, g] of gross) if (g.old > 0 && g.next < g.old) factor.set(key, { f: g.next / g.old, schedule: g.schedule });

  // Every sale out of a shrunk position shrinks with it.
  const sells = db
    .prepare(`SELECT * FROM copy_positions WHERE paper = 1 AND side = 'SELL' AND status = 'filled' ORDER BY id`)
    .all() as Row[];
  const sellUpdates: Array<{ id: number; shares: number; usd: number; fee: number; detail: string | null }> = [];
  for (const r of sells) {
    const hit = factor.get(`${r.bot}|${r.token_id}`);
    if (!hit) continue;
    const shares = r.shares * hit.f;
    let fee = 0;
    if (r.source_wallet !== 'resolution') {
      // A market exit: its own fee, on the shares it now sells. One already
      // charged (an exit after the fee build) is scaled rather than recomputed.
      fee = r.fee > 0 ? r.fee * hit.f : takerFee(shares, r.fill_price, hit.schedule.rate, hit.schedule.exponent);
    }
    const usd = shares * r.fill_price - fee;
    const delta = usd - r.usd;
    stat(r.bot).delta += delta;
    let detail = r.detail ? restatePnl(r.detail, delta) : r.detail;
    if (fee > 0 && r.fee === 0 && detail) detail = `${detail} · fee $${fee.toFixed(3)} (backfilled)`;
    sellUpdates.push({ id: r.id, shares, usd, fee, detail });
  }

  const balances = new Map<number, number>();
  for (const bot of perBot.keys()) {
    const v = db.prepare('SELECT v FROM meta WHERE k = ?').get(`paper_balance_${bot}`) as { v: string } | undefined;
    if (v) balances.set(bot, Number(v.v));
  }

  console.log(`${APPLY ? 'APPLYING' : 'DRY RUN'} · ${DB_PATH}`);
  console.log(`pre-fee paper buys: ${buys.length} · markets: ${schedules.size} · rewritten buys ${buyUpdates.length} · sells ${sellUpdates.length}\n`);
  console.log('bot  buys   fees paid   realised change   balance before → after   (no schedule)');
  for (const [bot, s] of [...perBot].sort((a, b) => a[0] - b[0])) {
    const bal = balances.get(bot);
    console.log(
      `${String(bot).padStart(3)}  ${String(s.buys).padStart(4)}   $${s.fees.toFixed(2).padStart(7)}   ` +
        `${(s.delta >= 0 ? '+' : '−') + '$' + Math.abs(s.delta).toFixed(2).padStart(6)}          ` +
        `${bal === undefined ? '        -' : `$${bal.toFixed(2)} → $${(bal + s.delta).toFixed(2)}`}` +
        `${s.noSchedule ? `   ${s.noSchedule}` : ''}`,
    );
  }

  if (!APPLY) {
    console.log('\nNothing written. Stop the bot, then re-run with --apply.');
    return;
  }

  db.transaction(() => {
    const setBuy = db.prepare('UPDATE copy_positions SET shares = ?, fee = ?, detail = ? WHERE id = ?');
    for (const u of buyUpdates) setBuy.run(u.shares, u.fee, u.detail, u.id);
    const setSell = db.prepare('UPDATE copy_positions SET shares = ?, usd = ?, fee = ?, detail = ? WHERE id = ?');
    for (const u of sellUpdates) setSell.run(u.shares, u.usd, u.fee, u.detail, u.id);
    const setMeta = db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
    for (const [bot, s] of perBot) {
      const bal = balances.get(bot);
      if (bal !== undefined && s.delta !== 0) setMeta.run(`paper_balance_${bot}`, String(bal + s.delta));
    }
    // Derived from copy_positions; the next Store open rebuilds it (migrateBook).
    db.exec('DELETE FROM copy_book');
    const max = (db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM copy_positions').get() as { m: number }).m;
    setMeta.run(RESYNC_CURSOR_KEY, String(max + 1));
  })();
  db.close();
  console.log('\nWritten. The next start rebuilds the position roll-up and re-sends trade history to the dashboard.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
