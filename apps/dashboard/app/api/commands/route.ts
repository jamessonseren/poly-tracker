/**
 * Queue a command for the bot: pause / resume / retire a paper bot, or run the
 * weekly review now. Nothing changes here - the command rides the reply to the
 * bot's next push (within ~2 minutes), and the bot validates it like every
 * other registry request. Live bots are refused here and again in the bot:
 * real money only changes through the approval flow.
 *
 * The middleware already demands a session; this re-reads it for the name the
 * command is filed under, and refuses cross-site posts.
 */
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { SESSION_COOKIE, readSessionToken } from '@/lib/auth';
import { getCommands, queueCommand } from '@/lib/commands';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STATUSES = ['active', 'paused', 'retired'];
const isLive = (bot: number): boolean => bot >= 100 && bot <= 110;
/** Open commands at once - a stuck bot should not collect an unbounded backlog. */
const MAX_OPEN = 30;

export async function POST(req: Request): Promise<NextResponse> {
  const jar = await cookies();
  const session = await readSessionToken(jar.get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: 'not signed in' }, { status: 401 });

  // A form on another site cannot carry the session (sameSite=lax), but a
  // same-origin check is cheap and states the rule outright.
  const origin = req.headers.get('origin');
  const host = req.headers.get('host');
  if (origin && host && new URL(origin).host !== host) {
    return NextResponse.json({ error: 'cross-site request refused' }, { status: 403 });
  }

  const body = (await req.json().catch(() => null)) as { kind?: unknown; bot?: unknown; status?: unknown } | null;
  if (!body || typeof body.kind !== 'string') return NextResponse.json({ error: 'kind required' }, { status: 400 });

  let payload: Record<string, unknown>;
  if (body.kind === 'set_status') {
    const bot = Number(body.bot);
    if (!Number.isInteger(bot) || bot < 1) return NextResponse.json({ error: 'bot must be a slot number' }, { status: 400 });
    if (isLive(bot)) return NextResponse.json({ error: 'live bots change only through approval' }, { status: 400 });
    if (typeof body.status !== 'string' || !STATUSES.includes(body.status)) {
      return NextResponse.json({ error: `status must be one of ${STATUSES.join(', ')}` }, { status: 400 });
    }
    payload = { bot, status: body.status, reason: `from the dashboard by ${session.username}` };
  } else if (body.kind === 'run_review') {
    payload = { reason: `from the dashboard by ${session.username}` };
  } else {
    return NextResponse.json({ error: `unknown command "${body.kind}"` }, { status: 400 });
  }

  const open = (await getCommands(200)).filter((c) => c.status === 'queued' || c.status === 'delivered');
  if (open.length >= MAX_OPEN) {
    return NextResponse.json({ error: `${open.length} commands are still waiting for the bot - is it running?` }, { status: 429 });
  }
  if (body.kind === 'run_review' && open.some((c) => c.kind === 'run_review')) {
    return NextResponse.json({ error: 'a review request is already waiting for the bot' }, { status: 409 });
  }

  const id = await queueCommand(session.username, body.kind, payload);
  return NextResponse.json({ ok: true, id });
}
