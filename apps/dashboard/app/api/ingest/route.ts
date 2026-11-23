/**
 * Where the bot's snapshots land.
 *
 * The bot posts here every couple of minutes from its VPS. This is the only
 * write path in the whole dashboard, and it is idempotent: a snapshot replaces
 * bot state and the daily series, and upserts trades by key, so a retry
 * after a network failure changes nothing.
 */
import { NextResponse } from 'next/server';
import { settleCommands, takeOpenCommands } from '@/lib/commands';
import { applyPendingLiveFavs, type Registry } from '@/lib/registry';
import { reviewIds, storeReviews } from '@/lib/reviews';
import { DECISION_KEEP_DAYS, ensureSchema, sql, storeDecisions } from '@/lib/db';
import { notifyNewTrades } from '@/lib/push';
import { storeTargetPnl, targetPnlWallets } from '@/lib/target-pnl';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface IncomingPosition {
  tokenId: string; outcome: string; title: string; eventSlug: string;
  shares: number; cost: number; entryPrice: number; mark: number | null; unrealized: number;
  /** Best bid / ask; absent from bots older than 2026-11-23. */
  bid?: number | null; ask?: number | null;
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
  /** The market's category ('' unknown), which picks a two-portfolio wallet's portfolio; from 2026-11-16. */
  category?: string;
}
interface Incoming {
  at: number; timezone: string; bots: IncomingBot[]; trades: IncomingTrade[];
  /** Decisions since the last accepted push; absent from bots older than 2026-11-06. */
  decisions?: unknown;
  /** The bot's settlement sweep schedule; absent from bots older than 2026-10-22. */
  settle?: { lastAt: number; nextAt: number; intervalMs: number };
  /** The registry (automatic bots, event log, control queue, latest review); from 2026-10-28. Shown on /pipeline. */
  registry?: unknown;
  /** Whole weekly review reports this dashboard lacks, one per push (lib/reviews.ts). */
  reviews?: unknown;
  /** Every outside service's usage, from the bot's meters (lib/apis.ts); from 2026-11-03. Shown on /apis. */
  apis?: unknown;
  /** Copied wallets' settled P&L by category and day (lib/target-pnl.ts); from 2026-11-17. */
  targetPnl?: unknown;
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
  // route writes a row per bot, its whole daily series (365 days), and a row
  // per recent trade. `db.transaction([...])` submits a whole array over a
  // single connection, which is the difference between "scales with bots" and
  // "does not". Grouped rather than one giant batch so a large snapshot cannot
  // build a request bigger than the driver will send; at four statements a bot
  // the bot writes of a normal snapshot fit one group, so they land atomically.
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

    // Replace this bot's daily window: upsert every day it sent in ONE statement,
    // then drop the days it no longer sends (after a paper reset the series is
    // empty; without the delete old days would keep showing on the chart and
    // inflate Edge / staked / entries). Was a DELETE plus one INSERT per day -
    // 365 a bot, ~8,000 a push - and two overlapping pushes then hit the
    // (bot, day) key with a 500 every 10 minutes (2026-10-22). An upsert cannot
    // collide, and four statements a bot keep a whole snapshot in one batch.
    // One row per day: a repeated day (a DST fall-back in the bot's TIMEZONE
    // steps two dates onto one) would make the upsert touch a row twice and fail.
    // Kept, not summed: the bot fills both copies from the same day bucket, so
    // adding them would double that day.
    const byDay = new Map<string, { day: string; realized: number; entries: number; spent: number }>();
    for (const d of b.daily ?? []) if (!byDay.has(d.day)) byDay.set(d.day, { ...d });
    const daily = [...byDay.values()];
    const days = daily.map((d) => d.day);
    botWrites.push(db`
      INSERT INTO bot_daily (bot, day, realized, entries, spent)
      SELECT ${b.id}, t.day, t.realized, t.entries, t.spent
        FROM unnest(${days}::date[], ${daily.map((d) => d.realized)}::float8[],
                    ${daily.map((d) => d.entries)}::int[], ${daily.map((d) => d.spent)}::float8[])
             AS t(day, realized, entries, spent)
      ON CONFLICT (bot, day) DO UPDATE SET
        realized = EXCLUDED.realized, entries = EXCLUDED.entries, spent = EXCLUDED.spent`);
    botWrites.push(db`DELETE FROM bot_daily WHERE bot = ${b.id} AND day <> ALL(${days}::date[])`);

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
    botWrites.push(db`DELETE FROM decisions WHERE bot <> ALL(${ids}::int[])`);
  }
  botWrites.push(db`DELETE FROM decisions WHERE decided_at < now() - make_interval(days => ${DECISION_KEEP_DAYS})`);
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
        event_slug, price, usd, shares, source_wallet, detail, fee, category)
      VALUES (${t.key}, ${new Date(t.at).toISOString()}, ${t.bot}, ${t.label}, ${t.paper},
        ${t.side}, ${t.status}, ${t.outcome}, ${t.title}, ${t.eventSlug ?? ''}, ${t.price},
        ${t.usd}, ${t.shares}, ${t.sourceWallet ?? ''}, ${t.detail ?? ''}, ${Number(t.fee) || 0},
        ${typeof t.category === 'string' ? t.category : ''})
      ON CONFLICT (key) DO UPDATE SET
        status = EXCLUDED.status, price = EXCLUDED.price, usd = EXCLUDED.usd,
        shares = EXCLUDED.shares, detail = EXCLUDED.detail, fee = EXCLUDED.fee,
        -- The resync after 2026-11-16 re-sends old rows with their category;
        -- a push that names none never blanks one already known.
        category = CASE WHEN EXCLUDED.category <> '' THEN EXCLUDED.category ELSE trades.category END,
        -- A slot renumbered on the bot (slot-admin move) re-sends its rows
        -- under the new number; without these they stay filed under the old.
        bot = EXCLUDED.bot, label = EXCLUDED.label`,
    ),
  );

  // Never fails the push: these feed the target cards, not the trading figures.
  let decisions = 0;
  try {
    decisions = await storeDecisions(body.decisions);
  } catch (err) {
    console.error('ingest: decisions not stored', err);
  }

  // Also replaced whole: the bot keeps the counts, this is its latest view.
  if (body.apis) {
    await db`
      INSERT INTO meta (k, v) VALUES ('api_usage', ${JSON.stringify(body.apis)})
      ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`;
  }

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

  // Commands queued on the dashboard ride this reply - the bot never listens on
  // a port. Settled first from what its registry says it did with them.
  // Registry is saved after settle so an in-flight live_fav is not wiped by a
  // snapshot that still carries the old fav (stars flickered back on click).
  let commands: Awaited<ReturnType<typeof takeOpenCommands>> = [];
  try {
    const reg = body.registry as (Registry & { controls?: Array<{ status: string; result: string; payload?: Record<string, unknown> }> }) | undefined;
    if (reg?.controls) await settleCommands(reg.controls);
    if (reg) {
      await applyPendingLiveFavs(reg);
      await db`
        INSERT INTO meta (k, v) VALUES ('registry', ${JSON.stringify(reg)})
        ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`;
    }
    commands = await takeOpenCommands();
  } catch {
    commands = [];
    // Still store a raw registry if settle/merge failed - better stale than blank.
    if (body.registry) {
      try {
        await db`
          INSERT INTO meta (k, v) VALUES ('registry', ${JSON.stringify(body.registry)})
          ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`;
      } catch {
        /* already logged path */
      }
    }
  }

  // The review history: keep what came, and say what is held so the bot sends
  // the rest. Never fails the push - the history is not trading data.
  let reviews: string[] | undefined;
  try {
    await storeReviews(body.reviews);
    reviews = await reviewIds();
  } catch {
    reviews = undefined;
  }

  // Target P&L history, the same way: keep what came, say which wallets are
  // held so the bot re-sends any this store lost. Never fails the push.
  let targetPnl: { wallets: string[] } | undefined;
  try {
    await storeTargetPnl(body.targetPnl);
    targetPnl = { wallets: await targetPnlWallets() };
  } catch (err) {
    console.error('ingest: target P&L not stored', err);
    targetPnl = undefined;
  }

  return NextResponse.json({ ok: true, bots: body.bots.length, trades: body.trades?.length ?? 0, decisions, fresh: fresh.length, notified, commands, reviews, targetPnl });
}
