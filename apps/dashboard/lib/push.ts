/**
 * Web push, for the trades worth interrupting someone about.
 *
 * Deliberately quiet. A paper bot filling is not news - there are a dozen of
 * them and they trade all evening - so only LIVE money and outright failures
 * raise a notification. Everything else is on the dashboard when you look.
 *
 * Entirely optional: with no VAPID keys configured every function here is a
 * no-op, and the dashboard works exactly as before.
 */
import webpush from 'web-push';
import { ensureSchema, sql } from './db';
import { botName } from './format';

export interface PushableTrade {
  key: string;
  bot: number;
  label: string;
  paper: boolean;
  side: string;
  status: string;
  outcome: string;
  title: string;
  price: number;
  usd: number;
  detail: string;
}

let configured: boolean | null = null;

function ready(): boolean {
  if (configured !== null) return configured;
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) {
    configured = false;
    return false;
  }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', pub, priv);
  configured = true;
  return true;
}

/** Real money moving, or an order that failed. Paper fills are not events. */
function worthNotifying(t: PushableTrade): boolean {
  if (t.status === 'failed') return true;
  return !t.paper && t.status === 'filled';
}

function describe(t: PushableTrade): { title: string; body: string } {
  const money = `$${Math.abs(t.usd).toFixed(2)}`;
  const price = `${(t.price * 100).toFixed(1)}¢`;
  if (t.status === 'failed') {
    return {
      title: `⚠️ ${botName(t.bot, t.label)} — order failed`,
      body: `${t.outcome} · ${t.detail || 'no reason given'}`,
    };
  }
  const verb = t.side === 'SELL' ? 'sold' : 'bought';
  return {
    title: `${t.side === 'SELL' ? '💰' : '🤖'} ${botName(t.bot, t.label)} ${verb} ${t.outcome}`,
    body: `${money} at ${price} · ${t.title}`.slice(0, 160),
  };
}

/**
 * Fan a batch of new trades out to every subscriber.
 *
 * Subscriptions that the browser has revoked (404/410) are deleted rather than
 * retried forever - an expired endpoint never comes back.
 */
export async function notifyNewTrades(trades: PushableTrade[]): Promise<number> {
  if (!ready()) return 0;
  const worth = trades.filter(worthNotifying);
  if (worth.length === 0) return 0;

  await ensureSchema();
  const db = sql();
  const subs = (await db`SELECT endpoint, p256dh, auth FROM push_subscriptions`) as unknown as Array<{
    endpoint: string;
    p256dh: string;
    auth: string;
  }>;
  if (subs.length === 0) return 0;

  // One notification for a burst, rather than six phones buzzing six times.
  const payload =
    worth.length === 1
      ? describe(worth[0]!)
      : {
          title: `${worth.length} bot events`,
          body: worth.slice(0, 3).map((t) => `${t.label}: ${t.outcome}`).join(' · '),
        };

  let sent = 0;
  const dead: string[] = [];
  await Promise.all(
    subs.map(async (s) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify({ ...payload, url: '/' }),
        );
        sent++;
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) dead.push(s.endpoint);
      }
    }),
  );

  if (dead.length > 0) await db`DELETE FROM push_subscriptions WHERE endpoint = ANY(${dead})`;
  return sent;
}
