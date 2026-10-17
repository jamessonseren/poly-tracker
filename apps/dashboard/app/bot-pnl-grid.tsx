import Link from 'next/link';
import type { BotRow, ClosedRecord } from '@/lib/db';
import { emptyClosedRecord } from '@/lib/db';
import {
  bankrollRoiLabel,
  bankrollRoiPct,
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
import { ModeBadge } from './live-badge';
import { SlotLabel } from './slot-label';

/** One card per bot — realised P&L first; traded ROI / max DD secondary. */
export function BotPnlGrid({ bots, records }: { bots: BotRow[]; records: Map<number, ClosedRecord> }) {
  if (bots.length === 0) {
    return <p className="empty-inline">No bots in this filter.</p>;
  }

  const sorted = [...bots].sort((a, b) => Number(b.realized) - Number(a.realized));

  return (
    <div className="bot-pnl-grid">
      {sorted.map((b) => {
        const realized = Number(b.realized);
        const start = Number(b.start_balance);
        const unrealized = Number(b.unrealized);
        const rec = records.get(b.bot) ?? emptyClosedRecord();
        const staked = Number(rec.staked) || 0;
        const roi = roiPct(realized, staked);
        const bank = bankrollRoiPct(realized, start);
        const mdd = Number(rec.maxDrawdown) || 0;
        return (
          <Link
            key={b.bot}
            href={`/bots/${b.bot}`}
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
                className={bank === null ? 'bot-pnl-open' : `bot-pnl-open ${tone(bank)}`}
                title="Realised / start bankroll"
              >
                bank {bankrollRoiLabel(realized, start)}
              </span>
              <span
                className={mdd > 0.005 ? 'down' : ''}
                title="Worst peak-to-trough on start + cumulative realised"
              >
                MDD {maxDdLabel(mdd, start)}
              </span>
              <span className="bot-pnl-open" title="Mark-to-market on open positions">
                open {signed(unrealized)}
              </span>
              <span>{money(Number(b.equity))} equity</span>
              <span>{runningDaysLabel(b.run_started_at)} run</span>
              <span title={recordLabel(rec.wins, rec.losses)}>
                {winRatePct(rec.wins, rec.losses) === null ? 'no closes' : `${winRateLabel(rec.wins, rec.losses)} win`}
              </span>
            </div>
          </Link>
        );
      })}
    </div>
  );
}
