'use client';

import { useState } from 'react';

/** Sunday first, as future.news lays its calendar out. */
const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

/** At most six characters, so a figure fits a narrow cell: +$4.2, −$85, +$1.2K, +$12K. */
function cellUsd(v: number): string {
  const a = Math.abs(v);
  const body =
    a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e4 ? `${Math.round(a / 1e3)}K` : a >= 1e3 ? `${(a / 1e3).toFixed(1)}K` : a >= 10 ? a.toFixed(0) : a.toFixed(1);
  return `${v < 0 ? '−' : '+'}$${body}`;
}

function totalUsd(v: number): string {
  const a = Math.abs(v);
  const body = a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(a >= 1e5 ? 0 : a >= 1e4 ? 1 : 2)}K` : a.toFixed(a >= 100 ? 0 : 1);
  return `${v < 0 ? '−' : '+'}$${body}`;
}

/**
 * One month of the target's daily realised P&L net of fees, Sunday first, in
 * UTC like the source. The whole history comes with the page, so stepping
 * months happens here: until 2026-11-06 each arrow was a link that re-rendered
 * the whole bot page (and re-read Polymarket) for a new `?tm=`.
 */
export function TargetCalendar({
  days,
  today,
}: {
  /** UTC day → [realised P&L net of fees, fees paid]. Days with no trading are absent. */
  days: Record<string, [number, number]>;
  /** The server's UTC day, so the first render matches on both sides. */
  today: string;
}) {
  const thisMonth = today.slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const keys = Object.keys(days);
  const firstMonth = keys.length > 0 ? keys.reduce((a, b) => (a < b ? a : b)).slice(0, 7) : thisMonth;

  const [y, m] = month.split('-').map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1));
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = first.getUTCDay();
  const values = Array.from({ length: count }, (_, i) => days[`${month}-${String(i + 1).padStart(2, '0')}`]);
  const total = values.reduce<number>((a, v) => a + (v?.[0] ?? 0), 0);
  const label = first.toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

  const cells: Array<{ day: number; v: [number, number] | undefined } | null> = [
    ...Array.from({ length: lead }, () => null),
    ...values.map((v, i) => ({ day: i + 1, v })),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  const canBack = month > firstMonth;
  const canForward = month < thisMonth;
  return (
    <div className="target-cal">
      <div className="target-cal-head">
        <button type="button" className="cal-nav" aria-label="Previous month" disabled={!canBack} onClick={() => setMonth(shiftMonth(month, -1))}>
          ‹
        </button>
        <span className="cal-month">{label}</span>
        <button type="button" className="cal-nav" aria-label="Next month" disabled={!canForward} onClick={() => setMonth(shiftMonth(month, 1))}>
          ›
        </button>
        {month !== thisMonth && (
          <button type="button" className="cal-today" onClick={() => setMonth(thisMonth)}>
            Today
          </button>
        )}
        <span className="spacer" />
        <span className={`cal-total ${total > 0 ? 'up' : total < 0 ? 'down' : ''}`} title="Realised P&L this month, net of fees (UTC days)">
          {totalUsd(total)}
        </span>
      </div>
      <div className="target-cal-grid">
        {WEEKDAYS.map((d, i) => (
          <div key={i} className="cal-wd">
            {d}
          </div>
        ))}
        {cells.map((c, i) => {
          if (!c) return <div key={i} className="cal-cell blank" />;
          const iso = `${month}-${String(c.day).padStart(2, '0')}`;
          const isToday = iso === today ? ' is-today' : '';
          if (!c.v || iso > today) {
            return (
              <div key={i} className={`cal-cell empty${isToday}`}>
                <span className="cal-day">{c.day}</span>
              </div>
            );
          }
          const [pnl, fee] = c.v;
          // One solid colour per sign: a gain is green and a loss red however
          // small. The figure says how much.
          const sign = pnl > 0.005 ? 'gain' : pnl < -0.005 ? 'loss' : 'flat';
          return (
            <div
              key={i}
              className={`cal-cell ${sign}${isToday}`}
              title={`${iso}: ${totalUsd(pnl)} realised, net of $${fee.toFixed(2)} fees`}
            >
              <span className="cal-day">{c.day}</span>
              <span className="cal-v">{cellUsd(pnl)}</span>
            </div>
          );
        })}
      </div>
      <div className="cal-foot">UTC days · realised, net of fees</div>
    </div>
  );
}
