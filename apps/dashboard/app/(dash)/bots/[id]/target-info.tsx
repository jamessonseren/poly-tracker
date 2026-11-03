import Link from 'next/link';
import { count } from '@/lib/apis';
import { ago, compactUsd, shortAddress, tone } from '@/lib/format';
import { futureNewsUrl, getTargetStats, type PeriodPnl, type TargetStats } from '@/lib/target';
import { CopyAddress } from './copy-address';
import { TargetSlider } from './target-slider';

/** Sunday first, as future.news lays its calendar out. */
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** `YYYY-MM` for the calendar, defaulting to the current UTC month. */
export function parseMonth(value: string | undefined): string {
  return value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : new Date().toISOString().slice(0, 7);
}

function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

/**
 * Who this bot copies, and how they are doing right now - one card per
 * wallet, read live from Polymarket. Streams in after the rest of the page.
 */
export async function TargetInfo({
  wallets,
  names,
  month,
  monthHref,
}: {
  wallets: string[];
  /** Alias per wallet, same order - the slider's tab labels. */
  names?: string[];
  month: string;
  /** The current page's URL with `tm` set to the given month. */
  monthHref: (month: string) => string;
}) {
  if (wallets.length === 0) return null;
  const stats = await Promise.all(wallets.map((w) => getTargetStats(w).catch(() => null)));
  const cards = wallets.map((w, i) => (
    <TargetCard key={w} address={w} s={stats[i] ?? null} month={month} monthHref={monthHref} />
  ));
  // One target: its card as before. Several: one slider instead of a stack.
  if (cards.length === 1) return <>{cards}</>;
  return <TargetSlider names={wallets.map((w, i) => names?.[i] ?? shortAddress(w))} slides={cards} />;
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

function TargetCard({
  address,
  s,
  month,
  monthHref,
}: {
  address: string;
  s: TargetStats | null;
  month: string;
  monthHref: (month: string) => string;
}) {
  const url = futureNewsUrl(address);
  const name = s?.name ?? shortAddress(address);
  const ageDays = s?.createdAt ? Math.floor((Date.now() - Date.parse(s.createdAt)) / 86_400_000) : null;
  const all = s?.periods.all ?? null;
  const l30 = s?.last30 ?? null;

  return (
    <section className="card target-card">
      <div className="card-head">
        <h2>Target</h2>
        <span className="spacer" />
        <span className="stamp">{s ? `Polymarket · read ${ago(s.fetchedAt)}` : 'Polymarket unreachable'}</span>
      </div>
      <div className="target-body">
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
              {s?.periods.month?.rank && <span className="tgt-badge">30D rank #{s.periods.month.rank.toLocaleString()}</span>}
              {all?.rank && <span className="tgt-badge">All-time rank #{all.rank.toLocaleString()}</span>}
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
          <Stat k="Cash bal (pUSD)" v={s?.cash !== null && s?.cash !== undefined ? compactUsd(s.cash) : '—'} sub="read on-chain" />
          <Stat
            k="Last active"
            v={s?.lastActiveMs ? ago(s.lastActiveMs) : '—'}
            t={s?.lastActiveMs && Date.now() - s.lastActiveMs > 24 * 3_600_000 ? 'down' : 'flat'}
            sub={s?.lastActiveMs ? new Date(s.lastActiveMs).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : undefined}
          />
          <Stat
            k="Total PnL"
            v={all ? compactUsd(all.pnl, true) : '—'}
            t={all ? tone(all.pnl) : 'flat'}
            sub={all ? volumeText(all) : undefined}
          />
          <Stat
            k="30D realized PnL"
            v={l30 ? compactUsd(l30.realized, true) : '—'}
            t={l30 ? tone(l30.realized) : 'flat'}
            sub={l30 ? `net of ${compactUsd(l30.fees)} fees · ${l30.volume > 0 ? pctText(l30.realized / l30.volume) : '—'} of volume · ${l30.trades.toLocaleString()} trades` : undefined}
          />
          <Stat
            k="Win rate"
            v={s?.winRate && s.winRate.sample > 0 ? `${Math.round((100 * s.winRate.wins) / s.winRate.sample)}%` : '—'}
            sub={s?.winRate ? `${s.winRate.wins}W / ${s.winRate.losses}L · last ${s.winRate.sample} settled` : undefined}
          />
          <Stat
            k="30D rewards"
            v={s?.rewards ? compactUsd(s.rewards.last30) : '—'}
            sub={s?.rewards ? `today ${compactUsd(s.rewards.today)} · maker rebates ${compactUsd(s.rewards.rebates30)}` : undefined}
          />
        </div>

        <div className="target-periods">
          {(
            [
              ['1D', s?.periods.day],
              ['7D', s?.periods.week],
              ['30D', s?.periods.month],
              ['All', s?.periods.all],
            ] as const
          ).map(([label, p]) => (
            <div key={label} className="target-period">
              <div className="k">{label} PnL</div>
              <div className={`v ${p ? tone(p.pnl) : ''}`}>{p ? compactUsd(p.pnl, true) : '—'}</div>
              <div className="s">{p ? volumeText(p) : 'no data'}</div>
            </div>
          ))}
        </div>
        </div>

        <div className="target-side">
          <Calendar daily={s?.daily ?? new Map()} fees={s?.dailyFees ?? new Map()} month={month} monthHref={monthHref} />
        </div>
      </div>
    </section>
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

const pctText = (r: number): string => `${r >= 0 ? '+' : '−'}${Math.abs(r * 100).toFixed(2)}%`;
/**
 * Rank and shares traded. Since Data API v2 the leaderboard reports volume in
 * shares, never USD, so P&L is no longer shown as a share of it.
 */
const volumeText = (p: PeriodPnl): string =>
  `${p.rank ? `#${p.rank.toLocaleString('en-US')} · ` : ''}${count(p.volShares)} sh traded`;

/** One month of daily realised P&L net of fees, Sunday first, in UTC like the source. */
function Calendar({
  daily,
  fees,
  month,
  monthHref,
}: {
  daily: Map<string, number>;
  fees: Map<string, number>;
  month: string;
  monthHref: (month: string) => string;
}) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = first.getUTCDay();
  const today = new Date().toISOString().slice(0, 10);
  const thisMonth = today.slice(0, 7);

  const values = Array.from({ length: days }, (_, i) => daily.get(`${month}-${String(i + 1).padStart(2, '0')}`));
  const peak = Math.max(1, ...values.map((v) => Math.abs(v ?? 0)));
  const total = values.reduce<number>((a, v) => a + (v ?? 0), 0);
  const label = first.toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

  const cells: Array<{ day: number; v: number | undefined } | null> = [
    ...Array.from({ length: lead }, () => null),
    ...values.map((v, i) => ({ day: i + 1, v })),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    <div className="target-cal">
      <div className="target-cal-head">
        <Link href={monthHref(shiftMonth(month, -1))} className="cal-nav" aria-label="Previous month">
          ←
        </Link>
        <span className="cal-month">{label}</span>
        <span className="cal-tz">UTC+0</span>
        {month < thisMonth ? (
          <Link href={monthHref(shiftMonth(month, 1))} className="cal-nav" aria-label="Next month">
            →
          </Link>
        ) : (
          <span className="cal-nav disabled">→</span>
        )}
        {month !== thisMonth && (
          <Link href={monthHref(thisMonth)} className="cal-today">
            Today
          </Link>
        )}
        <span className="spacer" />
        <span className="cal-tz">net of fees</span>
        <span className={`cal-total ${tone(total)}`}>{compactUsd(total, true)} this month</span>
      </div>
      <div className="target-cal-grid">
        {WEEKDAYS.map((d) => (
          <div key={d} className="cal-wd">
            {d}
          </div>
        ))}
        {cells.map((c, i) => {
          if (!c) return <div key={i} className="cal-cell blank" />;
          const iso = `${month}-${String(c.day).padStart(2, '0')}`;
          const future = iso > today;
          if (c.v === undefined || future) {
            return (
              <div key={i} className="cal-cell empty">
                <span className="cal-day">{c.day}</span>
              </div>
            );
          }
          // A light tint scaled by size against the month's biggest day, so
          // the green/red figure on top stays readable on every cell.
          const strength = 0.06 + 0.26 * Math.min(1, Math.abs(c.v) / peak);
          const rgb = c.v >= 0 ? '52, 211, 153' : '248, 113, 113';
          const fee = fees.get(iso) ?? 0;
          return (
            <div
              key={i}
              className={`cal-cell ${tone(c.v)}${iso === today ? ' is-today' : ''}`}
              style={{ background: `rgba(${rgb}, ${strength.toFixed(2)})`, borderColor: `rgba(${rgb}, 0.3)` }}
              title={`${iso}: ${compactUsd(c.v, true)} realised, net of ${compactUsd(fee)} fees`}
            >
              <span className="cal-day">{c.day}</span>
              <span className={`cal-v ${tone(c.v)}`}>{compactUsd(c.v, true)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
