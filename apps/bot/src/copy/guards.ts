/**
 * Two rails for the live bots that act between weekly reviews.
 *
 *   - the loss breaker: realised P&L over a rolling window. The spend limits cap
 *     what goes in, not what comes out - slot 100 lost $11.40 and $12.28 on
 *     2026-10-25/26, each inside its $60 daily limit, and nothing would have
 *     stopped a third day.
 *   - the target watch: each live target's paper twin against the promotion
 *     bar. The weekly review proposes a DROP on Monday; this says so within
 *     minutes of the settlement that moved it.
 *
 * Both only ever REDUCE exposure (live_stop, live_remove), which CLAUDE.md lets
 * apply without a confirmation. The decisions are pure, for the selftest; the
 * runner (CopyRunner.guardLive) reads the books and acts.
 */

const DAY_MS = 86_400_000;

export interface LossWindow {
  /** Start of the counted window: the rolling window, or a resume if later. */
  from: number;
  closed: number;
  pnl: number;
}

/**
 * Realised P&L of the trades closed inside the window. `resetAt` (the last
 * resume after a trip) moves its start, so a confirmed resume is not stopped
 * again by the losses that tripped it.
 */
export function lossWindow(
  closed: ReadonlyArray<{ pnl: number; closedAt: number }>,
  now: number,
  windowDays: number,
  resetAt = 0,
): LossWindow {
  const from = Math.max(now - windowDays * DAY_MS, resetAt);
  const inside = closed.filter((t) => t.closedAt >= from);
  return { from, closed: inside.length, pnl: inside.reduce((a, t) => a + t.pnl, 0) };
}

/** Off at 0. At the limit counts: "stop at −$20" means −$20.00 stops. */
export function breakerTrips(pnl: number, maxLossUsd: number): boolean {
  return maxLossUsd > 0 && pnl <= -maxLossUsd + 1e-9;
}

/** What the breaker remembers per bot, in meta, across restarts. */
export interface BreakerState {
  trippedAt?: number;
  /** When the bot was found buying again after a trip: the window starts here. */
  resetAt?: number;
}

/**
 * A stopped bot that is buying again after a trip was resumed (only a
 * Telegram-confirmed live_resume does that): stamp the reset once.
 */
export function noteResume(st: BreakerState, enabled: boolean, now: number): BreakerState {
  if (!enabled || st.trippedAt === undefined || (st.resetAt ?? 0) >= st.trippedAt) return st;
  return { ...st, resetAt: now };
}

export interface WatchChange {
  wallet: string;
  /** below: it cleared the bar at the last check and no longer does; back: the reverse. */
  became: 'below' | 'back';
}

/**
 * Transitions only. "Profitable over the last 7 days" can flip on one trade,
 * so a check after every settlement would otherwise repeat the same alert all
 * day. A wallet seen for the first time (a target just approved, with its
 * record in the DM) is recorded silently.
 */
export function watchChanges(prev: Readonly<Record<string, boolean>>, next: Readonly<Record<string, boolean>>): WatchChange[] {
  const out: WatchChange[] = [];
  for (const [wallet, ok] of Object.entries(next)) {
    const was = prev[wallet];
    if (was === undefined || was === ok) continue;
    out.push({ wallet, became: ok ? 'back' : 'below' });
  }
  return out;
}
