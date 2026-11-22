import { count } from '@/lib/apis';
import { DECISION_KEEP_DAYS, getTargetDecisions, type DecisionRow, type TargetDecisions } from '@/lib/db';
import { decisionLabel, decisionWord } from '@/lib/decisions';
import { ago, calendarDay, cents, compactUsd, eventUrl, formatStamp, money, shortAddress, tone } from '@/lib/format';
import {
  futureNewsUrl,
  getTargetLiveHistory,
  getTargetPeriods,
  getTargetStats,
  type PeriodPnl,
  type TargetPeriods,
  type TargetStats,
} from '@/lib/target';
import { getTargetPnl } from '@/lib/target-pnl';
import { CopyAddress } from './copy-address';
import { TargetCalendar } from './target-calendar';
import { TargetChart } from './target-chart';
import { TargetSlider } from './target-slider';
import { PortfolioCat } from '../../slot-label';

/**
 * Target trades shown per card (scrolls in the right column). Counts above
 * still cover the rest of DECISION_KEEP_DAYS.
 */
const RECENT_TRADES = 100;

/** One target card: a portfolio (a wallet in one category, or a legacy wallet with none). */
export interface TargetCardSpec {
  /** The portfolio key (lib/portfolio-key.ts). */
  key: string;
  wallet: string;
  category: string | null;
  /** Alias - the slider's tab label (no mark prefix). */
  name?: string;
  /** Live portfolio mark. */
  mark?: number;
  /** The gates it is copied under, as text. */
  gates?: string | null;
}

/**
 * Who this bot copies, how they are doing right now, and what the bot did with
 * their latest trades - one card per portfolio, the wallet's figures read live
 * from Polymarket. A wallet that is an esports and a sports portfolio is two
 * cards: the same Polymarket figures, each with its own copy decisions (split
 * by market category) and its own gates. Streams in after the rest of the page.
 */
export async function TargetInfo({ bot, portfolios }: { bot: number; portfolios: TargetCardSpec[] }) {
  if (portfolios.length === 0) return null;
  const wallets = [...new Set(portfolios.map((p) => p.wallet.toLowerCase()))];
  const [stats, decisions, periods, stored] = await Promise.all([
    // getTargetStats caches per address, so a two-portfolio wallet is read once.
    Promise.all(wallets.map((w) => getTargetStats(w).catch(() => null))),
    getTargetDecisions(
      bot,
      portfolios.map((p) => p.key),
      RECENT_TRADES,
    ).catch(() => new Map<string, TargetDecisions>()),
    Promise.all(portfolios.map((p) => getTargetPeriods(p.wallet, p.category).catch(() => null))),
    // From this database: the bot's per-category history (lib/target-pnl.ts).
    Promise.all(portfolios.map((p) => getTargetPnl(p.wallet, p.category).catch(() => null))),
  ]);
  // Only a wallet whose history has not arrived yet reads Polymarket's.
  const live = await Promise.all(
    portfolios.map((p, i) => (stored[i] ? null : getTargetLiveHistory(p.wallet).catch(() => null))),
  );
  const statsOf = new Map(wallets.map((w, i) => [w, stats[i] ?? null]));
  const today = new Date().toISOString().slice(0, 10);
  const cards = portfolios.map((p, i) => {
    const own = stored[i];
    const whole = live[i];
    // Plain data for the client calendar and chart: a Map does not cross to the browser.
    const days: Record<string, [number, number]> = {};
    if (own) Object.assign(days, own.days);
    else for (const [day, pnl] of whole?.daily ?? []) days[day] = [pnl, whole?.dailyFees.get(day) ?? 0];
    const history: CardHistory = own
      ? { source: 'stored', days, wins: own.wins, losses: own.losses, syncedAt: own.syncedAt }
      : { source: 'live', days, winRate: whole?.winRate ?? null };
    return (
      <TargetCard
        key={p.key}
        address={p.wallet}
        category={p.category}
        s={statsOf.get(p.wallet.toLowerCase()) ?? null}
        periods={periods[i] ?? null}
        history={history}
        trades={decisions.get(p.key.toLowerCase()) ?? { recent: [], counts: {} }}
        gates={p.gates ?? null}
        today={today}
      />
    );
  });
  // One target: its card as before. Several: one slider instead of a stack.
  if (cards.length === 1) return <>{cards}</>;
  return (
    <TargetSlider
      items={portfolios.map((p) => ({
        name: p.name ?? shortAddress(p.wallet),
        mark: p.mark,
        category: p.category,
      }))}
      slides={cards}
    />
  );
}

export function TargetSkeleton({ count }: { count: number }) {
  return (
    <section className="card">
      <div className="card-head">
        <h2>Target{count > 1 ? 's' : ''}</h2>
      </div>
      <div className="empty-inline">Loading target stats from Polymarket…</div>
    </section>
  );
}

/**
 * The card's daily history: the portfolio's own, kept in this database, or -
 * until the bot has delivered the wallet's - the whole wallet's, read live.
 */
type CardHistory =
  | { source: 'stored'; days: Record<string, [number, number]>; wins: number; losses: number; syncedAt: number }
  | { source: 'live'; days: Record<string, [number, number]>; winRate: { wins: number; losses: number; sample: number } | null };

function TargetCard({
  address,
  category,
  s,
  periods,
  history,
  trades,
  gates,
  today,
}: {
  address: string;
  /** The portfolio's category: its P&L, history and trades below are this category's only. */
  category: string | null;
  s: TargetStats | null;
  periods: TargetPeriods | null;
  history: CardHistory;
  trades: TargetDecisions;
  gates: string | null;
  today: string;
}) {
  const url = futureNewsUrl(address);
  const name = s?.name ?? shortAddress(address);
  const ageDays = s?.createdAt ? Math.floor((Date.now() - Date.parse(s.createdAt)) / 86_400_000) : null;
  const all = periods?.all ?? null;
  const days = history.days;
  const scope = category ?? 'all markets';
  const win =
    history.source === 'stored'
      ? { wins: history.wins, losses: history.losses, sample: history.wins + history.losses, note: `all settled · ${scope}` }
      : history.winRate
        ? { ...history.winRate, note: `last ${history.winRate.sample} settled · whole wallet` }
        : null;
  const historyNote =
    history.source === 'stored'
      ? `${category ? `${category} history` : 'history'} synced ${ago(history.syncedAt)}`
      : category
        ? 'history: whole wallet until the bot syncs it'
        : null;

  return (
    <section className="card target-card">
      <div className="card-head">
        <h2>
          Target{category ? ' ' : ''}
          <PortfolioCat category={category} />
        </h2>
        <span className="spacer" />
        <span className="stamp">
          {s ? `Polymarket · read ${ago(s.fetchedAt)}` : 'Polymarket unreachable'}
          {historyNote ? ` · ${historyNote}` : ''}
        </span>
      </div>
      <div className="target-body">
        {/* Left column sets the card height; Recent trades matches it and scrolls. */}
        <div className="target-left">
          <div className="target-main">
            <div className="target-id">
              <div className="target-avatar" aria-hidden="true">
                {name.replace(/^0x/, '').charAt(0).toUpperCase()}
              </div>
              <div className="target-id-text">
                <a className="target-name" href={url} target="_blank" rel="noreferrer">
                  {name} <span className="ext">↗</span>
                </a>
                <div className="target-meta">
                  {ageDays !== null && <span>Wallet age {ageDays}d</span>}
                  <span className="target-addr">
                    <a href={url} target="_blank" rel="noreferrer" className="mono">
                      {shortAddress(address)}
                    </a>
                    <CopyAddress address={address} />
                  </span>
                  <a href={`https://polymarket.com/profile/${address}`} target="_blank" rel="noreferrer">
                    Polymarket ↗
                  </a>
                </div>
                <div className="target-badges">
                  {s?.takerTier && <span className="tgt-badge">{s.takerTier} tier</span>}
                  {periods?.month?.rank && (
                    <span className="tgt-badge">{`30D${category ? ` ${category}` : ''} rank #${periods.month.rank.toLocaleString()}`}</span>
                  )}
                  {all?.rank && <span className="tgt-badge">{`All-time${category ? ` ${category}` : ''} rank #${all.rank.toLocaleString()}`}</span>}
                </div>
              </div>
            </div>

            <div className="target-stats">
              <Stat
                k="Total value"
                v={s?.value !== null && s?.value !== undefined ? compactUsd(s.value) : '—'}
                sub={
                  s
                    ? `positions ${s.positionsValue === null ? '—' : compactUsd(s.positionsValue)} + cash ${s.cash === null ? '—' : compactUsd(s.cash)}`
                    : undefined
                }
              />
              <Stat
                k="Cash bal (pUSD)"
                v={s?.cash !== null && s?.cash !== undefined ? compactUsd(s.cash) : '—'}
                sub={
                  s?.rewards
                    ? `30D rewards ${compactUsd(s.rewards.last30)} · today ${compactUsd(s.rewards.today)}`
                    : 'read on-chain'
                }
              />
              <Stat
                k="Win rate"
                v={win && win.sample > 0 ? `${Math.round((100 * win.wins) / win.sample)}%` : '—'}
                sub={win ? `${win.wins}W / ${win.losses}L · ${win.note}` : undefined}
              />
              <Stat
                k="Last active"
                v={s?.lastActiveMs ? ago(s.lastActiveMs) : '—'}
                t={s?.lastActiveMs && Date.now() - s.lastActiveMs > 24 * 3_600_000 ? 'down' : 'flat'}
                sub={s?.lastActiveMs ? new Date(s.lastActiveMs).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : undefined}
              />
              {(
                [
                  ['1D PnL', periods?.day],
                  ['7D PnL', periods?.week],
                  ['30D PnL', periods?.month],
                  ['All PnL', periods?.all],
                ] as const
              ).map(([label, p]) => (
                <Stat
                  key={label}
                  k={label}
                  v={p ? compactUsd(p.pnl, true) : '—'}
                  t={p ? tone(p.pnl) : 'flat'}
                  sub={p ? volumeText(p) : 'no data'}
                />
              ))}
            </div>
          </div>

          <div className="target-side">
            <TargetCalendar days={days} today={today} />
          </div>

          <div className="target-graph">
            <TargetChart days={days} today={today} />
          </div>
        </div>

        <RecentTrades trades={trades} gates={gates} />
      </div>
    </section>
  );
}

/**
 * The target's latest trades and what this bot did with each: copied,
 * deferred to kickoff, or skipped and why. On a portfolio bot each target's
 * card shows its own, under its own gates.
 */
function RecentTrades({ trades, gates }: { trades: TargetDecisions; gates: string | null }) {
  const counts = Object.entries(trades.counts).sort((a, b) => b[1] - a[1]);
  const total = counts.reduce((a, [, n]) => a + n, 0);
  const todayJst = calendarDay();
  return (
    <div className="target-trades">
      <div className="target-trades-fill">
        <div className="tt-head">
          <h3>Recent trades</h3>
          {gates && <span className="tt-gates">copied under {gates}</span>}
          <span className="spacer" />
          {total > 0 && (
            <span className="tt-counts" title={`Every trade of this target the bot saw in the last ${DECISION_KEEP_DAYS} days, by what it did`}>
              {DECISION_KEEP_DAYS}d · {total.toLocaleString()} seen:{' '}
              {counts.map(([kind, n], i) => (
                <span key={kind} className={`tt-count ${decisionLabel(kind).tone}`}>
                  {i > 0 ? ' · ' : ''}
                  {n.toLocaleString()} {decisionWord(kind)}
                </span>
              ))}
            </span>
          )}
        </div>
        {trades.recent.length === 0 ? (
          <div className="empty-inline">No trades from this target in the last {DECISION_KEEP_DAYS} days.</div>
        ) : (
          <div className="tt-scroll scroll">
            <table className="tt-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Market</th>
                  <th className="r">Target</th>
                  <th>Bot</th>
                </tr>
              </thead>
              <tbody>
                {trades.recent.map((d) => (
                  <TradeLine key={d.key} d={d} todayJst={todayJst} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function TradeLine({ d, todayJst }: { d: DecisionRow; todayJst: string }) {
  const ms = new Date(d.at).getTime();
  const stamp = formatStamp(ms); // 2026-11-06 16:28 JST
  const when = calendarDay(ms) === todayJst ? stamp.slice(11, 16) : stamp.slice(5, 16);
  const { label, tone: t } = decisionLabel(d.kind);
  const href = eventUrl(d.event_slug);
  const market = `${d.outcome} · ${d.title}`;
  const theirs = `${d.side} ${compactUsd(Number(d.source_usd))} @ ${cents(Number(d.source_price))}`;
  const ours =
    (d.kind === 'copied' || d.kind === 'sold') && d.usd !== null
      ? `${money(Number(d.usd))}${d.price !== null ? ` @ ${cents(Number(d.price))}` : ''}`
      : d.reason;
  return (
    <tr>
      <td className="tt-time" title={stamp}>
        {when}
      </td>
      <td className="tt-market" title={market}>
        <span className="tt-outcome">{d.outcome}</span>
        {href ? (
          <a href={href} target="_blank" rel="noreferrer" className="tt-title">
            {d.title}
          </a>
        ) : (
          <span className="tt-title">{d.title}</span>
        )}
      </td>
      <td className="r tt-theirs" title={theirs}>
        <span className={`tt-side ${d.side === 'SELL' ? 'sell' : 'buy'}`}>{d.side}</span> {compactUsd(Number(d.source_usd))} @{' '}
        {cents(Number(d.source_price))}
      </td>
      <td className="tt-bot" title={ours || d.reason}>
        <span className={`tt-pill ${t}`}>{label}</span>
        <span className="tt-why">{ours}</span>
      </td>
    </tr>
  );
}

function Stat({ k, v, sub, t = 'flat' }: { k: string; v: string; sub?: string; t?: 'up' | 'down' | 'flat' }) {
  return (
    <div className="target-stat">
      <div className="k">{k}</div>
      <div className={`v ${t === 'flat' ? '' : t}`}>{v}</div>
      {sub && <div className="s">{sub}</div>}
    </div>
  );
}

/**
 * Rank and shares traded. Since Data API v2 the leaderboard reports volume in
 * shares, never USD, so P&L is no longer shown as a share of it.
 */
const volumeText = (p: PeriodPnl): string =>
  `${p.rank ? `#${p.rank.toLocaleString('en-US')} · ` : ''}${count(p.volShares)} sh traded`;
