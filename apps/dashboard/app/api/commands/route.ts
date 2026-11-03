/**
 * Queue a command for the bot. Nothing changes here: the command rides the
 * bot's next command poll (seconds) or push (~2 minutes), and the bot
 * validates it like every other registry request.
 *
 *   set_status   pause / resume / retire a PAPER bot (live bots are refused)
 *   run_review   start the weekly review now
 *   add_candidate  a review candidate becomes a PAPER bot; only the run and the
 *                wallet are sent - the bot takes gates and name from the report
 *   live_stop    every live bot (or one) stops buying - at once, no confirmation
 *   live_remove  a live bot stops copying one target - at once
 *   live_pause   one target stops buying, gates kept - at once
 *   live_set     add a live target or change its gates  } wait for an admin to
 *   live_resume  a stopped live bot (or, with a wallet,  } confirm by Telegram DM
 *                one paused target) buys again          }
 *
 * The middleware already demands a session; this re-reads it for the name the
 * command is filed under, and refuses cross-site posts. A user still on the
 * password published in git cannot ask for live_set / live_resume.
 */
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { SESSION_COOKIE, mustChangePassword, readSessionToken } from '@/lib/auth';
import { getCommands, queueCommand } from '@/lib/commands';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STATUSES = ['active', 'paused', 'retired'];
const isLive = (bot: number): boolean => bot >= 100 && bot <= 110;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const LABEL = /^[a-z0-9][a-z0-9-]{2,47}$/;
/** The COPY<N>_TARGET_ fields; the bot checks the ranges again. */
const GATES = ['min', 'slip', 'size', 'maxbuy', 'daily'];
/** Open commands at once - a stuck bot should not collect an unbounded backlog. */
const MAX_OPEN = 30;

/** 2026-11-02 (scheduled) or 2026-11-02_1435 (manual), as the bot names its reports. */
const REVIEW_ID = /^\d{4}-\d{2}-\d{2}(?:_\d{4})?$/;

type Body = {
  kind?: unknown;
  bot?: unknown;
  status?: unknown;
  wallet?: unknown;
  label?: unknown;
  gates?: unknown;
  review?: unknown;
};
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req: Request): Promise<NextResponse> {
  const jar = await cookies();
  const session = await readSessionToken(jar.get(SESSION_COOKIE)?.value);
  if (!session) return bad('not signed in', 401);

  // A form on another site cannot carry the session (sameSite=lax), but a
  // same-origin check is cheap and states the rule outright.
  const origin = req.headers.get('origin');
  const host = req.headers.get('host');
  if (origin && host && new URL(origin).host !== host) return bad('cross-site request refused', 403);

  const body = (await req.json().catch(() => null)) as Body | null;
  if (!body || typeof body.kind !== 'string') return bad('kind required');
  const reason = `from the dashboard by ${session.username}`;
  const bot = Number(body.bot);

  let payload: Record<string, unknown>;
  switch (body.kind) {
    case 'set_status':
      if (!Number.isInteger(bot) || bot < 1) return bad('bot must be a slot number');
      if (isLive(bot)) return bad('live bots change only through approval');
      if (typeof body.status !== 'string' || !STATUSES.includes(body.status)) return bad(`status must be one of ${STATUSES.join(', ')}`);
      payload = { bot, status: body.status, reason };
      break;
    case 'run_review':
      payload = { reason };
      break;
    case 'add_candidate': {
      const wallet = typeof body.wallet === 'string' ? body.wallet.toLowerCase() : '';
      if (!ADDRESS.test(wallet)) return bad('wallet must be a 0x address');
      if (typeof body.review !== 'string' || !REVIEW_ID.test(body.review)) return bad('review must be a run id such as 2026-11-02_1435');
      payload = { review: body.review, wallet, reason };
      break;
    }
    case 'live_stop':
      if (body.bot !== undefined && !isLive(bot)) return bad('bot must be a live slot (100-110)');
      payload = body.bot === undefined ? { reason } : { bot, reason };
      break;
    case 'live_remove':
    case 'live_pause':
    case 'live_set':
    case 'live_resume': {
      if (!isLive(bot)) return bad('bot must be a live slot (100-110)');
      if (body.kind === 'live_resume' && (body.wallet === undefined || body.wallet === null || body.wallet === '')) {
        payload = { bot, reason };
        break;
      }
      const wallet = typeof body.wallet === 'string' ? body.wallet.toLowerCase() : '';
      if (!ADDRESS.test(wallet)) return bad('wallet must be a 0x address');
      if (body.kind === 'live_remove' || body.kind === 'live_pause' || body.kind === 'live_resume') {
        payload = { bot, wallet, reason };
        break;
      }
      const label = typeof body.label === 'string' ? body.label.toLowerCase() : '';
      if (label && !LABEL.test(label)) return bad('label must be 3-48 of a-z, 0-9 and -');
      const raw = body.gates && typeof body.gates === 'object' && !Array.isArray(body.gates) ? (body.gates as Record<string, unknown>) : null;
      if (!raw) return bad('gates required, e.g. {"min": 100, "slip": 2}');
      const gates: Record<string, number> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (!GATES.includes(k)) return bad(`unknown gate "${k}"`);
        if (typeof v !== 'number' || !Number.isFinite(v)) return bad(`${k} must be a number`);
        gates[k] = v;
      }
      if (gates.min === undefined || gates.slip === undefined) return bad('gates need at least min and slip');
      payload = { bot, wallet, label, gates, reason };
      break;
    }
    default:
      return bad(`unknown command "${body.kind}"`);
  }

  // Adding real money waits for a Telegram confirmation anyway; a user still
  // on the password published in git does not get to ask.
  if ((body.kind === 'live_set' || body.kind === 'live_resume') && (await mustChangePassword(session.username))) {
    return bad('change the default password first (Account, top right) - live requests are refused until then', 403);
  }

  const open = (await getCommands(200)).filter((c) => c.status === 'queued' || c.status === 'delivered');
  if (open.length >= MAX_OPEN) return bad(`${open.length} commands are still waiting for the bot - is it running?`, 429);
  if (body.kind === 'run_review' && open.some((c) => c.kind === 'run_review')) return bad('a review request is already waiting for the bot', 409);

  const id = await queueCommand(session.username, body.kind, payload);
  return NextResponse.json({ ok: true, id });
}
