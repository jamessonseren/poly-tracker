'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { dayLabel, pct, signed, tone, type ChartDay } from '@/lib/format';
import { ZeroSplit } from './zero-split';

export type PnlChartVariant = 'cumulative' | 'daily';
export type PnlChartStyle = 'bar' | 'line';

export type ChartSeries = {
  id: string;
  label: string;
  color: string;
  days: ChartDay[];
  /**
   * A simulated series (the review's held-out week): drawn dashed / hatched,
   * never mistaken for real trades.
   */
  simulated?: boolean;
  /** Draw this series only on days inside [from, to] (YYYY-MM-DD, inclusive). */
  span?: [string, string];
};

/** Whether series `s` has a mark on `day`. */
const inSpan = (s: ChartSeries, day: string): boolean => !s.span || (day >= s.span[0] && day <= s.span[1]);

type Point = {
  day: string;
  /** Per-series daily PnL for the graph (bars / daily line). */
  values: number[];
  /** Per-series extras for the number toggles. */
  rows: Array<{
    realized: number;
    entries: number;
    spent: number;
    cumPnl: number;
    cumSpent: number;
    cumEntries: number;
    dailyRoi: number | null;
    totalRoi: number | null;
  }>;
};

const CHART_H = 460;

/**
 * P&L chart. Style (bar / line) is chosen by the user; Total vs Daily only
 * changes whether the values are cumulative or that day's. Numbers for every
 * day sit above the mark when their toggles are on.
 *
 * The viewBox width tracks the rendered aspect ratio so SVG text is not stretched
 * by preserveAspectRatio="none" (that looked like a zoomed-in font).
 */
export function DailyBars({
  series,
  variant = 'cumulative',
  style = 'line',
  showPnl = true,
  showRoi = false,
  showEntries = false,
  measure = 'realised P&L',
  seriesNoun = 'portfolio',
}: {
  series: ChartSeries[];
  variant?: PnlChartVariant;
  style?: PnlChartStyle;
  showPnl?: boolean;
  showRoi?: boolean;
  showEntries?: boolean;
  /** What the values are, for the heading: the Wallets page charts P&L with open positions, not realised. */
  measure?: string;
  seriesNoun?: string;
}) {
  const uid = useId().replace(/:/g, '');
  const svgRef = useRef<SVGSVGElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  // Matches the on-screen width/height so 1 viewBox unit is square in pixels.
  const [vbW, setVbW] = useState(960);

  const points = useMemo(() => buildPoints(series), [series]);
  const multi = series.length > 1;
  // More than one real (non-sim) series: keep each series' colour on gains so
  // portfolios stay distinguishable; losses are always red. A lone real series
  // (even with the review sim beside it) uses the usual up / down fills.
  const multiReal = series.filter((s) => !s.simulated).length > 1;
  const isBar = style === 'bar';
  const valueAt = (p: Point, s: number) => (variant === 'cumulative' ? p.rows[s]!.cumPnl : p.values[s]!);
  const label = `${variant === 'cumulative' ? 'Cumulative' : 'Daily'} ${measure}${multi ? ` by ${seriesNoun}` : ''}`;
  /** Real / paper activity that day — review-sim must not draw beside it. */
  const dayHasTrades = (p: Point) =>
    series.some(
      (s, si) =>
        !s.simulated &&
        (p.rows[si]!.entries > 0 || p.rows[si]!.spent > 0 || Math.abs(p.rows[si]!.realized) > 1e-9),
    );
  /** Series drawn on this day (sim yields to real trades). */
  const visibleOn = (p: Point) =>
    series
      .map((s, si) => ({ s, si }))
      .filter(({ s }) => inSpan(s, p.day) && !(s.simulated && dayHasTrades(p)));

  useEffect(() => {
    if (points.length === 0) return;
    const el = canvasRef.current;
    if (!el) return;
    const sync = () => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      setVbW(Math.max(640, Math.round((r.width / r.height) * CHART_H)));
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [points.length]);

  if (points.length === 0 || series.length === 0) return null;

  const active = hover !== null ? points[hover] : points.at(-1);
  const primary = 0;
  const labelLines = (showPnl ? 1 : 0) + (showRoi ? 1 : 0) + (showEntries ? 1 : 0);
  const showAnyLabel = labelLines > 0;

  const w = vbW;
  const h = CHART_H;
  const pad = { t: 18 + labelLines * 12, r: 18, b: 36, l: 56 };
  const innerW = w - pad.l - pad.r;
  const innerH = h - pad.t - pad.b;

  const values = points.flatMap((p) => visibleOn(p).map(({ si }) => valueAt(p, si)));
  const minV = Math.min(0, ...values);
  const maxV = Math.max(0, ...values);
  const span = Math.max(maxV - minV, 0.01);
  const yPad = span * 0.1;
  const yMin = minV - yPad;
  const yMax = maxV + yPad;
  const ySpan = yMax - yMin;
  const yTicks = niceTicks(yMin, yMax, 8);

  const xAt = (i: number) =>
    pad.l + (points.length === 1 ? innerW / 2 : (i / (points.length - 1)) * innerW);
  const barSlot = innerW / points.length;
  const xBarAt = (i: number) => pad.l + barSlot * (i + 0.5);
  const yAt = (v: number) => pad.t + innerH - ((v - yMin) / ySpan) * innerH;
  const zeroY = yAt(0);

  const paths = series.map((ser, s) => {
    let d = '';
    let pen = false;
    points.forEach((p, i) => {
      // Outside its span the pen lifts: a simulated week draws only its own days.
      // On a day that already has real / paper trades, skip the sim mark too.
      if (!inSpan(ser, p.day) || (ser.simulated && dayHasTrades(p))) {
        pen = false;
        return;
      }
      const v = valueAt(p, s);
      d += `${pen ? 'L' : 'M'} ${xAt(i).toFixed(2)} ${yAt(v).toFixed(2)} `;
      pen = true;
    });
    return d;
  });

  const area =
    !multi && paths[0]
      ? `${paths[0]} L ${xAt(points.length - 1).toFixed(2)} ${zeroY.toFixed(2)} L ${xAt(0).toFixed(2)} ${zeroY.toFixed(2)} Z`
      : '';

  const strokeId = `chart-stroke-${uid}`;
  const fillId = `chart-fill-${uid}`;
  // Shrink labels a little when many days so every date still fits.
  const labelFont = points.length > 40 ? 8.5 : points.length > 24 ? 9.5 : 11;
  const labelGap = points.length > 40 ? 9 : 11;

  function onMove(clientX: number) {
    const el = svgRef.current;
    if (!el || points.length === 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((clientX - rect.left) / rect.width) * w;

    let idx: number;
    if (points.length === 1) {
      idx = 0;
    } else if (isBar) {
      idx = Math.floor((svgX - pad.l) / barSlot);
      idx = Math.max(0, Math.min(points.length - 1, idx));
    } else {
      const t = (svgX - pad.l) / innerW;
      idx = Math.round(Math.max(0, Math.min(1, t)) * (points.length - 1));
    }
    setHover(idx);
  }

  const hi = hover ?? points.length - 1;
  const tipX = isBar ? xBarAt(hi) : xAt(hi);
  const tipY = yAt(valueAt(points[hi]!, primary));
  const tipAlign = tooltipAlign(tipX, w);
  const tipFlip = tipY / h < 0.38 ? 'below' : 'above';

  return (
    <div className="pnl-chart-wrap">
      <div className="pnl-chart-head">
        <span className="pnl-chart-label">{label}</span>
        {active && !multi && (
          <span className="pnl-chart-nums">
            {showPnl && (
              <span className={`pnl-chart-current ${tone(valueAt(active, primary))}`}>
                {signed(valueAt(active, primary))}
              </span>
            )}
            {showRoi && (
              <span className={`pnl-chart-num ${tone(roiOf(active, primary, variant) ?? 0)}`}>
                ROI {formatRoi(roiOf(active, primary, variant))}
              </span>
            )}
            {showEntries && (
              <span className="pnl-chart-num">
                {variant === 'cumulative' ? active.rows[primary]!.cumEntries : active.rows[primary]!.entries}{' '}
                entries
              </span>
            )}
          </span>
        )}
      </div>

      {multi && (
        <div className="pnl-chart-legend" aria-hidden="true">
          {series.map((s) => (
            <span key={s.id} className="pnl-chart-legend-item">
              <span
                className="pnl-chart-swatch"
                style={s.simulated ? { background: 'transparent', border: `1.5px dashed ${s.color}` } : { background: s.color }}
              />
              {s.label}
            </span>
          ))}
        </div>
      )}

      <div className="pnl-chart-canvas" ref={canvasRef}>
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
          {!isBar && !multi && (
            <defs>
              <ZeroSplit id={strokeId} zeroY={zeroY} height={h} />
              <ZeroSplit id={fillId} zeroY={zeroY} height={h} fill />
            </defs>
          )}

          {yTicks.map((tick) => {
            const y = yAt(tick);
            if (y < pad.t - 2 || y > h - pad.b + 2) return null;
            const isZero = Math.abs(tick) < 1e-9;
            return (
              <g key={`yt-${tick}`}>
                <line
                  x1={pad.l}
                  x2={w - pad.r}
                  y1={y}
                  y2={y}
                  className={isZero ? 'pnl-chart-zero' : 'pnl-chart-grid'}
                />
                <text x={pad.l - 6} y={y + 3.5} className="pnl-chart-axis-label" textAnchor="end">
                  {axisMoney(tick)}
                </text>
              </g>
            );
          })}

          {isBar
            ? points.map((p, i) => {
                const visible = visibleOn(p);
                const n = visible.length;
                const dayCluster = barSlot * (n > 1 ? 0.84 : 0.72);
                const dayBarW = n > 1 ? Math.max(2, dayCluster / n) : Math.max(4, dayCluster);
                return visible.map(({ s, si }, vi) => {
                  const v = valueAt(p, si);
                  const x =
                    n === 1
                      ? xBarAt(i)
                      : xBarAt(i) - dayCluster / 2 + dayBarW * (vi + 0.5);
                  const y = yAt(v);
                  const top = Math.min(y, zeroY);
                  const height = Math.max(Math.abs(y - zeroY), v === 0 ? 1.5 : 0);
                  const loss = v < 0;
                  return (
                    <rect
                      key={`${p.day}-${s.id}`}
                      x={x - dayBarW / 2}
                      y={top}
                      width={Math.max(dayBarW - (n > 1 ? 1 : 0), 1.5)}
                      height={height}
                      rx={2}
                      className={`pnl-bar${hover === i ? ' is-hover' : ''}${
                        s.simulated || multiReal ? '' : loss ? ' down' : ' up'
                      }`}
                      // Simulated: dashed outline only (review holdout, not real trades).
                      // Multi-portfolio: series colour on gains, always red on losses.
                      style={
                        s.simulated
                          ? {
                              fill: 'none',
                              stroke: s.color,
                              strokeWidth: 1.4,
                              strokeDasharray: '3 2',
                              vectorEffect: 'non-scaling-stroke',
                            }
                          : multiReal
                            ? { fill: loss ? 'var(--down)' : s.color, opacity: 0.9 }
                            : undefined
                      }
                    />
                  );
                });
              })
            : multi
              ? series.map((s, si) => (
                  <path
                    key={s.id}
                    d={paths[si]}
                    fill="none"
                    stroke={s.color}
                    strokeWidth="2.2"
                    strokeDasharray={s.simulated ? '6 4' : undefined}
                    vectorEffect="non-scaling-stroke"
                  />
                ))
              : (
                <>
                  {area && <path d={area} fill={`url(#${fillId})`} />}
                  {paths[0] && (
                    <path
                      d={paths[0]}
                      fill="none"
                      stroke={`url(#${strokeId})`}
                      strokeWidth="2.5"
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                </>
              )}

          {/* Numbers for every day — P&L / ROI / Entries when their toggles are on. */}
          {showAnyLabel &&
            points.map((p, i) => {
              const visible = visibleOn(p);
              const n = visible.length;
              const dayCluster = barSlot * (n > 1 ? 0.84 : 0.72);
              const dayBarW = n > 1 ? Math.max(2, dayCluster / n) : Math.max(4, dayCluster);
              return visible.map(({ s, si }, vi) => {
                const row = p.rows[si]!;
                const pnl = variant === 'cumulative' ? row.cumPnl : row.realized;
                const v = valueAt(p, si);
                const x = isBar
                  ? n === 1
                    ? xBarAt(i)
                    : xBarAt(i) - dayCluster / 2 + dayBarW * (vi + 0.5)
                  : xAt(i);
                const y = yAt(v);
                const anchorY = isBar ? Math.min(y, zeroY) - 4 : y - 6;
                const fill = multiReal ? s.color : v >= 0 ? 'var(--up)' : 'var(--down)';
                const lines: Array<{ key: string; text: string; fill: string }> = [];
                if (showPnl) lines.push({ key: 'pnl', text: shortMoney(pnl), fill });
                if (showRoi) {
                  const roi = variant === 'cumulative' ? row.totalRoi : row.dailyRoi;
                  lines.push({
                    key: 'roi',
                    text: formatRoi(roi),
                    fill: roi === null ? 'var(--faint)' : roi >= 0 ? 'var(--up)' : 'var(--down)',
                  });
                }
                if (showEntries) {
                  const nEnt = variant === 'cumulative' ? row.cumEntries : row.entries;
                  lines.push({ key: 'ent', text: `${nEnt}`, fill: 'var(--muted)' });
                }
                if (lines.length === 0) return null;
                return (
                  <g key={`lbl-${p.day}-${s.id}`} className="pnl-chart-point-label">
                    {lines.map((line, li) => (
                      <text
                        key={line.key}
                        x={x}
                        y={anchorY - (lines.length - 1 - li) * labelGap}
                        textAnchor="middle"
                        className="pnl-chart-value-label"
                        style={{ fill: line.fill, fontSize: labelFont }}
                      >
                        {line.text}
                      </text>
                    ))}
                  </g>
                );
              });
            })}

          {hover !== null && (
            <>
              <line x1={tipX} x2={tipX} y1={pad.t} y2={h - pad.b} className="pnl-chart-cross" />
              {!isBar &&
                visibleOn(points[hi]!).map(({ s, si }) => (
                  <circle
                    key={s.id}
                    cx={xAt(hi)}
                    cy={yAt(valueAt(points[hi]!, si))}
                    r={multi ? 4 : 5}
                    className="pnl-chart-dot"
                    stroke={multiReal ? s.color : valueAt(points[hi]!, si) >= 0 ? 'var(--up)' : 'var(--down)'}
                  />
                ))}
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
            {visibleOn(active).map(({ s, si }) => {
              const row = active.rows[si]!;
              const pnl = variant === 'cumulative' ? row.cumPnl : row.realized;
              const roi = variant === 'cumulative' ? row.totalRoi : row.dailyRoi;
              const entries = variant === 'cumulative' ? row.cumEntries : row.entries;
              return (
                <div key={s.id} className="pnl-chart-tooltip-series">
                  {multi && (
                    <div className="pnl-chart-tooltip-name">
                      <span
                        className="pnl-chart-swatch"
                        style={
                          s.simulated
                            ? { background: 'transparent', border: `1.5px dashed ${s.color}` }
                            : { background: s.color }
                        }
                      />
                      {s.label}
                    </div>
                  )}
                  {showPnl && (
                    <div className="pnl-chart-tooltip-row">
                      <span>P&amp;L</span>
                      <span className={tone(pnl)}>{signed(pnl)}</span>
                    </div>
                  )}
                  {showRoi && (
                    <div className="pnl-chart-tooltip-row">
                      <span>ROI</span>
                      <span className={tone(roi ?? 0)}>{formatRoi(roi)}</span>
                    </div>
                  )}
                  {showEntries && (
                    <div className="pnl-chart-tooltip-row">
                      <span>Entries</span>
                      <span>{entries}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function roiOf(p: Point, s: number, variant: PnlChartVariant): number | null {
  return variant === 'cumulative' ? p.rows[s]!.totalRoi : p.rows[s]!.dailyRoi;
}

function formatRoi(v: number | null): string {
  return v === null ? '—' : pct(v);
}

function shortMoney(v: number): string {
  const n = Math.abs(v) < 0.005 ? 0 : v;
  const a = Math.abs(n);
  const body = a >= 100 ? a.toFixed(0) : a.toFixed(1);
  return `${n >= 0 ? '+' : '−'}$${body}`;
}

function axisMoney(v: number): string {
  if (Math.abs(v) < 1e-9) return '0';
  const a = Math.abs(v);
  const body = a >= 100 ? a.toFixed(0) : a >= 10 ? a.toFixed(1) : a.toFixed(2);
  return `${v < 0 ? '−' : ''}$${body}`;
}

function niceTicks(min: number, max: number, count: number): number[] {
  const span = Math.max(max - min, 0.01);
  const step = niceStep(span / Math.max(1, count - 1));
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step * 0.5; v += step) {
    const t = Math.abs(v) < step * 1e-6 ? 0 : Number(v.toFixed(8));
    ticks.push(t);
  }
  return ticks;
}

function niceStep(raw: number): number {
  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-6))));
  const err = raw / pow;
  const nice = err <= 1 ? 1 : err <= 2 ? 2 : err <= 5 ? 5 : 10;
  return nice * pow;
}

function tooltipAlign(tipX: number, width: number): 'start' | 'center' | 'end' {
  const x = tipX / width;
  if (x < 0.22) return 'start';
  if (x > 0.78) return 'end';
  return 'center';
}

function buildPoints(series: ChartSeries[]): Point[] {
  if (series.length === 0) return [];
  const len = series[0]!.days.length;
  const runs = series.map(() => ({ pnl: 0, spent: 0, entries: 0 }));
  const out: Point[] = [];
  for (let i = 0; i < len; i++) {
    const day = series[0]!.days[i]!.day;
    const values: number[] = [];
    const rows: Point['rows'] = [];
    series.forEach((s, si) => {
      const d = s.days[i] ?? { day, realized: 0, entries: 0, spent: 0 };
      runs[si]!.pnl += d.realized;
      runs[si]!.spent += d.spent;
      runs[si]!.entries += d.entries;
      values.push(d.realized);
      rows.push({
        realized: d.realized,
        entries: d.entries,
        spent: d.spent,
        cumPnl: runs[si]!.pnl,
        cumSpent: runs[si]!.spent,
        cumEntries: runs[si]!.entries,
        dailyRoi: d.spent > 0 ? d.realized / d.spent : null,
        totalRoi: runs[si]!.spent > 0 ? runs[si]!.pnl / runs[si]!.spent : null,
      });
    });
    out.push({ day, values, rows });
  }
  return out;
}

function formatDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return day;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[m - 1]} ${d}, ${y}`;
}
