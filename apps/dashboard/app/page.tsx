import Link from 'next/link';
import { getBots, getDaily, type DailyRow } from '@/lib/db';
import { ago, money, pct, signed, tone } from '@/lib/format';
import { DailyBars } from './daily-bars';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function Overview() {
  let bots: Awaited<ReturnType<typeof getBots>> = [];
  let daily: DailyRow[] = [];
  let error: string | null = null;

  try {
    [bots, daily] = await Promise.all([getBots(), getDaily(30)]);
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

  // A "day" here is already the bot's local day - it buckets before sending, so
  // an evening of fixtures stays on one date.
  const byDay = new Map<string, number>();
  for (const d of daily) byDay.set(d.day, (byDay.get(d.day) ?? 0) + Number(d.realized));
  const days = [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const today = days.at(-1);

  const live = bots.filter((b) => b.paper === false);
  const paper = bots.filter((b) => b.paper === true);
  const sum = (rows: typeof bots, k: 'equity' | 'total_pnl' | 'realized' | 'unrealized') =>
    rows.reduce((s, b) => s + Number(b[k]), 0);

  const todayByBot = new Map<number, number>();
  const todayKey = today?.[0];
  for (const d of daily) if (d.day === todayKey) todayByBot.set(d.bot, Number(d.realized));

  const updated = bots.reduce((a, b) => (a > b.updated_at ? a : b.updated_at), bots[0]!.updated_at);

  return (
    <>
      <h1>Overview</h1>
      <p className="sub">
        {bots.length} bots · {live.length} live, {paper.length} paper · updated {ago(updated)}
      </p>

      <div className="tiles">
        <Tile
          k="Live P&L"
          v={signed(sum(live, 'total_pnl'))}
          t={tone(sum(live, 'total_pnl'))}
          s={`${money(sum(live, 'equity'))} equity`}
        />
        <Tile
          k="Paper P&L"
          v={signed(sum(paper, 'total_pnl'))}
          t={tone(sum(paper, 'total_pnl'))}
          s={`${money(sum(paper, 'equity'))} equity`}
        />
        <Tile
          k="Today"
          v={today ? signed(today[1]) : '—'}
          t={tone(today?.[1] ?? 0)}
          s={today ? `realised · ${today[0]}` : 'no closes today'}
        />
        <Tile
          k="Open positions"
          v={String(bots.reduce((s, b) => s + Number(b.open_positions), 0))}
          t="flat"
          s={`${signed(sum(bots, 'unrealized'))} unrealised`}
        />
      </div>

      <section className="card">
        <div className="card-head">
          <h2>Daily realised P&L</h2>
          <span className="spacer" />
          <span className="stamp">all bots · last {days.length} days</span>
        </div>
        <div style={{ padding: '14px 17px 17px' }}>
          {days.length === 0 ? (
            <p style={{ color: 'var(--muted)', margin: 0 }}>Nothing has settled yet.</p>
          ) : (
            <DailyBars days={days} />
          )}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Bots</h2>
        </div>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Bot</th>
                <th>Mode</th>
                <th className="r">Equity</th>
                <th className="r">Total P&amp;L</th>
                <th className="r">Return</th>
                <th className="r">Today</th>
                <th className="r">Realised</th>
                <th className="r">Open</th>
                <th className="r">Unrealised</th>
              </tr>
            </thead>
            <tbody>
              {bots.map((b) => {
                const ret = Number(b.start_balance) > 0 ? Number(b.total_pnl) / Number(b.start_balance) : 0;
                const t = todayByBot.get(b.bot) ?? 0;
                return (
                  <tr key={b.bot}>
                    <td>
                      <Link href={`/bots/${b.bot}`}>{b.label}</Link>{' '}
                      <span className={`pill ${b.enabled ? 'on' : 'off'}`}>{b.enabled ? 'on' : 'off'}</span>
                    </td>
                    <td>
                      <span className={`pill ${b.paper ? 'paper' : 'live'}`}>{b.paper ? 'paper' : 'live'}</span>{' '}
                      <span style={{ color: 'var(--muted)' }}>{b.mode}</span>
                    </td>
                    <td className="n">{money(Number(b.equity))}</td>
                    <td className={`n ${tone(Number(b.total_pnl))}`}>{signed(Number(b.total_pnl))}</td>
                    <td className={`n ${tone(ret)}`}>{pct(ret)}</td>
                    <td className={`n ${tone(t)}`}>{t === 0 ? '—' : signed(t)}</td>
                    <td className={`n ${tone(Number(b.realized))}`}>{signed(Number(b.realized))}</td>
                    <td className="n">{b.open_positions}</td>
                    <td className={`n ${tone(Number(b.unrealized))}`}>{signed(Number(b.unrealized))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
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

