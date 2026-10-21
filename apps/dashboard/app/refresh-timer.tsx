'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';

/** How often the open page re-reads the database. */
const REFRESH_MS = 5 * 60_000;
const R = 14;
const CIRCUMFERENCE = 2 * Math.PI * R;

function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Countdown ring in the header: refreshes the page's data every five minutes.
 *
 * `router.refresh()` re-renders the server components with fresh rows - every
 * page is force-dynamic - without a reload, so client state such as chart
 * toggles and scroll position survives. Clicking refreshes now. A background
 * tab does not refresh on its own; it waits at 0:00 and refreshes the moment
 * it is shown again, so an idle tab costs the database nothing.
 */
export function RefreshTimer() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const nextAt = useRef(0);
  // Rendered full on the server and on first paint; the effect starts the clock.
  const [left, setLeft] = useState(REFRESH_MS);

  const refresh = useCallback(() => {
    nextAt.current = Date.now() + REFRESH_MS;
    setLeft(REFRESH_MS);
    startTransition(() => router.refresh());
  }, [router]);

  useEffect(() => {
    nextAt.current = Date.now() + REFRESH_MS;
    const tick = (): void => {
      const remaining = nextAt.current - Date.now();
      if (remaining > 0) return setLeft(remaining);
      if (document.hidden) return setLeft(0);
      refresh();
    };
    const timer = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [refresh]);

  return (
    <button
      type="button"
      className="refresh-timer"
      data-pending={pending}
      onClick={refresh}
      disabled={pending}
      title={`Data refreshes every 5 min · next in ${clock(left)} · click to refresh now`}
      aria-label={pending ? 'Refreshing data' : `Next data refresh in ${clock(left)}. Refresh now`}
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
          strokeDashoffset={pending ? CIRCUMFERENCE * 0.75 : CIRCUMFERENCE * (1 - left / REFRESH_MS)}
        />
      </svg>
      <span className="t" aria-hidden="true">
        {pending ? '…' : clock(left)}
      </span>
    </button>
  );
}
