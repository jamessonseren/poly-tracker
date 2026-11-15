/**
 * The daily backup: what this host cannot rebuild, in one password-encrypted
 * archive, kept BACKUP_KEEP_DAYS here and in a private GitHub repo's releases.
 * How to restore: docs/BACKUP.md (also inside every archive).
 *
 *   npx tsx src/scripts/backup.ts                  make one now (and upload it)
 *   npx tsx src/scripts/backup.ts --no-upload      local copy only
 *   npx tsx src/scripts/backup.ts --telegram       tell the channel when it fails (pm2 poly-backup)
 *   npx tsx src/scripts/backup.ts restore-dashboard <dashboard-core.json>
 *
 * What goes in, and what does not:
 * - the bot's database, copied online (SQLite's backup API: consistent while
 *   the bot keeps writing, which a file copy of a WAL database is not), then
 *   checked and vacuumed. It is the master copy of every trade.
 * - the dashboard's logins, alert sign-ups and command history, from its
 *   GET /api/backup. Not the rest of the dashboard: the bot sends it all again
 *   (restore-dashboard sets the resync cursor). That store was 3.3 GB on disk
 *   on 2026-11-04, these tables a few KB.
 * - both .env files and docs/reviews.
 * - not .analyze-cache (9.1 GB, refilled from the API, stale after 6 h),
 *   logs, node_modules or build output.
 *
 * The archive is 7-Zip AES-256 with its file names encrypted too (-mhe), so
 * without BACKUP_PASSWORD it shows nothing, not even that it holds a .env.
 * The plaintext staging folder is deleted whatever happens.
 */
import Database from 'better-sqlite3';
import { path7za } from '7zip-bin';
import dotenv from 'dotenv';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupStem, expiredBackups } from '../backup.js';
import { loadConfig } from '../config.js';
import { RESYNC_CURSOR_KEY } from '../dashboard.js';
import { TelegramNotifier } from '../telegram.js';

const BOT_DIR = fileURLToPath(new URL('../../', import.meta.url));
const REPO_DIR = resolve(BOT_DIR, '../..');
dotenv.config({ path: join(BOT_DIR, '.env') });

const argv = process.argv.slice(2);
const TELEGRAM = argv.includes('--telegram');
const NO_UPLOAD = argv.includes('--no-upload');

/** Anyone holding an archive can try passwords offline as fast as they like. */
const MIN_PASSWORD = 16;
const env = (k: string) => (process.env[k] ?? '').trim();
const BACKUP_DIR = resolve(BOT_DIR, env('BACKUP_DIR') || join(REPO_DIR, '..', 'poly-tracker-backups'));
const KEEP_DAYS = Number(env('BACKUP_KEEP_DAYS')) > 0 ? Number(env('BACKUP_KEEP_DAYS')) : 7;
const DB_PATH = resolve(BOT_DIR, env('DB_PATH') || './data/poly-bot.db');
const GH_REPO = env('BACKUP_GITHUB_REPO');
const GH_TOKEN = env('BACKUP_GITHUB_TOKEN');

function mb(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

/** Errors never carry the arguments: one of them is the password. */
function run7z(args: string[], cwd: string): void {
  const r = spawnSync(path7za, args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1_048_576 });
  if (r.status !== 0) {
    throw new Error(`7-Zip '${args[0]}' failed (exit ${r.status ?? r.error?.message}): ${(r.stderr || r.stdout || '').trim().slice(-400)}`);
  }
}

async function dashboard(path: string, init: RequestInit = {}): Promise<Response> {
  const url = env('DASHBOARD_URL').replace(/\/$/, '');
  const secret = env('DASHBOARD_SECRET');
  if (!url || !secret) throw new Error('DASHBOARD_URL / DASHBOARD_SECRET are not set');
  const res = await fetch(`${url}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json', ...init.headers },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`dashboard ${init.method ?? 'GET'} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res;
}

/** Online copy, checked, then vacuumed and switched to a single file. */
async function copyBotDb(dest: string): Promise<void> {
  const src = new Database(DB_PATH, { readonly: true, fileMustExist: true });
  try {
    await src.backup(dest);
  } finally {
    src.close();
  }
  const copy = new Database(dest);
  try {
    const check = copy.pragma('quick_check', { simple: true });
    if (check !== 'ok') throw new Error(`the database copy failed its check: ${String(check)}`);
    copy.pragma('journal_mode = DELETE');
    copy.exec('VACUUM');
  } finally {
    copy.close();
  }
}

// ── GitHub releases ─────────────────────────────────────────────────────────

async function gh(path: string, init: RequestInit = {}, base = 'https://api.github.com'): Promise<unknown> {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${GH_TOKEN}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'poly-tracker-backup',
      ...init.headers,
    },
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) throw new Error(`GitHub ${init.method ?? 'GET'} ${path.split('?')[0]}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res.status === 204 ? null : res.json();
}

interface Release { id: number; tag_name: string }

async function dropRelease(r: Release): Promise<void> {
  await gh(`/repos/${GH_REPO}/releases/${r.id}`, { method: 'DELETE' });
  // A release leaves its tag behind; without this the tags pile up forever.
  await gh(`/repos/${GH_REPO}/git/refs/tags/${encodeURIComponent(r.tag_name)}`, { method: 'DELETE' }).catch(() => undefined);
}

async function upload(file: string, stem: string, now: number): Promise<void> {
  const repo = (await gh(`/repos/${GH_REPO}`)) as { private?: boolean };
  // Encrypted or not, a backup holding the funder key is never put where anyone can download it.
  if (repo.private !== true) throw new Error(`${GH_REPO} is not a private repo: nothing uploaded`);
  const rel = (await gh(`/repos/${GH_REPO}/releases`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tag_name: stem, name: stem, body: 'Encrypted poly-tracker backup (7-Zip AES-256). Restore: docs/BACKUP.md.' }),
  })) as Release;
  try {
    await gh(
      `/repos/${GH_REPO}/releases/${rel.id}/assets?name=${encodeURIComponent(basename(file))}`,
      { method: 'POST', headers: { 'content-type': 'application/x-7z-compressed' }, body: readFileSync(file) },
      'https://uploads.github.com',
    );
  } catch (err) {
    await dropRelease(rel).catch(() => undefined); // no empty release left looking like a backup
    throw err;
  }
  console.log(`uploaded to ${GH_REPO} as release ${stem}`);

  const releases: Release[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = (await gh(`/repos/${GH_REPO}/releases?per_page=100&page=${page}`)) as Release[];
    releases.push(...batch);
    if (batch.length < 100) break;
  }
  const expired = new Set(expiredBackups(releases.map((r) => r.tag_name), now, KEEP_DAYS));
  for (const r of releases) {
    if (!expired.has(r.tag_name)) continue;
    await dropRelease(r);
    console.log(`deleted release ${r.tag_name} (older than ${KEEP_DAYS} days)`);
  }
}

// ── make a backup ───────────────────────────────────────────────────────────

/** Returns what was left out; throws when no archive could be made. */
async function makeBackup(): Promise<string[]> {
  const password = process.env.BACKUP_PASSWORD ?? '';
  if (password.length < MIN_PASSWORD) {
    throw new Error(`BACKUP_PASSWORD must be set in apps/bot/.env, at least ${MIN_PASSWORD} characters`);
  }
  const now = Date.now();
  const stem = backupStem(now);
  const problems: string[] = [];
  mkdirSync(BACKUP_DIR, { recursive: true });
  const stage = mkdtempSync(join(tmpdir(), 'poly-backup-'));
  try {
    await copyBotDb(join(stage, 'poly-bot.db'));

    try {
      const text = await (await dashboard('/api/backup')).text();
      const n = (JSON.parse(text) as { tables: { auth_users: unknown[]; push_subscriptions: unknown[]; commands: unknown[]; watch_wallets?: unknown[] } }).tables;
      writeFileSync(join(stage, 'dashboard-core.json'), text);
      console.log(`dashboard: ${n.auth_users.length} login(s), ${n.push_subscriptions.length} alert sign-up(s), ${n.commands.length} command(s), ${n.watch_wallets?.length ?? 0} watched wallet(s)`);
    } catch (err) {
      problems.push(`dashboard tables left out: ${(err as Error).message}`);
    }

    mkdirSync(join(stage, 'env'));
    for (const [from, to] of [[join(BOT_DIR, '.env'), 'bot.env'], [join(REPO_DIR, 'apps/dashboard/.env'), 'dashboard.env']] as const) {
      if (existsSync(from)) copyFileSync(from, join(stage, 'env', to));
      else problems.push(`${to} left out: ${from} does not exist`);
    }
    const reviews = join(REPO_DIR, 'docs/reviews');
    if (existsSync(reviews)) cpSync(reviews, join(stage, 'reviews'), { recursive: true });
    const guide = join(REPO_DIR, 'docs/BACKUP.md');
    if (existsSync(guide)) copyFileSync(guide, join(stage, 'BACKUP.md'));

    const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_DIR, encoding: 'utf8' }).stdout?.trim() ?? '';
    writeFileSync(
      join(stage, 'manifest.json'),
      JSON.stringify({ madeAt: new Date(now).toISOString(), commit, botDbBytes: statSync(join(stage, 'poly-bot.db')).size, problems }, null, 2),
    );

    // Written under a name the retention never matches, renamed once it tests clean.
    const partial = join(BACKUP_DIR, `.partial-${stem}.7z`);
    const final = join(BACKUP_DIR, `${stem}.7z`);
    rmSync(partial, { force: true });
    run7z(['a', '-t7z', '-mx=9', '-mhe=on', `-p${password}`, '-y', partial, '*'], stage);
    run7z(['t', `-p${password}`, partial], stage);
    renameSync(partial, final);
    console.log(`made ${final} (${mb(statSync(final).size)})`);

    for (const name of expiredBackups(readdirSync(BACKUP_DIR), now, KEEP_DAYS)) {
      unlinkSync(join(BACKUP_DIR, name));
      console.log(`deleted ${name} (older than ${KEEP_DAYS} days)`);
    }

    if (NO_UPLOAD) {
      console.log('--no-upload: local copy only');
    } else if (!GH_REPO || !GH_TOKEN) {
      problems.push('not uploaded: BACKUP_GITHUB_REPO / BACKUP_GITHUB_TOKEN are not set, so the only copy is on this host');
    } else {
      try {
        await upload(final, stem, now);
      } catch (err) {
        problems.push(`not uploaded (the local copy is kept): ${(err as Error).message}`);
      }
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return problems;
}

// ── restore the dashboard's part ────────────────────────────────────────────

/**
 * Loads dashboard-core.json into a dashboard started on an empty store with
 * BACKUP_RESTORE_OPEN=1, then sets the bot's resync cursor so its next pushes
 * carry the whole trade history. Run with the bot stopped: it writes the
 * cursor, and a running bot rewrites it after each push.
 */
async function restoreDashboard(file: string): Promise<void> {
  const text = readFileSync(file, 'utf8');
  JSON.parse(text); // a broken file fails here, not halfway into the dashboard
  const res = await dashboard('/api/backup', { method: 'POST', body: text });
  console.log('dashboard:', JSON.stringify(await res.json()));
  const db = new Database(DB_PATH, { fileMustExist: true });
  try {
    const max = (db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM copy_positions').get() as { m: number }).m;
    db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(RESYNC_CURSOR_KEY, String(max + 1));
  } finally {
    db.close();
  }
  console.log('bot: the whole trade history will be re-sent over the next pushes once it starts');
}

async function alert(text: string): Promise<void> {
  if (!TELEGRAM) return;
  try {
    const cfg = loadConfig();
    await new TelegramNotifier(cfg.telegramBotToken, cfg.telegramChatId, cfg.dryRun).send(text);
  } catch (err) {
    console.error('could not send the Telegram alert', err);
  }
}

async function main(): Promise<void> {
  if (argv[0] === 'restore-dashboard') {
    if (!argv[1]) throw new Error('usage: backup.ts restore-dashboard <dashboard-core.json>');
    await restoreDashboard(argv[1]);
    return;
  }
  let problems: string[];
  try {
    problems = await makeBackup();
  } catch (err) {
    console.error(`backup FAILED: ${(err as Error).message}`);
    await alert(`⚠️ Backup failed, no archive made: ${(err as Error).message}`);
    process.exitCode = 1;
    return;
  }
  if (problems.length > 0) {
    for (const p of problems) console.warn(`warning: ${p}`);
    await alert(`⚠️ Backup made, but:\n${problems.map((p) => `- ${p}`).join('\n')}`);
    process.exitCode = 1;
  }
}

await main();
