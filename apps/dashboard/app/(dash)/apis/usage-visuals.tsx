import type { Pace, Period } from '@/lib/apis';

const DAY_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dayLabel = (day: string) => DAY_FMT.format(Date.parse(`${day}T00:00:00Z`));

/** ok under 70% of the allowance, warn under 90% or on pace to run out, down beyond. */
export function paceTone(p: Pace): 'ok' | 'warn' | 'down' {
  if (p.share >= 0.9) return 'down';
  if (p.share >= 0.7 || p.runsOutOn) return 'warn';
  return 'ok';
}

/** A ring: how much of the allowance is used. */
export function Gauge({ share, tone, caption }: { share: number; tone: 'ok' | 'warn' | 'down'; caption: string }) {
  const R = 42;
  const C = 2 * Math.PI * R;
  const shown = Math.min(1, Math.max(0, share));
  // A sliver stays visible at 0.1%, so "in use" never looks like "nothing".
  const arc = shown > 0 ? Math.max(C * 0.012, C * shown) : 0;
  const pct = share * 100;
  const text = pct === 0 ? '0%' : pct < 0.1 ? '<0.1%' : pct < 10 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
  return (
    <svg className={`api-gauge ${tone}`} viewBox="0 0 100 100" role="img" aria-label={`${text} ${caption}`}>
      <circle cx="50" cy="50" r={R} className="track" />
      {arc > 0 ? (
        <circle cx="50" cy="50" r={R} className="arc" strokeDasharray={`${arc} ${C}`} transform="rotate(-90 50 50)" />
      ) : null}
      <text x="50" y="50" className="pct">
        {text}
      </text>
      <text x="50" y="66" className="cap">
        {caption}
      </text>
    </svg>
  );
}

/**
 * The period at a glance, as Alchemy's own dashboard draws it: the month-to-date
 * line against the allowance, a dashed projection to the period's end at today's
 * pace, and daily bars on their own scale underneath. Days not read are left
 * out of the line (dotted from the period's start, which is always zero).
 */
export function PeriodChart({
  period,
  cumulative,
  daily,
  pace,
  today,
  fmt,
  unit,
}: {
  period: Period;
  cumulative: Array<{ day: string; v: number }>;
  daily: Map<string, number>;
  pace: Pace;
  today: string;
  fmt: (n: number) => string;
  unit: string;
}) {
  const W = 320;
  const H = 128;
  const L = 6;
  const R = 6;
  const T = 14;
  const B = 18;
  const plotW = W - L - R;
  const plotH = H - T - B;
  const n = period.days.length;
  const x = (i: number) => L + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const top = Math.max(pace.allowance, pace.projected, ...cumulative.map((c) => c.v), 1) * 1.08;
  const y = (v: number) => T + plotH - (v / top) * plotH;
  const index = new Map(period.days.map((d, i) => [d, i]));
  const pts = cumulative.filter((c) => index.has(c.day)).map((c) => ({ i: index.get(c.day)!, v: c.v, day: c.day }));
  const last = pts.at(-1);
  const maxDaily = Math.max(1, ...daily.values());
  const barH = plotH * 0.38;
  const bw = Math.max(2, plotW / n - 3);
  const todayIdx = index.get(today);
  const over = pace.projected > pace.allowance;
  const tick = [0, Math.floor((n - 1) / 2), n - 1];

  return (
    <svg className="api-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${fmt(pace.used)} of ${fmt(pace.allowance)} ${unit} used`}>
      {/* daily bars, own scale */}
      {period.days.map((day, i) => {
        const v = daily.get(day);
        if (v === undefined) return null;
        const h = Math.max(1.5, (v / maxDaily) * barH);
        return (
          <rect key={day} x={x(i) - bw / 2} y={T + plotH - h} width={bw} height={h} rx={1} className={day === today ? 'bar today' : 'bar'}>
            <title>{`${dayLabel(day)}: ${fmt(v)} ${unit}${day === today ? ' so far' : ''}`}</title>
          </rect>
        );
      })}

      {/* allowance */}
      <line x1={L} x2={W - R} y1={y(pace.allowance)} y2={y(pace.allowance)} className="limit" />
      <text x={W - R} y={y(pace.allowance) - 4} className="limit-label">
        {fmt(pace.allowance)} allowance
      </text>

      {/* today */}
      {todayIdx !== undefined ? <line x1={x(todayIdx)} x2={x(todayIdx)} y1={T} y2={T + plotH} className="today-line" /> : null}

      {/* month to date: dotted from the period's zero to the first read, solid through the reads */}
      {pts.length > 0 && pts[0]!.i > 0 ? <line x1={x(0)} y1={y(0)} x2={x(pts[0]!.i)} y2={y(pts[0]!.v)} className="cum gap" /> : null}
      {pts.length > 1 ? <polyline points={pts.map((p) => `${x(p.i)},${y(p.v)}`).join(' ')} className="cum" /> : null}

      {/* projection to the period's end */}
      {last && pace.perDay > 0 && last.i < n - 1 ? (
        <line x1={x(last.i)} y1={y(last.v)} x2={x(n - 1)} y2={y(pace.projected)} className={`proj${over ? ' over' : ''}`}>
          <title>{`At today's pace: ${fmt(pace.projected)} ${unit} by ${dayLabel(period.days[n - 1]!)}`}</title>
        </line>
      ) : null}
      {last ? (
        <circle cx={x(last.i)} cy={y(last.v)} r={3} className="dot">
          <title>{`${dayLabel(last.day)}: ${fmt(last.v)} ${unit} month to date`}</title>
        </circle>
      ) : null}

      {/* axis */}
      <line x1={L} x2={W - R} y1={T + plotH} y2={T + plotH} className="axis" />
      {tick.map((i, k) => (
        <text key={i} x={x(i)} y={H - 4} className="tick" textAnchor={k === 0 ? 'start' : k === 2 ? 'end' : 'middle'}>
          {dayLabel(period.days[i]!)}
        </text>
      ))}
    </svg>
  );
}
