'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { ago } from '@/lib/format';
import type { Registry } from '@/lib/registry';

/** The bot puts progress on its push every minute or two; looking more often shows nothing new. */
const REFRESH_MS = 30_000;

const minutes = (ms: number): string => {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

/**
 * A running weekly review: one bar over the whole run, the step it is on, and
 * the time left. Until 2026-11-04 the page showed only "running since", and
 * the candidates' grading is a single step of up to an hour per latency, so
 * the bar also counts the wallets inside a step. Re-reads the page while the
 * tab is visible, so the bar moves without a reload.
 */
export function ReviewProgress({ running }: { running: NonNullable<Registry['reviewRunning']> }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh();
    }, REFRESH_MS);
    return () => clearInterval(t);
  }, [router]);

  const p = running.progress;
  const pct = p ? Math.round(p.share * 100) : 0;
  const category = running.category ?? 'esports';
  return (
    <div className="api-meter-wrap review-progress">
      <div className="api-meter-label">
        <span>
          <b>{category}</b> review · {p ? `step ${p.step} of ${p.steps}: ${p.label}` : 'starting'}
          {p && p.total > 1 ? ` · ${p.done}/${p.total}` : ''}
        </span>
        <span>
          {pct}%{p?.etaMs ? ` · about ${minutes(p.etaMs)} left` : ''}
        </span>
      </div>
      <div className="api-meter" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <div className="api-meter-label">
        {/* Read against this clock on each side - a minute's difference is no mismatch worth a warning. */}
        <span suppressHydrationWarning>
          started {ago(running.startedAt)} by {running.actor}
        </span>
        <span suppressHydrationWarning>{p ? `updated ${ago(p.updatedAt)}` : 'no step has reported yet'}</span>
      </div>
    </div>
  );
}
