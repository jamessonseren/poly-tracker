'use client';

import { useId, useState } from 'react';
import { ZeroSplit } from '../../zero-split';

const RANGES = [
  { key: '7D', days: 7 },
  { key: '30D', days: 30 },
  { key: '90D', days: 90 },
  { key: 'All', days: null },
] as const;
type RangeKey = (typeof RANGES)[number]['key'];

const W = 320;
const H = 168;
const PAD = { t: 8, r: 6, b: 18, l: 6 };

function usd(v: number, sign = true): string {
  const a = Math.abs(v);
  const body = a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(a >= 1e4 ? 1 : 2)}K` : a.toFixed(a >= 100 ? 0 : 2);
  return `${v < 0 ? '−' : sign ? '+' : ''}$${body}`;
}

/** Every UTC day from `from` to `to` inclusive. */
function daySpan(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`); t <= end; t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/**
 * The target's cumulative realised P&L net of fees over a chosen window,
 * from the same daily series as the calendar beside it. Starts at zero on the
 * window's first day, so the line shows where the window's result came from;
 * green above zero, red below (ZeroSplit). Hover reads a day off.
 */
export function TargetChart({ days, today }: { days: Record<string, [number, number]>; today: string }) {
  const [range, setRange] = useState<RangeKey>('All');
  const [hover, setHover] = useState<number | null>(null);
  const keys = Object.keys(days).sort();
  const span = RANGES.find((r) => r.key === range)!.days;
  const first = keys[0] ?? today;
  const from = span === null ? first : new Date(Date.parse(`${today}T00:00:00Z`) - (span - 1) * 86_400_000).toISOString().slice(0, 10);
  const series = daySpan(from, today);

  let run = 0;
  const points = series.map((day) => ({ day, v: (run += days[day]?.[0] ?? 0) }));
  const total = run;
  const lo = Math.min(0, ...points.map((p) => p.v));
  const hi = Math.max(0, ...points.map((p) => p.v));
  const spanV = Math.max(hi - lo, 0.01);
  const innerW = W - PAD.l - PAD.r;
  const innerH = H - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (points.length > 1 ? (i / (points.length - 1)) * innerW : innerW / 2);
  const y = (v: number) => PAD.t + (1 - (v - lo) / spanV) * innerH;
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(i).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
  const area = `${line} L ${x(points.length - 1).toFixed(1)} ${y(0).toFixed(1)} L ${x(0).toFixed(1)} ${y(0).toFixed(1)} Z`;
  const shown = hover === null ? null : points[hover];
  // One id per chart instance. It was `tgt-chart-${from}-${range}`, which for
  // 7D/30D/90D is the same on every card: the browser takes the first card's
  // gradient, and when that card is a slide the slider hides (display:none) the
  // gradient is not drawn, so the line and area vanished on slot 101's other
  // portfolios (005 at 90D, 016 at 30D/90D, ...) once an earlier card had been
  // set to that range. `range` stays in it so a switch redraws the gradient.
  const id = `tgt-chart-${useId().replace(/:/g, '')}-${range}`;

  function onMove(e: React.PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const fx = ((e.clientX - box.left) / box.width) * W;
    const i = Math.round(((fx - PAD.l) / innerW) * (points.length - 1));
    setHover(Math.max(0, Math.min(points.length - 1, i)));
  }

  return (
    <div className="target-chart">
      <div className="tc-head">
        <div className="mode-filter tc-ranges" role="tablist" aria-label="Chart range">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              role="tab"
              className="mode-filter-btn"
              aria-selected={r.key === range}
              data-active={r.key === range ? 'true' : undefined}
              onClick={() => setRange(r.key)}
            >
              {r.key}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <span className={`tc-total ${(shown?.v ?? total) > 0 ? 'up' : (shown?.v ?? total) < 0 ? 'down' : ''}`}>
          {usd(shown ? shown.v : total)}
        </span>
      </div>
      <svg
        className="tc-svg"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Cumulative realised P&L, ${range}: ${usd(total)}`}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <ZeroSplit id={`${id}-l`} zeroY={y(0)} height={H} />
          <ZeroSplit id={`${id}-f`} zeroY={y(0)} height={H} fill />
        </defs>
        <line x1={PAD.l} x2={W - PAD.r} y1={y(0)} y2={y(0)} className="tc-zero" vectorEffect="non-scaling-stroke" />
        {points.length > 1 && (
          <>
            <path d={area} fill={`url(#${id}-f)`} stroke="none" />
            <path d={line} fill="none" stroke={`url(#${id}-l)`} strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </>
        )}
        {shown && hover !== null && (
          <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} className="tc-cross" vectorEffect="non-scaling-stroke" />
        )}
      </svg>
      <div className="tc-foot">
        <span>{shown ? shown.day : series[0]}</span>
        <span>
          {shown
            ? `${usd(days[shown.day]?.[0] ?? 0)} that day`
            : `${hi > 0 ? `peak ${usd(hi)}` : ''}${hi > 0 && lo < 0 ? ' · ' : ''}${lo < 0 ? `low ${usd(lo)}` : ''}`}
        </span>
        <span>{shown ? '' : today}</span>
      </div>
    </div>
  );
}
