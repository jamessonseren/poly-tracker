import Link from 'next/link';
import { getActivityPage, getTradesPage, type ActivityRow } from '@/lib/db';
import { cents, eventUrl, formatStamp, money, signed, sourceLabel, tone } from '@/lib/format';
import { portfolioResolver } from '@/lib/portfolio-key';
import { markedLabel } from '@/lib/portfolio-meta';
import { MarkBadge } from '../../portfolio-meta';
import { TradeTable } from '../../trade-table';

export type HistoryTab = 'activity' | 'log';

const PER_PAGE = 100;

export function parseHistoryTab(value: string | undefined): HistoryTab {
  return value === 'log' ? 'log' : 'activity';
}

export function parsePage(value: string | undefined): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

/**
 * The bot's history in two views: Activity (one row per position - what was
 * bought, what came back) and Log (every trade row as booked). Both page at
 * 100; the tab and page live in the URL, so the server fetches only one view.
 */
export async function History({
  botId,
  tab,
  page,
  names,
  portfolioKeys = [],
  marks,
  showSource,
  href,
}: {
  botId: number;
  tab: HistoryTab;
  page: number;
  /** wallet (lowercase) -> alias, for the Source column. */
  names: Map<string, string>;
  /** The bot's portfolio keys (lib/portfolio-key.ts), to place each row's source. */
  portfolioKeys?: string[];
  /** portfolio key -> mark, highlighted on Activity Source. */
  marks?: Record<string, number>;
  /** Portfolio bots: say which target each row came from. */
  showSource: boolean;
  /** This page's URL with the history tab and page set. */
  href: (tab: HistoryTab, page: number) => string;
}) {
  const data = tab === 'log' ? await getTradesPage(botId, page, PER_PAGE) : await getActivityPage(botId, page, PER_PAGE);
  const pages = Math.max(1, Math.ceil(data.total / PER_PAGE));
  const name = (w: string) => sourceLabel(w, names);
  // A row's portfolio from its source wallet and market category: one wallet
  // can be an esports and a sports portfolio, each with its own mark.
  const resolve = portfolioResolver(portfolioKeys);
  const markOf = (w: string, category?: string | null) => {
    const k = resolve(w, category);
    return k ? marks?.[k] : undefined;
  };
  // Log is a plain string table; keep the mark as a text prefix there.
  const logName = (w: string, category?: string | null) => markedLabel(name(w), markOf(w, category));
  return (
    <section className="card">
      <div className="card-head">
        <div className="mode-filter" role="tablist" aria-label="History view">
          {(['activity', 'log'] as const).map((t) => (
            <Link
              key={t}
              href={href(t, 1)}
              scroll={false}
              className="mode-filter-btn"
              role="tab"
              aria-selected={tab === t}
              data-active={tab === t ? 'true' : undefined}
            >
              {t === 'activity' ? 'Activity' : 'Log'}
            </Link>
          ))}
        </div>
        <span className="spacer" />
        <span className="stamp">
          {data.total} {tab === 'activity' ? 'positions' : 'trades'}
          {pages > 1 ? ` · page ${Math.min(page, pages)} of ${pages}` : ''}
        </span>
      </div>
      {tab === 'log' ? (
        <TradeTable
          trades={(data as Awaited<ReturnType<typeof getTradesPage>>).rows}
          showBot={false}
          botId={botId}
          sourceName={showSource ? logName : undefined}
        />
      ) : (
        <ActivityTable
          rows={(data as Awaited<ReturnType<typeof getActivityPage>>).rows}
          name={showSource ? name : undefined}
          markOf={showSource ? markOf : undefined}
        />
      )}
      {pages > 1 && <Pager page={Math.min(page, pages)} pages={pages} to={(p) => href(tab, p)} />}
    </section>
  );
}

function exitKindTitle(kind: 'flip' | 'redeem'): string {
  return kind === 'flip'
    ? 'Sold because this target left the outcome for the other side'
    : 'Held to resolution';
}

function ActivityTable({
  rows,
  name,
  markOf,
}: {
  rows: ActivityRow[];
  name?: (wallet: string) => string;
  markOf?: (wallet: string, category?: string | null) => number | undefined;
}) {
  if (rows.length === 0) return <div className="empty">No positions yet.</div>;
  return (
    <div className="scroll">
      <table className="activity">
        <thead>
          <tr>
            <th>Market</th>
            <th>Outcome</th>
            <th className="r">Shares</th>
            <th className="r">Avg buy → Avg sell</th>
            <th className="r">Bet</th>
            <th className="r">Amount</th>
            <th className="r" title="Taker fee, already inside the bet and the amount">
              Fee
            </th>
            <th className="r">P&amp;L</th>
            <th>First entry</th>
            <th>Final exit</th>
            {name && <th>Source</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const url = eventUrl(r.event_slug);
            // A flip row's unsold dust (under 0.01 sh) is not a second position.
            const closed = r.sell_shares >= r.buy_shares - (r.exit_kind ? 0.01 : 1e-6);
            const partial = !closed && r.sell_shares > 1e-9;
            const avgBuy = r.buy_shares > 0 ? r.bet / r.buy_shares : 0;
            const avgSell = r.sell_shares > 0 ? r.amount / r.sell_shares : null;
            const pnl = r.amount - r.bet;
            const pct = r.bet > 0 ? (pnl / r.bet) * 100 : 0;
            // event_slug is in the key: prop titles repeat across matches.
            // exit_kind and source too: a flip and a redeem of the same outcome are two rows.
            return (
              <tr key={`${r.event_slug}|${r.title}|${r.outcome}|${r.exit_kind ?? ''}|${r.sources.join()}`}>
                <td
                  style={{ maxWidth: 340, overflow: 'hidden', textOverflow: 'ellipsis' }}
                  title={r.event_slug ? `${r.title}\n${r.event_slug}` : r.title}
                >
                  {url ? (
                    <a href={url} target="_blank" rel="noreferrer">
                      {r.title}
                    </a>
                  ) : (
                    r.title
                  )}
                  {r.event_slug ? (
                    <div className="faint" style={{ fontSize: '0.85em', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {r.event_slug}
                    </div>
                  ) : null}
                </td>
                <td>{r.outcome}</td>
                <td className="n">{r.buy_shares.toFixed(2)}</td>
                <td className="n">
                  {cents(avgBuy)} <span className="faint">→</span> {avgSell === null ? <span className="faint">open</span> : cents(avgSell)}
                </td>
                <td className="n">{money(r.bet)}</td>
                <td className={`n ${closed ? tone(pnl) : ''}`}>{r.sell_shares > 0 ? money(r.amount) : '—'}</td>
                <td className="n faint">{r.fee > 0 ? `$${r.fee.toFixed(3)}` : '—'}</td>
                <td className={`n ${closed ? tone(pnl) : 'faint'}`}>
                  {closed ? (
                    <>
                      {`${signed(pnl)} (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`}
                      {r.exit_kind ? (
                        <div className="faint" style={{ fontSize: '0.85em' }} title={exitKindTitle(r.exit_kind)}>
                          {r.exit_kind}
                        </div>
                      ) : null}
                    </>
                  ) : partial ? (
                    'partly sold'
                  ) : (
                    'open'
                  )}
                </td>
                <td className="faint nowrap">{formatStamp(Date.parse(r.first_entry))}</td>
                <td className="faint nowrap">{r.final_exit ? formatStamp(Date.parse(r.final_exit)) : '—'}</td>
                {name && (
                  <td className="source source-stack">
                    {r.sources.length > 0
                      ? r.sources.map((w) => {
                          const mark = markOf?.(w, r.category);
                          return (
                            <div key={w}>
                              {mark != null ? (
                                <>
                                  <MarkBadge mark={mark} />{' '}
                                </>
                              ) : null}
                              {name(w)}
                            </div>
                          );
                        })
                      : '—'}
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

function Pager({ page, pages, to }: { page: number; pages: number; to: (page: number) => string }) {
  // First, last, and two either side of the current page.
  const shown = [...new Set([1, page - 2, page - 1, page, page + 1, page + 2, pages])]
    .filter((p) => p >= 1 && p <= pages)
    .sort((a, b) => a - b);
  return (
    <nav className="pager" aria-label="Pages">
      {page > 1 ? (
        <Link href={to(page - 1)} scroll={false}>
          ‹ Prev
        </Link>
      ) : (
        <span className="off">‹ Prev</span>
      )}
      {shown.map((p, i) => (
        <span key={p}>
          {i > 0 && shown[i - 1]! < p - 1 && <span className="gap">…</span>}
          {p === page ? (
            <span className="current">{p}</span>
          ) : (
            <Link href={to(p)} scroll={false}>
              {p}
            </Link>
          )}
        </span>
      ))}
      {page < pages ? (
        <Link href={to(page + 1)} scroll={false}>
          Next ›
        </Link>
      ) : (
        <span className="off">Next ›</span>
      )}
    </nav>
  );
}
