'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  pnlRangeStamp,
  sliceChartDays,
  slicePnlRange,
  type ChartDay,
  type PnlRange,
} from '@/lib/format';
import { CompareChart, type CompareRow } from './compare-chart';
import { DailyBars, type ChartSeries, type PnlChartStyle, type PnlChartVariant } from './daily-bars';

const VIEWS: { id: PnlChartVariant; label: string }[] = [
  { id: 'cumulative', label: 'Total' },
  { id: 'daily', label: 'Daily' },
];

const STYLES: { id: PnlChartStyle; label: string }[] = [
  { id: 'line', label: 'Graph' },
  { id: 'bar', label: 'Bar' },
];

/** Colours for All + each portfolio line. First is the bot-wide series. */
const SERIES_COLORS = [
  '#34d399',
  '#60a5fa',
  '#fbbf24',
  '#a78bfa',
  '#f472b6',
  '#22d3ee',
  '#fb923c',
  '#e879f9',
  '#4ade80',
  '#f87171',
  '#94a3b8',
  '#c084fc',
];

/** The copied wallet to compare against, and what the bot spent each day. */
export interface CompareSource {
  address: string;
  label: string;
  /** JST day → dollars the bot put into entries that day. */
  spent: Array<[string, number]>;
}

/** One followed portfolio the chart can overlay. */
export interface ChartPortfolio {
  id: string;
  label: string;
  days: ChartDay[];
}

type TargetDay = [day: string, realized: number, volume: number];

/**
 * The weekly review's simulated held-out week for this bot (its grade's copy
 * model, at the bot's gates, $1 a copy): drawn dashed in grey on the same
 * axis, only over its own days, and never added into the real series.
 */
export interface ChartSim {
  label: string;
  /** Contiguous days of the simulated week (through its last settlement). */
  days: ChartDay[];
}

const SIM_COLOR = '#94a3b8';

/** Every day from `from` to `to` (YYYY-MM-DD), inclusive. */
function dayRange(from: string, to: string): string[] {
  const out: string[] = [];
  const t0 = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const t1 = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  for (let t = t0; t <= t1; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** `days` laid on `axis`, zero where it has no day. */
function onAxis(days: ChartDay[], axis: string[]): ChartDay[] {
  const by = new Map(days.map((d) => [d.day, d]));
  return axis.map((day) => by.get(day) ?? { day, realized: 0, entries: 0, spent: 0 });
}

export function PnlChartSection({
  days,
  range,
  stampPrefix,
  title = 'P&L chart',
  compare,
  portfolios,
  allLabel = 'All targets',
  pnlOnly = false,
  emptyText = 'Nothing has settled yet.',
  sim,
}: {
  /** The review's simulated held-out week, drawn beside the real series (bot pages). */
  sim?: ChartSim;
  /**
   * Full available daily series. Prefer ChartDay (realized + entries + spent);
   * a plain [day, realized] tuple is accepted for the overview page.
   */
  days: ChartDay[] | Array<[string, number]>;
  /** Page-level performance window (same as KPI range). */
  range: PnlRange;
  stampPrefix?: string;
  title?: string;
  /** Offers the "Target %" checkbox when set (bot pages). */
  compare?: CompareSource;
  /** Multi-target bots: check several to draw them as lines together. */
  portfolios?: ChartPortfolio[];
  /** Name of the bot-wide (first) series. */
  allLabel?: string;
  /**
   * Days carry P&L only (the Wallets page: no entries, no dollars spent), so
   * the ROI and Entries toggles would show nothing.
   */
  pnlOnly?: boolean;
  emptyText?: string;
}) {
  const [view, setView] = useState<PnlChartVariant>('daily');
  const [style, setStyle] = useState<PnlChartStyle>('bar');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(['all']));
  const [showPnl, setShowPnl] = useState(true);
  const [showRoi, setShowRoi] = useState(true);
  const [showEntries, setShowEntries] = useState(true);
  const [showTarget, setShowTarget] = useState(false);
  const [targetDays, setTargetDays] = useState<TargetDay[] | null>(null);
  const [targetError, setTargetError] = useState<string | null>(null);

  const [showSim, setShowSim] = useState(true);
  const realDays = useMemo(() => normalizeDays(days), [days]);
  const simOn = Boolean(sim && sim.days.length > 0 && showSim);
  // One day axis for real and simulated: the simulated week usually sits just
  // before the paper bot's first day, so the real series is padded with zero
  // days back to it (and the simulated one forward), never summed together.
  const axis = useMemo(() => {
    if (!simOn) return null;
    const all = [...realDays.map((d) => d.day), ...sim!.days.map((d) => d.day)].sort();
    return dayRange(all[0]!, all.at(-1)!);
  }, [simOn, realDays, sim]);
  const allDays = useMemo(() => (axis ? onAxis(realDays, axis) : realDays), [axis, realDays]);
  const showNumbers = allDays.some((d) => d.spent > 0 || d.entries > 0) || Boolean(portfolios?.length);
  const showSeries = (portfolios?.length ?? 0) > 1;

  const activeSeries = useMemo<ChartSeries[]>(() => {
    const picked = selected.size === 0 ? new Set(['all']) : selected;
    const out: ChartSeries[] = [];
    if (picked.has('all')) {
      out.push({
        id: 'all',
        label: allLabel,
        color: SERIES_COLORS[0]!,
        days: sliceChartDays(allDays, range),
      });
    }
    portfolios?.forEach((p, i) => {
      if (!picked.has(p.id)) return;
      out.push({
        id: p.id,
        label: p.label,
        color: SERIES_COLORS[(i + 1) % SERIES_COLORS.length]!,
        days: sliceChartDays(axis ? onAxis(p.days, axis) : p.days, range),
      });
    });
    if (out.length === 0) out.push({ id: 'all', label: allLabel, color: SERIES_COLORS[0]!, days: sliceChartDays(allDays, range) });
    if (simOn && axis) {
      const simDays = sim!.days.map((d) => d.day);
      out.push({
        id: 'sim',
        label: sim!.label,
        color: SIM_COLOR,
        days: sliceChartDays(onAxis(sim!.days, axis), range),
        simulated: true,
        span: [simDays[0]!, simDays.at(-1)!],
      });
    }
    return out;
  }, [allDays, portfolios, range, selected, allLabel, axis, simOn, sim]);

  const stamp = [stampPrefix, pnlRangeStamp(range, activeSeries[0]?.days.length ?? 0)]
    .filter(Boolean)
    .join(' · ');

  useEffect(() => {
    if (!showTarget || !compare || targetDays || targetError) return;
    let cancelled = false;
    fetch(`/api/target-series?address=${compare.address}`)
      .then(async (res) => {
        const body = (await res.json()) as { days?: TargetDay[]; error?: string };
        if (cancelled) return;
        if (!res.ok || !body.days) setTargetError(body.error ?? `HTTP ${res.status}`);
        else setTargetDays(body.days);
      })
      .catch(() => !cancelled && setTargetError('could not reach the dashboard API'));
    return () => {
      cancelled = true;
    };
  }, [showTarget, compare, targetDays, targetError]);

  const rows = useMemo<CompareRow[] | null>(() => {
    if (!compare || !targetDays) return null;
    const spent = new Map(compare.spent);
    const tgt = new Map(targetDays.map(([d, r, v]) => [d, [r, v] as const]));
    const pnlDays = slicePnlRange(
      allDays.map((d) => [d.day, d.realized] as [string, number]),
      range,
    );
    let botSum = 0;
    let botVol = 0;
    let tgtSum = 0;
    let tgtVol = 0;
    return pnlDays.map(([day, realized]) => {
      const s = spent.get(day) ?? 0;
      const [tr, tv] = tgt.get(day) ?? [0, 0];
      botSum += realized;
      botVol += s;
      tgtSum += tr;
      tgtVol += tv;
      return {
        day,
        botDaily: s > 0 ? realized / s : null,
        tgtDaily: tv > 0 ? tr / tv : null,
        botTotal: botVol > 0 ? botSum / botVol : null,
        tgtTotal: tgtVol > 0 ? tgtSum / tgtVol : null,
        botUsd: realized,
        botVol: s,
        tgtUsd: tr,
        tgtVol: tv,
      };
    });
  }, [compare, targetDays, allDays, range]);

  const comparing = Boolean(showTarget && compare);

  function toggleSeries(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <section className="card card-pnl">
      <div className="card-head">
        <h2>{title}</h2>
        <span className="spacer" />
        {sim && sim.days.length > 0 && !comparing && (
          <label
            className="compare-toggle"
            title="The weekly review's backtest of the held-out week at this bot's gates, $1 a copy. Drawn as dotted bars; hidden on any day that already has real or paper settlements."
          >
            <input type="checkbox" checked={showSim} onChange={(e) => setShowSim(e.target.checked)} />
            Review sim
          </label>
        )}
        {compare && selected.has('all') && selected.size === 1 && (
          <label className="compare-toggle" title="Compare with the copied wallet, as return on dollars traded">
            <input type="checkbox" checked={showTarget} onChange={(e) => setShowTarget(e.target.checked)} />
            Target %
          </label>
        )}
        {showNumbers && !comparing && (
          <div className="mode-filter" role="group" aria-label="Show numbers on the P&L chart">
            <button
              type="button"
              className="mode-filter-btn"
              data-active={showPnl ? 'true' : undefined}
              aria-pressed={showPnl}
              title="Show P&L as a number above each day"
              onClick={() => setShowPnl((v) => !v)}
            >
              P&amp;L
            </button>
            {!pnlOnly && (
              <>
                <button
                  type="button"
                  className="mode-filter-btn"
                  data-active={showRoi ? 'true' : undefined}
                  aria-pressed={showRoi}
                  title="Show ROI as a number above each day"
                  onClick={() => setShowRoi((v) => !v)}
                >
                  ROI
                </button>
                <button
                  type="button"
                  className="mode-filter-btn"
                  data-active={showEntries ? 'true' : undefined}
                  aria-pressed={showEntries}
                  title="Show entry count as a number above each day"
                  onClick={() => setShowEntries((v) => !v)}
                >
                  Entries
                </button>
              </>
            )}
          </div>
        )}
        {!comparing && (
          <div className="mode-filter" role="tablist" aria-label="Chart style">
            {STYLES.map((s) => (
              <button
                key={s.id}
                type="button"
                className="mode-filter-btn"
                data-active={style === s.id ? 'true' : undefined}
                role="tab"
                aria-selected={style === s.id}
                onClick={() => setStyle(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>
        )}
        <div className="mode-filter" role="tablist" aria-label="Chart view">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              className="mode-filter-btn"
              data-active={view === v.id ? 'true' : undefined}
              role="tab"
              aria-selected={view === v.id}
              onClick={() => setView(v.id)}
            >
              {v.label}
            </button>
          ))}
        </div>
        <span className="stamp">{stamp}</span>
      </div>

      {showSeries && !comparing && (
        <div className="pnl-series-checks" role="group" aria-label="Portfolios to chart">
          <label className="pnl-series-check" title="Bot-wide total">
            <input type="checkbox" checked={selected.has('all')} onChange={() => toggleSeries('all')} />
            <span className="pnl-chart-swatch" style={{ background: SERIES_COLORS[0] }} />
            All
          </label>
          {portfolios!.map((p, i) => (
            <label key={p.id} className="pnl-series-check" title={p.label}>
              <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggleSeries(p.id)} />
              <span
                className="pnl-chart-swatch"
                style={{ background: SERIES_COLORS[(i + 1) % SERIES_COLORS.length] }}
              />
              <span className="pnl-series-check-label">{p.label}</span>
            </label>
          ))}
        </div>
      )}

      <div className="pnl-chart-panel">
        {activeSeries[0]!.days.length === 0 ? (
          <p style={{ color: 'var(--muted)', margin: 0 }}>{emptyText}</p>
        ) : comparing ? (
          rows ? (
            <CompareChart rows={rows} variant={view} targetLabel={compare!.label} />
          ) : (
            <p style={{ color: 'var(--muted)', margin: 0 }}>
              {targetError ? `Target data unavailable: ${targetError}` : 'Loading the target from Polymarket…'}
            </p>
          )
        ) : (
          <DailyBars
            series={activeSeries}
            variant={view}
            style={style}
            showPnl={showPnl}
            showRoi={showRoi && !pnlOnly}
            showEntries={showEntries && !pnlOnly}
            seriesNoun={pnlOnly ? 'wallet' : undefined}
          />
        )}
      </div>
    </section>
  );
}

function normalizeDays(days: ChartDay[] | Array<[string, number]>): ChartDay[] {
  if (days.length === 0) return [];
  const first = days[0];
  if (Array.isArray(first)) {
    return (days as Array<[string, number]>).map(([day, realized]) => ({
      day,
      realized,
      entries: 0,
      spent: 0,
    }));
  }
  return days as ChartDay[];
}
