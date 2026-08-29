/** Stores (and removes) a browser's push subscription. */
import { NextResponse } from 'next/server';
import { ensureSchema, sql } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface Body {
  endpoint?: string;
  keys?: { p256dh?: string; auth?: string };
}

export async function POST(req: Request): Promise<NextResponse> {
  const body = (await req.json().catch(() => ({}))) as Body;
  if (!body.endpoint || !body.keys?.p256dh || !body.keys?.auth) {
    return NextResponse.json({ error: 'incomplete subscription' }, { status: 400 });
  }
  await ensureSchema();
  await sql()`
    INSERT INTO push_subscriptions (endpoint, p256dh, auth)
    VALUES (${body.endpoint}, ${body.keys.p256dh}, ${body.keys.auth})
    ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`;
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request): Promise<NextResponse> {
  const body = (await req.json().catch(() => ({}))) as Body;
  if (!body.endpoint) return NextResponse.json({ error: 'endpoint required' }, { status: 400 });
  await ensureSchema();
  await sql()`DELETE FROM push_subscriptions WHERE endpoint = ${body.endpoint}`;
  return NextResponse.json({ ok: true });
}
