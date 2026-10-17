import Link from 'next/link';
import { notFound } from 'next/navigation';
import { emptyClosedRecord, getBot, getClosedRecords, getDaily, getTradesForBot } from '@/lib/db';
import {
  ago,
  bankrollRoiLabel,
  cents,
  eventUrl,
  feedHealth,
  fillDailyGaps,
  formatStamp,
  isoDay,
  maxDdLabel,
  money,
  pct,
  recordLabel,
  roiLabel,
  roiPct,
  runningDaysLabel,
  shortAddress,
  signed,
  tone,
  untilKickoff,
  winRateLabel,
} from '@/lib/format';
import { DailyBars } from '../../daily-bars';
import { FeedBadge, ModeBadge } from '../../live-badge';
import { TradeTable } from '../../trade-table';
import { SlotLabel } from '../../slot-label';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function BotPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const botId = Number(id);
  if (!Number.isInteger(botId)) notFound();

  const bot = await getBot(botId);
  if (!bot) notFound();

  const [daily, trades, records] = await Promise.all([
    getDaily(30, bot.bot),
    getTradesForBot(bot.bot, 120),
    getClosedRecords(),
  ]);
  const rec = records.get(bot.bot) ?? emptyClosedRecord();
  const days = fillDailyGaps(daily.map((d) => [d.day, Number(d.realized)] as [string, number]), 30);
  const feed = feedHealth(bot.updated_at);

  const start = Number(bot.start_balance);
  const realized = Number(bot.realized);
  const stakedLife = Number(rec.staked) || 0;
  const roi = roiPct(realized, stakedLife);
  const mdd = Number(rec.maxDrawdown) || 0;
  const entries = daily.reduce((s, d) => s + Number(d.entries), 0);
  const staked30 = daily.reduce((s, d) => s + Number(d.spent), 0);
  const realised30 = daily.reduce((s, d) => s + Number(d.realized), 0);
  // Short-window traded ROI — same denominator idea as lifetime ROI.
  const edge = staked30 > 0 ? realised30 / staked30 : 0;

  return (
    <>
      <p className="sub" style={{ marginBottom: 6 }}>
        <Link href="/" style={{ color: 'var(--muted)', textDecoration: 'none' }}>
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

      <div className="tiles">
        <Tile k="Equity" v={money(Number(bot.equity))} t="flat" s={`from ${money(start)}`} />
        <Tile
          k="Realised"
          v={signed(realized)}
          t={tone(realized)}
          s="booked on closes"
        />
        <Tile
          k="ROI"
          v={roiLabel(realized, stakedLife)}
          t={roi === null ? 'flat' : tone(roi)}
          s={`${money(stakedLife)} traded · bank ${bankrollRoiLabel(realized, start)}`}
        />
        <Tile
          k="Max DD"
          v={maxDdLabel(mdd, start)}
          t={mdd > 0.005 ? 'down' : 'flat'}
          s="peak-to-trough on realised path"
        />
        <Tile
          k="Unrealised"
          v={signed(Number(bot.unrealized))}
          t={tone(Number(bot.unrealized))}
          s={`${bot.open_positions} open · total ${signed(Number(bot.total_pnl))}`}
        />
        <Tile k="Win rate" v={winRateLabel(rec.wins, rec.losses)} t="flat" s={recordLabel(rec.wins, rec.losses)} />
        <Tile
          k="Edge (30d)"
          v={pct(edge)}
          t={tone(edge)}
          s={`${money(staked30)} staked · ${entries} entries`}
        />
        <Tile
          k="Running"
          v={runningDaysLabel(bot.run_started_at)}
          t="flat"
          s={isoDay(bot.run_started_at) ? `since ${isoDay(bot.run_started_at)}` : 'unknown start'}
        />
      </div>

      <section className="card card-pnl">
        <div className="card-head">
          <h2>P&amp;L history</h2>
          <span className="spacer" />
          <span className="stamp">last {days.length} days</span>
        </div>
        <div className="pnl-chart-stack">
          {days.length === 0 ? (
            <p style={{ color: 'var(--muted)', margin: 0 }}>Nothing has settled yet.</p>
          ) : (
            <>
              <DailyBars days={days} variant="cumulative" />
              <DailyBars days={days} variant="daily" />
            </>
          )}
        </div>
      </section>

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
                        <td className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                          {shortAddress(d.sourceWallet)}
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
          <h2>Configuration</h2>
        </div>
        <div style={{ padding: '15px 17px' }}>
          <dl className="kv">
            <dt>Size per entry</dt>
            <dd>{money(Number(bot.size_usd))}</dd>
            <dt>Min copy size</dt>
            <dd>{Number(bot.min_copy_usd) === 0 ? 'no floor' : money(Number(bot.min_copy_usd))}</dd>
            <dt>Max slippage</dt>
            <dd>{Number(bot.max_slippage_cents)}¢</dd>
            <dt>Max open positions</dt>
            <dd>{bot.max_open_positions}</dd>
            <dt>Cash</dt>
            <dd>{money(Number(bot.balance))}</dd>
            {bot.live_cash !== null && (
              <>
                <dt>On-chain cash</dt>
                <dd>{money(Number(bot.live_cash))}</dd>
              </>
            )}
            <dt>Following</dt>
            <dd>{bot.wallets.map((w) => shortAddress(w)).join(', ') || '—'}</dd>
          </dl>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Recent trades</h2>
        </div>
        <TradeTable trades={trades} showBot={false} botId={bot.bot} />
      </section>
    </>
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
