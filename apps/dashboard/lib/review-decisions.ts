/**
 * What was decided on each review proposal the run left to the user (Pipeline
 * → Review). Until 2026-11-16 such a row only said "your decision", and acting
 * on it meant finding the bot on another page; the row now carries the action
 * itself (Regate, Pause, Remove, Decline) and shows what was done. Only live
 * proposals (and PROMOTE) are answered here - paper ones the review applies.
 *
 * An action is an ordinary command (lib/commands.ts) - the bot validates it as
 * any other - and this table only links it to the proposal it answered, so the
 * row can show the command's progress (sent, waiting for Telegram, done,
 * refused). A decline sends nothing: it is the dashboard's own record that the
 * proposal was seen and left as it is.
 */
import { ensureCommandsSchema } from './commands';
import { sql } from './sql';

/** What a proposal was answered with. 'declined' is the only one that is not a command. */
export type Decision = 'regated' | 'paused' | 'removed' | 'retired' | 'added' | 'declined';

export interface DecisionRow {
  review: string;
  subject: string;
  decision: Decision;
  username: string;
  at: string;
  /** The command it sent; null for a decline. */
  commandId: number | null;
  /** That command's state (lib/commands.ts statuses) and the bot's verdict. */
  status: string | null;
  result: string;
}

/** 2026-11-02 (scheduled) or 2026-11-02_1435 (manual), then _sports - as lib/reviews.ts. */
export const REVIEW_ID = /^\d{4}-\d{2}-\d{2}(?:_\d{4})?(?:_sports)?$/;
/** paper:1023:0x…, live:100:0x…, candidate::0x… - see subjectKey. */
export const SUBJECT_KEY = /^(paper|live|candidate):\d{0,4}:0x[0-9a-f]{40}$/;

/**
 * One proposal of a run. A run grades a wallet at most once per bot (a live
 * portfolio is one category, and a run is one category), so kind + slot +
 * wallet names it.
 */
export const subjectKey = (s: { kind: string; slot: number | null; wallet: string }): string =>
  `${s.kind}:${s.slot ?? ''}:${s.wallet.toLowerCase()}`;

/**
 * The decision a command stands for, when it answers a proposal. Live only:
 * the review applies paper changes itself, so no paper command answers one.
 */
export function decisionFor(kind: string): Decision | null {
  switch (kind) {
    case 'live_set':
      return 'regated';
    case 'live_pause':
      return 'paused';
    case 'live_remove':
      return 'removed';
    default:
      return null;
  }
}

let schemaReady: Promise<void> | null = null;

function ensureSchema(): Promise<void> {
  schemaReady ??= (async () => {
    await sql()`
      CREATE TABLE IF NOT EXISTS review_decisions (
        review     TEXT NOT NULL,
        subject    TEXT NOT NULL,
        decision   TEXT NOT NULL,
        username   TEXT NOT NULL,
        at         TIMESTAMPTZ NOT NULL DEFAULT now(),
        command_id INTEGER,
        PRIMARY KEY (review, subject)
      )`;
  })();
  return schemaReady;
}

/** The latest answer wins: a refused Regate can be followed by a Pause, a decline by an action. */
export async function recordDecision(
  review: string,
  subject: string,
  decision: Decision,
  username: string,
  commandId: number | null,
): Promise<void> {
  await ensureSchema();
  await sql()`
    INSERT INTO review_decisions (review, subject, decision, username, command_id)
    VALUES (${review}, ${subject}, ${decision}, ${username}, ${commandId})
    ON CONFLICT (review, subject) DO UPDATE SET decision = EXCLUDED.decision,
      username = EXCLUDED.username, at = now(), command_id = EXCLUDED.command_id`;
}

/** Undo a decline. An action already sent is not undone here - it is undone on the bot. */
export async function clearDecline(review: string, subject: string): Promise<boolean> {
  await ensureSchema();
  const rows = (await sql()`
    DELETE FROM review_decisions WHERE review = ${review} AND subject = ${subject} AND decision = 'declined'
    RETURNING subject`) as unknown as Array<{ subject: string }>;
  return rows.length > 0;
}

/** Every decision on these runs, keyed `<review>|<subject>`, with its command's state. */
export async function getDecisions(reviews: string[]): Promise<Map<string, DecisionRow>> {
  const ids = reviews.filter((r) => REVIEW_ID.test(r));
  const out = new Map<string, DecisionRow>();
  if (ids.length === 0) return out;
  await ensureSchema();
  // The commands table may not exist yet on a fresh database.
  await ensureCommandsSchema();
  const rows = (await sql()`
    SELECT d.review, d.subject, d.decision, d.username, d.at, d.command_id, c.status, c.result
      FROM review_decisions d LEFT JOIN commands c ON c.id = d.command_id
     WHERE d.review = ANY(${ids}::text[])`) as unknown as Array<{
    review: string;
    subject: string;
    decision: Decision;
    username: string;
    at: string | Date;
    command_id: number | null;
    status: string | null;
    result: string | null;
  }>;
  for (const r of rows) {
    out.set(`${r.review}|${r.subject}`, {
      review: r.review,
      subject: r.subject,
      decision: r.decision,
      username: r.username,
      at: r.at instanceof Date ? r.at.toISOString() : String(r.at),
      commandId: r.command_id,
      status: r.command_id === null ? null : (r.status ?? 'expired'),
      result: r.result ?? '',
    });
  }
  return out;
}
