'use client';

import Link from 'next/link';
import { useState } from 'react';
import { slotCode } from '@/lib/category';
import type { TargetRow } from '@/lib/db';
import { cents, money, roiLabel, shortAddress, signed, tone, winRateLabel } from '@/lib/format';
import { keyOf } from '@/lib/portfolio-key';
import { comparePortfolio } from '@/lib/portfolio-meta';
import { FavControl, FavStars, MarkBadge } from '../../portfolio-meta';
import { PortfolioCat } from '../../slot-label';
import type { PortfolioMetaMap, PortfolioTab, TodayByWallet, TwinsMap } from './portfolio-shared';
import { exitName } from '../../live-target-form';

/** A sell mode in a table cell; the full name is its tooltip (exitName). */
const SELL_SHORT: Record<string, string> = { manual: 'hold', auto: 'mirror', flip: 'flip', sell999: '99.9¢' };

/** Buy cell: `X(Y)` — X = volume-weighted avg, Y = unweighted mean of fill prices. */
function buyLabel(avgBuy?: number, avgBuyMean?: number): string | null {
  if (!(avgBuy && avgBuy > 0)) return null;
  const y = avgBuyMean && avgBuyMean > 0 ? avgBuyMean : avgBuy;
  return `${cents(avgBuy)}(${(y * 100).toFixed(1)})`;
}

/**
 * A target's name links to its paper bot's page, where its own record sits;
 * only a wallet no paper bot follows falls back to its future.news profile.
 */
function TargetLink({ t, twins }: { t: TargetRow; twins: TwinsMap }) {
  const name = t.name ?? shortAddress(t.wallet);
  // Per portfolio: a wallet's sports portfolio links to its S- bot, not its E- bot.
  const twin = twins[keyOf(t)];
  if (twin) {
    return (
      <Link href={`/bots/${twin.bot}`} title={`${slotCode(twin.bot)} ${twin.label} · ${t.wallet}`}>
        {name}
      </Link>
    );
  }
  return (
    <a href={`https://future.news/address/${t.wallet}`} target="_blank" rel="noreferrer" title={`${t.wallet} · no paper bot follows it`}>
      {name}
    </a>
  );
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
  hrefs,
  twins,
  bot,
  meta,
  today,
}: {
  targets: TargetRow[];
  tab: PortfolioTab;
  /** Prebuilt tab links — functions cannot cross the server → client boundary. */
  hrefs: { active: string; retired: string };
  twins: TwinsMap;
  /** Live bot slot; fav −/+ only when set. */
  bot?: number;
  /** Mark/fav from the registry; absent on paper bots / old snapshots. */
  meta?: PortfolioMetaMap;
  /** Today's closed P&L / win rate / ROI per portfolio key (active table). */
  today?: TodayByWallet;
}) {
  const active = targets.filter((t) => t.gates != null);
  const retired = targets.filter((t) => t.gates == null);
  const sortMeta = (list: TargetRow[]) =>
    [...list].sort((a, b) => comparePortfolio(meta?.[keyOf(a)] ?? {}, meta?.[keyOf(b)] ?? {}));
  const rows = tab === 'retired' ? sortMeta(retired) : sortMeta(active);
  const showRetiredTab = retired.length > 0;
  const showMeta = Boolean(meta && Object.keys(meta).length > 0);
  const [editing, setEditing] = useState(false);
  const canEditFav = showMeta && bot != null && tab === 'active';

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
                href={hrefs[t]}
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
        {canEditFav ? (
          <button
            type="button"
            className={`btn${editing ? ' btn-primary' : ''}`}
            onClick={() => setEditing((v) => !v)}
            aria-pressed={editing}
          >
            {editing ? 'Done' : 'Edit'}
          </button>
        ) : null}
        <span className="stamp">
          {tab === 'retired'
            ? 'no longer copied · past results still on the live book'
            : editing
              ? 'change Fav with − / + · Done when finished'
              : 'each target is copied under its own gates · results are settled positions'}
        </span>
      </div>
      {rows.length === 0 ? (
        <div className="empty">{tab === 'retired' ? 'No retired targets.' : 'No active targets.'}</div>
      ) : tab === 'retired' ? (
        <RetiredTable rows={rows} twins={twins} showMeta={showMeta} meta={meta} />
      ) : (
        <ActiveTable rows={rows} twins={twins} showMeta={showMeta} bot={bot} meta={meta} today={today} edit={editing} />
      )}
    </section>
  );
}

function ActiveTable({
  rows,
  twins,
  showMeta,
  bot,
  meta,
  today,
  edit,
}: {
  rows: TargetRow[];
  twins: TwinsMap;
  showMeta: boolean;
  bot?: number;
  meta?: PortfolioMetaMap;
  today?: TodayByWallet;
  edit: boolean;
}) {
  return (
    <div className="scroll">
      <table className="portfolio">
        <thead>
          <tr className="group">
            {showMeta ? <th colSpan={3} /> : <th />}
            <th colSpan={6}>Copy settings</th>
            <th colSpan={10}>Results</th>
          </tr>
          <tr className="group subgroup">
            {showMeta ? <th colSpan={3} /> : <th />}
            <th colSpan={6} />
            <th colSpan={6} className="sep">
              Total
            </th>
            <th colSpan={4} className="sep">
              Today
            </th>
          </tr>
          <tr>
            {showMeta ? (
              <>
                <th>#</th>
                <th>Fav</th>
              </>
            ) : null}
            <th>Target</th>
            <th className="r sep" title="Copied only once they commit at least this much on the outcome within the window">
              Min copy
            </th>
            <th className="r" title="Most we pay above their price, in cents">
              Slippage
            </th>
            <th className="r">Size</th>
            <th className="r" title="Max buy price: a fill of theirs, or a book, above this is not copied">
              Limit
            </th>
            <th title="How its positions are left: hold to resolution, mirror the target's sells, flip, or a limit sell resting at 99.9¢ once the market allows it">
              Sell
            </th>
            <th title="The market category copied from this target: one wallet can be an esports and a sports portfolio, each its own row">Scope</th>
            <th className="r sep">Entries</th>
            <th className="r">Open</th>
            <th className="r" title="Win rate on settled positions">
              WR
            </th>
            <th
              className="r"
              title="X(Y): X = volume-weighted avg buy (usd ÷ shares); Y = mean of buy prices (sum ÷ buys)"
            >
              Buy
            </th>
            <th className="r">Realised</th>
            <th className="r">ROI</th>
            <th className="r sep today-n" title="Buy fills on positions that closed today (JST)">
              Entry
            </th>
            <th className="r" title="Closed P&L today (JST)">
              P&amp;L
            </th>
            <th className="r" title="Win rate on positions that closed today (JST)">
              WR
            </th>
            <th className="r" title="Today's closed P&L ÷ what those positions cost">
              ROI
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const staked = Number(t.staked);
            const realized = Number(t.realized);
            const closedStake = staked * (Number(t.closed) / Math.max(1, Number(t.entries)));
            const g = t.gates!;
            const key = keyOf(t);
            const m = meta?.[key];
            const d = today?.[key];
            const todayPnl = d?.realized ?? 0;
            const todayClosed = d?.closed ?? 0;
            const todayWins = d?.wins ?? 0;
            const todaySpent = d?.spent ?? 0;
            const todayEntries = d?.entries ?? 0;
            const paused = m?.paused === true;
            return (
              <tr key={key} className={paused ? 'portfolio-paused' : undefined}>
                {showMeta ? (
                  <>
                    <td>{m && m.mark > 0 ? <MarkBadge mark={m.mark} /> : <span className="faint">—</span>}</td>
                    <td>
                      {bot != null && m ? (
                        <FavControl bot={bot} wallet={t.wallet} category={t.category} fav={m.fav} edit={edit} />
                      ) : m ? (
                        <FavStars fav={m.fav} />
                      ) : (
                        <span className="faint">—</span>
                      )}
                    </td>
                  </>
                ) : null}
                <td>
                  {paused ? <span className="pill paused">paused</span> : null}
                  {paused ? ' ' : null}
                  <TargetLink t={t} twins={twins} /> <PortfolioCat category={t.category} />
                  <span className="stamp">
                    {' · '}
                    {g.custom ? 'own gates' : 'bot defaults'}
                  </span>
                </td>
                <td className="n sep">{g.minCopyUsd === 0 ? 'any' : money(g.minCopyUsd)}</td>
                <td className="n">{g.maxSlippageCents}¢</td>
                <td className="n">{money(g.sizeUsd)}</td>
                <td className="n">{Math.round(g.maxBuyPrice * 100)}¢</td>
                <td title={g.exitMode ? exitName(g.exitMode) : undefined}>
                  {g.exitMode ? SELL_SHORT[g.exitMode] ?? g.exitMode : <span className="faint">—</span>}
                </td>
                <td>{g.scope ?? <span className="faint">bot's</span>}</td>
                <td className="n sep">{t.entries}</td>
                <td className="n">{t.open}</td>
                <td className="n">{winRateLabel(Number(t.wins), Number(t.closed) - Number(t.wins))}</td>
                <td
                  className="n buy-avg"
                  title={
                    t.avgBuy && t.avgBuy > 0
                      ? `VWAP ${cents(t.avgBuy)} · mean ${cents(t.avgBuyMean && t.avgBuyMean > 0 ? t.avgBuyMean : t.avgBuy)}`
                      : undefined
                  }
                >
                  {buyLabel(t.avgBuy, t.avgBuyMean) ?? <span className="faint">—</span>}
                </td>
                <td className={`n ${tone(realized)}`}>{signed(realized)}</td>
                <td className={`n ${tone(realized)}`}>{roiLabel(realized, closedStake)}</td>
                <td className={`n sep today-n ${todayEntries ? '' : 'faint'}`}>{todayEntries || '—'}</td>
                <td className={`n ${todayClosed ? tone(todayPnl) : 'faint'}`}>
                  {todayClosed ? signed(todayPnl) : '—'}
                </td>
                <td className={`n ${todayClosed ? '' : 'faint'}`}>
                  {todayClosed ? winRateLabel(todayWins, todayClosed - todayWins) : '—'}
                </td>
                <td className={`n ${todayClosed ? tone(todayPnl) : 'faint'}`}>
                  {todayClosed ? roiLabel(todayPnl, todaySpent) : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RetiredTable({
  rows,
  twins,
  showMeta,
  meta,
}: {
  rows: TargetRow[];
  twins: TwinsMap;
  showMeta: boolean;
  meta?: PortfolioMetaMap;
}) {
  return (
    <div className="scroll">
      <table className="portfolio">
        <thead>
          <tr>
            {showMeta ? (
              <>
                <th>#</th>
                <th>Fav</th>
              </>
            ) : null}
            <th>Target</th>
            <th className="r">Entries</th>
            <th className="r">Open</th>
            <th className="r" title="Win rate on settled positions">
              WR
            </th>
            <th
              className="r"
              title="X(Y): X = volume-weighted avg buy (usd ÷ shares); Y = mean of buy prices (sum ÷ buys)"
            >
              Buy
            </th>
            <th className="r">Realised</th>
            <th className="r">ROI</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const staked = Number(t.staked);
            const realized = Number(t.realized);
            const closedStake = staked * (Number(t.closed) / Math.max(1, Number(t.entries)));
            const m = meta?.[keyOf(t)];
            return (
              <tr key={keyOf(t)} className="former">
                {showMeta ? (
                  <>
                    <td>{m ? <MarkBadge mark={m.mark} /> : <span className="faint">—</span>}</td>
                    <td>{m ? <FavStars fav={m.fav} /> : <span className="faint">—</span>}</td>
                  </>
                ) : null}
                <td>
                  <TargetLink t={t} twins={twins} /> <PortfolioCat category={t.category} />
                  <span className="stamp"> · no longer followed</span>
                </td>
                <td className="n">{t.entries}</td>
                <td className="n">{t.open}</td>
                <td className="n">{winRateLabel(Number(t.wins), Number(t.closed) - Number(t.wins))}</td>
                <td
                  className="n buy-avg"
                  title={
                    t.avgBuy && t.avgBuy > 0
                      ? `VWAP ${cents(t.avgBuy)} · mean ${cents(t.avgBuyMean && t.avgBuyMean > 0 ? t.avgBuyMean : t.avgBuy)}`
                      : undefined
                  }
                >
                  {buyLabel(t.avgBuy, t.avgBuyMean) ?? <span className="faint">—</span>}
                </td>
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
