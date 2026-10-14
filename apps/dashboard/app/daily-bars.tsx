'use client';

import { useId, useMemo, useRef, useState } from 'react';
import { dayLabel, signed, tone } from '@/lib/format';

type DayPoint = { day: string; daily: number; cumulative: number };
export type PnlChartVariant = 'cumulative' | 'daily';

/**
 * Total P&L as a line chart; daily P&L as bars from the zero line.
 */
export function DailyBars({
  days,
  variant = 'cumulative',
}: {
  days: Array<[string, number]>;
  variant?: PnlChartVariant;
}) {
  const uid = useId().replace(/:/g, '');
  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);

  const points = useMemo(() => buildPoints(days), [days]);
  const active = hover !== null ? points[hover] : points.at(-1);

  if (points.length === 0) return null;

  const isBar = variant === 'daily';
  const valueAt = (p: DayPoint) => (variant === 'cumulative' ? p.cumulative : p.daily);
  const label =
    variant === 'cumulative' ? 'Cumulative realised P&L' : 'Daily realised P&L';

  const w = 640;
  const h = 188;
  const pad = { t: 18, r: 52, b: 36, l: 52 };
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
  // Bar centres sit in equal slots so width and position stay consistent.
  const barSlot = innerW / points.length;
  const xBarAt = (i: number) => pad.l + barSlot * (i + 0.5);
  const barW = Math.max(4, barSlot * 0.72);
  const yAt = (v: number) => pad.t + innerH - ((v - yMin) / ySpan) * innerH;
  const zeroY = yAt(0);
  const xFor = (i: number) => (isBar ? xBarAt(i) : xAt(i));

  const line = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(2)} ${yAt(valueAt(p)).toFixed(2)}`)
    .join(' ');
  const area = `${line} L ${xAt(points.length - 1).toFixed(2)} ${zeroY.toFixed(2)} L ${xAt(0).toFixed(2)} ${zeroY.toFixed(2)} Z`;

  const endVal = valueAt(points.at(-1)!);
  const stroke = endVal >= 0 ? 'var(--up)' : 'var(--down)';
  const fillUpId = `chart-fill-up-${uid}`;
  const fillDownId = `chart-fill-down-${uid}`;
  const fillId = endVal >= 0 ? fillUpId : fillDownId;

  /** Map pointer X → day index using the same geometry as the drawn series. */
  function onMove(clientX: number) {
    const el = svgRef.current;
    if (!el || points.length === 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    // SVG stretches with preserveAspectRatio="none" — scale client → viewBox.
    const svgX = ((clientX - rect.left) / rect.width) * w;

    let idx: number;
    if (points.length === 1) {
      idx = 0;
    } else if (isBar) {
      // Bars occupy equal slots across the padded plot; pick the slot under the cursor.
      idx = Math.floor((svgX - pad.l) / barSlot);
      idx = Math.max(0, Math.min(points.length - 1, idx));
    } else {
      const t = (svgX - pad.l) / innerW;
      idx = Math.round(Math.max(0, Math.min(1, t)) * (points.length - 1));
    }
    setHover(idx);
  }

  const hi = hover ?? points.length - 1;
  const activeVal = valueAt(points[hi]!);
  const tipX = xFor(hi);
  const tipY = yAt(activeVal);
  const tipAlign = tooltipAlign(tipX, w);
  const tipFlip = tipY / h < 0.38 ? 'below' : 'above';

  return (
    <div className="pnl-chart-wrap">
      <div className="pnl-chart-head">
        <span className="pnl-chart-label">{label}</span>
        {active && (
          <span className={`pnl-chart-current ${tone(valueAt(active))}`}>
            {signed(valueAt(active))}
          </span>
        )}
      </div>

      <div className="pnl-chart-canvas">
      <svg
        ref={svgRef}
        className="pnl-chart"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        overflow="hidden"
        role="img"
        aria-label={`${label} over ${points.length} days`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => onMove(e.clientX)}
        onTouchStart={(e) => onMove(e.touches[0]?.clientX ?? 0)}
        onTouchMove={(e) => onMove(e.touches[0]?.clientX ?? 0)}
      >
        {!isBar && (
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
        )}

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

        {isBar ? (
          points.map((p, i) => {
            const v = p.daily;
            const x = xBarAt(i);
            const y = yAt(v);
            const top = Math.min(y, zeroY);
            const height = Math.max(Math.abs(y - zeroY), v === 0 ? 1.5 : 0);
            const up = v >= 0;
            return (
              <rect
                key={p.day}
                x={x - barW / 2}
                y={top}
                width={barW}
                height={height}
                rx={2}
                className={`pnl-bar ${up ? 'up' : 'down'}${hover === i ? ' is-hover' : ''}`}
              />
            );
          })
        ) : (
          <>
            <path d={area} fill={`url(#${fillId})`} />
            <path
              d={line}
              fill="none"
              stroke={stroke}
              strokeWidth="2.5"
              vectorEffect="non-scaling-stroke"
            />
          </>
        )}

        {hover !== null && (
          <>
            <line x1={tipX} x2={tipX} y1={pad.t} y2={h - pad.b} className="pnl-chart-cross" />
            {!isBar && (
              <circle cx={tipX} cy={tipY} r="5" className="pnl-chart-dot" stroke={stroke} />
            )}
          </>
        )}

        <text x={pad.l} y={h - 12} className="pnl-chart-axis-label" textAnchor="start">
          {dayLabel(points[0]!.day)}
        </text>
        <text x={w - pad.r} y={h - 12} className="pnl-chart-axis-label" textAnchor="end">
          {dayLabel(points.at(-1)!.day)}
        </text>
      </svg>

      {active && hover !== null && (
        <div
          className="pnl-chart-tooltip"
          data-align={tipAlign}
          data-flip={tipFlip}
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
      </div>
    </div>
  );
}

function tooltipAlign(tipX: number, width: number): 'start' | 'center' | 'end' {
  const pct = tipX / width;
  if (pct < 0.22) return 'start';
  if (pct > 0.78) return 'end';
  return 'center';
}

function buildPoints(days: Array<[string, number]>): DayPoint[] {
  let cumulative = 0;
  return days.map(([day, daily]) => {
    cumulative += daily;
    return { day, daily, cumulative };
  });
}

/** `day` is already a JST YYYY-MM-DD key from the bot — do not re-parse in the browser zone. */
function formatDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return day;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[m - 1]} ${d}, ${y}`;
}
