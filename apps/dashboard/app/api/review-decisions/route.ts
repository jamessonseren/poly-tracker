/**
 * Decline a review proposal, or undo a decline (Pipeline → Review). Nothing is
 * sent to the bot: the proposal is left as it is, and its row says so instead
 * of waiting for a decision. The actions (Regate, Pause, ...) go through
 * /api/commands with `decision`, since they change the bot.
 *
 *   { review, subject }              decline
 *   { review, subject, undo: true }  take a decline back
 *
 * Same session and same-origin rules as /api/commands.
 */
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { SESSION_COOKIE, readSessionToken } from '@/lib/auth';
import { clearDecline, recordDecision, REVIEW_ID, SUBJECT_KEY } from '@/lib/review-decisions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req: Request): Promise<NextResponse> {
  const jar = await cookies();
  const session = await readSessionToken(jar.get(SESSION_COOKIE)?.value);
  if (!session) return bad('not signed in', 401);
  const origin = req.headers.get('origin');
  const host = req.headers.get('host');
  if (origin && host && new URL(origin).host !== host) return bad('cross-site request refused', 403);

  const body = (await req.json().catch(() => null)) as { review?: unknown; subject?: unknown; undo?: unknown } | null;
  if (!body || typeof body.review !== 'string' || !REVIEW_ID.test(body.review)) return bad('review must be a run id such as 2026-11-16_sports');
  if (typeof body.subject !== 'string' || !SUBJECT_KEY.test(body.subject)) return bad('subject must name one proposal of the run');

  if (body.undo === true) {
    if (!(await clearDecline(body.review, body.subject))) return bad('that proposal is not declined', 409);
    return NextResponse.json({ ok: true });
  }
  await recordDecision(body.review, body.subject, 'declined', session.username, null);
  return NextResponse.json({ ok: true });
}
