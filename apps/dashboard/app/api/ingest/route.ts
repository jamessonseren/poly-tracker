/**
 * Where the bot's snapshots land.
 *
 * The bot posts here every couple of minutes from its VPS. This is the only
 * write path in the whole dashboard, and it is idempotent: a snapshot replaces
 * bot state and the daily series, and upserts trades by key, so a retry
 * after a network failure changes nothing.
 */
import { NextResponse } from 'next/server';
import { ensureSchema, sql } from '@/lib/db';
import { notifyNewTrades } from '@/lib/push';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface IncomingPosition {
  tokenId: string; outcome: string; title: string; eventSlug: string;
  shares: number; cost: number; entryPrice: number; mark: number | null; unrealized: number;
  gameStartMs?: number;
}
interface IncomingBot {
  id: number; label: string; paper: boolean; enabled: boolean; mode: string;
  wallets: string[]; sizeUsd: number; minCopyUsd: number; maxSlippageCents: number;
  maxOpenPositions: number; balance: number; equity: number; startBalance: number;
  realized: number; unrealized: number; totalPnl: number; openPositions: number;
  runStartedAt: number | null;
  liveCash: number | null; positions: IncomingPosition[];
  deferred?: IncomingDeferred[];
  /** Per-target gates and results; absent from bots older than the column. */
  targets?: unknown[];
  /** Bot-wide rails; absent from bots older than 2026-10-22. */
  rails?: unknown;
  daily: Array<{ day: string; realized: number; entries: number; spent: number }>;
}
interface IncomingDeferred {
  tokenId: string; outcome: string; title: string; eventSlug: string;
  sourcePrice: number; sourceWallet: string; queuedAt: number; readyAt: number; gameStartMs: number;
}
interface IncomingTrade {
  key: string; at: number; bot: number; label: string; paper: boolean; side: string;
  status: string; outcome: string; title: string; eventSlug: string; price: number;
  usd: number; shares: number; sourceWallet: string; detail: string;
  /** Taker fee in dollars. Absent from bots older than the fee column. */
  fee?: number;
}
interface Incoming {
  at: number; timezone: string; bots: IncomingBot[]; trades: IncomingTrade[];
  /** The bot's settlement sweep schedule; absent from bots older than 2026-10-22. */
  settle?: { lastAt: number; nextAt: number; intervalMs: number };
}

/**
 * Constant-time-ish comparison. The secret is short and the endpoint is not
 * rate-limited by anything else, so leaking length or a prefix through timing
 * is not worth the risk of `===`.
 */
function secretOk(header: string | null): boolean {
  const expected = process.env.DASHBOARD_SECRET ?? '';
  if (!expected) return false;
  const given = (header ?? '').replace(/^Bearer\s+/i, '');
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export async function POST(req: Request): Promise<NextResponse> {
  if (!secretOk(req.headers.get('authorization'))) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  let body: Incoming;
  try {
    body = (await req.json()) as Incoming;
  } catch {
    return NextResponse.json({ error: 'invalid json' }, { status: 400 });
  }
  if (!Array.isArray(body.bots)) {
    return NextResponse.json({ error: 'bots[] is required' }, { status: 400 });
  }

  await ensureSchema();
  const db = sql();
  const at = new Date(body.at || Date.now()).toISOString();

  // Every write below is queued and sent as ONE batched request per group.
  //
  // Neon's HTTP driver makes each `await db\`...\`` its own round trip, and this
  // route writes a row per bot, a row per bot per day of the 45-day window, and
  // a row per recent trade: at eighteen bots that is ~950 sequential round
  // trips for one snapshot, against the bot's 15s timeout and the platform's
  // function limit. `db.transaction([...])` submits a whole array over a single
  // connection, which is the difference between "scales with bots" and "does
  // not". Grouped rather than one giant batch so a large snapshot cannot build
  // a request bigger than the driver will send.
  const BATCH = 250;
  type Queued = Extract<Parameters<typeof db.transaction>[0], readonly unknown[]>[number];
  const run = async (queries: Queued[]): Promise<void> => {
    for (let i = 0; i < queries.length; i += BATCH) {
      await db.transaction(queries.slice(i, i + BATCH));
    }
  };

  const botWrites: Queued[] = [];
  for (const b of body.bots) {
    botWrites.push(db`
      INSERT INTO bot_state (bot, label, paper, enabled, mode, wallets, size_usd, min_copy_usd,
        max_slippage_cents, max_open_positions, balance, equity, start_balance, realized,
        unrealized, total_pnl, open_positions, run_started_at, live_cash, positions, deferred, targets, rails, updated_at)
      VALUES (${b.id}, ${b.label}, ${b.paper}, ${b.enabled}, ${b.mode},
        ${JSON.stringify(b.wallets ?? [])}, ${b.sizeUsd}, ${b.minCopyUsd}, ${b.maxSlippageCents},
        ${b.maxOpenPositions}, ${b.balance}, ${b.equity}, ${b.startBalance}, ${b.realized},
        ${b.unrealized}, ${b.totalPnl}, ${b.openPositions},
        ${b.runStartedAt ? new Date(b.runStartedAt).toISOString() : null},
        ${b.liveCash},
        ${JSON.stringify(b.positions ?? [])},
        ${JSON.stringify(b.deferred ?? [])}, ${JSON.stringify(b.targets ?? [])}, ${b.rails ? JSON.stringify(b.rails) : null}, ${at})
      ON CONFLICT (bot) DO UPDATE SET
        label = EXCLUDED.label, paper = EXCLUDED.paper, enabled = EXCLUDED.enabled,
        mode = EXCLUDED.mode, wallets = EXCLUDED.wallets, size_usd = EXCLUDED.size_usd,
        min_copy_usd = EXCLUDED.min_copy_usd, max_slippage_cents = EXCLUDED.max_slippage_cents,
        max_open_positions = EXCLUDED.max_open_positions, balance = EXCLUDED.balance,
        equity = EXCLUDED.equity, start_balance = EXCLUDED.start_balance,
        realized = EXCLUDED.realized, unrealized = EXCLUDED.unrealized,
        total_pnl = EXCLUDED.total_pnl, open_positions = EXCLUDED.open_positions,
        run_started_at = EXCLUDED.run_started_at,
        live_cash = EXCLUDED.live_cash, positions = EXCLUDED.positions,
        deferred = EXCLUDED.deferred,
        targets = EXCLUDED.targets,
        rails = EXCLUDED.rails,
        updated_at = EXCLUDED.updated_at`);

    // Replace this bot's daily window rather than only upserting. After a paper
    // reset the bot sends an empty series; without the delete, old days would
    // keep showing on the chart (and inflate Edge / staked / entries).
    botWrites.push(db`DELETE FROM bot_daily WHERE bot = ${b.id}`);
    for (const d of b.daily ?? []) {
      botWrites.push(db`
        INSERT INTO bot_daily (bot, day, realized, entries, spent)
        VALUES (${b.id}, ${d.day}, ${d.realized}, ${d.entries}, ${d.spent})`);
    }

    // Paper reset drops every local trade row. Drop the dashboard copy of the
    // previous run so trade history, win rate inputs and P&L charts match.
    if (b.paper && b.runStartedAt) {
      botWrites.push(db`
        DELETE FROM trades
         WHERE bot = ${b.id} AND paper = true
           AND at < ${new Date(b.runStartedAt).toISOString()}`);
    }
  }

  // A slot removed from the bot's .env is gone, not paused: the snapshot lists
  // every configured slot, enabled or not, so anything missing from it is
  // pruned rather than left on the overview with a frozen last state. An empty
  // snapshot prunes nothing - that is a bot with no slots configured, or a
  // misfire, and must not wipe the dashboard.
  const ids = body.bots.map((b) => b.id);
  if (ids.length > 0) {
    botWrites.push(db`DELETE FROM bot_state WHERE bot <> ALL(${ids}::int[])`);
    botWrites.push(db`DELETE FROM bot_daily WHERE bot <> ALL(${ids}::int[])`);
    botWrites.push(db`DELETE FROM trades WHERE bot <> ALL(${ids}::int[])`);
  }
  await run(botWrites);

  // Which of these trades we had not already seen. Computed BEFORE the insert,
  // because that set is exactly what is worth a notification.
  const keys = (body.trades ?? []).map((t) => t.key);
  let fresh: IncomingTrade[] = [];
  if (keys.length > 0) {
    const known = (await db`SELECT key FROM trades WHERE key = ANY(${keys})`) as unknown as Array<{ key: string }>;
    const seen = new Set(known.map((k) => k.key));
    fresh = body.trades.filter((t) => !seen.has(t.key));
  }

  await run(
    (body.trades ?? []).map(
      (t) => db`
      INSERT INTO trades (key, at, bot, label, paper, side, status, outcome, title,
        event_slug, price, usd, shares, source_wallet, detail, fee)
      VALUES (${t.key}, ${new Date(t.at).toISOString()}, ${t.bot}, ${t.label}, ${t.paper},
        ${t.side}, ${t.status}, ${t.outcome}, ${t.title}, ${t.eventSlug ?? ''}, ${t.price},
        ${t.usd}, ${t.shares}, ${t.sourceWallet ?? ''}, ${t.detail ?? ''}, ${Number(t.fee) || 0})
      ON CONFLICT (key) DO UPDATE SET
        status = EXCLUDED.status, price = EXCLUDED.price, usd = EXCLUDED.usd,
        shares = EXCLUDED.shares, detail = EXCLUDED.detail, fee = EXCLUDED.fee,
        -- A slot renumbered on the bot (slot-admin move) re-sends its rows
        -- under the new number; without these they stay filed under the old.
        bot = EXCLUDED.bot, label = EXCLUDED.label`,
    ),
  );

  await db`
    INSERT INTO meta (k, v) VALUES ('last_snapshot', ${JSON.stringify({ at: body.at, timezone: body.timezone, bots: body.bots.length, settle: body.settle ?? null })})
    ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`;

  // Notifications must never make ingest fail - a snapshot that was stored is
  // stored, whether or not anyone's phone heard about it.
  let notified = 0;
  try {
    notified = await notifyNewTrades(fresh);
  } catch {
    notified = 0;
  }

  return NextResponse.json({ ok: true, bots: body.bots.length, trades: body.trades?.length ?? 0, fresh: fresh.length, notified });
}
