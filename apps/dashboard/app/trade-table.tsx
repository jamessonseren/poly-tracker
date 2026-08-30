import Link from 'next/link';
import type { getTrades } from '@/lib/db';
import { ago, cents, eventUrl, money } from '@/lib/format';

/** The trade list, shared by the per-bot page and the all-bots page. */
export function TradeTable({
  trades,
  showBot,
  botId,
}: {
  trades: Awaited<ReturnType<typeof getTrades>>;
  showBot: boolean;
  /** When set, only rows for this bot slot are shown (defence in depth). */
  botId?: number;
}) {
  const rows = botId === undefined ? trades : trades.filter((t) => t.bot === botId);
  if (rows.length === 0) return <div className="empty">No trades recorded yet.</div>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>When</th>
            {showBot && <th>Bot</th>}
            <th>Side</th>
            <th>Outcome</th>
            <th>Market</th>
            <th className="r">Price</th>
            <th className="r">Size</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const url = eventUrl(t.event_slug);
            return (
              <tr key={t.key}>
                <td style={{ color: 'var(--muted)' }}>{ago(t.at)}</td>
                {showBot && (
                  <td>
                    <Link href={`/bots/${t.bot}`}>{t.label}</Link>
                  </td>
                )}
                <td>{t.side}</td>
                <td>{t.outcome}</td>
                <td style={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {url ? (
                    <a href={url} target="_blank" rel="noreferrer">
                      {t.title}
                    </a>
                  ) : (
                    t.title
                  )}
                </td>
                <td className="n">{Number(t.price) > 0 ? cents(Number(t.price)) : '—'}</td>
                <td className="n">{money(Number(t.usd))}</td>
                <td>
                  <span className={`pill ${t.status}`}>{t.status}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
