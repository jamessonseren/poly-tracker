/**
 * The dashboard's part of the daily backup (apps/bot/src/scripts/backup.ts).
 *
 * Only the tables nothing else can rebuild are carried: the logins
 * (auth_users), the phones signed up for alerts (push_subscriptions) and the
 * history of commands queued here (commands), and the Wallets page's list
 * (watch_wallets, since 2026-11-14; an export without it still loads).
 * Everything else - trades, bot
 * state, the daily series, meta, reviews - is the bot's, and the bot sends it
 * again once its resync cursor is set. Measured 2026-11-04: the PGlite store
 * was 3.3 GB on disk (2.0 GB of it write-ahead log, 243 MB of tables, mostly
 * trades); these tables are a few KB.
 *
 * GET exports them, POST loads an export back. Both take the bot's bearer
 * token (DASHBOARD_SECRET). POST can write a login, which that token cannot do
 * otherwise, so it is refused unless the dashboard was started with
 * BACKUP_RESTORE_OPEN=1 - set it for the restore, then take it out.
 */
import { NextResponse } from 'next/server';
import { ensureAuthSchema } from '@/lib/auth';
import { botSecretOk, ensureCommandsSchema } from '@/lib/commands';
import { ensureSchema, sql } from '@/lib/db';
import { ensureWatchSchema } from '@/lib/wallet-watch-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface CoreTables {
  auth_users: unknown[];
  push_subscriptions: unknown[];
  commands: unknown[];
  watch_wallets?: unknown[];
}

async function ready(): Promise<void> {
  await Promise.all([ensureSchema(), ensureAuthSchema(), ensureCommandsSchema(), ensureWatchSchema()]);
}

export async function GET(req: Request): Promise<NextResponse> {
  if (!botSecretOk(req.headers.get('authorization'))) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  await ready();
  const db = sql();
  const [authUsers, pushSubscriptions, commands, watchWallets] = await Promise.all([
    db`SELECT * FROM auth_users ORDER BY username`,
    db`SELECT * FROM push_subscriptions ORDER BY created_at`,
    db`SELECT * FROM commands ORDER BY id`,
    db`SELECT * FROM watch_wallets ORDER BY added_at, address`,
  ]);
  const tables: CoreTables = { auth_users: authUsers, push_subscriptions: pushSubscriptions, commands, watch_wallets: watchWallets };
  return NextResponse.json({ at: Date.now(), tables });
}

export async function POST(req: Request): Promise<NextResponse> {
  if (!botSecretOk(req.headers.get('authorization'))) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (process.env.BACKUP_RESTORE_OPEN !== '1') {
    return NextResponse.json({ error: 'restore is closed: start the dashboard with BACKUP_RESTORE_OPEN=1' }, { status: 403 });
  }
  const body = (await req.json().catch(() => null)) as { tables?: Partial<CoreTables> } | null;
  const t = body?.tables;
  if (!t || !Array.isArray(t.auth_users) || !Array.isArray(t.push_subscriptions) || !Array.isArray(t.commands)) {
    return NextResponse.json({ error: 'expected { tables: { auth_users, push_subscriptions, commands } }' }, { status: 400 });
  }
  const watch = Array.isArray(t.watch_wallets) ? t.watch_wallets : [];
  await ready();
  const db = sql();
  // jsonb_populate_recordset matches columns by name, so no column name from
  // the file ever reaches the SQL text. The backed-up login wins over one the
  // fresh store seeded from DASHBOARD_ADMIN_*; the rest only fills gaps. A
  // command still open in the export is offered to the bot again, which takes
  // it once by its dash-<id> ref (its database is from the same backup), and
  // one over a day old expires as it would have (lib/commands.ts).
  await db.transaction([
    db`INSERT INTO auth_users SELECT * FROM jsonb_populate_recordset(NULL::auth_users, ${JSON.stringify(t.auth_users)}::jsonb)
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, password_set_at = EXCLUDED.password_set_at`,
    db`INSERT INTO push_subscriptions SELECT * FROM jsonb_populate_recordset(NULL::push_subscriptions, ${JSON.stringify(t.push_subscriptions)}::jsonb)
       ON CONFLICT (endpoint) DO NOTHING`,
    db`INSERT INTO commands SELECT * FROM jsonb_populate_recordset(NULL::commands, ${JSON.stringify(t.commands)}::jsonb)
       ON CONFLICT (id) DO NOTHING`,
    // Restored ids are explicit, so the serial must move past them or the next
    // queued command collides with a restored one.
    db`SELECT setval(pg_get_serial_sequence('commands', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM commands), 1))`,
    db`INSERT INTO watch_wallets SELECT * FROM jsonb_populate_recordset(NULL::watch_wallets, ${JSON.stringify(watch)}::jsonb)
       ON CONFLICT (address) DO NOTHING`,
  ]);
  return NextResponse.json({
    ok: true,
    restored: { auth_users: t.auth_users.length, push_subscriptions: t.push_subscriptions.length, commands: t.commands.length, watch_wallets: watch.length },
  });
}
