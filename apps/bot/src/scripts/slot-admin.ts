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
 *   npx tsx src/scripts/slot-admin.ts relabel 1001:m01-cs2lol-e32a      dry run
 *   npx tsx src/scripts/slot-admin.ts relabel 1001:m01-cs2lol-e32a --apply
 *
 * relabel renames automatic bots (1000+, the registry's auto_bots) - e.g. to
 * the m01/a01 naming of 2026-10-29. A bot's book follows its number, so nothing
 * else moves; the bot reads the new label at its next start, its text trade log
 * starts a new file under it, and the dashboard takes it from the next push.
 * .env bots are renamed in .env.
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

const LABEL_RE = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;

function relabel(pairs: Array<[number, string]>): void {
  const rows = db.prepare('SELECT id, wallet, label FROM auto_bots').all() as { id: number; wallet: string; label: string }[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const after = new Map(rows.map((r) => [r.id, r.label]));
  for (const [id, label] of pairs) {
    const row = byId.get(id);
    if (!row) throw new Error(`bot ${id} is not an automatic bot - .env bots are renamed in .env`);
    if (!LABEL_RE.test(label) || label.length > 64) throw new Error(`"${label}" is not a label (lower-case words joined by -)`);
    after.set(id, label);
    console.log(`bot ${id}: ${row.label} → ${label}`);
  }
  const labels = [...after.values()];
  const dup = labels.find((l, i) => labels.indexOf(l) !== i);
  if (dup) throw new Error(`two automatic bots would both be called ${dup}`);
  if (!APPLY) return;
  const now = Date.now();
  db.transaction(() => {
    for (const [id, label] of pairs) {
      const row = byId.get(id)!;
      db.prepare('UPDATE auto_bots SET label = ?, updated_at = ? WHERE id = ?').run(label, now, id);
      db.prepare('INSERT INTO registry_events (at, bot, wallet, action, detail, actor) VALUES (?, ?, ?, ?, ?, ?)').run(
        now, id, row.wallet, 'relabeled', `${row.label} → ${label}`, 'slot-admin',
      );
    }
  })();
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
  } else if (command === 'relabel') {
    relabel((spec ?? '').split(',').map((p) => {
      const at = p.indexOf(':');
      return [Number(p.slice(0, at)), p.slice(at + 1).trim()] as [number, string];
    }));
  } else {
    throw new Error('usage: slot-admin.ts clean <slots> | move <from:to,...> | relabel <id:label,...> [--apply]');
  }
  // A label is not part of any trade's key, so only clean and move re-send history.
  if (APPLY && command === 'relabel') {
    console.log('\nwritten · the bot reads the new labels at its next start');
  } else if (APPLY) {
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
