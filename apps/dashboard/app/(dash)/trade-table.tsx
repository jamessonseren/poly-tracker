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
  sourceName,
}: {
  trades: Awaited<ReturnType<typeof getTrades>>;
  showBot: boolean;
  /** When set, only rows for this bot slot are shown (defence in depth). */
  botId?: number;
  /**
   * Names a row's source wallet; set, the table gets a Source column (portfolio
   * bots). The row's market category comes too: it picks which of a wallet's
   * portfolios (esports / sports) the row belongs to.
   */
  sourceName?: (wallet: string, category?: string | null) => string;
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
            {sourceName && <th>Source</th>}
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
                <td style={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis' }} title={t.title}>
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
                  {(t.status === 'failed' || t.status === 'unconfirmed') && t.detail && (() => {
                    const r = failureReason(t.detail);
                    return (
                      <>
                        <div className="trade-reason">
                          <span className={`pill reason ${r.kind}`} title={t.detail}>
                            {r.label}
                          </span>
                        </div>
                        {r.specifics && (
                          <div className="trade-detail" title={t.detail}>
                            {r.specifics}
                          </div>
                        )}
                      </>
                    );
                  })()}
                </td>
                {sourceName && (
                  <td className="source" title={t.source_wallet}>
                    {sourceName(t.source_wallet, t.category)}
                  </td>
                )}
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

/**
 * Why a buy failed, as a badge - and the one fact that explains it, under it.
 * The bot appends "· limit X vs their Y (capped by MAX_BUY_PRICE Z)" to a
 * no-fill, so the badge can tell a price-cap miss from a price that ran away
 * (2026-10-24: Donstu at 89.98c against the 90c cap read only "no fill").
 */
function failureReason(detail: string): { label: string; kind: 'price' | 'money' | 'pending' | 'other'; specifics: string } {
  const d = detail.toLowerCase();
  const limit = detail.match(/limit [\d.]+¢ vs their [\d.]+¢/)?.[0] ?? '';
  const noFill =
    d.includes('matched nothing') || d.includes('not filled') || d.includes('unmatched') || d.includes('no orders found to match');
  if (noFill && d.includes('capped by max_buy_price')) return { label: 'no fill · max-buy cap', kind: 'price', specifics: limit };
  if (noFill) {
    // Rows from before the limit note (2026-10-24) say only how it ended.
    const how = d.includes('expired') ? 'delayed order expired unmatched' : d.includes('no orders found') ? 'no asks at our limit' : '';
    return { label: limit ? 'no fill · price moved' : 'no fill', kind: 'price', specifics: limit || how };
  }
  if (d.includes('never confirmed')) return { label: 'never confirmed', kind: 'other', specifics: 'expired from the 24h check' };
  if (d.includes('got no answer')) return { label: 'no answer', kind: 'money', specifics: 'order POST timed out' };
  if (d.includes('not enough balance') || d.includes('allowance')) return { label: 'low balance', kind: 'money', specifics: limit };
  if (d.includes('delayed') && !d.includes('expired')) return { label: 'confirming', kind: 'pending', specifics: 'delayed in-play order' };
  if (/status [45]\d\d/.test(d) || d.includes('rejected') || d.includes('error'))
    return { label: 'exchange error', kind: 'money', specifics: shortReason(detail) };
  return { label: shortReason(detail), kind: 'other', specifics: limit };
}

/** Compact text for a reason the badge does not name. */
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
