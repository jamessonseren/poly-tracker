import Link from 'next/link';
import { getActivityPage, getTradesPage, type ActivityRow } from '@/lib/db';
import { cents, eventUrl, formatStamp, money, signed, sourceLabel, tone } from '@/lib/format';
import { portfolioResolver } from '@/lib/portfolio-key';
import { markedLabel } from '@/lib/portfolio-meta';
import { MarkBadge } from '../../portfolio-meta';
import type { BotHoldoutSim, SimTrade } from '@/lib/reviews';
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
  sim,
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
  /** The weekly review's simulated held-out week: SIM rows in Activity (page 1), never counted as real. */
  sim?: BotHoldoutSim | null;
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
          {tab === 'activity' && sim && sim.trades.length > 0 ? ` · ${sim.trades.length} simulated (page 1)` : ''}
        </span>
      </div>
      {tab === 'activity' && sim && sim.trades.length > 0 && page === 1 && <SimNote sim={sim} />}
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
          sim={page === 1 ? (sim?.trades ?? []) : []}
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

/** What the SIM rows are, said once above the table. */
function SimNote({ sim }: { sim: BotHoldoutSim }) {
  const filled = sim.trades.filter((t) => t.status === 'filled');
  const settled = filled.filter((t) => t.pnl !== null);
  const pnl = settled.reduce((a, t) => a + (t.pnl ?? 0), 0);
  const staked = settled.reduce((a, t) => a + t.stake, 0);
  return (
    <p className="sim-note">
      <span className="pill sim">SIM</span> Rows marked SIM are the weekly review&apos;s backtest of the held-out week{' '}
      {formatStamp(sim.from)} → {formatStamp(sim.to)} (run {sim.runId}), at this bot&apos;s gates (min {sim.gates.minUsd} /{' '}
      {sim.gates.cap}¢) and $1 a copy, priced by the grade&apos;s copy model. They are not real trades and are not in any
      total. {filled.length} would fill, {sim.trades.length - filled.length} skipped · settled {settled.length}:{' '}
      <span className={tone(pnl)}>{signed(pnl)}</span>
      {staked > 0 ? ` (${((pnl / staked) * 100).toFixed(1)}%)` : ''}.
    </p>
  );
}

/** One simulated copy, styled apart: dashed outline, muted, a SIM badge. */
function SimRow({ t, withSource }: { t: SimTrade; withSource: boolean }) {
  const url = eventUrl(t.slug);
  const filled = t.status === 'filled';
  const amount = filled && t.settle !== null ? t.shares * t.settle : null;
  const pct = t.pnl !== null && t.stake > 0 ? (t.pnl / t.stake) * 100 : null;
  return (
    <tr className="sim-row" title="Simulated by the weekly review - not a real trade">
      <td style={{ maxWidth: 340, overflow: 'hidden', textOverflow: 'ellipsis' }} title={`${t.title}\n${t.slug}`}>
        <span className="pill sim">SIM</span>{' '}
        {url ? (
          <a href={url} target="_blank" rel="noreferrer">
            {t.title}
          </a>
        ) : (
          t.title
        )}
        <div className="faint" style={{ fontSize: '0.85em', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {t.slug}
        </div>
      </td>
      <td>{t.outcome}</td>
      <td className="n">{filled ? t.shares.toFixed(2) : '—'}</td>
      <td className="n" title={`their price ${cents(t.theirPrice)} + ${t.slipCents.toFixed(1)}¢ ${t.measured ? 'measured' : 'median (not measured)'} slippage`}>
        {cents(t.copyPrice)} <span className="faint">→</span>{' '}
        {t.settle === null ? <span className="faint">open</span> : cents(t.settle)}
      </td>
      <td className="n">{filled ? money(t.stake) : '—'}</td>
      <td className={`n ${amount !== null ? tone(t.pnl ?? 0) : ''}`}>{amount !== null ? money(amount) : '—'}</td>
      <td className="n faint">{filled && t.fee > 0 ? `$${t.fee.toFixed(3)}` : '—'}</td>
      <td className={`n ${t.pnl !== null ? tone(t.pnl) : 'faint'}`}>
        {!filled ? (
          <span className="faint">skipped · {t.skipReason}</span>
        ) : t.pnl !== null ? (
          `${signed(t.pnl)} (${pct! >= 0 ? '+' : ''}${pct!.toFixed(1)}%)`
        ) : (
          'open'
        )}
      </td>
      <td className="faint nowrap">{formatStamp(t.at)}</td>
      <td className="faint nowrap">{t.closedAt !== null && filled ? formatStamp(t.closedAt) : '—'}</td>
      {withSource && <td className="faint">simulated</td>}
    </tr>
  );
}

function ActivityTable({
  rows,
  name,
  markOf,
  sim = [],
}: {
  rows: ActivityRow[];
  name?: (wallet: string) => string;
  markOf?: (wallet: string, category?: string | null) => number | undefined;
  /** Simulated copies, merged in by entry time and drawn apart (SimRow). */
  sim?: SimTrade[];
}) {
  if (rows.length === 0 && sim.length === 0) return <div className="empty">No positions yet.</div>;
  // Real rows keep their order (newest first entry); each SIM row goes before
  // the first real row that entered earlier than it.
  const merged: Array<{ real: ActivityRow } | { sim: SimTrade }> = [];
  const pending = [...sim].sort((a, b) => b.at - a.at);
  for (const r of rows) {
    const t = Date.parse(r.first_entry);
    while (pending.length && pending[0]!.at >= t) merged.push({ sim: pending.shift()! });
    merged.push({ real: r });
  }
  for (const s of pending) merged.push({ sim: s });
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
          {merged.map((m) => {
            if ('sim' in m) return <SimRow key={`sim|${m.sim.slug}|${m.sim.outcome}|${m.sim.at}`} t={m.sim} withSource={!!name} />;
            const r = m.real;
            const url = eventUrl(r.event_slug);
            // A flip row's unsold dust (under 0.01 sh) is not a second position.
            const closed = r.sell_shares >= r.buy_shares - (r.exit_kind ? 0.01 : 1e-6);
            const partial = !closed && r.sell_shares > 1e-9;
            // avg_buy is fill VWAP (bet − buy fee)÷shares — not bet÷shares,
            // which for live includes the taker fee and read ~1¢ high.
            const avgBuy = r.avg_buy;
            const avgSell = r.sell_shares > 0 ? r.amount / r.sell_shares : null;
            // Closed: full round-trip. Partial (e.g. sell999 at 99.9¢): P&L on
            // the shares already sold, against their share of the bet.
            const soldCost = partial && r.buy_shares > 0 ? r.bet * (r.sell_shares / r.buy_shares) : r.bet;
            const pnl = r.amount - (partial ? soldCost : r.bet);
            const pct = (partial ? soldCost : r.bet) > 0 ? (pnl / (partial ? soldCost : r.bet)) * 100 : 0;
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
                <td className={`n ${closed || partial ? tone(pnl) : ''}`}>{r.sell_shares > 0 ? money(r.amount) : '—'}</td>
                <td className="n faint">{r.fee > 0 ? `$${r.fee.toFixed(3)}` : '—'}</td>
                <td className={`n ${closed || partial ? tone(pnl) : 'faint'}`}>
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
                    <>
                      {`${signed(pnl)} (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`}
                      <div className="faint" style={{ fontSize: '0.85em' }} title="Sold some shares (e.g. 99.9¢); the rest is still open">
                        partly sold
                      </div>
                    </>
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
