import { NextResponse } from 'next/server';
import {
  SESSION_COOKIE,
  consumeOtp,
  createSessionToken,
  ensureAuthSchema,
} from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<NextResponse> {
  let body: { pendingId?: string; code?: string };
  try {
    body = (await req.json()) as { pendingId?: string; code?: string };
  } catch {
    return NextResponse.json({ error: 'invalid json' }, { status: 400 });
  }

  const pendingId = (body.pendingId ?? '').trim();
  const code = (body.code ?? '').trim().toUpperCase();
  if (!pendingId || code.length !== 8) {
    return NextResponse.json({ error: 'Enter the 8-letter code from Telegram' }, { status: 400 });
  }

  await ensureAuthSchema();
  const used = await consumeOtp(pendingId, code);
  if (!used) {
    return NextResponse.json({ error: 'Invalid or expired code' }, { status: 401 });
  }

  const { token, maxAgeSec } = await createSessionToken(used.username);
  const res = NextResponse.json({ ok: true, username: used.username });
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' && process.env.AUTH_COOKIE_SECURE === 'true',
    path: '/',
    maxAge: maxAgeSec,
  });
  return res;
}
