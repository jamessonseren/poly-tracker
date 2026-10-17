import Link from 'next/link';
import { Suspense } from 'react';
import {
  emptyClosedRecord,
  getBots,
  getClosedRecords,
  getDaily,
  type ClosedRecord,
  type DailyRow,
} from '@/lib/db';
import {
  ago,
  bankrollRoiLabel,
  feedHealth,
  fillDailyGaps,
  maxDdLabel,
  money,
  pct,
  recordLabel,
  roiLabel,
  roiPct,
  runningDaysLabel,
  signed,
  tone,
  winRateLabel,
} from '@/lib/format';
import { filterBots, modeLabel, parseMode, type BotMode } from '@/lib/mode';
import { BotPnlGrid } from './bot-pnl-grid';
import { FeedBadge, ModeBadge } from './live-badge';
import { ModeFilter } from './mode-filter';
import { PnlChartSection } from './pnl-chart-section';
import { SlotLabel } from './slot-label';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function Overview({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
}) {
  const mode = parseMode((await searchParams).mode);

  let bots: Awaited<ReturnType<typeof getBots>> = [];
  let daily: DailyRow[] = [];
  let records = new Map<number, ClosedRecord>();
  let error: string | null = null;

  try {
    [bots, daily, records] = await Promise.all([getBots(), getDaily(30), getClosedRecords()]);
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

  const filtered = filterBots(bots, mode);
  const filteredIds = new Set(filtered.map((b) => b.bot));
  const filteredDaily = daily.filter((d) => filteredIds.has(d.bot));

  const byDay = aggregateDaily(filteredDaily);
  const days = fillDailyGaps([...byDay.entries()], 30);
  const today = days.at(-1);

  const live = bots.filter((b) => b.paper === false);
  const paper = bots.filter((b) => b.paper === true);
  const sum = (rows: typeof bots, k: 'equity' | 'total_pnl' | 'realized' | 'unrealized') =>
    rows.reduce((s, b) => s + Number(b[k]), 0);

  const todayByBot = new Map<number, number>();
  const todayKey = today?.[0];
  for (const d of filteredDaily) if (d.day === todayKey) todayByBot.set(d.bot, Number(d.realized));

  const updated = bots.reduce((a, b) => (a > b.updated_at ? a : b.updated_at), bots[0]!.updated_at);
  const feed = feedHealth(updated);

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
        <Suspense fallback={null}>
          <ModeFilter mode={mode} />
        </Suspense>
      </div>

      <SummaryTiles mode={mode} filtered={filtered} live={live} paper={paper} today={today} sum={sum} />

      <section className="card">
        <div className="card-head">
          <h2>Bot P&amp;L</h2>
          <span className="spacer" />
          <span className="stamp">{modeLabel(mode)}</span>
        </div>
        <div style={{ padding: '14px 17px 17px' }}>
          <BotPnlGrid bots={filtered} records={records} />
        </div>
      </section>

      <PnlChartSection days={days} stamp={`${modeLabel(mode)} · last ${days.length} days`} />

      <section className="card">
        <div className="card-head">
          <h2>Bots</h2>
          <span className="spacer" />
          <span className="stamp">{modeLabel(mode)}</span>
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
                <th className="r" title="Worst peak-to-trough on start + cumulative realised">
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
                  const realized = Number(b.realized);
                  const start = Number(b.start_balance);
                  const rec = records.get(b.bot) ?? emptyClosedRecord();
                  const staked = Number(rec.staked) || 0;
                  const roi = roiPct(realized, staked);
                  const t = todayByBot.get(b.bot) ?? 0;
                  const pending = Array.isArray(b.deferred) ? b.deferred.length : 0;
                  const mdd = Number(rec.maxDrawdown) || 0;
                  return (
                    <tr key={b.bot}>
                      <td>
                        <Link href={`/bots/${b.bot}`}><SlotLabel slot={b.bot} label={b.label} /></Link>{' '}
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
                        <span className="cell-sub" title="Realised / start bankroll">
                          bank {bankrollRoiLabel(realized, start)}
                        </span>
                      </td>
                      <td
                        className={`n ${mdd > 0.005 ? 'down' : ''}`}
                        title="Worst peak-to-trough on start + cumulative realised"
                      >
                        {maxDdLabel(mdd, start)}
                      </td>
                      <td className="n">{runningDaysLabel(b.run_started_at)}</td>
                      <td className="n" title={recordLabel(rec.wins, rec.losses)}>
                        {winRateLabel(rec.wins, rec.losses)}
                        <span className="cell-sub">{recordLabel(rec.wins, rec.losses)}</span>
                      </td>
                      <td className={`n ${tone(t)}`}>{signed(t)}</td>
                      <td className="n">{b.open_positions}</td>
                      <td className="n">{pending === 0 ? '—' : pending}</td>
                      <td className={`n faint ${tone(Number(b.unrealized))}`}>{signed(Number(b.unrealized))}</td>
                      <td className={`n faint ${tone(Number(b.total_pnl))}`} title="Realised + unrealised">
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
  filtered,
  live,
  paper,
  today,
  sum,
}: {
  mode: BotMode;
  filtered: Awaited<ReturnType<typeof getBots>>;
  live: Awaited<ReturnType<typeof getBots>>;
  paper: Awaited<ReturnType<typeof getBots>>;
  today: [string, number] | undefined;
  sum: (rows: Awaited<ReturnType<typeof getBots>>, k: 'equity' | 'total_pnl' | 'realized' | 'unrealized') => number;
}) {
  if (mode === 'all') {
    return (
      <div className="tiles">
        <Tile
          k="Live realised"
          v={signed(sum(live, 'realized'))}
          t={tone(sum(live, 'realized'))}
          s={`open ${signed(sum(live, 'unrealized'))} · ${money(sum(live, 'equity'))}`}
        />
        <Tile
          k="Paper realised"
          v={signed(sum(paper, 'realized'))}
          t={tone(sum(paper, 'realized'))}
          s={`open ${signed(sum(paper, 'unrealized'))} · ${money(sum(paper, 'equity'))}`}
        />
        <Tile k="Today" v={today ? signed(today[1]) : '—'} t={tone(today?.[1] ?? 0)} s={today ? `realised · ${today[0]}` : 'no closes today'} />
        <Tile k="Open positions" v={String(filtered.reduce((s, b) => s + Number(b.open_positions), 0))} t="flat" s={`${signed(sum(filtered, 'unrealized'))} unrealised`} />
        <Tile
          k="Pending"
          v={String(filtered.reduce((s, b) => s + (Array.isArray(b.deferred) ? b.deferred.length : 0), 0))}
          t="flat"
          s="queued until near kickoff"
        />
      </div>
    );
  }

  const todayFiltered = today?.[1] ?? 0;
  return (
    <div className="tiles">
      <Tile
        k="Realised"
        v={signed(sum(filtered, 'realized'))}
        t={tone(sum(filtered, 'realized'))}
        s={`open ${signed(sum(filtered, 'unrealized'))} · ${modeLabel(mode)}`}
      />
      <Tile k="Equity" v={money(sum(filtered, 'equity'))} t="flat" s={`${filtered.length} bot(s)`} />
      <Tile k="Today" v={today ? signed(todayFiltered) : '—'} t={tone(todayFiltered)} s={today ? `realised · ${today[0]}` : 'no closes today'} />
      <Tile k="Open positions" v={String(filtered.reduce((s, b) => s + Number(b.open_positions), 0))} t="flat" s={`${signed(sum(filtered, 'unrealized'))} unrealised`} />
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
