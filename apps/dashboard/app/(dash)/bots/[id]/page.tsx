import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { getBot, getClosedRecords, getDaily } from '@/lib/db';
import {
  ago,
  cents,
  eventUrl,
  feedHealth,
  fillDailySpan,
  formatStamp,
  isoDay,
  maxDdLabel,
  money,
  recordLabel,
  roiLabel,
  roiPct,
  runningDaysLabel,
  shortAddress,
  signed,
  sourceLabel,
  tone,
  untilKickoff,
  winRateLabel,
} from '@/lib/format';
import { buildPeriodStats, emptyPeriodStats, filterDailyByRange } from '@/lib/period';
import { DEFAULT_PNL_RANGE, parseRange, rangeLabel, rangeStartDay } from '@/lib/range';
import { FeedBadge, ModeBadge } from '../../live-badge';
import { PnlChartSection } from '../../pnl-chart-section';
import { RangeFilter } from '../../range-filter';
import { SlotLabel } from '../../slot-label';
import { BotControls } from './bot-controls';
import { History, parseHistoryTab, parsePage, type HistoryTab } from './history';
import { parseMonth, TargetInfo, TargetSkeleton } from './target-info';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function BotPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ range?: string; tm?: string; h?: string; p?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const range = parseRange(sp.range);
  const targetMonth = parseMonth(sp.tm);
  const historyTab = parseHistoryTab(sp.h);
  const historyPage = parsePage(sp.p);
  const sinceDay = rangeStartDay(range);
  const botId = Number(id);
  if (!Number.isInteger(botId)) notFound();

  const bot = await getBot(botId);
  if (!bot) notFound();

  const [daily, records] = await Promise.all([getDaily(null, bot.bot), getClosedRecords(sinceDay)]);
  const stats = buildPeriodStats([bot], daily, records, range);
  const s = stats.get(bot.bot) ?? emptyPeriodStats();
  const days = fillDailySpan(daily.map((d) => [d.day, Number(d.realized)] as [string, number]));
  const feed = feedHealth(bot.updated_at);
  // Several targets, or one held to its own gates: the bot's single config line
  // no longer says what each target is copied under.
  const portfolio = bot.targets.length > 1 || bot.targets.some((t) => t.gates?.custom);
  // Several targets: every row says which one it came from, by alias.
  const multiTarget = bot.wallets.length > 1;
  const names = new Map(bot.targets.map((t) => [t.wallet.toLowerCase(), t.name ?? shortAddress(t.wallet)]));
  const nameOf = (w: string) => sourceLabel(w, names);

  const start = Number(bot.start_balance);
  const realized = s.realized;
  const staked = s.staked;
  const roi = roiPct(realized, staked);
  const mdd = s.maxDrawdown;
  const periodDaily = filterDailyByRange(daily, range);
  const entries = periodDaily.reduce((n, d) => n + Number(d.entries), 0);
  const window = rangeLabel(range);
  const overviewHref = range === DEFAULT_PNL_RANGE ? '/' : `/?range=${range}`;
  const monthHref = (tm: string): string => {
    const q = new URLSearchParams();
    if (range !== DEFAULT_PNL_RANGE) q.set('range', range);
    q.set('tm', tm);
    return `/bots/${bot.bot}?${q.toString()}`;
  };
  const historyHref = (tab: HistoryTab, page: number): string => {
    const q = new URLSearchParams();
    if (range !== DEFAULT_PNL_RANGE) q.set('range', range);
    if (sp.tm) q.set('tm', sp.tm);
    if (tab !== 'activity') q.set('h', tab);
    if (page > 1) q.set('p', String(page));
    const qs = q.toString();
    return `/bots/${bot.bot}${qs ? `?${qs}` : ''}#history`;
  };

  return (
    <>
      <div className="page-head" style={{ marginBottom: 12 }}>
        <div>
          <p className="sub" style={{ marginBottom: 6 }}>
            <Link href={overviewHref} style={{ color: 'var(--muted)', textDecoration: 'none' }}>
              ← Overview
            </Link>
          </p>
          <h1>
            <SlotLabel slot={bot.bot} label={bot.label} />{' '}
            <ModeBadge paper={bot.paper} />{' '}
            <span className={`pill ${bot.enabled ? 'on' : 'off'}`}>{bot.enabled ? 'on' : 'off'}</span>{' '}
            <FeedBadge state={feed.state} label={feed.label} detail={`updated ${ago(bot.updated_at)}`} />
          </h1>
          <p className="sub">
            slot {bot.bot} · {bot.mode} · {runningDaysLabel(bot.run_started_at)} running · updated{' '}
            {ago(bot.updated_at)}
          </p>
        </div>
        <Suspense fallback={null}>
          <RangeFilter range={range} />
        </Suspense>
      </div>

      <div className="tiles">
        <Tile k="Equity" v={money(Number(bot.equity))} vSmall={`cash ${money(Number(bot.balance))}`} t="flat" s={`from ${money(start)}`} />
        <Tile
          k="Realised"
          v={signed(realized)}
          t={tone(realized)}
          s={window}
        />
        <Tile
          k="ROI"
          v={roiLabel(realized, staked)}
          t={roi === null ? 'flat' : tone(roi)}
          s={`${money(staked)} traded · ${entries} entries`}
        />
        <Tile
          k="Max DD"
          v={maxDdLabel(mdd, start)}
          t={mdd > 0.005 ? 'down' : 'flat'}
          s={`peak-to-trough · ${window}`}
        />
        <Tile
          k="Unrealised"
          v={signed(Number(bot.unrealized))}
          t={tone(Number(bot.unrealized))}
          s={`${bot.open_positions} open · total ${signed(Number(bot.total_pnl))}`}
        />
        <Tile k="Win rate" v={winRateLabel(s.wins, s.losses)} t="flat" s={`${recordLabel(s.wins, s.losses)} · ${window}`} />
        <Tile
          k="Running"
          v={runningDaysLabel(bot.run_started_at)}
          t="flat"
          s={isoDay(bot.run_started_at) ? `since ${isoDay(bot.run_started_at)}` : 'unknown start'}
        />
      </div>

      <BotControls bot={bot} />

      <PnlChartSection
        days={days}
        range={range}
        title="P&L history"
        compare={
          bot.wallets[0]
            ? {
                address: bot.wallets[0],
                label: shortAddress(bot.wallets[0]),
                spent: daily.map((d) => [d.day, Number(d.spent)] as [string, number]),
              }
            : undefined
        }
      />

      <section className="card">
        <div className="card-head">
          <h2>Pending until kickoff ({bot.deferred.length})</h2>
          <span className="spacer" />
          <span className="stamp">queued buys · enter near start</span>
        </div>
        {bot.deferred.length === 0 ? (
          <div className="empty">No deferred entries waiting.</div>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Outcome</th>
                  <th>Market</th>
                  <th>Kickoff</th>
                  <th>Buy window</th>
                  <th className="r">Their price</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {[...bot.deferred]
                  .sort((a, b) => a.readyAt - b.readyAt || a.gameStartMs - b.gameStartMs)
                  .map((d) => {
                    const url = eventUrl(d.eventSlug);
                    const kick = untilKickoff(d.gameStartMs);
                    const window = untilKickoff(d.readyAt);
                    const windowOpen = d.readyAt <= Date.now();
                    return (
                      <tr key={d.tokenId}>
                        <td>
                          <span className="pill deferred">defer</span> {d.outcome}
                        </td>
                        <td style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {url ? (
                            <a href={url} target="_blank" rel="noreferrer">
                              {d.title}
                            </a>
                          ) : (
                            d.title
                          )}
                        </td>
                        <td
                          style={{ color: kick === 'live' ? 'var(--up)' : 'var(--muted)', whiteSpace: 'nowrap' }}
                          title={d.gameStartMs ? formatStamp(d.gameStartMs) : undefined}
                        >
                          {kick}
                        </td>
                        <td
                          style={{ color: windowOpen ? 'var(--up)' : 'var(--muted)', whiteSpace: 'nowrap' }}
                          title={formatStamp(d.readyAt)}
                        >
                          {windowOpen ? 'open' : `in ${window}`}
                        </td>
                        <td className="n">{cents(d.sourcePrice)}</td>
                        <td className="source" title={d.sourceWallet}>
                          {nameOf(d.sourceWallet)}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Open positions ({bot.positions.length})</h2>
          <span className="spacer" />
          <span className="stamp">{signed(Number(bot.unrealized))} unrealised</span>
        </div>
        {bot.positions.length === 0 ? (
          <div className="empty">No open positions.</div>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Outcome</th>
                  <th>Market</th>
                  <th>Starts</th>
                  <th className="r">Shares</th>
                  <th className="r">Entry</th>
                  <th className="r">Mark</th>
                  <th className="r">Cost</th>
                  <th className="r">Unrealised</th>
                  {multiTarget && <th>Source</th>}
                </tr>
              </thead>
              <tbody>
                {[...bot.positions]
                  .sort((a, b) => b.unrealized - a.unrealized)
                  .map((p) => {
                    const url = eventUrl(p.eventSlug);
                    const starts = untilKickoff(p.gameStartMs);
                    return (
                      <tr key={p.tokenId}>
                        <td>{p.outcome}</td>
                        <td style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {url ? (
                            <a href={url} target="_blank" rel="noreferrer">
                              {p.title}
                            </a>
                          ) : (
                            p.title
                          )}
                        </td>
                        <td
                          style={{ color: starts === 'live' ? 'var(--up)' : 'var(--muted)', whiteSpace: 'nowrap' }}
                          title={p.gameStartMs ? formatStamp(p.gameStartMs) : undefined}
                        >
                          {starts}
                        </td>
                        <td className="n">{p.shares.toFixed(2)}</td>
                        <td className="n">{cents(p.entryPrice)}</td>
                        <td className="n">{p.mark === null ? '—' : cents(p.mark)}</td>
                        <td className="n">{money(p.cost)}</td>
                        <td className={`n ${tone(p.unrealized)}`}>{signed(p.unrealized)}</td>
                        {multiTarget && (
                          <td className="source">{(p.sources ?? []).map(nameOf).join(', ') || '—'}</td>
                        )}
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {portfolio && (
        <section className="card">
          <div className="card-head">
            <h2>Portfolio ({bot.targets.filter((t) => t.gates !== null).length} targets)</h2>
            <span className="spacer" />
            <span className="stamp">each target is copied under its own gates · results are settled positions</span>
          </div>
          <div className="scroll">
            <table className="portfolio">
              <thead>
                <tr className="group">
                  <th />
                  <th colSpan={5}>Copy settings</th>
                  <th colSpan={5}>Results</th>
                </tr>
                <tr>
                  <th>Target</th>
                  <th className="r sep" title="Copied only once they commit at least this much on the outcome within the window">
                    Min copy
                  </th>
                  <th className="r" title="Most we pay above their price, in cents">
                    Slippage
                  </th>
                  <th className="r">Size</th>
                  <th className="r" title="No buys above this price">
                    Max buy
                  </th>
                  <th className="r" title="This target's own daily spend limit, inside the bot's">
                    Daily cap
                  </th>
                  <th className="r sep">Entries</th>
                  <th className="r">Open</th>
                  <th className="r">Win rate</th>
                  <th className="r">Realised</th>
                  <th className="r">ROI</th>
                </tr>
              </thead>
              <tbody>
                {bot.targets.map((t) => {
                  const staked = Number(t.staked);
                  const realized = Number(t.realized);
                  const closedStake = staked * (Number(t.closed) / Math.max(1, Number(t.entries)));
                  // undefined = a bot older than per-target gates; null = no longer followed.
                  const g = t.gates ?? null;
                  const former = t.gates === null;
                  return (
                    <tr key={t.wallet} className={former ? 'former' : undefined}>
                      <td>
                        <a href={`https://future.news/address/${t.wallet}`} target="_blank" rel="noreferrer" title={t.wallet}>
                          {t.name ?? shortAddress(t.wallet)}
                        </a>
                        {(former || g !== null) && (
                          <span className="stamp">
                            {' · '}
                            {former ? 'no longer followed' : g?.custom ? 'own gates' : 'bot defaults'}
                          </span>
                        )}
                      </td>
                      {g ? (
                        <>
                          <td className="n sep">{g.minCopyUsd === 0 ? 'any' : money(g.minCopyUsd)}</td>
                          <td className="n">{g.maxSlippageCents}¢</td>
                          <td className="n">{money(g.sizeUsd)}</td>
                          <td className="n">{Math.round(g.maxBuyPrice * 100)}¢</td>
                          <td className="n">{g.dailyLimitUsd === 0 ? 'bot cap' : money(g.dailyLimitUsd)}</td>
                        </>
                      ) : (
                        <td className="n muted sep" colSpan={5}>
                          —
                        </td>
                      )}
                      <td className="n sep">{t.entries}</td>
                      <td className="n">{t.open}</td>
                      <td className="n">{winRateLabel(Number(t.wins), Number(t.closed) - Number(t.wins))}</td>
                      <td className={`n ${tone(realized)}`}>{signed(realized)}</td>
                      <td className={`n ${tone(realized)}`}>{roiLabel(realized, closedStake)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h2>Configuration</h2>
        </div>
        <div style={{ padding: '15px 17px' }}>
          <dl className="kv">
            <dt>Size per entry</dt>
            <dd>{money(Number(bot.size_usd))}</dd>
            <dt>Min copy size{portfolio ? ' (default)' : ''}</dt>
            <dd>{Number(bot.min_copy_usd) === 0 ? 'no floor' : money(Number(bot.min_copy_usd))}</dd>
            <dt>Max slippage{portfolio ? ' (default)' : ''}</dt>
            <dd>{Number(bot.max_slippage_cents)}¢</dd>
            <dt>Max open positions</dt>
            <dd>{bot.max_open_positions}</dd>
            {bot.rails && (
              <>
                <dt>Daily spend limit</dt>
                <dd>{money(bot.rails.dailySpendLimitUsd)}</dd>
                <dt>Max buy price{portfolio ? ' (default)' : ''}</dt>
                <dd>{Math.round(bot.rails.maxBuyPrice * 100)}¢</dd>
                <dt>Max days to market end</dt>
                <dd>{bot.rails.maxDaysToEnd === 0 ? 'no limit' : `${bot.rails.maxDaysToEnd} days`}</dd>
                <dt>Max per outcome</dt>
                <dd>{bot.rails.maxUsdPerOutcome === 0 ? 'no limit' : money(bot.rails.maxUsdPerOutcome)}</dd>
              </>
            )}
            <dt>Cash</dt>
            <dd>{money(Number(bot.balance))}</dd>
            {bot.live_cash !== null && (
              <>
                <dt>On-chain cash</dt>
                <dd>{money(Number(bot.live_cash))}</dd>
              </>
            )}
            <dt>Following</dt>
            <dd>
              {bot.wallets
                .map((w) => bot.targets.find((t) => t.wallet.toLowerCase() === w.toLowerCase())?.name ?? shortAddress(w))
                .join(', ') || '—'}
            </dd>
          </dl>
        </div>
      </section>

      <Suspense fallback={<TargetSkeleton count={bot.wallets.length} />}>
        <TargetInfo wallets={bot.wallets} names={bot.wallets.map(nameOf)} month={targetMonth} monthHref={monthHref} />
      </Suspense>

      <div id="history">
        <History
          botId={bot.bot}
          tab={historyTab}
          page={historyPage}
          names={names}
          showSource={multiTarget}
          href={historyHref}
        />
      </div>
    </>
  );
}

function Tile({ k, v, vSmall, s, t }: { k: string; v: string; vSmall?: string; s: string; t: 'up' | 'down' | 'flat' }) {
  return (
    <div className="tile">
      <div className="k">{k}</div>
      <div className={`v ${t}`}>
        {v}
        {vSmall && <span className="v-small"> ({vSmall})</span>}
      </div>
      <div className="s">{s}</div>
    </div>
  );
}
