import { compactUsd, formatStamp, money, shortAddress, signed } from '@/lib/format';
import { parseRange } from '@/lib/range';
import { getWalletBalance, type WalletBalance } from '@/lib/target';
import {
  PERIOD_HINT,
  PERIOD_LABEL,
  WATCH_PERIODS,
  alignDaily,
  periodStarts,
  sortByAllTime,
  watchTotals,
  type WalletPnl,
  type WatchPeriod,
} from '@/lib/wallet-watch';
import { FRESH_MS, listWatched, walletPnls, type WatchedWallet } from '@/lib/wallet-watch-store';
import { CopyAddress } from '../bots/[id]/copy-address';
import { PnlChartSection } from '../pnl-chart-section';
import { RangeFilter } from '../range-filter';
import { RemoveWalletButton, WalletDialog } from './wallet-form';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const metadata = { title: 'Wallets' };

const tone = (v: number | null): 'up' | 'down' | 'flat' => (v === null || Math.abs(v) < 0.005 ? 'flat' : v > 0 ? 'up' : 'down');

/** Cents while small, $2.03K once a wallet's figures run to thousands. */
const pnlText = (v: number): string => (Math.abs(v) >= 1_000 ? compactUsd(v, true) : signed(v));

/** Portfolio balance (not a P&L) - same compact rule once it hits thousands. */
const balText = (v: number): string => (Math.abs(v) >= 1_000 ? compactUsd(v) : money(v));

const jstShort = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo', weekday: 'short', month: 'numeric', day: 'numeric' });
const jstStamp = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** "since Mon 11/10" - where each period started, for the tiles. */
function sinceLabel(period: WatchPeriod, starts: Record<Exclude<WatchPeriod, 'all'>, number>): string {
  if (period === 'all') return 'since each start';
  if (period === 'day') return 'since 00:00 JST';
  return `since ${jstShort.format(starts[period] * 1000)}`;
}

/**
 * Any wallets the user wants to watch: P&L for today, this week, this month
 * (JST calendar) and all time, the total across them, and the daily P&L as a
 * chart - worked out from each wallet's Polymarket trades by the rule the bot
 * books its own ledger with (lib/wallet-watch.ts). The list is the
 * dashboard's (watch_wallets); the bot neither reads nor copies it.
 */
export default async function WalletsPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const sp = await searchParams;
  const range = parseRange(sp.range);
  const now = Date.now();

  let watched: WatchedWallet[] = [];
  let dbError: string | null = null;
  try {
    watched = await listWatched();
  } catch (e) {
    dbError = e instanceof Error ? e.message : String(e);
  }

  const sinceOf = (w: WatchedWallet): number | null => (w.since_at ? Date.parse(w.since_at) : null);
  const [pnls, balanceRows] = await Promise.all([
    walletPnls(
      watched.map((w) => ({ address: w.address, sinceMs: sinceOf(w) })),
      now,
    ),
    Promise.all(
      watched.map(async (w) => {
        try {
          return [w.address, await getWalletBalance(w.address)] as const;
        } catch {
          return [w.address, null] as const;
        }
      }),
    ),
  ]);
  const balances = new Map<string, WalletBalance | null>(balanceRows);
  const labels = new Map(watched.map((w) => [w.address, w.label]));
  const starts_ = new Map(watched.map((w) => [w.address, sinceOf(w)]));
  const rows = sortByAllTime(watched.map((w) => pnls.get(w.address)).filter((r): r is WalletPnl => Boolean(r)));
  const totals = watchTotals(rows);
  const failed = rows.filter((r) => r.error).length;
  const starts = periodStarts(now);
  const titleOf = (r: WalletPnl) => labels.get(r.address) || r.name || shortAddress(r.address);
  const { total, byWallet } = alignDaily(rows.filter((r) => r.known && !r.error));
  const portfolios = rows
    .filter((r) => byWallet.has(r.address))
    .map((r) => ({
      id: r.address,
      label: titleOf(r),
      days: byWallet.get(r.address)!.map(([day, realized]) => ({ day, realized, entries: 0, spent: 0 })),
    }));
  // Sum only wallets whose balance read succeeded; unread ones stay out of the total.
  let balanceTotal = 0;
  let balanceKnown = 0;
  let balanceMissing = 0;
  for (const r of rows) {
    const v = balances.get(r.address)?.value;
    if (v === null || v === undefined) balanceMissing++;
    else {
      balanceTotal += v;
      balanceKnown++;
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Wallets</h1>
          <p className="sub">
            Worked out from each wallet&apos;s trades on Polymarket by the same rules as the rest of the dashboard, from
            the wallet&apos;s start: fees included in every figure, a position&apos;s P&amp;L realised on the day it is sold
            or its market settles. Balance is live portfolio value (open positions + on-chain cash). 1D / 1W / 1M are
            today, this week (from Monday) and this month, from 00:00 JST; All time adds open positions at their current
            price. Trades are kept in the dashboard&apos;s database and topped up from Polymarket at most every{' '}
            {FRESH_MS / 60_000} minutes.
            {rows.length ? ` As of ${formatStamp(now)}.` : ''}
          </p>
        </div>
        <div className="page-head-filters">
          <WalletDialog />
        </div>
      </div>

      {dbError ? (
        <div className="card warn-card" style={{ marginBottom: 20 }}>
          The wallet list could not be read: {dbError}
        </div>
      ) : null}

      {rows.length ? (
        <div className="tiles">
          <div
            className="tile"
            title="Open positions at current prices plus on-chain collateral (pUSD / USDC.e)"
          >
            <div className="k">Total · Balance</div>
            <div className="v flat">{balanceKnown ? balText(balanceTotal) : '—'}</div>
            <div className="s">
              {balanceKnown ? `${balanceKnown} wallet${balanceKnown === 1 ? '' : 's'}` : 'unread'}
              {balanceMissing ? ` · ${balanceMissing} unread` : ''}
            </div>
          </div>
          {[...WATCH_PERIODS].reverse().map((p) => (
            <div className="tile" key={p} title={PERIOD_HINT[p]}>
              <div className="k">Total · {PERIOD_LABEL[p]}</div>
              <div className={`v ${tone(totals.pnl[p])}`}>{pnlText(totals.pnl[p])}</div>
              <div className="s">
                {sinceLabel(p, starts)}
                {totals.missing[p] ? ` · ${totals.missing[p]} unread` : ''}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <section className="card" style={{ marginBottom: 24 }}>
        <div className="card-head">
          <h2>Watched wallets</h2>
          <span className="spacer" />
          {failed ? (
            <span className="down">Polymarket did not answer for {failed} - left out of the totals; reload to retry</span>
          ) : (
            <span className="faint">{rows.length} watched</span>
          )}
        </div>
        {rows.length === 0 ? (
          <div className="empty">No wallets yet. Use + Add wallet to start watching one.</div>
        ) : (
          <div className="scroll">
            <table className="ww-table">
              <thead>
                <tr>
                  <th>Wallet</th>
                  <th className="r" title="Open positions at current prices plus on-chain collateral">
                    Balance
                  </th>
                  {WATCH_PERIODS.map((p) => (
                    <th key={p} className="r" title={PERIOD_HINT[p]}>
                      {PERIOD_LABEL[p]}
                    </th>
                  ))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <WalletRow
                    key={r.address}
                    row={r}
                    title={titleOf(r)}
                    label={labels.get(r.address) ?? ''}
                    sinceMs={starts_.get(r.address) ?? null}
                    balance={balances.get(r.address) ?? null}
                  />
                ))}
              </tbody>
              {rows.length > 1 ? (
                <tfoot>
                  <tr>
                    <td>
                      <strong>Total</strong> <span className="faint">· {rows.length} wallets</span>
                    </td>
                    <td className="r num" title={balanceMissing ? `${balanceMissing} unread` : undefined}>
                      <strong>{balanceKnown ? balText(balanceTotal) : '—'}</strong>
                    </td>
                    {WATCH_PERIODS.map((p) => (
                      <td key={p} className={`r num ${tone(totals.pnl[p])}`}>
                        <strong>{pnlText(totals.pnl[p])}</strong>
                      </td>
                    ))}
                    <td />
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
        )}
      </section>

      {total.length ? (
        <>
          <div className="page-head" style={{ marginBottom: 10 }}>
            <span />
            <div className="page-head-filters">
              <RangeFilter range={range} />
            </div>
          </div>
          <PnlChartSection
            days={total}
            range={range}
            title="Daily P&L"
            stampPrefix="JST days"
            portfolios={portfolios}
            allLabel={rows.length > 1 ? 'All wallets' : portfolios[0]?.label ?? 'Wallet'}
            pnlOnly
            emptyText="No trading yet."
          />
        </>
      ) : null}
    </>
  );
}

function WalletRow({
  row,
  title,
  label,
  sinceMs,
  balance,
}: {
  row: WalletPnl;
  title: string;
  label: string;
  sinceMs: number | null;
  balance: WalletBalance | null;
}) {
  const value = balance?.value ?? null;
  const cash = balance?.cash ?? null;
  const positions = balance?.positions ?? null;
  const balTitle =
    value === null
      ? 'Could not be read'
      : `positions ${positions === null ? '—' : balText(positions)} + cash ${cash === null ? '—' : balText(cash)}`;
  return (
    <tr>
      <td>
        <div className="ww-name">
          <a href={`https://polymarket.com/profile/${row.address}`} target="_blank" rel="noreferrer">
            {title}
          </a>
          {label && row.name && label !== row.name ? <span className="faint"> · {row.name}</span> : null}
        </div>
        <div className="cell-sub mono">
          {shortAddress(row.address)} <CopyAddress address={row.address} />
          {!row.known ? <span className="ww-warn"> no Polymarket record - is this the profile address?</span> : null}
          {row.error ? <span className="down"> {row.error}</span> : null}
          {row.truncated ? <span className="ww-warn"> very long history - only the newest 20,000 rows read</span> : null}
          {row.stale && !row.error ? (
            <span className="ww-warn">
              {' '}
              Polymarket did not answer ({row.stale}) - trades as of {row.syncedAt ? jstStamp.format(row.syncedAt) : '?'} JST
            </span>
          ) : null}
        </div>
        <div className="cell-sub">{sinceMs === null ? 'from the first trade' : `from ${jstStamp.format(sinceMs)} JST`}</div>
      </td>
      <td className="r num" title={balTitle}>
        {value === null ? '—' : balText(value)}
      </td>
      {WATCH_PERIODS.map((p) => {
        // No record anywhere: $0.00s would read as a measured result.
        const v = row.known ? row.pnl[p] : null;
        return (
          <td
            key={p}
            className={`r num ${tone(v)}`}
            title={row.pnl[p] === null ? 'Could not be read' : PERIOD_HINT[p]}
          >
            {v === null ? '—' : pnlText(v)}
          </td>
        );
      })}
      <td className="r ww-actions">
        <WalletDialog edit={{ address: row.address, label, title, sinceMs }} />
        <RemoveWalletButton address={row.address} name={title} />
      </td>
    </tr>
  );
}
