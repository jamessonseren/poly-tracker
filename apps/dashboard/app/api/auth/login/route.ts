import { NextResponse } from 'next/server';
import {
  clientIp,
  createOtp,
  ensureAuthSchema,
  sendTelegramOtp,
  summarizeDevice,
  verifyPassword,
} from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<NextResponse> {
  let body: { username?: string; password?: string };
  try {
    body = (await req.json()) as { username?: string; password?: string };
  } catch {
    return NextResponse.json({ error: 'invalid json' }, { status: 400 });
  }

  const username = (body.username ?? '').trim().toLowerCase();
  const password = body.password ?? '';
  if (!username || !password) {
    return NextResponse.json({ error: 'username and password required' }, { status: 400 });
  }

  await ensureAuthSchema();
  const ok = await verifyPassword(username, password);
  if (!ok) {
    return NextResponse.json({ error: 'Invalid username or password' }, { status: 401 });
  }

  const ip = clientIp(req);
  const userAgent = req.headers.get('user-agent') ?? '';
  const device = summarizeDevice(userAgent);
  const { pendingId, code, expiresAt } = await createOtp({ username, ip, userAgent });

  const when = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const msg =
    `<b>poly-bot dashboard login</b>\n` +
    `Code: <code>${code}</code>\n` +
    `User: <code>${username}</code>\n` +
    `IP: <code>${escapeHtml(ip)}</code>\n` +
    `Device: ${escapeHtml(device)}\n` +
    `<i>${escapeHtml(userAgent.slice(0, 180))}</i>\n` +
    `Time: ${when}\n` +
    `Expires in 10 minutes. If this was not you, ignore the code.`;

  try {
    await sendTelegramOtp(msg);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error('[auth] telegram otp failed', detail);
    return NextResponse.json(
      { error: 'Could not send Telegram code. Check TELEGRAM_BOT_TOKEN / chat id.' },
      { status: 502 },
    );
  }

  return NextResponse.json({
    ok: true,
    pendingId,
    expiresAt: expiresAt.toISOString(),
  });
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
