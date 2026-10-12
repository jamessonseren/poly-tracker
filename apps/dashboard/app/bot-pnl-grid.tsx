import Link from 'next/link';
import type { BotRow } from '@/lib/db';
import { money, pct, runningDaysLabel, signed, tone } from '@/lib/format';
import { ModeBadge } from './live-badge';
import { SlotLabel } from './slot-label';

/** One card per bot — total P&L at a glance without scrolling the full table. */
export function BotPnlGrid({ bots }: { bots: BotRow[] }) {
  if (bots.length === 0) {
    return <p className="empty-inline">No bots in this filter.</p>;
  }

  const sorted = [...bots].sort((a, b) => Number(b.total_pnl) - Number(a.total_pnl));

  return (
    <div className="bot-pnl-grid">
      {sorted.map((b) => {
        const pnl = Number(b.total_pnl);
        const ret = Number(b.start_balance) > 0 ? pnl / Number(b.start_balance) : 0;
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
            <div className={`bot-pnl-value ${tone(pnl)}`}>{signed(pnl)}</div>
            <div className="bot-pnl-meta">
              <span className={tone(ret)}>{pct(ret)}</span>
              <span>{money(Number(b.equity))} equity</span>
              <span>{runningDaysLabel(b.run_started_at)} run</span>
            </div>
          </Link>
        );
      })}
    </div>
  );
}
