'use client';

import { useState } from 'react';
import { DailyBars, type PnlChartVariant } from './daily-bars';

const VIEWS: { id: PnlChartVariant; label: string }[] = [
  { id: 'cumulative', label: 'Total' },
  { id: 'daily', label: 'Daily' },
];

export function PnlChartSection({
  days,
  stamp,
}: {
  days: Array<[string, number]>;
  stamp: string;
}) {
  const [view, setView] = useState<PnlChartVariant>('cumulative');

  return (
    <section className="card">
      <div className="card-head">
        <h2>P&amp;L chart</h2>
        <span className="spacer" />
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
      <div style={{ padding: '14px 20px 17px' }}>
        {days.length === 0 ? (
          <p style={{ color: 'var(--muted)', margin: 0 }}>Nothing has settled yet.</p>
        ) : (
          <DailyBars days={days} variant={view} />
        )}
      </div>
    </section>
  );
}
