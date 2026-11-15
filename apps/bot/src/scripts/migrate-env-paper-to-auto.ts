/**
 * One-shot: move manual paper bots (COPY<N>_* in .env, slots outside 100-110)
 * into the registry (auto_bots) and renumber their books to the new ids.
 *
 *   npx tsx src/scripts/migrate-env-paper-to-auto.ts          dry run
 *   npx tsx src/scripts/migrate-env-paper-to-auto.ts --apply
 *
 * Stop the bot first. After --apply, delete the migrated COPY<N>_* blocks from
 * .env (keep live 100-110 and shared COPY_*). TARGET_WALLETS / aliases stay.
 */
import Database from 'better-sqlite3';
import dotenv from 'dotenv';
import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUTO_RANGES, autoBlock, slotRange } from '../config.js';
import { RESYNC_CURSOR_KEY } from '../dashboard.js';

const BOT_DIR = fileURLToPath(new URL('../../', import.meta.url));
dotenv.config({ path: resolve(BOT_DIR, '.env') });

const APPLY = process.argv.includes('--apply');
const DB_PATH = resolve(BOT_DIR, process.env.DB_PATH || './data/poly-bot.db');

/** Same rule as registry add_paper / slot-admin relabel. */
const LABEL_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;

const TABLES = ['copy_positions', 'copy_book', 'copy_entered', 'copy_deferred'] as const;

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

function list(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function categoryOf(id: number, scopeRaw: string | undefined): string {
  const scope = (scopeRaw ?? '').toLowerCase().trim();
  if (scope === 'esports' || scope === 'sports' || scope === 'weather') return scope;
  const range = slotRange(id);
  if (range.category === 'live') throw new Error(`slot ${id} is live - refuse`);
  return range.category;
}

interface EnvPaper {
  id: number;
  label: string;
  wallet: string;
  min: number;
  slip: number;
  enabled: boolean;
  category: string;
  notes: string[];
}

function readEnvPaper(): EnvPaper[] {
  const out: EnvPaper[] = [];
  for (let id = 1; id <= 99; id++) {
    const wallets = list(process.env[`COPY${id}_WALLETS`]);
    if (wallets.length === 0) continue;
    const paper = (process.env[`COPY${id}_PAPER`] ?? 'true').toLowerCase() !== 'false';
    if (!paper) throw new Error(`slot ${id} is PAPER=false outside the live block - fix .env first`);
    if (wallets.length !== 1) {
      throw new Error(`slot ${id} has ${wallets.length} wallets - auto bots are one wallet each`);
    }
    const label = (process.env[`COPY${id}_LABEL`] ?? `copy${id}`).toLowerCase();
    if (!LABEL_RE.test(label) || label.length > 64) {
      throw new Error(`slot ${id}: label "${label}" is not valid for auto_bots`);
    }
    const min = Number(process.env[`COPY${id}_MIN_COPY_USD`] ?? process.env.MIN_COPY_USD ?? 25);
    const slip = Number(process.env[`COPY${id}_MAX_SLIPPAGE_CENTS`] ?? process.env.COPY_MAX_SLIPPAGE_CENTS ?? 5);
    if (!Number.isFinite(min) || min < 0 || min > 1_000_000) throw new Error(`slot ${id}: bad MIN_COPY_USD`);
    if (!Number.isFinite(slip) || slip < 0 || slip > 100) throw new Error(`slot ${id}: bad MAX_SLIPPAGE_CENTS`);
    const enabled = (process.env[`COPY${id}_ENABLED`] ?? 'true').toLowerCase() !== 'false';
    const category = categoryOf(id, process.env[`COPY${id}_SCOPE`]);
    const notes: string[] = [];
    if ((process.env[`COPY${id}_EXIT_MODE`] ?? '').toLowerCase() === 'flip') {
      notes.push('EXIT_MODE=flip is not stored on auto bots (they always hold to resolution)');
    }
    if (process.env[`COPY${id}_PRIVATE_KEY`]) {
      notes.push('PRIVATE_KEY/FUNDER on this paper slot will leave .env (park in saved-bots.md if needed)');
    }
    out.push({ id, label, wallet: wallets[0]!, min, slip, enabled, category, notes });
  }
  return out;
}

const db = new Database(DB_PATH, { fileMustExist: true });
const count = (table: string, slot: number): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE bot = ?`).get(slot) as { n: number }).n;
const presentMeta = (slot: number): string[] =>
  metaKeys(slot).filter((k) => db.prepare('SELECT 1 FROM meta WHERE k = ?').get(k) !== undefined);

try {
  const papers = readEnvPaper();
  if (papers.length === 0) {
    console.log('no .env paper slots (1-99) to migrate');
    process.exit(0);
  }

  const autos = db.prepare('SELECT id, wallet, label, category, status FROM auto_bots').all() as Array<{
    id: number;
    wallet: string;
    label: string;
    category: string;
    status: string;
  }>;
  const byWalletCat = new Map(autos.map((a) => [`${a.category}:${a.wallet}`, a]));
  const labels = new Set(autos.map((a) => a.label));

  // Next id per block (past the highest ever issued, retired included).
  const nextId = new Map<string, number>();
  for (const block of AUTO_RANGES) {
    const top = db
      .prepare('SELECT MAX(id) AS id FROM auto_bots WHERE id BETWEEN ? AND ?')
      .get(block.first, block.last) as { id: number | null };
    nextId.set(block.category, top.id === null ? block.first : top.id + 1);
  }

  const plan: Array<EnvPaper & { newId: number; status: 'active' | 'paused' }> = [];
  for (const p of papers) {
    const block = autoBlock(p.category);
    if (!block) throw new Error(`no auto block for category ${p.category}`);
    const existing = byWalletCat.get(`${p.category}:${p.wallet}`);
    if (existing && existing.status === 'active') {
      throw new Error(`wallet ${p.wallet} already active as auto #${existing.id} ${existing.label}`);
    }
    if (labels.has(p.label)) throw new Error(`label ${p.label} already used by an automatic bot`);
    labels.add(p.label);
    let id = nextId.get(p.category)!;
    if (id > block.last) throw new Error(`${p.category} auto block is full`);
    nextId.set(p.category, id + 1);
    const status = p.enabled ? 'active' : 'paused';
    plan.push({ ...p, newId: id, status });
  }

  console.log(`migrate ${plan.length} .env paper bots → auto_bots (${APPLY ? 'APPLY' : 'dry run'})\n`);
  for (const p of plan) {
    const book = TABLES.map((t) => `${t}=${count(t, p.id)}`).join(' ');
    const meta = presentMeta(p.id).length;
    console.log(
      `#${p.id} ${p.label} → ${p.category[0]!.toUpperCase()}-${p.newId} [${p.status}] min=${p.min} slip=${p.slip}¢  ${book} meta=${meta}`,
    );
    for (const n of p.notes) console.log(`   note: ${n}`);
  }

  if (!APPLY) {
    console.log('\nDRY RUN - nothing written. Stop the bot, then re-run with --apply.');
    process.exit(0);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = `${DB_PATH}.pre-env-paper-migrate-${stamp}`;
  copyFileSync(DB_PATH, backup);
  for (const suf of ['-wal', '-shm']) {
    if (existsSync(DB_PATH + suf)) copyFileSync(DB_PATH + suf, backup + suf);
  }
  console.log(`\nbacked up DB → ${backup}`);

  const now = Date.now();
  db.transaction(() => {
    for (const p of plan) {
      const occupied = TABLES.some((t) => count(t, p.newId) > 0) || presentMeta(p.newId).length > 0;
      if (occupied) throw new Error(`auto slot ${p.newId} is not empty`);

      db.prepare(
        `INSERT INTO auto_bots (id, category, wallet, label, min_copy_usd, max_slippage_cents, status, reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        p.newId,
        p.category,
        p.wallet,
        p.label,
        p.min,
        p.slip,
        p.status,
        `migrated from .env slot ${p.id} on ${new Date(now).toISOString().slice(0, 10)}`,
        now,
        now,
      );

      for (const t of TABLES) {
        db.prepare(`UPDATE ${t} SET bot = ? WHERE bot = ?`).run(p.newId, p.id);
      }
      const fromKeys = metaKeys(p.id);
      const toKeys = metaKeys(p.newId);
      fromKeys.forEach((k, i) => db.prepare('UPDATE meta SET k = ? WHERE k = ?').run(toKeys[i], k));
      // Registry status owns on/off for autos; keep module flag in sync.
      // '1' / '0' as setModuleEnabled writes them: isModuleEnabled reads
      // anything else as off, and 'true' here froze 16 active bots from
      // 2026-11-12 to 11-14 (see Store.migrateModuleFlags).
      db.prepare(
        `INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
      ).run(`module_copy${p.newId}`, p.status === 'active' ? '1' : '0');

      db.prepare(
        'INSERT INTO registry_events (at, bot, wallet, action, detail, actor) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(
        now,
        p.newId,
        p.wallet,
        'added',
        `migrated from .env #${p.id} · min ${p.min} / ${p.slip}¢ · ${p.status}`,
        'migrate-env-paper-to-auto',
      );
    }

    const max = (db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM copy_positions').get() as { m: number }).m;
    db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(
      RESYNC_CURSOR_KEY,
      String(max + 1),
    );
  })();

  console.log('\nwritten. Mapping:');
  for (const p of plan) console.log(`  ${p.id} → ${p.newId} ${p.label}`);
  console.log('\nNext: remove those COPY<N>_* blocks from apps/bot/.env (keep live + shared).');
} finally {
  db.close();
}
