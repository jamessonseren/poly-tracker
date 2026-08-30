'use client';

import { useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { dayLabel, signed, tone } from '@/lib/format';

type DayPoint = { day: string; daily: number; cumulative: number };
export type PnlChartVariant = 'cumulative' | 'daily';

/**
 * Polymarket-style line chart for cumulative or daily realised P&L.
 */
export function DailyBars({
  days,
  variant = 'cumulative',
}: {
  days: Array<[string, number]>;
  variant?: PnlChartVariant;
}) {
  const uid = useId().replace(/:/g, '');
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);

  const points = useMemo(() => buildPoints(days), [days]);
  const active = hover !== null ? points[hover] : points.at(-1);

  if (points.length === 0) return null;

  const valueAt = (p: DayPoint) => (variant === 'cumulative' ? p.cumulative : p.daily);
  const label =
    variant === 'cumulative' ? 'Cumulative realised P&L' : 'Daily realised P&L';

  const w = 640;
  const h = 168;
  const pad = { t: 18, r: 20, b: 28, l: 20 };
  const innerW = w - pad.l - pad.r;
  const innerH = h - pad.t - pad.b;

  const values = points.map(valueAt);
  const minV = Math.min(0, ...values);
  const maxV = Math.max(0, ...values);
  const span = Math.max(maxV - minV, 0.01);
  const yPad = span * 0.08;
  const yMin = minV - yPad;
  const yMax = maxV + yPad;
  const ySpan = yMax - yMin;

  const xAt = (i: number) =>
    pad.l + (points.length === 1 ? innerW / 2 : (i / (points.length - 1)) * innerW);
  const yAt = (v: number) => pad.t + innerH - ((v - yMin) / ySpan) * innerH;
  const zeroY = yAt(0);

  const line = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(2)} ${yAt(valueAt(p)).toFixed(2)}`)
    .join(' ');
  const area = `${line} L ${xAt(points.length - 1).toFixed(2)} ${zeroY.toFixed(2)} L ${xAt(0).toFixed(2)} ${zeroY.toFixed(2)} Z`;

  const endVal = valueAt(points.at(-1)!);
  const stroke = endVal >= 0 ? 'var(--up)' : 'var(--down)';
  const fillUpId = `chart-fill-up-${uid}`;
  const fillDownId = `chart-fill-down-${uid}`;
  const fillId = endVal >= 0 ? fillUpId : fillDownId;

  function onMove(clientX: number) {
    const el = wrapRef.current;
    if (!el || points.length === 0) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const idx = points.length === 1 ? 0 : Math.round(ratio * (points.length - 1));
    setHover(idx);
  }

  const hi = hover ?? points.length - 1;
  const activeVal = valueAt(points[hi]!);
  const tipX = xAt(hi);
  const tipY = yAt(activeVal);

  return (
    <div
      className="pnl-chart-wrap"
      ref={wrapRef}
      style={{ '--chart-x-inset': `${(pad.l / w) * 100}%` } as CSSProperties}
    >
      <div className="pnl-chart-head">
        <span className="pnl-chart-label">{label}</span>
        {active && (
          <span className={`pnl-chart-current ${tone(valueAt(active))}`}>
            {signed(valueAt(active))}
          </span>
        )}
      </div>

      <svg
        className="pnl-chart"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label} over ${points.length} days`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => onMove(e.clientX)}
        onTouchStart={(e) => onMove(e.touches[0]?.clientX ?? 0)}
        onTouchMove={(e) => onMove(e.touches[0]?.clientX ?? 0)}
      >
        <defs>
          <linearGradient id={fillUpId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--up)" stopOpacity="0.35" />
            <stop offset="100%" stopColor="var(--up)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={fillDownId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--down)" stopOpacity="0" />
            <stop offset="100%" stopColor="var(--down)" stopOpacity="0.35" />
          </linearGradient>
        </defs>

        {[0.25, 0.5, 0.75].map((f) => (
          <line
            key={f}
            x1={pad.l}
            x2={w - pad.r}
            y1={pad.t + innerH * f}
            y2={pad.t + innerH * f}
            className="pnl-chart-grid"
          />
        ))}

        {minV < 0 && maxV > 0 && (
          <line x1={pad.l} x2={w - pad.r} y1={zeroY} y2={zeroY} className="pnl-chart-zero" />
        )}

        <path d={area} fill={`url(#${fillId})`} />
        <path d={line} fill="none" stroke={stroke} strokeWidth="2.5" vectorEffect="non-scaling-stroke" />

        {hover !== null && (
          <>
            <line x1={tipX} x2={tipX} y1={pad.t} y2={h - pad.b} className="pnl-chart-cross" />
            <circle cx={tipX} cy={tipY} r="5" className="pnl-chart-dot" stroke={stroke} />
          </>
        )}
      </svg>

      {active && hover !== null && (
        <div
          className="pnl-chart-tooltip"
          style={{
            left: `${(tipX / w) * 100}%`,
            top: `${(tipY / h) * 100}%`,
          }}
        >
          <div className="pnl-chart-tooltip-date">{formatDay(active.day)}</div>
          <div className="pnl-chart-tooltip-row">
            <span>Daily</span>
            <span className={tone(active.daily)}>{signed(active.daily)}</span>
          </div>
          {variant === 'cumulative' && (
            <div className="pnl-chart-tooltip-row">
              <span>Total</span>
              <span className={tone(active.cumulative)}>{signed(active.cumulative)}</span>
            </div>
          )}
        </div>
      )}

      <div className="bar-axis">
        <span className="bar-axis-label bar-axis-start">{dayLabel(points[0]!.day)}</span>
        <span className="bar-axis-label bar-axis-end">{dayLabel(points.at(-1)!.day)}</span>
      </div>
    </div>
  );
}

function buildPoints(days: Array<[string, number]>): DayPoint[] {
  let cumulative = 0;
  return days.map(([day, daily]) => {
    cumulative += daily;
    return { day, daily, cumulative };
  });
}

function formatDay(day: string): string {
  const d = new Date(`${day}T12:00:00`);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
