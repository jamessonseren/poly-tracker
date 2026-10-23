/**
 * Clean or renumber bot slots in the database.
 *
 * A slot's number is its key everywhere: copy_positions, copy_book,
 * copy_entered and a set of meta keys (bankrolls, run start, on/off switch,
 * notify switch). Reusing a number without clearing them hands the new bot the
 * old one's book; renumbering by editing .env alone leaves the book behind.
 *
 *   npx tsx src/scripts/slot-admin.ts clean 2,3,8          dry run: what would be deleted
 *   npx tsx src/scripts/slot-admin.ts clean 2,3,8 --apply
 *   npx tsx src/scripts/slot-admin.ts move 21:51,22:52      dry run
 *   npx tsx src/scripts/slot-admin.ts move 21:51,22:52 --apply
 *
 * Stop the bot first - it holds the database open and writes to these rows.
 * Archive what a cleaned slot was (wallets, results) in docs/SLOT-HISTORY.md
 * before cleaning: nothing here keeps a copy. Either command leaves the
 * dashboard told to re-receive the whole trade history, since rows it holds
 * under an old slot number are pruned on the next push.
 */
import Database from 'better-sqlite3';
import { MAX_COPY_BOTS } from '../config.js';
import { RESYNC_CURSOR_KEY } from '../dashboard.js';

const [command, spec] = process.argv.slice(2);
const APPLY = process.argv.includes('--apply');
const DB_PATH = process.argv.find((a) => a.startsWith('--db='))?.slice(5) ?? './data/poly-bot.db';

// copy_deferred: buys waiting for kickoff, persisted since 2026-10-23.
const TABLES = ['copy_positions', 'copy_book', 'copy_entered', 'copy_deferred'] as const;

/** Every meta key that belongs to one slot. */
function metaKeys(slot: number): string[] {
  return [
    `paper_balance_${slot}`,
    `paper_start_balance_${slot}`,
    `paper_realized_pnl_${slot}`,
    `live_balance_${slot}`,
    `live_start_balance_${slot}`,
    `run_started_${slot}_paper`,
    `run_started_${slot}_live`,
    `module_copy${slot}`,
    `module_copyNotify${slot}`,
  ];
}

const db = new Database(DB_PATH, { fileMustExist: true });
const count = (table: string, slot: number): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE bot = ?`).get(slot) as { n: number }).n;
const presentMeta = (slot: number): string[] =>
  metaKeys(slot).filter((k) => db.prepare('SELECT 1 FROM meta WHERE k = ?').get(k) !== undefined);
const describe = (slot: number): string =>
  `${TABLES.map((t) => `${t} ${count(t, slot)}`).join(' · ')} · meta [${presentMeta(slot).join(', ')}]`;

function parseSlots(s: string | undefined): number[] {
  const out = (s ?? '').split(',').map((x) => Number(x.trim()));
  if (out.length === 0 || out.some((n) => !Number.isInteger(n) || n < 1 || n > MAX_COPY_BOTS)) {
    throw new Error(`slots must be a comma list of 1..${MAX_COPY_BOTS}, got "${s}"`);
  }
  return out;
}

function clean(slots: number[]): void {
  for (const s of slots) console.log(`slot ${s}: ${describe(s)}`);
  if (!APPLY) return;
  db.transaction(() => {
    for (const s of slots) {
      for (const t of TABLES) db.prepare(`DELETE FROM ${t} WHERE bot = ?`).run(s);
      for (const k of metaKeys(s)) db.prepare('DELETE FROM meta WHERE k = ?').run(k);
    }
  })();
  for (const s of slots) console.log(`slot ${s} after: ${describe(s)}`);
}

function move(pairs: Array<[number, number]>): void {
  for (const [from, to] of pairs) {
    console.log(`slot ${from} → ${to}`);
    console.log(`  from: ${describe(from)}`);
    console.log(`  to:   ${describe(to)}`);
    const occupied = TABLES.some((t) => count(t, to) > 0) || presentMeta(to).length > 0;
    if (occupied) throw new Error(`slot ${to} is not empty - clean it first`);
  }
  if (!APPLY) return;
  db.transaction(() => {
    for (const [from, to] of pairs) {
      for (const t of TABLES) db.prepare(`UPDATE ${t} SET bot = ? WHERE bot = ?`).run(to, from);
      const fromKeys = metaKeys(from);
      const toKeys = metaKeys(to);
      fromKeys.forEach((k, i) => db.prepare('UPDATE meta SET k = ? WHERE k = ?').run(toKeys[i], k));
    }
  })();
  for (const [from, to] of pairs) console.log(`slot ${to} after: ${describe(to)} · slot ${from} left: ${describe(from)}`);
}

try {
  if (command === 'clean') clean(parseSlots(spec));
  else if (command === 'move') {
    const pairs = (spec ?? '').split(',').map((p) => p.split(':').map(Number) as [number, number]);
    parseSlots(pairs.flat().join(','));
    move(pairs);
  } else {
    throw new Error('usage: slot-admin.ts clean <slots> | move <from:to,...> [--apply]');
  }
  if (APPLY) {
    const max = (db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM copy_positions').get() as { m: number }).m;
    db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(
      RESYNC_CURSOR_KEY,
      String(max + 1),
    );
    console.log('\nwritten · dashboard trade history will be re-sent on the next pushes');
  } else {
    console.log('\nDRY RUN - nothing written. Stop the bot, then add --apply.');
  }
} finally {
  db.close();
}
