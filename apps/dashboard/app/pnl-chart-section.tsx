'use client';

import { useMemo, useState } from 'react';
import { pnlRangeStamp, slicePnlRange, type PnlRange } from '@/lib/format';
import { DailyBars, type PnlChartVariant } from './daily-bars';

const VIEWS: { id: PnlChartVariant; label: string }[] = [
  { id: 'cumulative', label: 'Total' },
  { id: 'daily', label: 'Daily' },
];

const RANGES: { id: PnlRange; label: string }[] = [
  { id: '7d', label: '7d' },
  { id: '30d', label: '30d' },
  { id: 'all', label: 'All' },
];

export function PnlChartSection({
  days,
  stampPrefix,
  title = 'P&L chart',
}: {
  /** Full available daily series (already gap-filled from first activity → today). */
  days: Array<[string, number]>;
  stampPrefix?: string;
  title?: string;
}) {
  const [view, setView] = useState<PnlChartVariant>('cumulative');
  const [range, setRange] = useState<PnlRange>('30d');

  const sliced = useMemo(() => slicePnlRange(days, range), [days, range]);
  const stamp = [stampPrefix, pnlRangeStamp(range, sliced.length)].filter(Boolean).join(' · ');

  return (
    <section className="card card-pnl">
      <div className="card-head">
        <h2>{title}</h2>
        <span className="spacer" />
        <div className="mode-filter" role="tablist" aria-label="Chart range">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              className="mode-filter-btn"
              data-active={range === r.id ? 'true' : undefined}
              role="tab"
              aria-selected={range === r.id}
              onClick={() => setRange(r.id)}
            >
              {r.label}
            </button>
          ))}
        </div>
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
        ) : (
          <DailyBars days={sliced} variant={view} />
        )}
      </div>
    </section>
  );
}
