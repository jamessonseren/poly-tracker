import { GRADE_LABEL, type Grade } from '@/lib/wallet-analysis';
import { pct, shortAddress, tone } from '@/lib/format';

export function WalletCell({ address, name, sub }: { address: string; name: string; sub?: string }) {
  return (
    <div className="wa-wallet">
      <a href={`https://polymarket.com/profile/${address}`} target="_blank" rel="noreferrer" title={address}>
        {name}
      </a>
      <div className="wa-wallet-sub mono">
        <a href={`https://future.news/address/${address}`} target="_blank" rel="noreferrer" title="future.news profile">
          {name === shortAddress(address) ? 'future.news' : shortAddress(address)}
        </a>
        {sub ? <span> · {sub}</span> : null}
      </div>
    </div>
  );
}

export function GradePill({ grade }: { grade: Grade }) {
  return <span className={`pill grade-${grade}`}>{GRADE_LABEL[grade]}</span>;
}

export function ProsCons({ items, kind }: { items: string[]; kind: 'pro' | 'con' }) {
  if (items.length === 0) return <span className="wa-none">—</span>;
  return (
    <ul className={`wa-list wa-${kind}`}>
      {items.map((t) => (
        <li key={t}>{t}</li>
      ))}
    </ul>
  );
}

/**
 * The 95% bootstrap interval on return per $1, against zero.
 *
 * Drawn because the interval is the whole story for a copy target: a +18% that
 * could be −2% reads very differently from one that cannot.
 */
const LO = -0.3;
const HI = 0.5;
const W = 120;
const H = 16;
const x = (v: number): number => ((Math.min(HI, Math.max(LO, v)) - LO) / (HI - LO)) * W;

export function CiBar({ ci, point }: { ci: [number, number]; point: number }) {
  const clear = ci[0] > 0;
  return (
    <span className="wa-ci" title={`95% CI ${pct(ci[0])} … ${pct(ci[1])}`}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
        <line x1={x(0)} x2={x(0)} y1={1} y2={H - 1} className="wa-ci-zero" />
        <rect
          x={x(ci[0])}
          y={H / 2 - 3}
          width={Math.max(2, x(ci[1]) - x(ci[0]))}
          height={6}
          rx={3}
          className={clear ? 'wa-ci-range clear' : 'wa-ci-range'}
        />
        <circle cx={x(point)} cy={H / 2} r={3.5} className="wa-ci-dot" />
      </svg>
      <span className="wa-ci-txt mono">
        {pct(ci[0], 0)}…{pct(ci[1], 0)}
      </span>
    </span>
  );
}

/** Older half → recent half of the window, coloured by the recent half. */
export function Trend({ first, second }: { first: number; second: number }) {
  const arrow = second - first > 0.03 ? '↗' : first - second > 0.03 ? '↘' : '→';
  return (
    <span className="mono wa-trend">
      <span className={first >= 0 ? 'up' : 'down'}>{pct(first, 0)}</span>
      <span className="wa-arrow"> {arrow} </span>
      <span className={second >= 0 ? 'up' : 'down'}>{pct(second, 0)}</span>
    </span>
  );
}

/** Below this many settled trades an ROI is an anecdote, and is shown as one. */
const MIN_SAMPLE = 20;

export function Roi({ roi, n }: { roi: number; n: number }) {
  if (n < MIN_SAMPLE) {
    return (
      <span className="wa-thin" title={`only ${n} settled trades`}>
        {pct(roi)} <span className="wa-vs">n={n}</span>
      </span>
    );
  }
  return <span className={tone(roi)}>{pct(roi)}</span>;
}
