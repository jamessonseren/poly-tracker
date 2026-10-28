/**
 * Change your own password: the current one, then a new one of at least
 * MIN_PASSWORD_LENGTH that is not the leaked default. /api/auth/* is outside
 * the middleware's session check, so this one reads the session itself.
 * Setting it stamps password_set_at, which opens live requests.
 */
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import {
  MIN_PASSWORD_LENGTH,
  SESSION_COOKIE,
  isLeakedPassword,
  readSessionToken,
  setPassword,
  verifyPassword,
} from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<NextResponse> {
  const jar = await cookies();
  const session = await readSessionToken(jar.get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: 'not signed in' }, { status: 401 });
  const origin = req.headers.get('origin');
  const host = req.headers.get('host');
  if (origin && host && new URL(origin).host !== host) {
    return NextResponse.json({ error: 'cross-site request refused' }, { status: 403 });
  }

  const body = (await req.json().catch(() => null)) as { current?: unknown; next?: unknown } | null;
  const current = typeof body?.current === 'string' ? body.current : '';
  const next = typeof body?.next === 'string' ? body.next : '';
  if (!(await verifyPassword(session.username, current))) {
    return NextResponse.json({ error: 'the current password is wrong' }, { status: 401 });
  }
  if (next.length < MIN_PASSWORD_LENGTH) {
    return NextResponse.json({ error: `the new password needs at least ${MIN_PASSWORD_LENGTH} characters` }, { status: 400 });
  }
  if (next === current || isLeakedPassword(next)) {
    return NextResponse.json({ error: 'choose a password that is not the old one' }, { status: 400 });
  }

  await setPassword(session.username, next);
  return NextResponse.json({ ok: true });
}
