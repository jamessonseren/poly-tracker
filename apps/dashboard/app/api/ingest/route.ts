/**
 * Where the bot's snapshots land.
 *
 * The bot posts here every couple of minutes from its VPS. This is the only
 * write path in the whole dashboard, and it is idempotent: a snapshot replaces
 * bot state, upserts the daily series and upserts trades by key, so a retry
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
}
interface IncomingBot {
  id: number; label: string; paper: boolean; enabled: boolean; mode: string;
  wallets: string[]; sizeUsd: number; minCopyUsd: number; maxSlippageCents: number;
  maxOpenPositions: number; balance: number; equity: number; startBalance: number;
  realized: number; unrealized: number; totalPnl: number; openPositions: number;
  liveCash: number | null; positions: IncomingPosition[];
  daily: Array<{ day: string; realized: number; entries: number; spent: number }>;
}
interface IncomingTrade {
  key: string; at: number; bot: number; label: string; paper: boolean; side: string;
  status: string; outcome: string; title: string; eventSlug: string; price: number;
  usd: number; shares: number; sourceWallet: string; detail: string;
}
interface Incoming {
  at: number; timezone: string; bots: IncomingBot[]; trades: IncomingTrade[];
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

  for (const b of body.bots) {
    await db`
      INSERT INTO bot_state (bot, label, paper, enabled, mode, wallets, size_usd, min_copy_usd,
        max_slippage_cents, max_open_positions, balance, equity, start_balance, realized,
        unrealized, total_pnl, open_positions, live_cash, positions, updated_at)
      VALUES (${b.id}, ${b.label}, ${b.paper}, ${b.enabled}, ${b.mode},
        ${JSON.stringify(b.wallets ?? [])}, ${b.sizeUsd}, ${b.minCopyUsd}, ${b.maxSlippageCents},
        ${b.maxOpenPositions}, ${b.balance}, ${b.equity}, ${b.startBalance}, ${b.realized},
        ${b.unrealized}, ${b.totalPnl}, ${b.openPositions}, ${b.liveCash},
        ${JSON.stringify(b.positions ?? [])}, ${at})
      ON CONFLICT (bot) DO UPDATE SET
        label = EXCLUDED.label, paper = EXCLUDED.paper, enabled = EXCLUDED.enabled,
        mode = EXCLUDED.mode, wallets = EXCLUDED.wallets, size_usd = EXCLUDED.size_usd,
        min_copy_usd = EXCLUDED.min_copy_usd, max_slippage_cents = EXCLUDED.max_slippage_cents,
        max_open_positions = EXCLUDED.max_open_positions, balance = EXCLUDED.balance,
        equity = EXCLUDED.equity, start_balance = EXCLUDED.start_balance,
        realized = EXCLUDED.realized, unrealized = EXCLUDED.unrealized,
        total_pnl = EXCLUDED.total_pnl, open_positions = EXCLUDED.open_positions,
        live_cash = EXCLUDED.live_cash, positions = EXCLUDED.positions,
        updated_at = EXCLUDED.updated_at`;

    // The bot rebuilds the whole window each time, so an upsert also repairs
    // any day whose figures changed after a late settlement.
    for (const d of b.daily ?? []) {
      await db`
        INSERT INTO bot_daily (bot, day, realized, entries, spent)
        VALUES (${b.id}, ${d.day}, ${d.realized}, ${d.entries}, ${d.spent})
        ON CONFLICT (bot, day) DO UPDATE SET
          realized = EXCLUDED.realized, entries = EXCLUDED.entries, spent = EXCLUDED.spent`;
    }
  }

  // Which of these trades we had not already seen. Computed BEFORE the insert,
  // because that set is exactly what is worth a notification.
  const keys = (body.trades ?? []).map((t) => t.key);
  let fresh: IncomingTrade[] = [];
  if (keys.length > 0) {
    const known = (await db`SELECT key FROM trades WHERE key = ANY(${keys})`) as unknown as Array<{ key: string }>;
    const seen = new Set(known.map((k) => k.key));
    fresh = body.trades.filter((t) => !seen.has(t.key));
  }

  for (const t of body.trades ?? []) {
    await db`
      INSERT INTO trades (key, at, bot, label, paper, side, status, outcome, title,
        event_slug, price, usd, shares, source_wallet, detail)
      VALUES (${t.key}, ${new Date(t.at).toISOString()}, ${t.bot}, ${t.label}, ${t.paper},
        ${t.side}, ${t.status}, ${t.outcome}, ${t.title}, ${t.eventSlug ?? ''}, ${t.price},
        ${t.usd}, ${t.shares}, ${t.sourceWallet ?? ''}, ${t.detail ?? ''})
      ON CONFLICT (key) DO UPDATE SET
        status = EXCLUDED.status, price = EXCLUDED.price, usd = EXCLUDED.usd,
        shares = EXCLUDED.shares, detail = EXCLUDED.detail`;
  }

  await db`
    INSERT INTO meta (k, v) VALUES ('last_snapshot', ${JSON.stringify({ at: body.at, timezone: body.timezone, bots: body.bots.length })})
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
