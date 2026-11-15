/**
 * The Wallets page's list (table watch_wallets). Dashboard-only: the bot never
 * reads it, so adding a wallet here copies nothing.
 *
 *   POST   { address, label?, since? }  add one wallet (or rename one already listed)
 *   PATCH  { address, label, since }    edit: set the name and the start exactly
 *   DELETE { address }                  take one off the list
 *
 * `since` (epoch ms, or null = from the first trade) is the wallet's start:
 * trades before it are ignored.
 *
 * The middleware already demands a session; this re-reads it for the name the
 * wallet is filed under, and refuses cross-site requests as /api/commands does.
 */
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { SESSION_COOKIE, readSessionToken } from '@/lib/auth';
import { MAX_WATCHED, cleanLabel, parseWatchInput } from '@/lib/wallet-watch';
import { addWatched, forgetPnl, listWatched, removeWatched, updateWatched } from '@/lib/wallet-watch-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ADDRESS = /^0x[0-9a-f]{40}$/;
const MAX_TEXT = 500;

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

type Body = { address?: unknown; label?: unknown; since?: unknown };

/** Polymarket's first markets are from 2020; a start in the future would show nothing. */
const EARLIEST_MS = Date.UTC(2020, 0, 1);

function readSince(raw: unknown): { since: number | null } | NextResponse {
  if (raw === undefined || raw === null || raw === '') return { since: null };
  const ms = Number(raw);
  if (!Number.isFinite(ms) || ms < EARLIEST_MS || ms > Date.now() + 86_400_000) return bad('since must be a time between 2020 and now');
  return { since: Math.floor(ms) };
}

async function guard(req: Request): Promise<{ username: string } | NextResponse> {
  const jar = await cookies();
  const session = await readSessionToken(jar.get(SESSION_COOKIE)?.value);
  if (!session) return bad('not signed in', 401);
  const origin = req.headers.get('origin');
  const host = req.headers.get('host');
  if (origin && host && new URL(origin).host !== host) return bad('cross-site request refused', 403);
  return { username: session.username };
}

const readLabel = (raw: unknown): string => (typeof raw === 'string' ? cleanLabel(raw) : '');

export async function POST(req: Request): Promise<NextResponse> {
  const who = await guard(req);
  if (who instanceof NextResponse) return who;
  const body = (await req.json().catch(() => null)) as Body | null;
  if (!body || typeof body.address !== 'string') return bad('address required');
  if (body.address.length > MAX_TEXT || (typeof body.label === 'string' && body.label.length > MAX_TEXT)) return bad('too long');

  // One wallet per request (the Add wallet dialog). The address field may hold
  // a profile link; two addresses in it are refused rather than guessed at.
  const found = parseWatchInput(body.address);
  if (found.length === 0) return bad('no 0x address found - use the address from the Polymarket profile');
  if (found.length > 1) return bad('one wallet at a time');
  const entry = { address: found[0]!.address, label: readLabel(body.label) || found[0]!.label };
  const start = readSince(body.since);
  if (start instanceof NextResponse) return start;

  const have = new Set((await listWatched()).map((w) => w.address));
  const fresh = !have.has(entry.address);
  if (fresh && have.size >= MAX_WATCHED) return bad(`the list holds at most ${MAX_WATCHED} wallets`);

  await addWatched(who.username, entry, start.since);
  return NextResponse.json({ ok: true, added: fresh, address: entry.address });
}

export async function PATCH(req: Request): Promise<NextResponse> {
  const who = await guard(req);
  if (who instanceof NextResponse) return who;
  const body = (await req.json().catch(() => null)) as Body | null;
  const address = typeof body?.address === 'string' ? body.address.toLowerCase() : '';
  if (!ADDRESS.test(address)) return bad('address must be a 0x address');
  if (typeof body?.label === 'string' && body.label.length > MAX_TEXT) return bad('too long');
  const start = readSince(body?.since);
  if (start instanceof NextResponse) return start;
  const ok = await updateWatched(address, readLabel(body?.label), start.since);
  return ok ? NextResponse.json({ ok: true }) : bad('not on the list', 404);
}

export async function DELETE(req: Request): Promise<NextResponse> {
  const who = await guard(req);
  if (who instanceof NextResponse) return who;
  const body = (await req.json().catch(() => null)) as { address?: unknown } | null;
  const address = typeof body?.address === 'string' ? body.address.toLowerCase() : '';
  if (!ADDRESS.test(address)) return bad('address must be a 0x address');
  const removed = await removeWatched(address);
  forgetPnl(address);
  return removed ? NextResponse.json({ ok: true }) : bad('not on the list', 404);
}
