import Link from 'next/link';
import { compactUsd, formatStamp, shortAddress, signed } from '@/lib/format';
import { parseRange } from '@/lib/range';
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
import { getBots } from '@/lib/db';
import { ledgerPnl, listWatched, walletPnls, type WatchedWallet } from '@/lib/wallet-watch-store';
import { CopyAddress } from '../bots/[id]/copy-address';
import { PnlChartSection } from '../pnl-chart-section';
import { RangeFilter } from '../range-filter';
import { RemoveWalletButton, WalletDialog, type LiveBotOption } from './wallet-form';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const metadata = { title: 'Wallets' };

const tone = (v: number | null): 'up' | 'down' | 'flat' => (v === null || Math.abs(v) < 0.005 ? 'flat' : v > 0 ? 'up' : 'down');

/** Cents while small, $2.03K once a wallet's figures run to thousands. */
const pnlText = (v: number): string => (Math.abs(v) >= 1_000 ? compactUsd(v, true) : signed(v));

const jstShort = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo', weekday: 'short', month: 'numeric', day: 'numeric' });

/** "since Mon 11/10" - where each period started, for the tiles. */
function sinceLabel(period: WatchPeriod, starts: Record<Exclude<WatchPeriod, 'all'>, number>): string {
  if (period === 'all') return 'since first trade';
  if (period === 'day') return 'since 00:00 JST';
  return `since ${jstShort.format(starts[period] * 1000)}`;
}

/**
 * Any wallets the user wants to watch: P&L net of fees for today, this week,
 * this month (JST calendar) and all time, the total across them, and the
 * daily P&L as a chart. The list is the dashboard's (watch_wallets); the bot
 * neither reads nor copies it.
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

  // Polymarket is read for every wallet: the name, and for a bot-linked one
  // the whole wallet's figure beside the bot's (trades before the bot count there).
  const [pnls, bots] = await Promise.all([
    walletPnls(
      watched.map((w) => w.address),
      now,
    ),
    getBots().catch(() => []),
  ]);
  const liveBots: LiveBotOption[] = bots.filter((b) => !b.paper).map((b) => ({ bot: b.bot, label: b.label }));
  const labels = new Map(watched.map((w) => [w.address, w.label]));
  const links = new Map(watched.map((w) => [w.address, w.bot]));
  const rows = sortByAllTime(
    (
      await Promise.all(
        watched.map(async (w) => {
          const poly = pnls.get(w.address);
          if (w.bot == null) return poly;
          // Linked: the bot's own ledger, read as its bot page reads it.
          const ledger = await ledgerPnl(w.address, poly?.name ?? null, w.bot, now).catch(() => null);
          return ledger ? { ...ledger, walletAll: poly?.error ? null : (poly?.pnl.all ?? null) } : poly;
        }),
      )
    ).filter((r): r is WalletPnl => Boolean(r)),
  );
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

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Wallets</h1>
          <p className="sub">
            1D / 1W / 1M are today, this week (from Monday) and this month, from 00:00 JST. A wallet linked to its live
            bot shows that bot&apos;s own P&amp;L, as on its bot page (realised by the day a position closes; open positions
            in All time); any other wallet, Polymarket&apos;s figure net of fees, open positions at their price.
            {rows.length ? ` As of ${formatStamp(now)}.` : ''}
          </p>
        </div>
        <div className="page-head-filters">
          <WalletDialog bots={liveBots} />
        </div>
      </div>

      {dbError ? (
        <div className="card warn-card" style={{ marginBottom: 20 }}>
          The wallet list could not be read: {dbError}
        </div>
      ) : null}

      {rows.length ? (
        <div className="tiles">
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
                  {WATCH_PERIODS.map((p) => (
                    <th key={p} className="r" title={PERIOD_HINT[p]}>
                      {PERIOD_LABEL[p]}
                    </th>
                  ))}
                  <th className="r" title="All-time trading fees paid - already taken out of the P&L">
                    Fees
                  </th>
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
                    linked={links.get(r.address) ?? null}
                    bots={liveBots}
                  />
                ))}
              </tbody>
              {rows.length > 1 ? (
                <tfoot>
                  <tr>
                    <td>
                      <strong>Total</strong> <span className="faint">· {rows.length} wallets</span>
                    </td>
                    {WATCH_PERIODS.map((p) => (
                      <td key={p} className={`r num ${tone(totals.pnl[p])}`}>
                        <strong>{pnlText(totals.pnl[p])}</strong>
                      </td>
                    ))}
                    <td className="r num faint" title="Fees of the wallets shown from Polymarket; a bot-linked wallet's are inside its fills">
                      {rows.some((r) => r.fees !== null) ? pnlText(totals.fees) : 'incl.'}
                    </td>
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
  linked,
  bots,
}: {
  row: WalletPnl;
  title: string;
  label: string;
  linked: number | null;
  bots: LiveBotOption[];
}) {
  const fromBot = row.source.kind === 'bot' ? row.source : null;
  const allTitle =
    fromBot && row.walletAll != null
      ? `Bot ${fromBot.bot}'s P&L since it started. The whole wallet on Polymarket: ${signed(row.walletAll)} (net of fees, trades before the bot included).`
      : PERIOD_HINT.all;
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
        </div>
        <div className="cell-sub">
          {fromBot ? (
            <>
              figures from{' '}
              <Link href={`/bots/${fromBot.bot}`}>
                bot {fromBot.bot} · {fromBot.label}
              </Link>
            </>
          ) : linked != null ? (
            <span className="ww-warn">linked to bot {linked}, which has not reported - Polymarket figures shown</span>
          ) : (
            'figures from Polymarket'
          )}
        </div>
      </td>
      {WATCH_PERIODS.map((p) => {
        // No record anywhere: $0.00s would read as a measured result.
        const v = row.known ? row.pnl[p] : null;
        return (
          <td
            key={p}
            className={`r num ${tone(v)}`}
            title={row.pnl[p] === null ? 'Could not be read' : p === 'all' ? allTitle : PERIOD_HINT[p] + (fromBot ? ' - realised, by the day positions closed' : '')}
          >
            {v === null ? '—' : pnlText(v)}
          </td>
        );
      })}
      <td
        className="r num faint"
        title={fromBot ? "Inside the bot's fill amounts, as on its bot page" : 'All-time trading fees paid - already taken out of the P&L'}
      >
        {row.known && row.fees !== null ? pnlText(row.fees) : fromBot ? 'incl.' : '—'}
      </td>
      <td className="r ww-actions">
        <WalletDialog bots={bots} edit={{ address: row.address, label, bot: linked, title }} />
        <RemoveWalletButton address={row.address} name={title} />
      </td>
    </tr>
  );
}
