import Link from 'next/link';
import { getBots, getDaily, type BotRow, type DailyRow } from '@/lib/db';
import { compactMoney, money, pct, signed, tone } from '@/lib/format';
import {
  assess,
  assessAll,
  buildActive,
  byExpected,
  findWallet,
  MEASURED_SLIP,
  SCREENING,
  type Assessment,
} from '@/lib/wallet-analysis';
import { DROPPED } from '@/lib/wallet-notes';
import { ModeBadge } from '../live-badge';
import { CiBar, GradePill, ProsCons, Roi, Trend, WalletCell } from './parts';
import { SlotLabel } from '../slot-label';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const metadata = { title: 'Wallet analysis · poly-bot' };

const DAY = 86_400_000;

export default async function WalletsPage() {
  let bots: BotRow[] = [];
  let daily: DailyRow[] = [];
  let dbError: string | null = null;
  try {
    [bots, daily] = await Promise.all([getBots(), getDaily(30)]);
  } catch (e) {
    dbError = e instanceof Error ? e.message : String(e);
  }

  const all = assessAll();
  const now = Date.now();
  const isActive = (b: BotRow): boolean => b.enabled && now - new Date(b.updated_at).getTime() < DAY;
  const activeBots = bots.filter(isActive);
  const copied = new Set(activeBots.flatMap((b) => b.wallets.map((w) => w.toLowerCase())));

  const dailyByBot = new Map<number, DailyRow[]>();
  for (const d of daily) dailyByBot.set(d.bot, [...(dailyByBot.get(d.bot) ?? []), d]);

  const active = activeBots.map((bot) => buildActive(bot, dailyByBot.get(bot.bot) ?? []));

  const candidates = all
    .filter((a) => a.grade === 'A' || a.grade === 'B')
    .sort((x, y) => (x.grade === y.grade ? byExpected(x, y) : x.grade === 'A' ? -1 : 1));
  const watch = all.filter((a) => a.grade === 'watch').sort(byExpected);
  const rejected = all
    .filter((a) => a.grade === 'reject')
    .sort((x, y) => (x.wallet.leaderboard?.rank ?? 999) - (y.wallet.leaderboard?.rank ?? 999));
  const dormant = all.filter((a) => a.grade === 'dormant').sort((x, y) => x.daysSinceLastFill - y.daysSinceLastFill);

  const realised30 = active.reduce((s, r) => s + r.paper.realized, 0);
  const expected30 = active.reduce((s, r) => s + (r.expected30 ?? 0), 0);
  const activePnl = activeBots.reduce((s, b) => s + Number(b.total_pnl), 0);
  const generated = SCREENING.generatedAt.slice(0, 10);
  const model = SCREENING.model;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Wallet analysis</h1>
          <p className="sub">
            {all.length} wallets screened {generated} · graded the way this bot trades: $1 flat,{' '}
            {model.pregameOnly ? 'pregame only' : 'pregame and in-play'}
            {model.deferMs > 0 ? `, early buys held to ${model.deferMs / 60_000}m before kickoff` : ''}, {model.slipCents}¢ slippage,
            held to settlement
          </p>
        </div>
      </div>

      <div className="tiles">
        <Tile
          k="Copying"
          v={String(copied.size)}
          t="flat"
          s={dbError ? 'live data unavailable' : `${activeBots.length} bots · ${signed(activePnl)} P&L`}
        />
        <Tile
          k="Paper vs model (30d)"
          v={dbError ? '—' : signed(realised30)}
          t={tone(realised30)}
          s={dbError ? 'live data unavailable' : `model expected ${signed(expected30)}`}
        />
        <Tile k="Tier A" v={String(candidates.filter((a) => a.grade === 'A').length)} t="up" s="CI above zero" />
        <Tile k="Tier B" v={String(candidates.filter((a) => a.grade === 'B').length)} t="flat" s="positive, CI crosses 0" />
        <Tile k="Watch" v={String(watch.length)} t="flat" s="promising, too new or thin" />
        <Tile k="Avoid" v={String(rejected.length + dormant.length)} t="down" s={`${rejected.length} rejected · ${dormant.length} dormant`} />
      </div>

      <nav className="wa-jump" aria-label="Sections">
        <a href="#active">Copying now</a>
        <a href="#candidates">Candidates ({candidates.length})</a>
        <a href="#watch">Watch ({watch.length})</a>
        <a href="#rejected">Rejected ({rejected.length})</a>
        <a href="#dormant">Dormant ({dormant.length})</a>
        <a href="#dropped">Dropped bots ({DROPPED.length})</a>
        <a href="#method">Method</a>
      </nav>

      {/* ── active ─────────────────────────────────────────────── */}
      <section className="card" id="active">
        <div className="card-head">
          <h2>Copying now</h2>
          <span className="spacer" />
          <span className="stamp">model at each bot&apos;s own MIN_COPY_USD · paper over the last 30 days</span>
        </div>
        <p className="wa-note">
          <b>Expected</b> is the screening&apos;s return per $1 applied to what the bot actually staked in the window.
          A bot well below it is either unlucky or its wallet has changed; one far above it is probably lucky.
        </p>
        {dbError ? (
          <div className="empty">
            <p>Could not read live bot data.</p>
            <p className="mono" style={{ fontSize: 12, color: 'var(--faint)' }}>{dbError}</p>
          </div>
        ) : active.length === 0 ? (
          <div className="empty">No enabled bot has reported in the last 24 hours.</div>
        ) : (
          <div className="scroll">
            <table className="wa-table">
              <thead>
                <tr>
                  <th>Bot</th>
                  <th>Wallet</th>
                  <th>Grade</th>
                  <th className="r">Min $</th>
                  <th className="r" title="Entries a month: model / paper">Entries/mo</th>
                  <th className="r">Model ROI</th>
                  <th className="r">Paper ROI</th>
                  <th className="r">Expected 30d</th>
                  <th className="r">Realised 30d</th>
                  <th className="r">Total P&amp;L</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {active.map((r) => (
                  <tr key={r.bot.bot}>
                    <td>
                      <Link href={`/bots/${r.bot.bot}`}><SlotLabel slot={r.bot.bot} label={r.bot.label} /></Link> <ModeBadge paper={r.bot.paper} />
                      <div className="wa-wallet-sub">
                        slot {r.bot.bot} · {r.bot.mode}
                      </div>
                    </td>
                    <td>
                      {r.wallets.map(({ address, a }) => (
                        <WalletCell
                          key={address}
                          address={address}
                          name={a?.display ?? `${address.slice(0, 6)}…${address.slice(-4)}`}
                          sub={a && a.grade === 'dormant' ? `silent ${Math.floor(a.daysSinceLastFill)}d` : undefined}
                        />
                      ))}
                    </td>
                    <td>
                      {r.wallets.map(({ address, a }) =>
                        a ? (
                          <div key={address} className="wa-stack" title={a.reason}>
                            <GradePill grade={a.grade} />
                          </div>
                        ) : (
                          <div key={address} className="wa-stack wa-none">not screened</div>
                        ),
                      )}
                    </td>
                    <td className="n">{money(Number(r.bot.min_copy_usd)).replace('.00', '')}</td>
                    <td className="n">
                      {r.model ? r.model.perMonth.toFixed(r.model.perMonth < 10 ? 1 : 0) : '—'}
                      <span className="wa-vs"> / </span>
                      {r.paper.perMonth.toFixed(0)}
                    </td>
                    <td className="n">{r.model ? <Roi roi={r.model.roi1} n={r.model.resolved} /> : '—'}</td>
                    <td className={`n ${r.paper.roi === null ? '' : tone(r.paper.roi)}`}>
                      {r.paper.roi === null ? '—' : pct(r.paper.roi)}
                      <div className="wa-wallet-sub">{r.paper.entries} entries</div>
                    </td>
                    <td className={`n ${r.expected30 === null ? '' : tone(r.expected30)}`}>
                      {r.expected30 === null ? '—' : signed(r.expected30)}
                    </td>
                    <td className={`n ${tone(r.paper.realized)}`}>{signed(r.paper.realized)}</td>
                    <td className={`n ${tone(Number(r.bot.total_pnl))}`}>{signed(Number(r.bot.total_pnl))}</td>
                    <td>
                      <span className={`wa-action ${r.action.tone}`}>{r.action.label}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ── candidates ─────────────────────────────────────────── */}
      <section className="card" id="candidates">
        <div className="card-head">
          <h2>Candidates</h2>
          <span className="spacer" />
          <span className="stamp">Tier A first · sorted by expected $/month</span>
        </div>
        <p className="wa-note">
          <b>Tier A</b>: the edge survives this bot and its 95% interval stays above zero. <b>Tier B</b>: positive, steady
          across the window and with room for slippage, but the interval still reaches below zero. Est. $/mo is at $1 a
          copy; it scales with stake until the book runs out.
        </p>
        <div className="scroll">
          <table className="wa-table">
            <thead>
              <tr>
                <th>Wallet</th>
                <th>Grade</th>
                <th>Markets</th>
                <th className="r">Min $</th>
                <th className="r">Entries/mo</th>
                <th className="r">Win</th>
                <th className="r">ROI@1¢</th>
                <th className="r">ROI@2¢</th>
                <th className="r">Est. $/mo</th>
                <th className="r">BE¢</th>
                <th>95% CI</th>
                <th>Trend</th>
                <th>Pros</th>
                <th>Cons</th>
              </tr>
            </thead>
            <tbody>
              {candidates.map((a) => {
                const b = a.wallet.best!;
                return (
                  <tr key={a.wallet.address} className={a.grade === 'A' ? 'wa-row-a' : undefined}>
                    <td>
                      <WalletCell address={a.wallet.address} name={a.display} sub={lbSub(a)} />
                      {copied.has(a.wallet.address) ? <span className="pill on wa-copying">copying</span> : null}
                    </td>
                    <td>
                      <GradePill grade={a.grade} />
                    </td>
                    <td className="wa-mix">{a.wallet.leagueMix}</td>
                    <td className="n">{b.minUsd === 0 ? 'any' : `$${b.minUsd}`}</td>
                    <td className="n">{Math.round(b.perMonth)}</td>
                    <td className="n">{Math.round(b.winRate * 100)}%</td>
                    <td className={`n ${tone(b.roi1)}`}>{pct(b.roi1)}</td>
                    <td className={`n ${tone(b.roi2)}`}>{pct(b.roi2)}</td>
                    <td className={`n ${tone(b.monthlyProfit)}`}>{signed(b.monthlyProfit)}</td>
                    <td className="n">{b.breakeven.toFixed(1)}</td>
                    <td>
                      <CiBar ci={b.ci} point={b.roi1} />
                    </td>
                    <td>
                      <Trend first={b.firstHalf} second={b.secondHalf} />
                    </td>
                    <td className="wa-wrap">
                      <ProsCons items={a.pros} kind="pro" />
                    </td>
                    <td className="wa-wrap">
                      <ProsCons items={a.cons} kind="con" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── watch ──────────────────────────────────────────────── */}
      <section className="card" id="watch">
        <div className="card-head">
          <h2>Watch list</h2>
          <span className="spacer" />
          <span className="stamp">re-screen in 3–4 weeks</span>
        </div>
        <p className="wa-note">Numbers worth following, on too little evidence to fund: a short history, thin flow, or a habit of selling early that our hold-to-settlement copy cannot mirror.</p>
        <div className="scroll">
          <table className="wa-table">
            <thead>
              <tr>
                <th>Wallet</th>
                <th>Why not yet</th>
                <th className="r">History</th>
                <th className="r">Entries/mo</th>
                <th className="r">ROI@1¢</th>
                <th className="r">Est. $/mo</th>
                <th>95% CI</th>
                <th>Pros</th>
                <th>Cons</th>
              </tr>
            </thead>
            <tbody>
              {watch.map((a) => {
                const b = a.wallet.best!;
                return (
                  <tr key={a.wallet.address}>
                    <td>
                      <WalletCell address={a.wallet.address} name={a.display} sub={lbSub(a)} />
                    </td>
                    <td className="wa-wrap wa-reason">{a.reason}</td>
                    <td className="n">{Math.round(a.wallet.spanDays)}d</td>
                    <td className="n">{Math.round(b.perMonth)}</td>
                    <td className={`n ${tone(b.roi1)}`}>{pct(b.roi1)}</td>
                    <td className={`n ${tone(b.monthlyProfit)}`}>{signed(b.monthlyProfit)}</td>
                    <td>
                      <CiBar ci={b.ci} point={b.roi1} />
                    </td>
                    <td className="wa-wrap">
                      <ProsCons items={a.pros} kind="pro" />
                    </td>
                    <td className="wa-wrap">
                      <ProsCons items={a.cons} kind="con" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── rejected ───────────────────────────────────────────── */}
      <section className="card" id="rejected">
        <div className="card-head">
          <h2>Rejected</h2>
          <span className="spacer" />
          <span className="stamp">leaderboard rank first</span>
        </div>
        <p className="wa-note">
          Leaderboard profit measures position size and maker rebates — neither of which a flat $1 copier arriving
          a second late inherits. Compare the two P&amp;L columns.
        </p>
        <div className="scroll">
          <table className="wa-table">
            <thead>
              <tr>
                <th>Wallet</th>
                <th className="r">LB #</th>
                <th className="r">LB 30d P&amp;L</th>
                <th className="r">LB win</th>
                <th className="r">Copy ROI@1¢</th>
                <th className="r">Entries/mo</th>
                <th>Main reason</th>
                <th>Cons</th>
              </tr>
            </thead>
            <tbody>
              {rejected.map((a) => {
                const lb = a.wallet.leaderboard;
                const roi = a.wallet.best?.roi1 ?? a.wallet.unfiltered?.roi1 ?? 0;
                const flow = a.wallet.best?.perMonth ?? a.wallet.unfiltered?.perMonth ?? 0;
                const n = a.wallet.best?.resolved ?? a.wallet.unfiltered?.resolved ?? 0;
                return (
                  <tr key={a.wallet.address}>
                    <td>
                      <WalletCell address={a.wallet.address} name={a.display} sub={a.wallet.leagueMix.split(' · ')[0]} />
                      {copied.has(a.wallet.address) ? <span className="pill on wa-copying">copying</span> : null}
                    </td>
                    <td className="n">{lb ? lb.rank : '—'}</td>
                    <td className={`n ${lb ? tone(lb.pnl30d) : ''}`}>{lb ? compactMoney(lb.pnl30d) : '—'}</td>
                    <td className="n">{lb ? `${Math.round(lb.winRatePct)}%` : '—'}</td>
                    <td className="n"><Roi roi={roi} n={n} /></td>
                    <td className="n">{flow.toFixed(flow < 10 ? 1 : 0)}</td>
                    <td className="wa-wrap wa-reason">{a.reason}</td>
                    <td className="wa-wrap">
                      <ProsCons items={a.cons} kind="con" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── dormant ────────────────────────────────────────────── */}
      <section className="card" id="dormant">
        <div className="card-head">
          <h2>Dormant</h2>
          <span className="spacer" />
          <span className="stamp">no fill for over 7 days before the screen</span>
        </div>
        <p className="wa-note">A good record from a wallet that has stopped is worth nothing to a copier. Any still followed by a bot should be removed.</p>
        <div className="scroll">
          <table className="wa-table">
            <thead>
              <tr>
                <th>Wallet</th>
                <th>Last trade</th>
                <th className="r">ROI@1¢ while active</th>
                <th className="r">Entries/mo</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {dormant.map((a) => {
                const roi = a.wallet.best?.roi1 ?? a.wallet.unfiltered?.roi1 ?? 0;
                const flow = a.wallet.best?.perMonth ?? a.wallet.unfiltered?.perMonth ?? 0;
                const n = a.wallet.best?.resolved ?? a.wallet.unfiltered?.resolved ?? 0;
                return (
                  <tr key={a.wallet.address}>
                    <td>
                      <WalletCell address={a.wallet.address} name={a.display} sub={a.wallet.leagueMix.split(' · ')[0]} />
                    </td>
                    <td className="mono">
                      {new Date(a.wallet.lastFillAt).toISOString().slice(0, 10)}
                      <span className="wa-vs"> · {Math.floor(a.daysSinceLastFill)}d before screen</span>
                    </td>
                    <td className="n"><Roi roi={roi} n={n} /></td>
                    <td className="n">{flow.toFixed(flow < 10 ? 1 : 0)}</td>
                    <td>
                      {copied.has(a.wallet.address) ? (
                        <span className="wa-action bad">Still copied — disable</span>
                      ) : (
                        <span className="wa-none">not copied</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── dropped ────────────────────────────────────────────── */}
      <section className="card" id="dropped">
        <div className="card-head">
          <h2>Dropped bots</h2>
          <span className="spacer" />
          <span className="stamp">parked slots, re-graded under today&apos;s model</span>
        </div>
        <p className="wa-note">What was tried and why it stopped. The last column re-grades each wallet today, so one that has turned good again shows up here.</p>
        <div className="scroll">
          <table className="wa-table">
            <thead>
              <tr>
                <th>Bot</th>
                <th>Wallet</th>
                <th>Parked</th>
                <th>Why</th>
                <th className="r">Result then</th>
                <th className="r">Final P&amp;L (dashboard)</th>
                <th>Today&apos;s grade</th>
              </tr>
            </thead>
            <tbody>
              {DROPPED.map((d) => {
                const w = findWallet(d.wallet);
                const a = w ? assess(w) : null;
                const row = bots.find((b) => b.bot === d.slot && !isActive(b));
                return (
                  <tr key={d.slot}>
                    <td>
                      {row ? <Link href={`/bots/${d.slot}`}><SlotLabel slot={d.slot} label={d.label} /></Link> : <SlotLabel slot={d.slot} label={d.label} />}
                      <div className="wa-wallet-sub">slot {d.slot}</div>
                    </td>
                    <td>
                      <WalletCell address={d.wallet} name={a?.display ?? `${d.wallet.slice(0, 6)}…${d.wallet.slice(-4)}`} />
                    </td>
                    <td className="mono">{d.stoppedAt}</td>
                    <td className="wa-wrap">{d.why}</td>
                    <td className="n">{d.result}</td>
                    <td className={`n ${row ? tone(Number(row.total_pnl)) : ''}`}>{row ? signed(Number(row.total_pnl)) : '—'}</td>
                    <td className="wa-wrap">
                      {a ? (
                        <>
                          <GradePill grade={a.grade} /> <span className="wa-reason">{a.reason}</span>
                        </>
                      ) : (
                        <span className="wa-none">not re-screened</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── method ─────────────────────────────────────────────── */}
      <section className="card" id="method">
        <div className="card-head">
          <h2>Method</h2>
          <span className="spacer" />
          <span className="stamp">{SCREENING.source}</span>
        </div>
        <div className="wa-method">
          <dl className="kv">
            <dt>Window</dt>
            <dd>{model.days} days of each wallet&apos;s fills, replayed through the copier&apos;s gates</dd>
            <dt>Stake</dt>
            <dd>$1 flat per entry, one entry per outcome, held to settlement</dd>
            <dt>Gates</dt>
            <dd>
              MAX_BUY_PRICE {model.maxBuyPrice === null ? '—' : `${Math.round(model.maxBuyPrice * 100)}¢`} → MIN_COPY_USD over 15m
              {model.pregameOnly ? ' → pregame only' : ''}
              {model.deferMs > 0 ? ` → bought ${model.deferMs / 60_000}m before kickoff at that price` : ''}
              {model.maxSlipCents !== null ? ` → skipped if it moved >${model.maxSlipCents}¢` : ''}
            </dd>
            <dt>Slippage</dt>
            <dd>
              {model.slipCents}¢ assumed · measured {MEASURED_SLIP.medianCents.toFixed(2)}¢ median, {MEASURED_SLIP.p90Cents.toFixed(2)}¢ p90 over{' '}
              {MEASURED_SLIP.fills} paper fills since {MEASURED_SLIP.since}
            </dd>
            <dt>BE¢</dt>
            <dd>cents of extra slippage the edge survives — below 3¢ it lives inside our own fills</dd>
            <dt>95% CI</dt>
            <dd>bootstrap interval on return per $1; the bar is drawn from −30% to +50%, line at zero</dd>
            <dt>Trend</dt>
            <dd>return in the older half of the window → the recent half</dd>
            <dt>Not modelled</dt>
            <dd>MAX_OPEN_POSITIONS, daily spend limit, defer-queue cap and book depth — entry counts are an upper bound</dd>
            <dt>Refresh</dt>
            <dd>
              analyze-targets --defer=900000 → export-wallet-analysis → redeploy (see docs/WALLET-RANKING.md)
            </dd>
          </dl>
        </div>
      </section>
    </>
  );
}

function lbSub(a: Assessment): string | undefined {
  const lb = a.wallet.leaderboard;
  return lb ? `LB #${lb.rank} · ${compactMoney(lb.pnl30d)}` : undefined;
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
