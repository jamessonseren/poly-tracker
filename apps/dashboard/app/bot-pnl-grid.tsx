import Link from 'next/link';
import type { BotRow } from '@/lib/db';
import type { PeriodStats } from '@/lib/period';
import { emptyPeriodStats } from '@/lib/period';
import {
  maxDdLabel,
  money,
  recordLabel,
  roiLabel,
  roiPct,
  runningDaysLabel,
  signed,
  tone,
  winRateLabel,
  winRatePct,
} from '@/lib/format';
import type { PnlRange } from '@/lib/range';
import { DEFAULT_PNL_RANGE } from '@/lib/range';
import { ModeBadge } from './live-badge';
import { SlotLabel } from './slot-label';

/** One card per bot — period realised first; ROI / max DD / live book secondary. */
export function BotPnlGrid({
  bots,
  stats,
  range,
}: {
  bots: BotRow[];
  stats: Map<number, PeriodStats>;
  range: PnlRange;
}) {
  if (bots.length === 0) {
    return <p className="empty-inline">No bots in this filter.</p>;
  }

  const sorted = [...bots].sort(
    (a, b) => (stats.get(b.bot)?.realized ?? 0) - (stats.get(a.bot)?.realized ?? 0),
  );

  const rangeQuery = range === DEFAULT_PNL_RANGE ? '' : `?range=${range}`;

  return (
    <div className="bot-pnl-grid">
      {sorted.map((b) => {
        const start = Number(b.start_balance);
        const unrealized = Number(b.unrealized);
        const s = stats.get(b.bot) ?? emptyPeriodStats();
        const realized = s.realized;
        const staked = s.staked;
        const roi = roiPct(realized, staked);
        const mdd = s.maxDrawdown;
        return (
          <Link
            key={b.bot}
            href={`/bots/${b.bot}${rangeQuery}`}
            className={`bot-pnl-card${b.paper ? '' : ' is-live'}`}
          >
            <div className="bot-pnl-head">
              <span className="bot-pnl-name"><SlotLabel slot={b.bot} label={b.label} /></span>
              <ModeBadge paper={b.paper} />
            </div>
            <div className={`bot-pnl-value ${tone(realized)}`}>{signed(realized)}</div>
            <div className="bot-pnl-sub">realised</div>
            <div className="bot-pnl-meta">
              <span
                className={roi === null ? '' : tone(roi)}
                title={`Realised / traded (${money(staked)} staked)`}
              >
                ROI {roiLabel(realized, staked)}
              </span>
              <span
                className={mdd > 0.005 ? 'down' : ''}
                title="Worst peak-to-trough on realised path in this window"
              >
                MDD {maxDdLabel(mdd, start)}
              </span>
              <span className="bot-pnl-open" title="Mark-to-market on open positions (current)">
                open {signed(unrealized)}
              </span>
              <span>{money(Number(b.equity))} equity</span>
              <span>{runningDaysLabel(b.run_started_at)} run</span>
              <span title={recordLabel(s.wins, s.losses)}>
                {winRatePct(s.wins, s.losses) === null ? 'no closes' : `${winRateLabel(s.wins, s.losses)} win`}
              </span>
            </div>
          </Link>
        );
      })}
    </div>
  );
}
