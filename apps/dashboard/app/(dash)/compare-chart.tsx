'use client';

import { useId, useRef, useState } from 'react';
import { signed, tone } from '@/lib/format';
import { ZeroSplit } from './zero-split';

/** One day of the bot and its target, each as a return on what it traded. */
export interface CompareRow {
  day: string;
  /** That day's realised P&L ÷ that day's traded dollars. null = nothing traded. */
  botDaily: number | null;
  tgtDaily: number | null;
  /** Running Σ realised ÷ Σ traded, from the start of the window. */
  botTotal: number | null;
  tgtTotal: number | null;
  botUsd: number;
  botVol: number;
  tgtUsd: number;
  tgtVol: number;
}

type Variant = 'cumulative' | 'daily';

const W = 640;
const H = 128;
const PAD = { t: 14, r: 52, b: 22, l: 52 };
const INNER_W = W - PAD.l - PAD.r;
const INNER_H = H - PAD.t - PAD.b;

const pctText = (v: number | null): string => (v === null ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(2)}%`);

/**
 * The bot and its target as two stacked panels on the same days, each on its
 * own percentage scale. Not one chart with two y-axes: the bot's $1 copies
 * swing ±20% a day where a six-figure wallet swings ±2%, and a shared scale
 * would flatten the target into its zero line. What the comparison is for -
 * did we make money on the days they did - reads straight down the crosshair.
 */
export function CompareChart({ rows, variant, targetLabel }: { rows: CompareRow[]; variant: Variant; targetLabel: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const daily = variant === 'daily';
  const bot = rows.map((r) => (daily ? r.botDaily : r.botTotal));
  const tgt = rows.map((r) => (daily ? r.tgtDaily : r.tgtTotal));
  const hi = hover ?? rows.length - 1;
  const row = rows[hi];

  // Days on which both had a result, and how often they agreed in sign.
  const both = rows.filter((r) => r.botDaily !== null && r.tgtDaily !== null && r.botUsd !== 0 && r.tgtUsd !== 0);
  const agree = both.filter((r) => Math.sign(r.botUsd) === Math.sign(r.tgtUsd)).length;

  return (
    <div className="compare-chart">
      <div className="compare-legend">
        <span className="compare-key">
          <span className="compare-swatch bot" /> This bot
        </span>
        <span className="compare-key">
          <span className="compare-swatch target" /> Target · {targetLabel}
        </span>
        <span className="compare-note">
          {daily ? 'Daily' : 'Running'} realised P&amp;L ÷ dollars traded · each panel on its own scale
        </span>
        {both.length > 0 && (
          <span className="compare-agree" title="Days where both had a realised result, and how many had the same sign">
            same direction {agree}/{both.length} days
          </span>
        )}
      </div>
      <Panel title="This bot" values={bot} rows={rows} variant={variant} hover={hover} setHover={setHover} />
      <Panel title="Target" values={tgt} rows={rows} variant={variant} hover={hover} setHover={setHover} target />
      {row && (
        <div className="compare-readout">
          <span className="compare-readout-day">{formatDay(row.day)}</span>
          <span>
            Bot <b className={tone(daily ? (row.botDaily ?? 0) : (row.botTotal ?? 0))}>{pctText(daily ? row.botDaily : row.botTotal)}</b>
            {daily && <span className="faint-text"> ({signed(row.botUsd)} on ${row.botVol.toFixed(0)})</span>}
          </span>
          <span>
            Target <b className={tone(daily ? (row.tgtDaily ?? 0) : (row.tgtTotal ?? 0))}>{pctText(daily ? row.tgtDaily : row.tgtTotal)}</b>
            {daily && <span className="faint-text"> ({signed(row.tgtUsd)} on ${Math.round(row.tgtVol).toLocaleString()})</span>}
          </span>
        </div>
      )}
    </div>
  );
}

function Panel({
  title,
  values,
  rows,
  variant,
  hover,
  setHover,
  target = false,
}: {
  title: string;
  values: Array<number | null>;
  rows: CompareRow[];
  variant: Variant;
  hover: number | null;
  setHover: (i: number | null) => void;
  target?: boolean;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const strokeId = `compare-stroke-${useId().replace(/:/g, '')}`;
  const isBar = variant === 'daily';
  const present = values.filter((v): v is number => v !== null);
  // Symmetric about zero, so a gain and a loss of the same size look the same.
  const peak = Math.max(0.0001, ...present.map(Math.abs)) * 1.1;
  const yAt = (v: number) => PAD.t + INNER_H / 2 - (v / peak) * (INNER_H / 2);
  const zeroY = yAt(0);
  const slot = INNER_W / Math.max(1, rows.length);
  const xBar = (i: number) => PAD.l + slot * (i + 0.5);
  const xLine = (i: number) => PAD.l + (rows.length === 1 ? INNER_W / 2 : (i / (rows.length - 1)) * INNER_W);
  const xAt = isBar ? xBar : xLine;
  const barW = Math.max(3, slot * 0.7);

  // A line with gaps where there was nothing to measure.
  let path = '';
  let pen = false;
  values.forEach((v, i) => {
    if (v === null) {
      pen = false;
      return;
    }
    path += `${pen ? 'L' : 'M'} ${xLine(i).toFixed(2)} ${yAt(v).toFixed(2)} `;
    pen = true;
  });

  function onMove(clientX: number) {
    const el = svgRef.current;
    if (!el || rows.length === 0) return;
    const rect = el.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * W;
    const i = isBar
      ? Math.floor((x - PAD.l) / slot)
      : Math.round(((x - PAD.l) / INNER_W) * (rows.length - 1));
    setHover(Math.max(0, Math.min(rows.length - 1, i)));
  }

  const hi = hover;
  return (
    <div className={`compare-panel${target ? ' is-target' : ''}`}>
      <div className="compare-panel-title">{title}</div>
      <svg
        ref={svgRef}
        className="pnl-chart compare-svg"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${title}: return on dollars traded over ${rows.length} days`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => onMove(e.clientX)}
        onTouchStart={(e) => onMove(e.touches[0]?.clientX ?? 0)}
        onTouchMove={(e) => onMove(e.touches[0]?.clientX ?? 0)}
      >
        <defs>
          <ZeroSplit id={strokeId} zeroY={zeroY} height={H} />
        </defs>
        <line x1={PAD.l} x2={W - PAD.r} y1={zeroY} y2={zeroY} className="pnl-chart-zero" />
        <text x={PAD.l - 6} y={yAt(peak / 1.1) + 4} className="pnl-chart-axis-label" textAnchor="end">
          {pctText(peak / 1.1)}
        </text>
        <text x={PAD.l - 6} y={zeroY + 4} className="pnl-chart-axis-label" textAnchor="end">
          0%
        </text>
        <text x={PAD.l - 6} y={yAt(-peak / 1.1) + 4} className="pnl-chart-axis-label" textAnchor="end">
          {pctText(-peak / 1.1)}
        </text>

        {isBar
          ? values.map((v, i) => {
              if (v === null) return null;
              const y = yAt(v);
              return (
                <rect
                  key={rows[i]!.day}
                  x={xBar(i) - barW / 2}
                  y={Math.min(y, zeroY)}
                  width={barW}
                  height={Math.max(Math.abs(y - zeroY), 1.5)}
                  rx={2}
                  className={`pnl-bar ${v >= 0 ? 'up' : 'down'}${hi === i ? ' is-hover' : ''}`}
                />
              );
            })
          : path && (
              <path
                d={path}
                fill="none"
                stroke={`url(#${strokeId})`}
                strokeWidth="2"
                strokeDasharray={target ? '5 4' : undefined}
                vectorEffect="non-scaling-stroke"
              />
            )}

        {hi !== null && <line x1={xAt(hi)} x2={xAt(hi)} y1={PAD.t} y2={H - PAD.b} className="pnl-chart-cross" />}
        {hi !== null && !isBar && values[hi] !== null && (
          <circle cx={xLine(hi)} cy={yAt(values[hi]!)} r="4.5" className="pnl-chart-dot" stroke={values[hi]! >= 0 ? 'var(--up)' : 'var(--down)'} />
        )}

        {target && rows.length > 0 && (
          <>
            <text x={PAD.l} y={H - 6} className="pnl-chart-axis-label" textAnchor="start">
              {formatDay(rows[0]!.day)}
            </text>
            <text x={W - PAD.r} y={H - 6} className="pnl-chart-axis-label" textAnchor="end">
              {formatDay(rows.at(-1)!.day)}
            </text>
          </>
        )}
      </svg>
    </div>
  );
}

function formatDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return day;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[m - 1]} ${d}`;
}
