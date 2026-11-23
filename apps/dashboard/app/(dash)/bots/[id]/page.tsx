import { marketsSummary } from '@/lib/markets';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache, Suspense } from 'react';
import { categoryOf, slotCode } from '@/lib/category';
import {
  getBot,
  getBotAvgBuys,
  getBots,
  getBotChartDaily,
  getBotTargetDaily,
  getClosedRecords,
  getDaily,
  type TargetRow,
} from '@/lib/db';
import { getRegistry } from '@/lib/registry';
import { getBotHoldoutSim, type BotHoldoutSim } from '@/lib/reviews';
import {
  ago,
  calendarDay,
  cents,
  eventUrl,
  feedHealth,
  fillChartDays,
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
  type ChartDay,
} from '@/lib/format';
import { buildPeriodStats, emptyPeriodStats, filterDailyByRange } from '@/lib/period';
import { markedLabel } from '@/lib/portfolio-meta';
import { keyOf, portfolioResolver, portfoliosPerWallet, PORTFOLIO_SHORT, asPortfolioCategory } from '@/lib/portfolio-key';
import { DEFAULT_PNL_RANGE, parseRange, rangeLabel, rangeStartDay } from '@/lib/range';
import { isRuleCohort } from '@/lib/rule-cohort';
import { FeedBadge, ModeBadge } from '../../live-badge';
import { PnlChartSection, type ChartSim } from '../../pnl-chart-section';
import { MarkBadge } from '../../portfolio-meta';
import { RangeFilter } from '../../range-filter';
import { SlotLabel } from '../../slot-label';
import { BotControls } from './bot-controls';
import { ExpectedProfit } from './expected';
import { History, parseHistoryTab, parsePage, type HistoryTab } from './history';
import { Portfolio } from './portfolio';
import { parsePortfolioTab, type PortfolioMetaMap, type PortfolioTab, type TodayByWallet, type TwinLink } from './portfolio-shared';
import { TargetInfo, TargetSkeleton } from './target-info';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// One lookup per request, shared by the tab title and the page.
const loadBot = cache(getBot);

/** "E-1003 m01-dota-yadens-6e55": the slot as the badge shows it, then the label. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const botId = Number((await params).id);
  const bot = Number.isInteger(botId) ? await loadBot(botId).catch(() => null) : null;
  return { title: bot ? `${slotCode(bot.bot)} ${bot.label}` : 'Bot' };
}

export default async function BotPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ range?: string; h?: string; p?: string; pt?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const range = parseRange(sp.range);
  const historyTab = parseHistoryTab(sp.h);
  const historyPage = parsePage(sp.p);
  const portfolioTab = parsePortfolioTab(sp.pt);
  const sinceDay = rangeStartDay(range);
  const botId = Number(id);
  if (!Number.isInteger(botId)) notFound();

  const bot = await loadBot(botId);
  if (!bot) notFound();

  // Each portfolio (a wallet in one category) is a target: one wallet can be
  // two of them on a live bot since 2026-11-16, its esports and its sports.
  const keys = bot.targets.map(keyOf);
  const resolve = portfolioResolver(keys);
  const perWallet = portfoliosPerWallet(keys);
  const activeCount = bot.targets.filter((t) => t.gates != null).length;
  // Per-target daily feeds the chart filter and the portfolio's Today columns.
  const needTargetDaily = bot.wallets.length > 1 || activeCount > 1 || bot.targets.some((t) => t.gates?.custom);
  const [daily, chartDaily, records, targetDaily, avgBuys] = await Promise.all([
    getDaily(null, bot.bot),
    getBotChartDaily(bot.bot),
    getClosedRecords(sinceDay),
    needTargetDaily ? getBotTargetDaily(bot.bot) : Promise.resolve([]),
    // Buy column X(Y) from this bot's trade history (fills even if the push
    // has not yet sent avgBuy / avgBuyMean).
    getBotAvgBuys(bot.bot, keys),
  ]);
  const targetsWithBuy: TargetRow[] = bot.targets.map((t) => {
    const fromHist = avgBuys[keyOf(t)];
    if (!fromHist) return t;
    return { ...t, avgBuy: fromHist.avgBuy, avgBuyMean: fromHist.avgBuyMean };
  });
  const stats = buildPeriodStats([bot], daily, records, range);
  const s = stats.get(bot.bot) ?? emptyPeriodStats();
  // Chart uses final-exit day for Profit, Entries and spent together (ROI on
  // the same closed lots). bot_daily still feeds ExpectedProfit / period tiles.
  const chartDays = fillChartDays(
    chartDaily.map(
      (d): ChartDay => ({
        day: d.day,
        realized: d.realized,
        entries: d.entries,
        spent: d.spent,
      }),
    ),
  );
  const feed = feedHealth(bot.updated_at);
  // Several targets, or one held to its own gates: the bot's single config line
  // no longer says what each target is copied under.
  const portfolio = bot.targets.length > 1 || bot.targets.some((t) => t.gates?.custom);
  // Several targets: every row says which one it came from, by alias.
  const multiTarget = bot.wallets.length > 1 || activeCount > 1;
  const names = new Map(bot.targets.map((t) => [t.wallet.toLowerCase(), t.name ?? shortAddress(t.wallet)]));
  const nameOf = (w: string) => sourceLabel(w, names);
  /** A portfolio's name: the alias, with ES / SP where the wallet is two portfolios here. */
  const portfolioName = (key: string): string => {
    const w = key.split(':')[0]!;
    const c = asPortfolioCategory(key.split(':')[1]);
    return (perWallet.get(w) ?? 0) > 1 && c ? `${nameOf(w)} · ${PORTFOLIO_SHORT[c]}` : nameOf(w);
  };
  const twins = portfolio ? await twinBots(bot.bot, bot.targets) : {};
  // The weekly review's simulated held-out week for a single-wallet paper bot:
  // drawn beside its real paper results, always marked as simulated.
  const simCategory = categoryOf(bot.bot);
  const holdoutSim =
    bot.paper && bot.wallets.length === 1 && (simCategory === 'esports' || simCategory === 'sports')
      ? await getBotHoldoutSim(bot.bot, bot.wallets[0]!, simCategory).catch(() => null)
      : null;
  const chartSim = holdoutSim ? simChart(holdoutSim) : undefined;
  const portfolioMeta = !bot.paper ? await livePortfolioMeta(bot.bot) : undefined;
  /**
   * A row's mark: its portfolio's, from the source wallet and the market's
   * category. A row with no category (deferred buys, open positions) of a
   * two-portfolio wallet gets none rather than the wrong one.
   */
  const markOf = (w: string, category?: string | null) => {
    const k = resolve(w, category);
    return k ? portfolioMeta?.[k]?.mark : undefined;
  };
  // Mark as prefix on the alias (001 name) — no separate Mark column in these sections.
  const labelOf = (w: string) => markedLabel(nameOf(w), markOf(w));
  const markMap: Record<string, number> = {};
  if (portfolioMeta) {
    for (const [k, m] of Object.entries(portfolioMeta)) markMap[k] = m.mark;
  }
  const chartPortfolios =
    multiTarget && targetDaily.length > 0
      ? buildChartPortfolios(bot.targets, targetDaily, resolve, (k) => markedLabel(portfolioName(k), portfolioMeta?.[k]?.mark), chartDays)
      : undefined;
  const todayKey = calendarDay();
  const todayByWallet: TodayByWallet = {};
  for (const r of targetDaily) {
    if (r.day !== todayKey) continue;
    const k = resolve(r.wallet, r.category);
    if (!k) continue;
    const prev = todayByWallet[k] ?? { realized: 0, spent: 0, wins: 0, closed: 0, entries: 0 };
    todayByWallet[k] = {
      realized: prev.realized + r.realized,
      spent: prev.spent + r.spent,
      wins: prev.wins + r.wins,
      closed: prev.closed + r.closed,
      entries: prev.entries + r.entries,
    };
  }
  const sourceCell = (w: string) => {
    const mark = markOf(w);
    return (
      <>
        {mark != null ? (
          <>
            <MarkBadge mark={mark} />{' '}
          </>
        ) : null}
        {nameOf(w)}
      </>
    );
  };

  const start = Number(bot.start_balance);
  const realized = s.realized;
  const staked = s.staked;
  const roi = roiPct(realized, staked);
  const mdd = s.maxDrawdown;
  const periodDaily = filterDailyByRange(daily, range);
  const entries = periodDaily.reduce((n, d) => n + Number(d.entries), 0);
  const window = rangeLabel(range);
  const overviewHref = range === DEFAULT_PNL_RANGE ? '/' : `/?range=${range}`;
  const historyHref = (tab: HistoryTab, page: number): string => {
    const q = new URLSearchParams();
    if (range !== DEFAULT_PNL_RANGE) q.set('range', range);
    if (portfolioTab !== 'active') q.set('pt', portfolioTab);
    if (tab !== 'activity') q.set('h', tab);
    if (page > 1) q.set('p', String(page));
    const qs = q.toString();
    return `/bots/${bot.bot}${qs ? `?${qs}` : ''}#history`;
  };
  const portfolioHref = (tab: PortfolioTab): string => {
    const q = new URLSearchParams();
    if (range !== DEFAULT_PNL_RANGE) q.set('range', range);
    if (tab !== 'active') q.set('pt', tab);
    if (historyTab !== 'activity') q.set('h', historyTab);
    if (historyPage > 1) q.set('p', String(historyPage));
    const qs = q.toString();
    return `/bots/${bot.bot}${qs ? `?${qs}` : ''}#portfolio`;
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

      <PnlChartSection
        days={chartDays}
        range={range}
        title="P&L history"
        portfolios={chartPortfolios}
        sim={chartSim}
        compare={
          // One followed wallet only: comparing against wallets[0] on a
          // portfolio bot would pick an arbitrary target. Spent matches the
          // chart (close-day stake), not bot_daily's buy-day spend.
          bot.wallets.length === 1 && bot.wallets[0]
            ? {
                address: bot.wallets[0],
                label: labelOf(bot.wallets[0]),
                spent: chartDaily.map((d) => [d.day, d.spent] as [string, number]),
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
                        <td style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis' }} title={d.title}>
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
                          {sourceCell(d.sourceWallet)}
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
                  <th className="r" title="Best bid — what you could sell into now">
                    Sell
                  </th>
                  <th className="r" title="Best ask — what it costs to buy now">
                    Buy
                  </th>
                  <th className="r">Cost</th>
                  <th className="r">Unrealised</th>
                  {multiTarget && <th>Source</th>}
                </tr>
              </thead>
              <tbody>
                {[...bot.positions]
                  .sort((a, b) => {
                    // Empty books (mark null) sort as flat; mark 0 is a real loss.
                    const ua = a.mark == null ? 0 : a.unrealized;
                    const ub = b.mark == null ? 0 : b.unrealized;
                    return ub - ua;
                  })
                  .map((p) => {
                    const url = eventUrl(p.eventSlug);
                    const starts = untilKickoff(p.gameStartMs);
                    const bid = p.bid != null && p.bid > 0 ? p.bid : null;
                    const ask = p.ask != null && p.ask > 0 ? p.ask : null;
                    const emptyBook = bid === null && ask === null;
                    // No bid but an ask (often 0.1¢ after a lost match): sell is 0¢.
                    const sell = bid ?? (emptyBook ? null : 0);
                    const unrealLabel = emptyBook ? 'empty' : null;
                    const unrealTitle = emptyBook
                      ? 'Order book empty — held to resolution; not a realised loss'
                      : p.mark != null
                        ? p.mark === 0
                          ? 'No bid — marked at 0¢ (unsellable)'
                          : `mid ${cents(p.mark)}`
                        : undefined;
                    return (
                      <tr key={p.tokenId}>
                        <td>{p.outcome}</td>
                        <td style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis' }} title={p.title}>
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
                        <td
                          className={`n ${sell === null ? 'faint' : tone(sell - p.entryPrice)}`}
                          title={
                            sell === null
                              ? 'Order book empty'
                              : bid === null
                                ? 'No bid — sell marked at 0¢'
                                : 'Best bid vs entry'
                          }
                        >
                          {sell === null ? 'empty' : cents(sell)}
                        </td>
                        <td
                          className={`n ${ask === null ? 'faint' : tone(ask - p.entryPrice)}`}
                          title={ask === null ? (emptyBook ? 'Order book empty' : 'No ask') : 'Best ask vs entry'}
                        >
                          {ask === null ? (emptyBook ? 'empty' : 'no ask') : cents(ask)}
                        </td>
                        <td className="n">{money(p.cost)}</td>
                        <td
                          className={`n ${unrealLabel ? 'faint' : tone(p.unrealized)}`}
                          title={unrealTitle}
                        >
                          {unrealLabel ?? signed(p.unrealized)}
                        </td>
                        {multiTarget && (
                          <td className="source source-stack">
                            {(p.sources ?? []).length > 0
                              ? (p.sources ?? []).map((w) => <div key={w}>{sourceCell(w)}</div>)
                              : '—'}
                          </td>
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
        <Portfolio
          targets={targetsWithBuy}
          tab={portfolioTab}
          hrefs={{ active: portfolioHref('active'), retired: portfolioHref('retired') }}
          twins={twins}
          bot={!bot.paper ? bot.bot : undefined}
          meta={portfolioMeta}
          today={todayByWallet}
        />
      )}

      <BotControls bot={bot} />

      {/* Expected profit on the left half, the configuration on the right (2026-11-06). */}
      <div className="bot-split">
      <Suspense fallback={<section className="card"><div className="card-head"><h2>Expected profit</h2></div><div className="empty-inline">Reading the latest grades…</div></section>}>
        <ExpectedProfit bot={bot.bot} targets={bot.targets} daily={daily} meta={portfolioMeta} />
      </Suspense>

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
              {bot.targets
                .filter((t) => t.gates != null)
                .map((t) => markedLabel(portfolioName(keyOf(t)), portfolioMeta?.[keyOf(t)]?.mark))
                .join(', ') ||
                bot.wallets.map((w) => labelOf(w)).join(', ') ||
                '—'}
            </dd>
          </dl>
        </div>
      </section>
      </div>

      <Suspense fallback={<TargetSkeleton count={Math.max(bot.wallets.length, activeCount)} />}>
        <TargetInfo
          bot={bot.bot}
          portfolios={targetCards(bot.wallets, bot.targets).map((t) => ({
            key: t.key,
            wallet: t.wallet,
            category: t.category,
            name: nameOf(t.wallet),
            mark: portfolioMeta?.[t.key]?.mark,
            gates: gatesText(t.gates),
          }))}
        />
      </Suspense>

      <div id="history">
        <History
          botId={bot.bot}
          tab={historyTab}
          page={historyPage}
          names={names}
          portfolioKeys={keys}
          marks={Object.keys(markMap).length ? markMap : undefined}
          showSource={multiTarget}
          href={historyHref}
          sim={holdoutSim}
        />
      </div>
    </>
  );
}

/**
 * The simulated week as chart days, booked like the real chart: a copy's
 * stake, entry and P&L all on the day its market settled (close-day ROI).
 * Open and skipped copies add nothing. The span runs from the window's first
 * day to its last settlement.
 */
function simChart(sim: BotHoldoutSim): ChartSim | undefined {
  const by = new Map<string, ChartDay>();
  for (const t of sim.trades) {
    if (t.status !== 'filled' || t.pnl === null || t.closedAt === null) continue;
    const day = calendarDay(t.closedAt);
    const d = by.get(day) ?? { day, realized: 0, entries: 0, spent: 0 };
    d.realized += t.pnl;
    d.entries += 1;
    d.spent += t.stake;
    by.set(day, d);
  }
  const first = calendarDay(sim.from);
  const last = [calendarDay(sim.to), ...by.keys()].sort().at(-1)!;
  by.set(first, by.get(first) ?? { day: first, realized: 0, entries: 0, spent: 0 });
  by.set(last, by.get(last) ?? { day: last, realized: 0, entries: 0, spent: 0 });
  const days = fillChartDays([...by.values()], Date.parse(`${last}T12:00:00Z`)).filter((d) => d.day >= first && d.day <= last);
  return { label: `Review sim · ${sim.runId}`, days };
}

/**
 * One chart series per active portfolio that has buys or closed P&L. Retired
 * targets stay on Portfolio → Retired only. Days are gap-filled to the
 * bot-wide chart span so Total / Daily line up. A wallet that is an esports
 * and a sports portfolio is two series, its days split by market category.
 */
function buildChartPortfolios(
  targets: TargetRow[],
  rows: Awaited<ReturnType<typeof getBotTargetDaily>>,
  resolve: (wallet: string, category?: string | null) => string | undefined,
  nameOf: (key: string) => string,
  span: ChartDay[],
): { id: string; label: string; days: ChartDay[] }[] {
  const order = targets.filter((t) => t.gates != null).map(keyOf);
  const active = new Set(order);
  const byKey = new Map<string, Map<string, ChartDay>>();
  for (const r of rows) {
    const k = resolve(r.wallet, r.category);
    if (!k || !active.has(k)) continue;
    const days = byKey.get(k) ?? new Map<string, ChartDay>();
    // A one-portfolio wallet collects every category's row of a day: add them up.
    const d = days.get(r.day) ?? { day: r.day, realized: 0, entries: 0, spent: 0 };
    days.set(r.day, { day: r.day, realized: d.realized + r.realized, entries: d.entries + r.entries, spent: d.spent + r.spent });
    byKey.set(k, days);
  }
  const out: { id: string; label: string; days: ChartDay[] }[] = [];
  for (const key of order) {
    const byDay = byKey.get(key);
    if (!byDay?.size) continue;
    out.push({
      id: key,
      label: nameOf(key),
      days: span.map((d) => byDay.get(d.day) ?? { day: d.day, realized: 0, entries: 0, spent: 0 }),
    });
  }
  return out;
}

/**
 * The target cards: one per active portfolio, so a wallet that is two
 * portfolios shows each one's own decisions and gates; a wallet the bot
 * follows with no target row yet (an older snapshot) keeps a card of its own.
 */
function targetCards(
  wallets: string[],
  targets: TargetRow[],
): Array<{ key: string; wallet: string; category: string | null; gates: TargetRow['gates'] }> {
  const active = targets.filter((t) => t.gates != null);
  const out = active.map((t) => ({ key: keyOf(t), wallet: t.wallet, category: t.category ?? null, gates: t.gates }));
  for (const w of wallets) {
    if (!out.some((t) => t.wallet.toLowerCase() === w.toLowerCase())) {
      out.push({ key: w.toLowerCase(), wallet: w, category: null, gates: undefined });
    }
  }
  return out;
}

/** A target's gates in a line: "min $250 · slip 1¢ · $1 a copy · sports". */
function gatesText(g: TargetRow['gates']): string | null {
  if (!g) return null;
  return [
    `min ${g.minCopyUsd.toLocaleString('en-US')}`,
    `slip ${g.maxSlippageCents}¢`,
    `${g.sizeUsd}${g.sizeMode === 'share' ? '+ (share)' : ''} a copy`,
    g.dailyLimitUsd > 0 ? `${g.dailyLimitUsd}/day` : null,
    g.scope ?? null,
    g.exitMode === 'sell999' ? 'sells at 99.9¢' : g.exitMode && g.exitMode !== 'manual' ? `exit ${g.exitMode}` : null,
    // Readable ("Spread, Total (Under)") rather than the markets: spelling.
    g.markets ? `markets: ${marketsSummary(g.markets)}` : null,
    g.timing === 'inplay' ? 'in-play only' : g.timing === 'pregame' ? 'pre-game only' : null,
    g.leagues ? `leagues: ${g.leagues.toUpperCase().split('+').join(', ')}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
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

/**
 * Each target's paper bot, for the portfolio's links: the paper twin the bot
 * reports for the target (the one the promotion bar reads), else a paper bot
 * that follows the wallet (a retired target has no twin in the registry).
 * Rule-test cohorts share wallets but are not the twin (lib/rule-cohort.ts).
 */
async function twinBots(self: number, targets: TargetRow[]): Promise<Record<string, TwinLink>> {
  const [registry, bots] = await Promise.all([getRegistry().catch(() => null), getBots().catch(() => [])]);
  // Keyed by portfolio: a wallet's esports portfolio links to its E- bot, its sports one to its S- bot.
  const out: Record<string, TwinLink> = {};
  for (const t of registry?.live?.find((l) => l.bot === self)?.targets ?? []) {
    if (t.twin && !isRuleCohort(t.twin.label)) out[keyOf(t)] = { bot: t.twin.bot, label: t.twin.label };
  }
  // A single-wallet paper mirror first, an enabled one before a stopped one;
  // real twins before rule- cohorts.
  const paper = bots
    .filter((b) => b.paper && b.bot !== self)
    .sort(
      (a, b) =>
        Number(isRuleCohort(a.label)) - Number(isRuleCohort(b.label)) ||
        a.wallets.length - b.wallets.length ||
        Number(b.enabled) - Number(a.enabled),
    );
  for (const t of targets) {
    const k = keyOf(t);
    if (out[k]) continue;
    const w = t.wallet.toLowerCase();
    const follows = paper.filter((p) => p.wallets.some((x) => x.toLowerCase() === w));
    // In the portfolio's own category when it has one (the slot's block says the paper bot's).
    const b = (t.category ? follows.find((p) => categoryOf(p.bot) === t.category) : undefined) ?? follows[0];
    if (b) out[k] = { bot: b.bot, label: b.label };
  }
  return out;
}

/** Mark + fav + pause from the registry snapshot (active targets and kept removed rows), keyed by portfolio. */
async function livePortfolioMeta(bot: number): Promise<PortfolioMetaMap | undefined> {
  const registry = await getRegistry().catch(() => null);
  const live = registry?.live?.find((l) => l.bot === bot);
  if (!live) return undefined;
  const out: PortfolioMetaMap = {};
  for (const p of live.portfolios ?? []) out[keyOf(p)] = { mark: p.mark, fav: p.fav };
  for (const t of live.targets) {
    const w = keyOf(t);
    if (t.mark != null) {
      out[w] = { mark: t.mark, fav: t.fav ?? 0, paused: t.paused === true };
    } else if (out[w]) {
      out[w] = { ...out[w]!, paused: t.paused === true };
    } else if (t.paused) {
      // Still highlight a paused target that has no mark yet.
      out[w] = { mark: 0, fav: 0, paused: true };
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
