import Link from 'next/link';
import type { getTrades } from '@/lib/db';
import { ago, cents, eventUrl, money, signed, tone } from '@/lib/format';
import { LiveBadge } from './live-badge';
import { SlotLabel } from './slot-label';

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
            <th className="r" title="Taker fee, already included in the size and in P&L">
              Fee
            </th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const url = eventUrl(t.event_slug);
            const size = tradeSize(t);
            const status = tradeStatus(t);
            return (
              <tr key={t.key} className={t.paper ? undefined : 'trade-row-live'}>
                <td style={{ color: 'var(--muted)' }}>{ago(t.at)}</td>
                {showBot && (
                  <td>
                    <Link href={`/bots/${t.bot}`}><SlotLabel slot={t.bot} label={t.label} /></Link>{' '}
                    {!t.paper && <LiveBadge />}
                  </td>
                )}
                <td>
                  <span className={`pill ${t.side === 'BUY' ? 'buy' : 'sell'}`}>{t.side}</span>
                </td>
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
                <td className={`n ${size.tone}`}>{size.text}</td>
                <td className="n faint">{feeText(t)}</td>
                <td>
                  <span className={`pill ${status.className}`}>{status.label}</span>
                  {(t.status === 'failed' || t.status === 'unconfirmed') && t.detail && (
                    <div className="trade-detail" title={t.detail}>
                      {shortReason(t.detail)}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

type Trade = Awaited<ReturnType<typeof getTrades>>[number];

/** Cash out on entry, cash in on exit. Settlements colour by realised P&L when known. */
function tradeSize(t: Trade): { text: string; tone: 'up' | 'down' | 'flat' } {
  const usd = Number(t.usd);
  if (t.side === 'BUY') {
    return { text: money(-Math.abs(usd)), tone: 'down' };
  }
  const text = signed(Math.abs(usd));
  const pnl = parsePnlFromDetail(t.detail);
  if (pnl !== null) return { text, tone: tone(pnl) };
  const upper = t.detail.toUpperCase();
  if (upper.includes('LOST')) return { text, tone: 'down' };
  if (upper.includes('WON')) return { text, tone: 'up' };
  return { text, tone: tone(usd) };
}

/**
 * Three decimals: a $1 copy pays fractions of a cent to a few cents, which
 * two would round to $0.00 or $0.03 alike.
 */
function feeText(t: Trade): string {
  const fee = Number(t.fee);
  return fee > 0 ? `$${fee.toFixed(3)}` : '—';
}

function tradeStatus(t: Trade): { label: string; className: string } {
  const upper = t.detail.toUpperCase();
  if (upper.includes('LOST')) return { label: 'lost', className: 'lost' };
  if (upper.includes('WON')) return { label: 'won', className: 'won' };
  if (t.status === 'unconfirmed') return { label: 'unconfirmed', className: 'unconfirmed' };
  return { label: t.status, className: t.status };
}

/** Compact label under the status pill; full text stays on hover. */
function shortReason(detail: string): string {
  const d = detail.toLowerCase();
  if (d.includes('unconfirmed') || d.includes('could not be read back')) return 'unconfirmed';
  if (d.includes('not enough balance') || d.includes('allowance')) return 'balance';
  if (d.includes('matched nothing') || d.includes('not filled') || d.includes('unmatched')) return 'no fill';
  if (d.includes('below') && d.includes('minimum')) return 'too small';
  if (d.includes('book') && (d.includes('only') || d.includes('liquidity') || d.includes('asks'))) return 'no liquidity';
  if (d.includes('slip') || d.includes('moved')) return 'slippage';
  if (d.includes('max_buy') || d.includes('above max')) return 'price cap';
  if (d.includes('exhausted') || d.includes('cash')) return 'no cash';
  if (d.includes('geoblock') || d.includes('blocked')) return 'blocked';
  if (d.includes('rejected') || d.includes('error')) return 'rejected';
  const one = detail.replace(/\s+/g, ' ').trim();
  return one.length > 18 ? `${one.slice(0, 17)}…` : one;
}

function parsePnlFromDetail(detail: string): number | null {
  const m = detail.match(/[·]\s*([+−-])\$?([\d.]+)/);
  if (!m) return null;
  const v = Number(m[2]);
  if (!Number.isFinite(v)) return null;
  return m[1] === '+' ? v : -v;
}
