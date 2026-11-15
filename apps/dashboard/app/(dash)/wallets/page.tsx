import { compactUsd, formatStamp, shortAddress, signed } from '@/lib/format';
import {
  PERIOD_HINT,
  PERIOD_LABEL,
  WATCH_PERIODS,
  sortByAllTime,
  watchTotals,
  type WalletPnl,
  type WatchPeriod,
} from '@/lib/wallet-watch';
import { listWatched, walletPnls, type WatchedWallet } from '@/lib/wallet-watch-store';
import { CopyAddress } from '../bots/[id]/copy-address';
import { AddWalletsForm, RemoveWalletButton } from './wallet-form';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const metadata = { title: 'Wallets' };

const tone = (v: number | null): 'up' | 'down' | 'flat' => (v === null || Math.abs(v) < 0.005 ? 'flat' : v > 0 ? 'up' : 'down');

/** Cents while small, $2.03K once a wallet's figures run to thousands. */
const pnlText = (v: number): string => (Math.abs(v) >= 1_000 ? compactUsd(v, true) : signed(v));

/**
 * Any wallets the user wants to watch, with their P&L over Polymarket's own
 * windows (1D / 1W / 1M / all time) and the total across them. The list is the
 * dashboard's (watch_wallets); the bot neither reads nor copies it.
 */
export default async function WalletsPage() {
  let watched: WatchedWallet[] = [];
  let dbError: string | null = null;
  try {
    watched = await listWatched();
  } catch (e) {
    dbError = e instanceof Error ? e.message : String(e);
  }

  const pnls = await walletPnls(watched.map((w) => w.address));
  const labels = new Map(watched.map((w) => [w.address, w.label]));
  const rows = sortByAllTime(watched.map((w) => pnls.get(w.address)!).filter(Boolean));
  const totals = watchTotals(rows);
  const failed = rows.filter((r) => r.error).length;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Wallets</h1>
          <p className="sub">
            P&amp;L of the wallets you watch - the Profit/Loss each Polymarket profile shows (open positions at their
            price, before trading fees; fees paid are in their own column).
            {rows.length ? ` As of ${formatStamp(Date.now())}.` : ''}
          </p>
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
            <TotalTile key={p} period={p} value={totals.pnl[p]} missing={totals.missing[p]} count={rows.length} />
          ))}
        </div>
      ) : null}

      <section className="card" style={{ marginBottom: 24 }}>
        <div className="card-head">
          <h2>Add wallets</h2>
          <span className="spacer" />
          <span className="faint">{watched.length} watched</span>
        </div>
        <AddWalletsForm />
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Watched wallets</h2>
          <span className="spacer" />
          {failed ? <span className="down">Polymarket did not answer for {failed} - left out of the totals; reload to retry</span> : null}
        </div>
        {rows.length === 0 ? (
          <div className="empty">No wallets yet. Paste an address above to start watching it.</div>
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
                  <th className="r" title="All-time trading fees paid; P&L net of fees = All time + this">
                    Fees
                  </th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <WalletRow key={r.address} row={r} label={labels.get(r.address) ?? ''} />
                ))}
              </tbody>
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
                  <td className="r num faint">{pnlText(totals.fees)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function TotalTile({ period, value, missing, count }: { period: WatchPeriod; value: number; missing: number; count: number }) {
  return (
    <div className="tile">
      <div className="k" title={PERIOD_HINT[period]}>
        Total · {period === 'today' ? 'Today (JST)' : PERIOD_LABEL[period]}
      </div>
      <div className={`v ${tone(value)}`}>{pnlText(value)}</div>
      <div className="s">{missing ? `${count - missing} of ${count} wallets - ${missing} unread` : `${count} wallet${count === 1 ? '' : 's'}`}</div>
    </div>
  );
}

function WalletRow({ row, label }: { row: WalletPnl; label: string }) {
  const title = label || row.name || shortAddress(row.address);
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
      </td>
      {WATCH_PERIODS.map((p) => {
        // No record anywhere: four $0.00s would read as a measured result.
        const v = row.known ? row.pnl[p] : null;
        return (
          <td key={p} className={`r num ${tone(v)}`} title={row.pnl[p] === null ? 'Could not be read' : undefined}>
            {v === null ? '—' : pnlText(v)}
          </td>
        );
      })}
      <td className="r num faint">{row.known && row.fees !== null ? pnlText(row.fees) : '—'}</td>
      <td className="r">
        <RemoveWalletButton address={row.address} name={title} />
      </td>
    </tr>
  );
}
