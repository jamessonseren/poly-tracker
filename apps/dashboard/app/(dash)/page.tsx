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
} from '@/lib/format';
import { categoryStamp, filterByCategory, parseCategory } from '@/lib/category';
import { filterBots, modeLabel, parseMode, type BotMode } from '@/lib/mode';
import { buildPeriodStats, emptyPeriodStats, sumPeriodRealized, type PeriodStats } from '@/lib/period';
import { DEFAULT_PNL_RANGE, parseRange, rangeLabel, rangeStartDay, type PnlRange } from '@/lib/range';
import { BotPnlGrid } from './bot-pnl-grid';
import { CategoryFilter } from './category-filter';
import { FeedBadge, ModeBadge } from './live-badge';
import { ModeFilter } from './mode-filter';
import { PnlChartSection } from './pnl-chart-section';
import { RangeFilter } from './range-filter';
import { SlotLabel } from './slot-label';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function Overview({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string; range?: string; cat?: string }>;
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
          <table>
            <thead>
              <tr>
                <th>Bot</th>
                <th>Mode</th>
                <th className="r">Equity</th>
                <th className="r">Realised</th>
                <th className="r" title="Realised / dollars put into markets (filled buys)">
                  ROI
                </th>
                <th className="r" title="Worst peak-to-trough on realised path in this window">
                  Max DD
                </th>
                <th className="r">Run</th>
                <th className="r">Win rate</th>
                <th className="r">Today</th>
                <th className="r">Open</th>
                <th className="r">Pending</th>
                <th className="r">Unrealised</th>
                <th className="r">Total</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={13} className="empty-inline">
                    No bots match this filter.
                  </td>
                </tr>
              ) : (
                filtered.map((b) => {
                  const start = Number(b.start_balance);
                  const s = stats.get(b.bot) ?? emptyPeriodStats();
                  const realized = s.realized;
                  const staked = s.staked;
                  const roi = roiPct(realized, staked);
                  const t = todayByBot.get(b.bot) ?? 0;
                  const pending = Array.isArray(b.deferred) ? b.deferred.length : 0;
                  const mdd = s.maxDrawdown;
                  const botHref =
                    range === DEFAULT_PNL_RANGE ? `/bots/${b.bot}` : `/bots/${b.bot}?range=${range}`;
                  return (
                    <tr key={b.bot}>
                      <td>
                        <Link href={botHref}><SlotLabel slot={b.bot} label={b.label} /></Link>{' '}
                        <span className={`pill ${b.enabled ? 'on' : 'off'}`}>{b.enabled ? 'on' : 'off'}</span>
                      </td>
                      <td>
                        <ModeBadge paper={b.paper} />{' '}
                        <span style={{ color: 'var(--muted)' }}>{b.mode}</span>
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
                      <td className="n">{b.open_positions}</td>
                      <td className="n">{pending === 0 ? '—' : pending}</td>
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
