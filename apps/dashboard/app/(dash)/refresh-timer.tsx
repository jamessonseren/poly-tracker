'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';

/** The bot's settlement sweep, as its last snapshot reported it (bot clock, ms). */
export interface SettleSchedule {
  lastAt: number;
  nextAt: number;
  intervalMs: number;
}

/** Without a schedule from the bot (an older bot, or the DB unreachable): a plain timer. */
const FALLBACK_MS = 5 * 60_000;
/** Once the sweep is due, how often to look for the push that follows it. */
const POLL_MS = 10_000;
/** Due this long ago with no new schedule: the bot is likely down - look less often. */
const STALL_MS = 3 * 60_000;
const STALL_POLL_MS = 60_000;
const R = 14;
const CIRCUMFERENCE = 2 * Math.PI * R;

function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Countdown ring in the header, synced to the bot's settlement sweep.
 *
 * The bot checks open positions for settlement every COPY_SETTLE_INTERVAL_MS
 * and pushes a snapshot as soon as a sweep is done, carrying the next sweep's
 * time. The ring counts down to that time; at 0:00 it shows the sweep running
 * and re-reads the page every few seconds until the post-sweep snapshot lands,
 * which brings the settled positions and the next countdown with it.
 *
 * `router.refresh()` re-renders the server components without a reload, so
 * chart toggles and scroll survive. Times are on the server's clock: the skew
 * against this browser is measured from `serverNow` on every render. A hidden
 * tab does not poll; it refreshes as soon as it is shown again.
 */
export function RefreshTimer({ settle, serverNow }: { settle: SettleSchedule | null; serverNow: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const skew = useRef(0);
  const lastPollAt = useRef(0);
  const fallbackAt = useRef(0);
  const [now, setNow] = useState<number | null>(null);

  // A fresh render brings a fresh server clock: re-measure the browser's offset.
  useEffect(() => {
    skew.current = serverNow - Date.now();
  }, [serverNow]);

  const refresh = useCallback(() => {
    lastPollAt.current = Date.now();
    startTransition(() => router.refresh());
  }, [router]);

  const scheduled = settle && settle.nextAt > 0 ? settle.nextAt : null;
  const intervalMs = settle?.intervalMs || FALLBACK_MS;

  useEffect(() => {
    if (fallbackAt.current === 0) fallbackAt.current = Date.now() + FALLBACK_MS;
    const tick = (): void => {
      const t = Date.now() + skew.current;
      setNow(t);
      if (document.hidden) return;
      if (scheduled === null) {
        if (Date.now() < fallbackAt.current) return;
        fallbackAt.current = Date.now() + FALLBACK_MS;
        return refresh();
      }
      const overdue = t - scheduled;
      if (overdue < 0) return;
      const every = overdue > STALL_MS ? STALL_POLL_MS : POLL_MS;
      if (Date.now() - lastPollAt.current >= every) refresh();
    };
    tick();
    const timer = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [scheduled, refresh]);

  // Server render and first paint: a full ring, so hydration matches.
  const target = scheduled ?? (fallbackAt.current || null);
  const left = now === null || target === null ? intervalMs : target - (scheduled === null ? Date.now() : now);
  const settling = scheduled !== null && now !== null && left <= 0;
  const stalled = settling && -left > STALL_MS;
  const busy = pending || settling;

  const text = stalled ? '!' : busy ? '…' : clock(left);
  const title = stalled
    ? `The bot's settlement check was due ${clock(-left)} ago and has not reported - is the bot running?`
    : settling
      ? 'Settlement check running on the bot - the page updates when it reports'
      : scheduled !== null
        ? `Next settlement check in ${clock(left)} (every ${Math.round(intervalMs / 60_000)} min) - the page updates right after it · click to refresh now`
        : `Data refreshes every 5 min · next in ${clock(left)} · click to refresh now`;

  return (
    <button
      type="button"
      className="refresh-timer"
      data-pending={busy && !stalled}
      data-stalled={stalled}
      onClick={refresh}
      disabled={pending}
      title={title}
      aria-label={title}
    >
      <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
        <circle className="track" cx="17" cy="17" r={R} fill="none" strokeWidth="3" />
        <circle
          className="arc"
          cx="17"
          cy="17"
          r={R}
          fill="none"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={busy ? CIRCUMFERENCE * 0.75 : CIRCUMFERENCE * (1 - Math.min(1, Math.max(0, left / intervalMs)))}
        />
      </svg>
      <span className="t" aria-hidden="true">
        {text}
      </span>
    </button>
  );
}
