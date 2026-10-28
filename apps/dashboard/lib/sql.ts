/**
 * SQL tagged-template client used by the dashboard.
 *
 * - Neon HTTP (`*.neon.tech`) — Vercel production
 * - `pg` TCP — any normal Postgres (local install, Railway, …)
 * - PGlite — embedded Postgres files under apps/dashboard/data/ (local, no server)
 *
 * Matches Neon's shape: `await sql\`…\`` returns rows, and
 * `sql.transaction([sql\`…\`, …])` runs a batch atomically (ingest).
 */
import { neon } from '@neondatabase/serverless';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

export type SqlRows = Record<string, unknown>[];

export interface Sql {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<SqlRows> & {
    /** Present on lazy queries so transaction() can run them without double-firing. */
    __query?: { text: string; params: unknown[] };
  };
  transaction(queries: Array<PromiseLike<SqlRows> & { __query?: { text: string; params: unknown[] } }>): Promise<void>;
}

let cached: Sql | null = null;
let pglite: PGlite | null = null;
let pool: pg.Pool | null = null;

export function sql(): Sql {
  const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
  if (!url) {
    throw new Error(
      'DATABASE_URL is not set — use pglite (local), a Postgres URL, or a Neon URL',
    );
  }
  cached ??= createSql(url);
  return cached;
}

/** Test helper / hot-reload: drop cached clients. */
export async function resetSql(): Promise<void> {
  cached = null;
  if (pool) {
    await pool.end().catch(() => undefined);
    pool = null;
  }
  if (pglite) {
    await pglite.close().catch(() => undefined);
    pglite = null;
  }
}

function createSql(url: string): Sql {
  const kind = detectDriver(url);
  if (kind === 'neon') return neon(url) as unknown as Sql;
  if (kind === 'pglite') return createPgliteSql(pglitePath(url));
  return createPgSql(url);
}

function detectDriver(url: string): 'neon' | 'pg' | 'pglite' {
  const forced = (process.env.DATABASE_DRIVER ?? '').toLowerCase();
  if (forced === 'neon' || forced === 'pg' || forced === 'pglite') return forced;
  if (/^pglite:/i.test(url) || url.toLowerCase() === 'pglite') return 'pglite';
  try {
    const host = new URL(url).hostname;
    if (/\.neon\.tech$/i.test(host) || host.includes('neon')) return 'neon';
  } catch {
    /* fall through */
  }
  return 'pg';
}

function pglitePath(url: string): string {
  // pglite | pglite:./data/dashboard | pglite:///abs/path
  if (url.toLowerCase() === 'pglite') {
    return path.join(process.cwd(), 'data', 'dashboard');
  }
  const rest = url.replace(/^pglite:/i, '');
  if (!rest || rest === '//') return path.join(process.cwd(), 'data', 'dashboard');
  if (rest.startsWith('///')) return rest.slice(2); // pglite:///C:/...
  if (rest.startsWith('//')) {
    const u = rest.slice(2);
    return path.isAbsolute(u) ? u : path.join(process.cwd(), u);
  }
  return path.isAbsolute(rest) ? rest : path.join(process.cwd(), rest);
}

function buildQuery(strings: TemplateStringsArray, values: unknown[]): { text: string; params: unknown[] } {
  let text = '';
  const params: unknown[] = [];
  for (let i = 0; i < strings.length; i++) {
    text += strings[i];
    if (i < values.length) {
      params.push(values[i]);
      text += `$${params.length}`;
    }
  }
  return { text, params };
}

function createLazy(
  exec: (text: string, params: unknown[]) => Promise<SqlRows>,
): Sql {
  // Lazy, as Neon's driver is: a query runs when it is awaited (or put through
  // Promise.all), or once inside transaction() - never both. Until 2026-10-28
  // it ran the moment it was built, so every query queued for a transaction
  // ran twice: once on its own, then again inside BEGIN/COMMIT. Harmless for
  // the ingest's idempotent upserts, but double the work on every push, and a
  // plain INSERT would have been written twice.
  const tag = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const q = buildQuery(strings, values);
    let run: Promise<SqlRows> | null = null;
    const go = (): Promise<SqlRows> => (run ??= exec(q.text, q.params));
    const lazy = {
      __query: q,
      then: <A = SqlRows, B = never>(ok?: ((v: SqlRows) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null) =>
        go().then(ok, bad),
      catch: <B = never>(bad?: ((e: unknown) => B | PromiseLike<B>) | null) => go().catch(bad),
      finally: (f?: (() => void) | null) => go().finally(f),
      [Symbol.toStringTag]: 'Promise',
    };
    return lazy as unknown as Promise<SqlRows> & { __query?: { text: string; params: unknown[] } };
  }) as Sql;

  tag.transaction = async (queries) => {
    // Collect query payloads first — do not await the promises (that would run
    // them on the pool outside the transaction).
    const planned = queries.map((q) => {
      const meta = q.__query;
      if (!meta) {
        throw new Error('sql.transaction expects queries built with sql`…`');
      }
      return meta;
    });
    await runTransaction(exec, planned);
  };

  return tag;
}

async function runTransaction(
  exec: (text: string, params: unknown[]) => Promise<SqlRows>,
  planned: Array<{ text: string; params: unknown[] }>,
): Promise<void> {
  // Default path used by PGlite (single connection): BEGIN/COMMIT around exec.
  // pg overrides via createPgSql with a dedicated client.
  await exec('BEGIN', []);
  try {
    for (const q of planned) await exec(q.text, q.params);
    await exec('COMMIT', []);
  } catch (err) {
    try {
      await exec('ROLLBACK', []);
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function createPgSql(url: string): Sql {
  pool ??= new pg.Pool({ connectionString: url, max: 10 });
  const p = pool;

  const exec = async (text: string, params: unknown[]): Promise<SqlRows> => {
    const r = await p.query(text, params);
    return r.rows as SqlRows;
  };

  const tag = createLazy(exec);
  tag.transaction = async (queries) => {
    const planned = queries.map((q) => {
      const meta = q.__query;
      if (!meta) throw new Error('sql.transaction expects queries built with sql`…`');
      return meta;
    });
    const client = await p.connect();
    try {
      await client.query('BEGIN');
      for (const q of planned) await client.query(q.text, q.params);
      await client.query('COMMIT');
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw err;
    } finally {
      client.release();
    }
  };
  return tag;
}

function createPgliteSql(dataDir: string): Sql {
  fs.mkdirSync(dataDir, { recursive: true });
  // PGlite is async to open; warm it on first query.
  let ready: Promise<PGlite> | null = null;
  const get = (): Promise<PGlite> => {
    ready ??= (async () => {
      pglite ??= new PGlite(dataDir);
      await pglite.ready;
      return pglite;
    })();
    return ready;
  };

  const exec = async (text: string, params: unknown[]): Promise<SqlRows> => {
    const db = await get();
    const r = await db.query(text, params);
    return (r.rows ?? []) as SqlRows;
  };

  const tag = createLazy(exec);
  tag.transaction = async (queries) => {
    const planned = queries.map((q) => {
      const meta = q.__query;
      if (!meta) throw new Error('sql.transaction expects queries built with sql`…`');
      return meta;
    });
    const db = await get();
    await db.transaction(async (tx) => {
      for (const q of planned) await tx.query(q.text, q.params);
    });
  };
  return tag;
}
