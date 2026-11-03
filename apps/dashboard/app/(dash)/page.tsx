import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { getBots, getClosedRecords, getDaily, type DailyRow } from '@/lib/db';
import {
  ago,
  calendarDay,
  feedHealth,
  fillDailySpan,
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
import { categoryStamp, filterByCategory, parseCategory } from '@/lib/category';
import { filterBots, modeLabel, parseMode, type BotMode } from '@/lib/mode';
import { buildPeriodStats, emptyPeriodStats, sumPeriodRealized, type PeriodStats } from '@/lib/period';
import { DEFAULT_PNL_RANGE, parseRange, rangeLabel, rangeStartDay, type PnlRange } from '@/lib/range';
import { RECENT_DAYS, recentDays } from '@/lib/recent';
import { categoryName, modeName, tabTitle } from '@/lib/title';
import { BotPnlGrid } from './bot-pnl-grid';
import { CategoryFilter } from './category-filter';
import { FeedBadge, ModeBadge } from './live-badge';
import { ModeFilter } from './mode-filter';
import { PnlChartSection } from './pnl-chart-section';
import { RangeFilter } from './range-filter';
import { SlotLabel } from './slot-label';
import { Sparkline } from './sparkline';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string; cat?: string }>;
}): Promise<Metadata> {
  const sp = await searchParams;
  return { title: tabTitle('Overview', categoryName(parseCategory(sp.cat)), modeName(parseMode(sp.mode))) };
}

export default async function Overview({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string; range?: string; cat?: string; sort?: string; dir?: string }>;
}) {
  const sp = await searchParams;
  const mode = parseMode(sp.mode);
  const cat = parseCategory(sp.cat);
  const range = parseRange(sp.range);
  const sinceDay = rangeStartDay(range);

  let bots: Awaited<ReturnType<typeof getBots>> = [];
  let daily: DailyRow[] = [];
  let stats = new Map<number, PeriodStats>();
  let error: string | null = null;

  try {
    const [botRows, dailyRows, records] = await Promise.all([
      getBots(),
      getDaily(null),
      getClosedRecords(sinceDay),
    ]);
    bots = botRows;
    daily = dailyRows;
    stats = buildPeriodStats(bots, daily, records, range);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  if (error) {
    return (
      <div className="card">
        <div className="empty">
          <p>Could not reach the database.</p>
          <p className="mono" style={{ fontSize: 12, color: 'var(--faint)' }}>{error}</p>
          <p>
            Set <code>DATABASE_URL</code> in the project&apos;s environment variables.
          </p>
        </div>
      </div>
    );
  }

  if (bots.length === 0) {
    return (
      <>
        <h1>No data yet</h1>
        <p className="sub">The dashboard is up; the bot has not pushed a snapshot.</p>
        <div className="card">
          <div className="empty">
            <p>In the bot&apos;s <code>.env</code>, set:</p>
            <p className="mono" style={{ fontSize: 12.5 }}>
              DASHBOARD_URL=https://your-app.vercel.app
              <br />
              DASHBOARD_SECRET=&lt;same value as on Vercel&gt;
            </p>
            <p>Then restart the bot. The first snapshot arrives within two minutes.</p>
          </div>
        </div>
      </>
    );
  }

  // Category narrows everything on the page, the live/paper split included;
  // mode then narrows within it.
  const inCategory = filterByCategory(bots, cat, (b) => b.bot);
  const filtered = filterBots(inCategory, mode);
  const filteredIds = new Set(filtered.map((b) => b.bot));
  const filteredDaily = daily.filter((d) => filteredIds.has(d.bot));

  const byDay = aggregateDaily(filteredDaily);
  const days = fillDailySpan([...byDay.entries()]);
  const todayKey = calendarDay();
  const today: [string, number] | undefined =
    bots.length > 0 ? [todayKey, byDay.get(todayKey) ?? 0] : undefined;

  const live = filterBots(inCategory, 'live');
  const paper = filterBots(inCategory, 'paper');
  const sumBook = (rows: typeof bots, k: 'equity' | 'unrealized') =>
    rows.reduce((s, b) => s + Number(b[k]), 0);

  const todayByBot = new Map<number, number>();
  for (const d of filteredDaily) if (d.day === todayKey) todayByBot.set(d.bot, Number(d.realized));

  // The Bots table: each row's figures once, then sorted by the chosen column.
  // Ties keep slot order; a bot with no figure (no ROI, no closes) goes last either way.
  const recent = recentDays(filteredDaily);
  const none = new Array<number>(RECENT_DAYS).fill(0);
  const sort: BotSort = sp.sort && sp.sort in BOT_SORTS ? (sp.sort as BotSort) : 'bot';
  const dir: Dir = sp.dir === 'asc' || sp.dir === 'desc' ? sp.dir : BOT_SORTS[sort].first;
  const sign = dir === 'asc' ? 1 : -1;
  const rows = filtered
    .map((b) => {
      const s = stats.get(b.bot) ?? emptyPeriodStats();
      const roi = roiPct(s.realized, s.staked);
      const t = todayByBot.get(b.bot) ?? 0;
      const pending = Array.isArray(b.deferred) ? b.deferred.length : 0;
      const days = recent.get(b.bot) ?? none;
      const started = b.run_started_at ? Date.parse(b.run_started_at) : NaN;
      const v: Record<BotSort, number> = {
        bot: b.bot,
        equity: Number(b.equity),
        realized: s.realized,
        roi: roi ?? NaN,
        mdd: s.maxDrawdown,
        run: Date.now() - started,
        win: winRatePct(s.wins, s.losses) ?? NaN,
        today: t,
        d7: sum(days.slice(-7)),
        d30: sum(days),
        open: Number(b.open_positions),
        unrealized: Number(b.unrealized),
        total: Number(b.total_pnl),
      };
      return { b, s, roi, t, pending, days, v: v[sort] };
    })
    .sort((x, y) => {
      const fx = Number.isFinite(x.v);
      const fy = Number.isFinite(y.v);
      if (fx !== fy) return fx ? -1 : 1;
      return (fx ? sign * (x.v - y.v) : 0) || x.b.bot - y.b.bot;
    });
  // Sorting keeps the range, category and mode filters.
  const sortHref = (k: BotSort, d: Dir): string => {
    const q = new URLSearchParams();
    if (sp.range) q.set('range', sp.range);
    if (sp.cat) q.set('cat', sp.cat);
    if (sp.mode) q.set('mode', sp.mode);
    if (k !== 'bot' || d !== BOT_SORTS.bot.first) {
      q.set('sort', k);
      q.set('dir', d);
    }
    const qs = q.toString();
    return qs ? `/?${qs}` : '/';
  };

  const updated = bots.reduce((a, b) => (a > b.updated_at ? a : b.updated_at), bots[0]!.updated_at);
  const feed = feedHealth(updated);
  const stamp = `${categoryStamp(cat)}${modeLabel(mode)} · ${rangeLabel(range)}`;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>
            Overview{' '}
            <FeedBadge state={feed.state} label={feed.label} detail={`updated ${ago(updated)}`} />
          </h1>
          <p className="sub">
            {filtered.length} of {bots.length} bots · {live.length} live, {paper.length} paper · last snapshot{' '}
            {ago(updated)}
          </p>
        </div>
        <div className="page-head-filters">
          <Suspense fallback={null}>
            <RangeFilter range={range} />
          </Suspense>
          <Suspense fallback={null}>
            <CategoryFilter cat={cat} />
          </Suspense>
          <Suspense fallback={null}>
            <ModeFilter mode={mode} />
          </Suspense>
        </div>
      </div>

      <SummaryTiles
        mode={mode}
        range={range}
        filtered={filtered}
        live={live}
        paper={paper}
        today={today}
        stats={stats}
        sumBook={sumBook}
      />

      <section className="card">
        <div className="card-head">
          <h2>Bot P&amp;L</h2>
          <span className="spacer" />
          <span className="stamp">{stamp}</span>
        </div>
        <div style={{ padding: '14px 17px 17px' }}>
          <BotPnlGrid bots={filtered} stats={stats} range={range} />
        </div>
      </section>

      <PnlChartSection days={days} range={range} stampPrefix={`${categoryStamp(cat)}${modeLabel(mode)}`} />

      <section className="card">
        <div className="card-head">
          <h2>Bots</h2>
          <span className="spacer" />
          <span className="stamp">{stamp}</span>
        </div>
        <div className="scroll">
          <table className="bots-table">
            <thead>
              <tr>
                {BOT_COLUMNS.map((k) => {
                  const col = BOT_SORTS[k];
                  const on = sort === k;
                  const next: Dir = on ? (dir === 'asc' ? 'desc' : 'asc') : col.first;
                  return (
                    <th
                      key={k}
                      className={col.right ? 'r' : undefined}
                      title={col.title}
                      aria-sort={on ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
                    >
                      <Link className="th-sort" data-active={on} href={sortHref(k, next)} scroll={false}>
                        {col.label}
                        <span className="th-sort-arrow">{on ? (dir === 'asc' ? '▲' : '▼') : '↕'}</span>
                      </Link>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={BOT_COLUMNS.length} className="empty-inline">
                    No bots match this filter.
                  </td>
                </tr>
              ) : (
                rows.map(({ b, s, roi, t, pending, days }) => {
                  const start = Number(b.start_balance);
                  const realized = s.realized;
                  const staked = s.staked;
                  const mdd = s.maxDrawdown;
                  const botHref =
                    range === DEFAULT_PNL_RANGE ? `/bots/${b.bot}` : `/bots/${b.bot}?range=${range}`;
                  return (
                    <tr key={b.bot}>
                      <td>
                        <Link href={botHref}><SlotLabel slot={b.bot} label={b.label} /></Link>
                        <span className="cell-sub">
                          <ModeBadge paper={b.paper} /> {b.mode}{' '}
                          <span className={`pill ${b.enabled ? 'on' : 'off'}`}>{b.enabled ? 'on' : 'off'}</span>
                        </span>
                      </td>
                      <td className="n">{money(Number(b.equity))}</td>
                      <td className={`n ${tone(realized)}`}>{signed(realized)}</td>
                      <td
                        className={`n ${roi === null ? '' : tone(roi)}`}
                        title={`Realised / traded (${money(staked)} staked)`}
                      >
                        {roiLabel(realized, staked)}
                      </td>
                      <td
                        className={`n ${mdd > 0.005 ? 'down' : ''}`}
                        title="Worst peak-to-trough on realised path in this window"
                      >
                        {maxDdLabel(mdd, start)}
                      </td>
                      <td className="n">{runningDaysLabel(b.run_started_at)}</td>
                      <td className="n" title={recordLabel(s.wins, s.losses)}>
                        {winRateLabel(s.wins, s.losses)}
                        <span className="cell-sub">{recordLabel(s.wins, s.losses)}</span>
                      </td>
                      <td className={`n ${tone(t)}`}>{signed(t)}</td>
                      <td>
                        <Sparkline id={`ov-${b.bot}-7`} days={days.slice(-7)} label="7 days" width={52} />
                      </td>
                      <td>
                        <Sparkline id={`ov-${b.bot}-30`} days={days} label="30 days" width={52} />
                      </td>
                      <td className="n">
                        {b.open_positions}
                        {pending > 0 ? <span className="cell-sub">+{pending} pending</span> : null}
                      </td>
                      <td className={`n faint ${tone(Number(b.unrealized))}`}>{signed(Number(b.unrealized))}</td>
                      <td className={`n faint ${tone(Number(b.total_pnl))}`} title="Realised + unrealised (current book)">
                        {signed(Number(b.total_pnl))}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

type Dir = 'asc' | 'desc';

/**
 * The Bots table's columns, all sortable, and which way a first click goes:
 * money, counts and rates biggest first; Bot in slot order. Mode sits under the
 * bot's name and Pending under Open, so the table fits without a scroll bar.
 */
const BOT_SORTS = {
  bot: { label: 'Bot', first: 'asc', right: false, title: undefined },
  equity: { label: 'Equity', first: 'desc', right: true, title: undefined },
  realized: { label: 'Realised', first: 'desc', right: true, title: undefined },
  roi: { label: 'ROI', first: 'desc', right: true, title: 'Realised / dollars put into markets (filled buys)' },
  mdd: { label: 'Max DD', first: 'desc', right: true, title: 'Worst peak-to-trough on realised path in this window' },
  run: { label: 'Run', first: 'desc', right: true, title: 'Days since the run started' },
  win: { label: 'Win', first: 'desc', right: true, title: 'Win rate (wins-losses)' },
  today: { label: 'Today', first: 'desc', right: true, title: undefined },
  d7: { label: '7d', first: 'desc', right: false, title: 'Realised P&L, last 7 days' },
  d30: { label: '30d', first: 'desc', right: false, title: 'Realised P&L, last 30 days' },
  open: { label: 'Open', first: 'desc', right: true, title: 'Open positions (+ buys queued until near kickoff)' },
  unrealized: { label: 'Unreal.', first: 'desc', right: true, title: 'Unrealised: mark-to-market on open positions' },
  total: { label: 'Total', first: 'desc', right: true, title: 'Realised + unrealised (current book)' },
} as const satisfies Record<string, { label: string; first: Dir; right: boolean; title: string | undefined }>;
type BotSort = keyof typeof BOT_SORTS;
const BOT_COLUMNS = Object.keys(BOT_SORTS) as BotSort[];
const sum = (xs: number[]): number => xs.reduce((s, x) => s + x, 0);

function aggregateDaily(rows: DailyRow[]): Map<string, number> {
  const byDay = new Map<string, number>();
  for (const d of rows) byDay.set(d.day, (byDay.get(d.day) ?? 0) + Number(d.realized));
  return byDay;
}

function SummaryTiles({
  mode,
  range,
  filtered,
  live,
  paper,
  today,
  stats,
  sumBook,
}: {
  mode: BotMode;
  range: PnlRange;
  filtered: Awaited<ReturnType<typeof getBots>>;
  live: Awaited<ReturnType<typeof getBots>>;
  paper: Awaited<ReturnType<typeof getBots>>;
  today: [string, number] | undefined;
  stats: Map<number, PeriodStats>;
  sumBook: (rows: Awaited<ReturnType<typeof getBots>>, k: 'equity' | 'unrealized') => number;
}) {
  const window = rangeLabel(range);
  if (mode === 'all') {
    const liveR = sumPeriodRealized(stats, live);
    const paperR = sumPeriodRealized(stats, paper);
    return (
      <div className="tiles">
        <Tile
          k="Live realised"
          v={signed(liveR)}
          t={tone(liveR)}
          s={`${window} · open ${signed(sumBook(live, 'unrealized'))}`}
        />
        <Tile
          k="Paper realised"
          v={signed(paperR)}
          t={tone(paperR)}
          s={`${window} · open ${signed(sumBook(paper, 'unrealized'))}`}
        />
        <Tile k="Today" v={today ? signed(today[1]) : '—'} t={tone(today?.[1] ?? 0)} s={today ? `realised · ${today[0]}` : 'no closes today'} />
        <Tile k="Open positions" v={String(filtered.reduce((s, b) => s + Number(b.open_positions), 0))} t="flat" s={`${signed(sumBook(filtered, 'unrealized'))} unrealised`} />
        <Tile
          k="Pending"
          v={String(filtered.reduce((s, b) => s + (Array.isArray(b.deferred) ? b.deferred.length : 0), 0))}
          t="flat"
          s="queued until near kickoff"
        />
      </div>
    );
  }

  const periodR = sumPeriodRealized(stats, filtered);
  const todayFiltered = today?.[1] ?? 0;
  return (
    <div className="tiles">
      <Tile
        k="Realised"
        v={signed(periodR)}
        t={tone(periodR)}
        s={`${window} · open ${signed(sumBook(filtered, 'unrealized'))}`}
      />
      <Tile k="Equity" v={money(sumBook(filtered, 'equity'))} t="flat" s={`${filtered.length} bot(s)`} />
      <Tile k="Today" v={today ? signed(todayFiltered) : '—'} t={tone(todayFiltered)} s={today ? `realised · ${today[0]}` : 'no closes today'} />
      <Tile k="Open positions" v={String(filtered.reduce((s, b) => s + Number(b.open_positions), 0))} t="flat" s={`${signed(sumBook(filtered, 'unrealized'))} unrealised`} />
      <Tile
        k="Pending"
        v={String(filtered.reduce((s, b) => s + (Array.isArray(b.deferred) ? b.deferred.length : 0), 0))}
        t="flat"
        s="queued until near kickoff"
      />
    </div>
  );
}

function Tile({ k, v, s, t }: { k: string; v: string; s: string; t: 'up' | 'down' | 'flat' }) {
  return (
    <div className="tile">
      <div className="k">{k}</div>
      <div className={`v ${t}`}>{v}</div>
      <div className="s">{s}</div>
    </div>
  );
}
