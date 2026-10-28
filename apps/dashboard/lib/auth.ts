/**
 * Dashboard login: password + Telegram OTP (8 letters), 36h session cookie.
 * No self-registration. The first user is created from DASHBOARD_ADMIN_USER /
 * DASHBOARD_ADMIN_PASSWORD when the table is empty; passwords change on the
 * Pipeline page (POST /api/auth/password).
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';
import { sql } from './sql';

export const SESSION_COOKIE = 'poly_dash_session';
export const SESSION_HOURS = Number(process.env.AUTH_SESSION_HOURS) || 36;
const OTP_TTL_MS = 10 * 60_000;
const OTP_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O — easy to read in Telegram

/**
 * The password that sat in this file until 2026-10-28, and so is in the git
 * history for anyone with the repo. Only its hash is kept, so it cannot be
 * chosen again. A user whose password was never set since (password_set_at
 * is null - the old seed user) is asked to change it, and live requests are
 * refused until then. Logging in still needs the Telegram code either way.
 */
const LEAKED_DEFAULT_SHA256 = '0939fbaa0772f5156c8c26730b8ee8d56f453d514bc5f8f7e05394f5e75e9a58';
export const MIN_PASSWORD_LENGTH = 12;

export function isLeakedPassword(password: string): boolean {
  return createHash('sha256').update(password).digest('hex') === LEAKED_DEFAULT_SHA256;
}

let authReady: Promise<void> | null = null;

function sessionSecret(): Uint8Array {
  const raw = process.env.SESSION_SECRET ?? process.env.DASHBOARD_SECRET ?? '';
  if (!raw || raw.length < 16) {
    throw new Error('SESSION_SECRET (or DASHBOARD_SECRET) must be set for login sessions');
  }
  return new TextEncoder().encode(raw);
}

export async function ensureAuthSchema(): Promise<void> {
  authReady ??= (async () => {
    const db = sql();
    await db`
      CREATE TABLE IF NOT EXISTS auth_users (
        username      TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await db`
      CREATE TABLE IF NOT EXISTS auth_otps (
        id          TEXT PRIMARY KEY,
        username    TEXT NOT NULL,
        code_hash   TEXT NOT NULL,
        ip          TEXT NOT NULL DEFAULT '',
        user_agent  TEXT NOT NULL DEFAULT '',
        expires_at  TIMESTAMPTZ NOT NULL,
        consumed_at TIMESTAMPTZ,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await db`CREATE INDEX IF NOT EXISTS auth_otps_user_idx ON auth_otps (username, created_at DESC)`;
    // Null = the password predates 2026-10-28, i.e. the published default.
    await db`ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS password_set_at TIMESTAMPTZ`;

    // Only ever seeds an empty table, and only from the environment.
    const users = (await db`SELECT COUNT(*)::int AS n FROM auth_users`) as Array<{ n: number }>;
    const seedUser = (process.env.DASHBOARD_ADMIN_USER ?? '').trim().toLowerCase();
    const seedPassword = process.env.DASHBOARD_ADMIN_PASSWORD ?? '';
    if ((users[0]?.n ?? 0) === 0 && seedUser && seedPassword.length >= MIN_PASSWORD_LENGTH && !isLeakedPassword(seedPassword)) {
      const hash = await bcrypt.hash(seedPassword, 12);
      await db`INSERT INTO auth_users (username, password_hash, password_set_at) VALUES (${seedUser}, ${hash}, now())`;
    }
  })();
  return authReady;
}

export function clientIp(req: Request): string {
  const xf = req.headers.get('x-forwarded-for');
  if (xf) {
    const first = xf.split(',')[0]?.trim();
    if (first) return first;
  }
  const real = req.headers.get('x-real-ip')?.trim();
  if (real) return real;
  return 'unknown';
}

export function summarizeDevice(ua: string): string {
  const s = ua || 'unknown';
  const browser =
    /Edg\//i.test(s) ? 'Edge'
    : /Chrome\//i.test(s) && !/Chromium/i.test(s) ? 'Chrome'
    : /Firefox\//i.test(s) ? 'Firefox'
    : /Safari\//i.test(s) && !/Chrome/i.test(s) ? 'Safari'
    : /Opera|OPR\//i.test(s) ? 'Opera'
    : 'Browser';
  const os =
    /Windows NT/i.test(s) ? 'Windows'
    : /Mac OS X/i.test(s) ? 'macOS'
    : /Android/i.test(s) ? 'Android'
    : /iPhone|iPad/i.test(s) ? 'iOS'
    : /Linux/i.test(s) ? 'Linux'
    : 'Unknown OS';
  const mobile = /Mobile|Android|iPhone|iPad/i.test(s) ? 'mobile' : 'desktop';
  return `${browser} on ${os} (${mobile})`;
}

function hashCode(code: string): string {
  return createHash('sha256').update(code.toUpperCase()).digest('hex');
}

function makeOtpCode(): string {
  let out = '';
  for (let i = 0; i < 8; i++) out += OTP_LETTERS[randomInt(OTP_LETTERS.length)]!;
  return out;
}

export async function verifyPassword(username: string, password: string): Promise<boolean> {
  await ensureAuthSchema();
  const rows = (await sql()`
    SELECT password_hash FROM auth_users WHERE username = ${username.toLowerCase()}
  `) as Array<{ password_hash: string }>;
  const row = rows[0];
  if (!row) {
    // Constant-ish work so missing users do not answer faster.
    await bcrypt.hash(password, 12);
    return false;
  }
  return bcrypt.compare(password, row.password_hash);
}

/** Set a user's password. The caller has checked who is asking. */
export async function setPassword(username: string, password: string): Promise<void> {
  await ensureAuthSchema();
  const hash = await bcrypt.hash(password, 12);
  await sql()`UPDATE auth_users SET password_hash = ${hash}, password_set_at = now() WHERE username = ${username.toLowerCase()}`;
}

/** True while the user still has the password from before 2026-10-28 (the published default). */
export async function mustChangePassword(username: string): Promise<boolean> {
  await ensureAuthSchema();
  const rows = (await sql()`
    SELECT password_set_at FROM auth_users WHERE username = ${username.toLowerCase()}
  `) as Array<{ password_set_at: string | Date | null }>;
  return !rows[0] || rows[0].password_set_at === null;
}

export async function createOtp(opts: {
  username: string;
  ip: string;
  userAgent: string;
}): Promise<{ pendingId: string; code: string; expiresAt: Date }> {
  await ensureAuthSchema();
  const pendingId = randomBytes(24).toString('hex');
  const code = makeOtpCode();
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);
  await sql()`
    INSERT INTO auth_otps (id, username, code_hash, ip, user_agent, expires_at)
    VALUES (
      ${pendingId},
      ${opts.username.toLowerCase()},
      ${hashCode(code)},
      ${opts.ip},
      ${opts.userAgent.slice(0, 512)},
      ${expiresAt.toISOString()}
    )`;
  return { pendingId, code, expiresAt };
}

export async function consumeOtp(pendingId: string, code: string): Promise<{ username: string } | null> {
  await ensureAuthSchema();
  const rows = (await sql()`
    SELECT id, username, code_hash, expires_at, consumed_at
      FROM auth_otps WHERE id = ${pendingId}
  `) as Array<{
    id: string;
    username: string;
    code_hash: string;
    expires_at: string | Date;
    consumed_at: string | Date | null;
  }>;
  const row = rows[0];
  if (!row || row.consumed_at) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  if (row.code_hash !== hashCode(code.trim())) return null;
  await sql()`
    UPDATE auth_otps SET consumed_at = ${new Date().toISOString()} WHERE id = ${pendingId}
  `;
  return { username: row.username };
}

export async function createSessionToken(username: string): Promise<{ token: string; maxAgeSec: number }> {
  const maxAgeSec = SESSION_HOURS * 3600;
  const token = await new SignJWT({ u: username.toLowerCase() })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_HOURS}h`)
    .sign(sessionSecret());
  return { token, maxAgeSec };
}

export async function readSessionToken(token: string | undefined): Promise<{ username: string } | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, sessionSecret());
    const u = typeof payload.u === 'string' ? payload.u : null;
    return u ? { username: u } : null;
  } catch {
    return null;
  }
}

/** Prefer a personal admin chat for OTP; fall back to TELEGRAM_CHAT_ID. */
export function telegramOtpChatId(): string | null {
  const admins = (process.env.TELEGRAM_ADMIN_IDS ?? '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (admins[0]) return admins[0]!;
  const chat = (process.env.TELEGRAM_CHAT_ID ?? '').trim();
  return chat || null;
}

export async function sendTelegramOtp(messageHtml: string): Promise<void> {
  const token = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const chatId = telegramOtpChatId();
  if (!token || !chatId) {
    throw new Error('TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID (or TELEGRAM_ADMIN_IDS) are required');
  }
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: messageHtml,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Telegram send failed (${res.status}): ${body.slice(0, 200)}`);
  }
}
