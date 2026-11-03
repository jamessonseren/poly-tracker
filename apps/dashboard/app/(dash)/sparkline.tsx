import { signed } from '@/lib/format';
import { ZeroSplit } from './zero-split';

const PAD = 2;

/**
 * Cumulative realised P&L over a short window (Pipeline → Paper bots), with its
 * total. Starts at zero, so the line shows where the window's result came from.
 */
export function Sparkline({
  id,
  days,
  label,
  width = 84,
}: {
  id: string;
  days: number[];
  label: string;
  /** Narrower in Overview's Bots table, which has to fit a dozen other columns. */
  width?: number;
}) {
  const total = days.reduce((s, d) => s + d, 0);
  return (
    <span className="spark" title={`${label}: ${signed(total)} realised`}>
      <SparkLine id={id} days={days} label={label} width={width} />
      <span className={`n ${total > 0 ? 'up' : total < 0 ? 'down' : 'faint'}`}>{signed(total)}</span>
    </span>
  );
}

/** The line alone, for a cell that prints its own figure (the Bots page). */
export function SparkLine({
  id,
  days,
  label,
  width: W,
  height: H = 24,
}: {
  id: string;
  days: number[];
  label: string;
  width: number;
  height?: number;
}) {
  const total = days.reduce((s, d) => s + d, 0);
  let run = 0;
  const points = [0, ...days.map((d) => (run += d))];
  const lo = Math.min(0, ...points);
  const hi = Math.max(0, ...points);
  const span = Math.max(hi - lo, 0.01);
  const x = (i: number) => PAD + (i / (points.length - 1)) * (W - 2 * PAD);
  const y = (v: number) => PAD + (1 - (v - lo) / span) * (H - 2 * PAD);
  const line = points.map((v, i) => `${i === 0 ? 'M' : 'L'} ${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const gid = `spark-${id}`;
  const active = days.some((d) => d !== 0);
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label} P&L ${signed(total)}`}>
      <defs>
        <ZeroSplit id={gid} zeroY={y(0)} height={H} />
      </defs>
      <line x1={PAD} x2={W - PAD} y1={y(0)} y2={y(0)} className="spark-zero" />
      {active ? <path d={line} fill="none" stroke={`url(#${gid})`} strokeWidth="1.5" strokeLinejoin="round" /> : null}
    </svg>
  );
}
