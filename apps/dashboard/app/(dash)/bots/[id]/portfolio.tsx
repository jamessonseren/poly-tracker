import Link from 'next/link';
import type { TargetRow } from '@/lib/db';
import { money, roiLabel, shortAddress, signed, tone, winRateLabel } from '@/lib/format';

export type PortfolioTab = 'active' | 'retired';

export function parsePortfolioTab(value: string | undefined): PortfolioTab {
  return value === 'retired' ? 'retired' : 'active';
}

/**
 * Active vs retired targets for a portfolio live bot.
 *
 * Dropping a wallet from COPY100_WALLETS leaves its past results on the book
 * (gates: null). Those used to sit muted in the same table; a tab keeps the
 * current roster clean and the retired record one click away.
 */
export function Portfolio({
  targets,
  tab,
  href,
}: {
  targets: TargetRow[];
  tab: PortfolioTab;
  href: (tab: PortfolioTab) => string;
}) {
  const active = targets.filter((t) => t.gates != null);
  const retired = targets.filter((t) => t.gates == null);
  const rows = tab === 'retired' ? retired : active;
  const showRetiredTab = retired.length > 0;

  return (
    <section className="card" id="portfolio">
      <div className="card-head">
        {showRetiredTab ? (
          <div className="mode-filter" role="tablist" aria-label="Portfolio view">
            {(
              [
                ['active', `Active (${active.length})`],
                ['retired', `Retired (${retired.length})`],
              ] as const
            ).map(([t, label]) => (
              <Link
                key={t}
                href={href(t)}
                scroll={false}
                className="mode-filter-btn"
                role="tab"
                aria-selected={tab === t}
                data-active={tab === t ? 'true' : undefined}
              >
                {label}
              </Link>
            ))}
          </div>
        ) : (
          <h2>Portfolio ({active.length} targets)</h2>
        )}
        <span className="spacer" />
        <span className="stamp">
          {tab === 'retired'
            ? 'no longer copied · past results still on the live book'
            : 'each target is copied under its own gates · results are settled positions'}
        </span>
      </div>
      {rows.length === 0 ? (
        <div className="empty">{tab === 'retired' ? 'No retired targets.' : 'No active targets.'}</div>
      ) : tab === 'retired' ? (
        <RetiredTable rows={rows} />
      ) : (
        <ActiveTable rows={rows} />
      )}
    </section>
  );
}

function ActiveTable({ rows }: { rows: TargetRow[] }) {
  return (
    <div className="scroll">
      <table className="portfolio">
        <thead>
          <tr className="group">
            <th />
            <th colSpan={5}>Copy settings</th>
            <th colSpan={5}>Results</th>
          </tr>
          <tr>
            <th>Target</th>
            <th className="r sep" title="Copied only once they commit at least this much on the outcome within the window">
              Min copy
            </th>
            <th className="r" title="Most we pay above their price, in cents">
              Slippage
            </th>
            <th className="r">Size</th>
            <th className="r" title="No buys above this price">
              Max buy
            </th>
            <th className="r" title="This target's own daily spend limit, inside the bot's">
              Daily cap
            </th>
            <th className="r sep">Entries</th>
            <th className="r">Open</th>
            <th className="r">Win rate</th>
            <th className="r">Realised</th>
            <th className="r">ROI</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const staked = Number(t.staked);
            const realized = Number(t.realized);
            const closedStake = staked * (Number(t.closed) / Math.max(1, Number(t.entries)));
            const g = t.gates!;
            return (
              <tr key={t.wallet}>
                <td>
                  <a href={`https://future.news/address/${t.wallet}`} target="_blank" rel="noreferrer" title={t.wallet}>
                    {t.name ?? shortAddress(t.wallet)}
                  </a>
                  <span className="stamp">
                    {' · '}
                    {g.custom ? 'own gates' : 'bot defaults'}
                  </span>
                </td>
                <td className="n sep">{g.minCopyUsd === 0 ? 'any' : money(g.minCopyUsd)}</td>
                <td className="n">{g.maxSlippageCents}¢</td>
                <td className="n">{money(g.sizeUsd)}</td>
                <td className="n">{Math.round(g.maxBuyPrice * 100)}¢</td>
                <td className="n">{g.dailyLimitUsd === 0 ? 'bot cap' : money(g.dailyLimitUsd)}</td>
                <td className="n sep">{t.entries}</td>
                <td className="n">{t.open}</td>
                <td className="n">{winRateLabel(Number(t.wins), Number(t.closed) - Number(t.wins))}</td>
                <td className={`n ${tone(realized)}`}>{signed(realized)}</td>
                <td className={`n ${tone(realized)}`}>{roiLabel(realized, closedStake)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RetiredTable({ rows }: { rows: TargetRow[] }) {
  return (
    <div className="scroll">
      <table className="portfolio">
        <thead>
          <tr>
            <th>Target</th>
            <th className="r">Entries</th>
            <th className="r">Open</th>
            <th className="r">Win rate</th>
            <th className="r">Realised</th>
            <th className="r">ROI</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const staked = Number(t.staked);
            const realized = Number(t.realized);
            const closedStake = staked * (Number(t.closed) / Math.max(1, Number(t.entries)));
            return (
              <tr key={t.wallet} className="former">
                <td>
                  <a href={`https://future.news/address/${t.wallet}`} target="_blank" rel="noreferrer" title={t.wallet}>
                    {t.name ?? shortAddress(t.wallet)}
                  </a>
                  <span className="stamp"> · no longer followed</span>
                </td>
                <td className="n">{t.entries}</td>
                <td className="n">{t.open}</td>
                <td className="n">{winRateLabel(Number(t.wins), Number(t.closed) - Number(t.wins))}</td>
                <td className={`n ${tone(realized)}`}>{signed(realized)}</td>
                <td className={`n ${tone(realized)}`}>{roiLabel(realized, closedStake)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
