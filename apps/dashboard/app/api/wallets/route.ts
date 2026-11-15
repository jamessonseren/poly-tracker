/**
 * The Wallets page's list (table watch_wallets). Dashboard-only: the bot never
 * reads it, so adding a wallet here copies nothing.
 *
 *   POST   { text }     add every address in the text (one per line, optional name after it)
 *   DELETE { address }  take one off the list
 *
 * The middleware already demands a session; this re-reads it for the name the
 * wallet is filed under, and refuses cross-site requests as /api/commands does.
 */
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { SESSION_COOKIE, readSessionToken } from '@/lib/auth';
import { MAX_WATCHED, parseWatchInput } from '@/lib/wallet-watch';
import { addWatched, forgetPnl, listWatched, removeWatched } from '@/lib/wallet-watch-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ADDRESS = /^0x[0-9a-f]{40}$/;
const MAX_TEXT = 50_000;

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

async function guard(req: Request): Promise<{ username: string } | NextResponse> {
  const jar = await cookies();
  const session = await readSessionToken(jar.get(SESSION_COOKIE)?.value);
  if (!session) return bad('not signed in', 401);
  const origin = req.headers.get('origin');
  const host = req.headers.get('host');
  if (origin && host && new URL(origin).host !== host) return bad('cross-site request refused', 403);
  return { username: session.username };
}

export async function POST(req: Request): Promise<NextResponse> {
  const who = await guard(req);
  if (who instanceof NextResponse) return who;
  const body = (await req.json().catch(() => null)) as { text?: unknown } | null;
  if (!body || typeof body.text !== 'string') return bad('text required');
  if (body.text.length > MAX_TEXT) return bad('too much text');

  const entries = parseWatchInput(body.text);
  if (entries.length === 0) return bad('no 0x address found - paste the address from the Polymarket profile');

  const have = new Set((await listWatched()).map((w) => w.address));
  const fresh = entries.filter((e) => !have.has(e.address)).length;
  if (have.size + fresh > MAX_WATCHED) return bad(`the list holds at most ${MAX_WATCHED} wallets (${have.size} now)`);

  await addWatched(who.username, entries);
  return NextResponse.json({ ok: true, added: fresh, updated: entries.length - fresh });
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
