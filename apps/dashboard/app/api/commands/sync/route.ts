/**
 * The bot's command poll (DASHBOARD_COMMAND_POLL_MS, every ~15 s): it sends
 * its recent control queue, gets back the commands still open. The same
 * exchange as the ingest reply, without a snapshot, so a "stop live" from the
 * dashboard reaches the bot in seconds. Authenticated with DASHBOARD_SECRET
 * like ingest; the middleware lets it through without a session for that.
 */
import { NextResponse } from 'next/server';
import { botSecretOk, settleCommands, takeOpenCommands } from '@/lib/commands';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<NextResponse> {
  if (!botSecretOk(req.headers.get('authorization'))) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as {
    controls?: Array<{ status: string; result: string; payload?: Record<string, unknown> }>;
  } | null;
  if (Array.isArray(body?.controls)) await settleCommands(body.controls.slice(0, 200));
  return NextResponse.json({ ok: true, commands: await takeOpenCommands() });
}
