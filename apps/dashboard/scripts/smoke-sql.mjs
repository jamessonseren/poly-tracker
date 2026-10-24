import { config } from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
config({ path: path.join(root, '..', '.env') });

process.env.DATABASE_URL ??= 'pglite:./data/dashboard';

const { ensureSchema, sql } = await import('../lib/db.ts');
await ensureSchema();
const db = sql();
const rows = await db`SELECT COUNT(*)::int AS n FROM bot_state`;
console.log('bot_state rows', rows);
await db`INSERT INTO meta (k, v) VALUES (${'smoke'}, ${JSON.stringify({ ok: true })})
  ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`;
const meta = await db`SELECT v FROM meta WHERE k = ${'smoke'}`;
console.log('meta', meta);
console.log('ok');
