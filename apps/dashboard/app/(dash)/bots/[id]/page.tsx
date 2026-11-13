import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache, Suspense } from 'react';
import { slotCode } from '@/lib/category';
import { getBot, getBots, getBotChartDaily, getBotTargetDaily, getClosedRecords, getDaily, type TargetRow } from '@/lib/db';
import { getRegistry } from '@/lib/registry';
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
import { DEFAULT_PNL_RANGE, parseRange, rangeLabel, rangeStartDay } from '@/lib/range';
import { FeedBadge, ModeBadge } from '../../live-badge';
import { PnlChartSection } from '../../pnl-chart-section';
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

  // Per-target daily feeds the chart filter and the portfolio's Today columns.
  const needTargetDaily = bot.wallets.length > 1 || bot.targets.some((t) => t.gates?.custom);
  const [daily, chartDaily, records, targetDaily] = await Promise.all([
    getDaily(null, bot.bot),
    getBotChartDaily(bot.bot),
    getClosedRecords(sinceDay),
    needTargetDaily ? getBotTargetDaily(bot.bot) : Promise.resolve([]),
  ]);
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
  const multiTarget = bot.wallets.length > 1;
  const names = new Map(bot.targets.map((t) => [t.wallet.toLowerCase(), t.name ?? shortAddress(t.wallet)]));
  const nameOf = (w: string) => sourceLabel(w, names);
  const twins = portfolio ? await twinBots(bot.bot, bot.targets) : {};
  const portfolioMeta = !bot.paper ? await livePortfolioMeta(bot.bot) : undefined;
  // Mark as prefix on the alias (001 name) — no separate Mark column in these sections.
  const labelOf = (w: string) => markedLabel(nameOf(w), portfolioMeta?.[w.toLowerCase()]?.mark);
  const markMap: Record<string, number> = {};
  if (portfolioMeta) {
    for (const [w, m] of Object.entries(portfolioMeta)) markMap[w] = m.mark;
  }
  const chartPortfolios =
    multiTarget && targetDaily.length > 0
      ? buildChartPortfolios(bot.targets, targetDaily, labelOf, chartDays)
      : undefined;
  const todayKey = calendarDay();
  const todayByWallet: TodayByWallet = {};
  for (const r of targetDaily) {
    if (r.day !== todayKey) continue;
    todayByWallet[r.wallet] = {
      realized: r.realized,
      spent: r.spent,
      wins: r.wins,
      closed: r.closed,
      entries: r.entries,
    };
  }
  const markOf = (w: string) => portfolioMeta?.[w.toLowerCase()]?.mark;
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
                        <td className="n">{p.mark === null ? '—' : cents(p.mark)}</td>
                        <td className="n">{money(p.cost)}</td>
                        <td className={`n ${tone(p.unrealized)}`}>{signed(p.unrealized)}</td>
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
          targets={bot.targets}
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
              {bot.wallets.map((w) => labelOf(w)).join(', ') || '—'}
            </dd>
          </dl>
        </div>
      </section>
      </div>

      <Suspense fallback={<TargetSkeleton count={bot.wallets.length} />}>
        <TargetInfo
          bot={bot.bot}
          wallets={bot.wallets}
          names={bot.wallets.map((w) => nameOf(w))}
          marks={bot.wallets.map((w) => markOf(w))}
          gates={bot.wallets.map((w) => gatesText(bot.targets.find((t) => t.wallet.toLowerCase() === w.toLowerCase())?.gates))}
        />
      </Suspense>

      <div id="history">
        <History
          botId={bot.bot}
          tab={historyTab}
          page={historyPage}
          names={names}
          marks={Object.keys(markMap).length ? markMap : undefined}
          showSource={multiTarget}
          href={historyHref}
        />
      </div>
    </>
  );
}

/**
 * One chart series per active target that has buys or closed P&L. Retired
 * targets stay on Portfolio → Retired only. Days are gap-filled to the
 * bot-wide chart span so Total / Daily line up.
 */
function buildChartPortfolios(
  targets: TargetRow[],
  rows: Awaited<ReturnType<typeof getBotTargetDaily>>,
  nameOf: (w: string) => string,
  span: ChartDay[],
): { id: string; label: string; days: ChartDay[] }[] {
  const order = targets.filter((t) => t.gates != null).map((t) => t.wallet.toLowerCase());
  const active = new Set(order);
  const byWallet = new Map<string, ChartDay[]>();
  for (const r of rows) {
    const w = r.wallet.toLowerCase();
    if (!active.has(w)) continue;
    const list = byWallet.get(w) ?? [];
    list.push({ day: r.day, realized: r.realized, entries: r.entries, spent: r.spent });
    byWallet.set(w, list);
  }
  const out: { id: string; label: string; days: ChartDay[] }[] = [];
  for (const wallet of order) {
    const raw = byWallet.get(wallet);
    if (!raw?.length) continue;
    const byDay = new Map(raw.map((d) => [d.day, d]));
    out.push({
      id: wallet,
      label: nameOf(wallet),
      days: span.map((d) => byDay.get(d.day) ?? { day: d.day, realized: 0, entries: 0, spent: 0 }),
    });
  }
  return out;
}

/** A target's gates in a line: "min $250 · slip 1¢ · $1 a copy · sports". */
function gatesText(g: TargetRow['gates']): string | null {
  if (!g) return null;
  return [
    `min ${g.minCopyUsd.toLocaleString('en-US')}`,
    `slip ${g.maxSlippageCents}¢`,
    `${g.sizeUsd} a copy`,
    g.dailyLimitUsd > 0 ? `${g.dailyLimitUsd}/day` : null,
    g.scope ?? null,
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
 */
async function twinBots(self: number, targets: TargetRow[]): Promise<Record<string, TwinLink>> {
  const [registry, bots] = await Promise.all([getRegistry().catch(() => null), getBots().catch(() => [])]);
  const out: Record<string, TwinLink> = {};
  for (const t of registry?.live?.find((l) => l.bot === self)?.targets ?? []) {
    if (t.twin) out[t.wallet.toLowerCase()] = { bot: t.twin.bot, label: t.twin.label };
  }
  // A single-wallet paper mirror first, an enabled one before a stopped one.
  const paper = bots
    .filter((b) => b.paper && b.bot !== self)
    .sort((a, b) => a.wallets.length - b.wallets.length || Number(b.enabled) - Number(a.enabled));
  for (const t of targets) {
    const w = t.wallet.toLowerCase();
    if (out[w]) continue;
    const b = paper.find((p) => p.wallets.some((x) => x.toLowerCase() === w));
    if (b) out[w] = { bot: b.bot, label: b.label };
  }
  return out;
}

/** Mark + fav + pause from the registry snapshot (active targets and kept removed rows). */
async function livePortfolioMeta(bot: number): Promise<PortfolioMetaMap | undefined> {
  const registry = await getRegistry().catch(() => null);
  const live = registry?.live?.find((l) => l.bot === bot);
  if (!live) return undefined;
  const out: PortfolioMetaMap = {};
  for (const p of live.portfolios ?? []) out[p.wallet.toLowerCase()] = { mark: p.mark, fav: p.fav };
  for (const t of live.targets) {
    const w = t.wallet.toLowerCase();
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
