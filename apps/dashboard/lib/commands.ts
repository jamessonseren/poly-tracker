/**
 * Commands queued on the dashboard for the bot: pause / resume / retire a paper
 * bot, run the weekly review now. They ride the reply to the bot's next push
 * (app/api/ingest) - the bot listens on no port - and go queued → delivered →
 * applied or rejected, which the bot reports back in its registry.
 */
import { sql } from './sql';

let schemaReady: Promise<void> | null = null;

export function ensureCommandsSchema(): Promise<void> {
  schemaReady ??= (async () => {
    await sql()`
      CREATE TABLE IF NOT EXISTS commands (
        id           SERIAL PRIMARY KEY,
        at           TIMESTAMPTZ NOT NULL DEFAULT now(),
        username     TEXT NOT NULL,
        kind         TEXT NOT NULL,
        payload      JSONB NOT NULL,
        status       TEXT NOT NULL DEFAULT 'queued',
        result       TEXT NOT NULL DEFAULT '',
        delivered_at TIMESTAMPTZ,
        done_at      TIMESTAMPTZ
      )`;
  })();
  return schemaReady;
}

export interface CommandRow {
  id: number;
  at: string;
  username: string;
  kind: string;
  payload: Record<string, unknown>;
  status: string;
  result: string;
  delivered_at: string | null;
  done_at: string | null;
}

export async function queueCommand(username: string, kind: string, payload: Record<string, unknown>): Promise<number> {
  await ensureCommandsSchema();
  const rows = (await sql()`
    INSERT INTO commands (username, kind, payload) VALUES (${username}, ${kind}, ${JSON.stringify(payload)})
    RETURNING id`) as unknown as Array<{ id: number }>;
  return rows[0]!.id;
}

/** How long the bot waits for an admin's Confirm (APPROVAL_TTL_MS in apps/bot/src/registry.ts), plus slack for its report. */
const CONFIRM_WINDOW_MS = 35 * 60_000;

/**
 * A live_set / live_resume on this bot and target still in flight: waiting for
 * the bot, or for an admin's Confirm in Telegram. A second one would only send
 * a second DM (6918's scope change went twice on 2026-11-04). wallet '' = the
 * whole bot's resume.
 *
 * Per portfolio (2026-11-16): a wallet's esports and sports portfolios are
 * separate targets, so a request for one does not hold up the other. A request
 * or a question that names no category (older ones, a legacy target) covers
 * every portfolio of the wallet.
 */
export function pendingLive(
  commands: CommandRow[],
  bot: number,
  wallet: string,
  category: string | null = null,
  now = Date.now(),
): CommandRow | undefined {
  const w = wallet.toLowerCase();
  return commands.find((c) => {
    const theirs = typeof c.payload.category === 'string' && c.payload.category ? c.payload.category : null;
    return (
      (c.kind === 'live_set' || c.kind === 'live_resume') &&
      Number(c.payload.bot) === bot &&
      String(c.payload.wallet ?? '').toLowerCase() === w &&
      (theirs === null || category === null || theirs === category) &&
      (c.status === 'queued' || c.status === 'delivered' || (c.status === 'awaiting' && now - Date.parse(c.at) < CONFIRM_WINDOW_MS))
    );
  });
}

export async function getCommands(limit = 50): Promise<CommandRow[]> {
  await ensureCommandsSchema();
  return (await sql()`SELECT * FROM commands ORDER BY id DESC LIMIT ${limit}`) as unknown as CommandRow[];
}

/**
 * Commands the bot has not confirmed yet, to send with the ingest reply. Sent
 * again on every push until the bot's registry shows them (it skips a ref it
 * already has), so a lost reply never loses a command. Older than a day =
 * expired: the bot was away too long for "pause now" to still mean now.
 */
export async function takeOpenCommands(): Promise<Array<{ ref: number; kind: string; payload: Record<string, unknown>; username: string }>> {
  await ensureCommandsSchema();
  const db = sql();
  await db`UPDATE commands SET status = 'expired', done_at = now() WHERE status IN ('queued', 'delivered') AND at < now() - interval '1 day'`;
  const rows = (await db`
    UPDATE commands SET status = 'delivered', delivered_at = COALESCE(delivered_at, now())
     WHERE status IN ('queued', 'delivered')
     RETURNING id, kind, payload, username`) as unknown as Array<{ id: number; kind: string; payload: Record<string, unknown>; username: string }>;
  return rows.map((r) => ({ ref: r.id, kind: r.kind, payload: r.payload, username: r.username }));
}

/**
 * Copy the bot's verdict onto each command it has handled (its control carries
 * `ref: dash-<id>`). 'awaiting' = a live request waiting for an admin's
 * Telegram confirmation: no longer re-sent, not done yet either.
 */
export async function settleCommands(controls: Array<{ status: string; result: string; payload?: Record<string, unknown> }>): Promise<void> {
  await ensureCommandsSchema();
  const db = sql();
  for (const c of controls) {
    const ref = typeof c.payload?.ref === 'string' ? c.payload.ref.match(/^dash-(\d+)$/)?.[1] : undefined;
    if (!ref) continue;
    // 'pending' on the bot = received, not yet applied: still 'delivered' here.
    const status = c.status === 'pending' ? 'delivered' : c.status;
    const open = status === 'delivered' || status === 'awaiting';
    await db`
      UPDATE commands SET status = ${status}, result = ${c.result},
             done_at = CASE WHEN ${open} THEN NULL ELSE COALESCE(done_at, now()) END
       WHERE id = ${Number(ref)} AND status IN ('queued', 'delivered', 'awaiting')`;
  }
}

/**
 * The bot's bearer token (DASHBOARD_SECRET), compared without an early exit:
 * these endpoints are not rate-limited by anything else, so timing should not
 * leak a prefix. Same check as app/api/ingest.
 */
export function botSecretOk(header: string | null): boolean {
  const expected = process.env.DASHBOARD_SECRET ?? '';
  if (!expected) return false;
  const given = (header ?? '').replace(/^Bearer\s+/i, '');
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
