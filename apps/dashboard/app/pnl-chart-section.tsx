'use client';

import { useEffect, useMemo, useState } from 'react';
import { pnlRangeStamp, slicePnlRange, type PnlRange } from '@/lib/format';
import { CompareChart, type CompareRow } from './compare-chart';
import { DailyBars, type PnlChartVariant } from './daily-bars';

const VIEWS: { id: PnlChartVariant; label: string }[] = [
  { id: 'cumulative', label: 'Total' },
  { id: 'daily', label: 'Daily' },
];

/** The copied wallet to compare against, and what the bot spent each day. */
export interface CompareSource {
  address: string;
  label: string;
  /** JST day → dollars the bot put into entries that day. */
  spent: Array<[string, number]>;
}

type TargetDay = [day: string, realized: number, volume: number];

export function PnlChartSection({
  days,
  range,
  stampPrefix,
  title = 'P&L chart',
  compare,
}: {
  /** Full available daily series (already gap-filled from first activity → today). */
  days: Array<[string, number]>;
  /** Page-level performance window (same as KPI range). */
  range: PnlRange;
  stampPrefix?: string;
  title?: string;
  /** Offers the "Target %" checkbox when set (bot pages). */
  compare?: CompareSource;
}) {
  const [view, setView] = useState<PnlChartVariant>('cumulative');
  const [showTarget, setShowTarget] = useState(false);
  const [targetDays, setTargetDays] = useState<TargetDay[] | null>(null);
  const [targetError, setTargetError] = useState<string | null>(null);

  const sliced = useMemo(() => slicePnlRange(days, range), [days, range]);
  const stamp = [stampPrefix, pnlRangeStamp(range, sliced.length)].filter(Boolean).join(' · ');

  // Fetched on the first tick only: the page never waits on Polymarket.
  useEffect(() => {
    if (!showTarget || !compare || targetDays || targetError) return;
    let cancelled = false;
    fetch(`/api/target-series?address=${compare.address}`)
      .then(async (res) => {
        const body = (await res.json()) as { days?: TargetDay[]; error?: string };
        if (cancelled) return;
        if (!res.ok || !body.days) setTargetError(body.error ?? `HTTP ${res.status}`);
        else setTargetDays(body.days);
      })
      .catch(() => !cancelled && setTargetError('could not reach the dashboard API'));
    return () => {
      cancelled = true;
    };
  }, [showTarget, compare, targetDays, targetError]);

  const rows = useMemo<CompareRow[] | null>(() => {
    if (!compare || !targetDays) return null;
    const spent = new Map(compare.spent);
    const tgt = new Map(targetDays.map(([d, r, v]) => [d, [r, v] as const]));
    let botSum = 0;
    let botVol = 0;
    let tgtSum = 0;
    let tgtVol = 0;
    return sliced.map(([day, realized]) => {
      const s = spent.get(day) ?? 0;
      const [tr, tv] = tgt.get(day) ?? [0, 0];
      botSum += realized;
      botVol += s;
      tgtSum += tr;
      tgtVol += tv;
      return {
        day,
        botDaily: s > 0 ? realized / s : null,
        tgtDaily: tv > 0 ? tr / tv : null,
        botTotal: botVol > 0 ? botSum / botVol : null,
        tgtTotal: tgtVol > 0 ? tgtSum / tgtVol : null,
        botUsd: realized,
        botVol: s,
        tgtUsd: tr,
        tgtVol: tv,
      };
    });
  }, [compare, targetDays, sliced]);

  return (
    <section className="card card-pnl">
      <div className="card-head">
        <h2>{title}</h2>
        <span className="spacer" />
        {compare && (
          <label className="compare-toggle" title="Compare with the copied wallet, as return on dollars traded">
            <input type="checkbox" checked={showTarget} onChange={(e) => setShowTarget(e.target.checked)} />
            Target %
          </label>
        )}
        <div className="mode-filter" role="tablist" aria-label="Chart view">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              className="mode-filter-btn"
              data-active={view === v.id ? 'true' : undefined}
              role="tab"
              aria-selected={view === v.id}
              onClick={() => setView(v.id)}
            >
              {v.label}
            </button>
          ))}
        </div>
        <span className="stamp">{stamp}</span>
      </div>
      <div className="pnl-chart-panel">
        {sliced.length === 0 ? (
          <p style={{ color: 'var(--muted)', margin: 0 }}>Nothing has settled yet.</p>
        ) : showTarget && compare ? (
          rows ? (
            <CompareChart rows={rows} variant={view} targetLabel={compare.label} />
          ) : (
            <p style={{ color: 'var(--muted)', margin: 0 }}>
              {targetError ? `Target data unavailable: ${targetError}` : 'Loading the target from Polymarket…'}
            </p>
          )
        ) : (
          <DailyBars days={sliced} variant={view} />
        )}
      </div>
    </section>
  );
}
