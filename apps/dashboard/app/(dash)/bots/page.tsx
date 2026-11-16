import type { Metadata } from 'next';
import Link from 'next/link';
import { getBots, getSettledDays, type BotRow, type SettledDay } from '@/lib/db';
import { categoryOf, CATEGORY_SHORT, type BotCategory } from '@/lib/category';
import {
  expectedFor,
  lastDays,
  MIN_ROI_ENTRIES,
  oneDay,
  shortSigned,
  wholeRun,
  windowRoi,
  type Expected,
  type Window,
} from '@/lib/fleet';
import { pct, runningDays, runningDaysLabel, signed, tone } from '@/lib/format';
import { getRegistry, type Registry } from '@/lib/registry';
import { getReview, listReviews, type ReviewRun } from '@/lib/reviews';
import { categoryName, tabTitle } from '@/lib/title';
import { SlotLabel } from '../slot-label';
import { SparkLine } from '../sparkline';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

type Dir = 'asc' | 'desc';

/** Paper bots only. The filter opens on esports, the biggest block. */
const CATS: { key: 'all' | 'es' | 'sp' | 'we'; label: string; category: BotCategory | null }[] = [
  { key: 'all', label: 'All', category: null },
  { key: 'es', label: CATEGORY_SHORT.esports, category: 'esports' },
  { key: 'sp', label: CATEGORY_SHORT.sports, category: 'sports' },
  { key: 'we', label: CATEGORY_SHORT.weather, category: 'weather' },
];
type Cat = (typeof CATS)[number]['key'];
const DEFAULT_CAT: Cat = 'es';

/** Retired bots keep their book but no longer trade, so they sit behind a filter. */
const VIEWS = [
  { key: 'current', label: 'Current' },
  { key: 'retired', label: 'Retired' },
] as const;
type View = (typeof VIEWS)[number]['key'];

/** Widths are shares of the table, so it fits whatever the window (see globals.css). */
const COLUMNS = {
  bot: { label: 'Bot', width: 20, first: 'asc', right: false, title: 'Slot, label, status, and the live bot this wallet is a target of' },
  gate: { label: 'Gate', width: 6, first: 'desc', right: true, title: 'Minimum copied fill in dollars / slippage limit in cents' },
  run: { label: 'Run', width: 4, first: 'desc', right: true, title: 'Days since the run started' },
  d1: { label: 'Today', width: 6, first: 'desc', right: true, title: 'P&L / positions settled today (JST)' },
  d2: { label: 'Yest.', width: 6, first: 'desc', right: true, title: 'P&L / positions settled yesterday (JST)' },
  d3: { label: '-2D', width: 6, first: 'desc', right: true, title: 'P&L / positions settled two days ago (JST)' },
  d7: { label: '7D', width: 7.5, first: 'desc', right: true, title: 'P&L / positions settled in the last 7 days' },
  d14: { label: '14D', width: 7.5, first: 'desc', right: true, title: 'P&L / positions settled in the last 14 days' },
  d30: { label: '30D', width: 7.5, first: 'desc', right: true, title: 'P&L / positions settled in the last 30 days' },
  all: { label: 'All', width: 7.5, first: 'desc', right: true, title: 'P&L / positions settled in this run' },
  roi: { label: 'ROI', width: 6, first: 'desc', right: true, title: 'Settled P&L / what those positions cost: this run, and the last 30 days under it. Dim under 30 settled positions' },
  open: { label: 'Open', width: 6, first: 'desc', right: true, title: 'Open positions, and their unrealised P&L' },
  exp: { label: 'Exp', width: 10, first: 'desc', right: true, title: 'Expected per month from the latest review: P&L / entries, then ROI and grade' },
} as const satisfies Record<string, { label: string; width: number; first: Dir; right: boolean; title: string }>;
type Sort = keyof typeof COLUMNS;
const COLUMN_KEYS = Object.keys(COLUMNS) as Sort[];
/**
 * Money columns: the profit line follows the sort on one of these, and
 * whole-run P&L otherwise (a slot number or a gate has no profit edge).
 */
const MONEY_SORTS = new Set<Sort>(['d1', 'd2', 'd3', 'd7', 'd14', 'd30', 'all', 'roi', 'exp']);
/** The first line goes under this many rows. */
const TOP_N = 10;

const STATUS_PILL: Record<string, string> = { active: 'on', paused: 'off', retired: 'off' };

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ cat?: string; view?: string }>;
}): Promise<Metadata> {
  const sp = await searchParams;
  const cat: Cat = CATS.find((c) => c.key === sp.cat)?.key ?? DEFAULT_CAT;
  const category = CATS.find((c) => c.key === cat)?.category ?? null;
  return { title: tabTitle('Bots', categoryName(category), sp.view === 'retired' && 'Retired') };
}

export default async function BotsPage({
  searchParams,
}: {
  searchParams: Promise<{ cat?: string; view?: string; sort?: string; dir?: string }>;
}) {
  const sp = await searchParams;
  const cat: Cat = CATS.find((c) => c.key === sp.cat)?.key ?? DEFAULT_CAT;
  const view: View = sp.view === 'retired' ? 'retired' : 'current';
  const sort: Sort = sp.sort && sp.sort in COLUMNS ? (sp.sort as Sort) : 'bot';
  const dir: Dir = sp.dir === 'asc' || sp.dir === 'desc' ? sp.dir : COLUMNS[sort].first;

  let bots: BotRow[] = [];
  let settled: SettledDay[] = [];
  let reg: Registry | null = null;
  let review: ReviewRun | null = null;
  let error: string | null = null;
  try {
    const [b, s, r, list] = await Promise.all([getBots(), getSettledDays(), getRegistry(), listReviews()]);
    bots = b.filter((x) => x.paper);
    settled = s;
    reg = r;
    review = list[0] ? await getReview(list[0].id) : null;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  if (error) {
    return (
      <div className="card">
        <div className="empty">
          <p>Could not reach the database.</p>
          <p className="mono" style={{ fontSize: 12, color: 'var(--faint)' }}>{error}</p>
        </div>
      </div>
    );
  }

  const auto = new Map((reg?.autoBots ?? []).map((a) => [a.id, a]));
  const statusOf = (b: BotRow): string => auto.get(b.bot)?.status ?? (b.enabled ? 'active' : 'paused');

  // Which live bots already copy a wallet, so a paper twin shows it has graduated -
  // in the twin's own category: a wallet's live esports portfolio does not make
  // its S- bot graduated. A legacy target (no category) counts for every twin.
  const liveOf = new Map<string, { bot: number; paused: boolean; category: string | null }[]>();
  for (const lb of reg?.live ?? []) {
    for (const t of lb.targets) {
      const w = t.wallet.toLowerCase();
      liveOf.set(w, [...(liveOf.get(w) ?? []), { bot: lb.bot, paused: !!t.paused, category: t.category ?? null }]);
    }
  }

  const byBot = new Map<number, SettledDay[]>();
  for (const r of settled) byBot.set(r.bot, [...(byBot.get(r.bot) ?? []), r]);

  const category = CATS.find((c) => c.key === cat)?.category ?? null;
  const inCat = bots.filter((b) => !category || categoryOf(b.bot) === category);
  const retiredCount = inCat.filter((b) => statusOf(b) === 'retired').length;

  const sign = dir === 'asc' ? 1 : -1;
  const rows = inCat
    .filter((b) => (statusOf(b) === 'retired') === (view === 'retired'))
    .map((b) => {
      const days = byBot.get(b.bot) ?? [];
      const a = auto.get(b.bot);
      const gates = {
        minCopyUsd: Number(a?.minCopyUsd ?? b.min_copy_usd),
        maxSlippageCents: Number(a?.maxSlippageCents ?? b.max_slippage_cents),
      };
      const w = {
        d1: oneDay(days, 0),
        d2: oneDay(days, 1),
        d3: oneDay(days, 2),
        d7: lastDays(days, 7),
        d14: lastDays(days, 14),
        d30: lastDays(days, 30),
        all: wholeRun(days, b.run_started_at),
      };
      const expected = expectedFor(b, gates, review);
      const v: Record<Sort, number> = {
        bot: b.bot,
        gate: gates.minCopyUsd,
        run: runningDays(b.run_started_at) ?? NaN,
        d1: w.d1.pnl,
        d2: w.d2.pnl,
        d3: w.d3.pnl,
        d7: w.d7.pnl,
        d14: w.d14.pnl,
        d30: w.d30.pnl,
        all: w.all.pnl,
        roi: windowRoi(w.all) ?? NaN,
        open: Number(b.open_positions),
        exp: expected?.monthlyUsd ?? NaN,
      };
      return { b, gates, w, expected, v: v[sort], profit: MONEY_SORTS.has(sort) ? v[sort] : w.all.pnl };
    })
    .sort((x, y) => {
      // Ties keep slot order; a bot with no figure goes last either way.
      const fx = Number.isFinite(x.v);
      const fy = Number.isFinite(y.v);
      if (fx !== fy) return fx ? -1 : 1;
      return (fx ? sign * (x.v - y.v) : 0) || x.b.bot - y.b.bot;
    });
  // Two plain lines that move with the sort: under the top 10, and where the
  // leading run of bots making money ends.
  const firstLoser = rows.findIndex((r) => !(r.profit > 0));
  const profitLine = firstLoser > 0 ? firstLoser : -1;
  const lineClass = (i: number) =>
    [i === TOP_N ? 'line-top' : '', i === profitLine ? 'line-profit' : ''].filter(Boolean).join(' ') || undefined;

  const href = (next: { cat?: Cat; view?: View; sort?: Sort; dir?: Dir }): string => {
    const q = new URLSearchParams();
    const c = next.cat ?? cat;
    const vw = next.view ?? view;
    const so = next.sort ?? sort;
    const di = next.dir ?? dir;
    if (c !== DEFAULT_CAT) q.set('cat', c);
    if (vw !== 'current') q.set('view', vw);
    if (so !== 'bot' || di !== COLUMNS.bot.first) {
      q.set('sort', so);
      q.set('dir', di);
    }
    const qs = q.toString();
    return qs ? `/bots?${qs}` : '/bots';
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Bots</h1>
          <p className="sub">
            {rows.length} paper bot{rows.length === 1 ? '' : 's'} · P&amp;L / positions settled in each window, by JST day
            {review ? ` · expected per month from review ${review.id}` : ''}
          </p>
        </div>
        <div className="page-head-filters">
          <nav className="mode-filter" aria-label="Status">
            {VIEWS.map((o) => (
              <Link
                key={o.key}
                className="mode-filter-btn"
                data-active={view === o.key ? 'true' : undefined}
                href={href({ view: o.key })}
                scroll={false}
              >
                {o.label}
                {o.key === 'retired' ? ` ${retiredCount}` : ''}
              </Link>
            ))}
          </nav>
          <nav className="mode-filter" aria-label="Category">
            {CATS.map((o) => (
              <Link
                key={o.key}
                className="mode-filter-btn"
                data-active={cat === o.key ? 'true' : undefined}
                href={href({ cat: o.key })}
                scroll={false}
              >
                {o.label}
              </Link>
            ))}
          </nav>
        </div>
      </div>

      <section className="card">
        <table className="fleet-table">
          <colgroup>
            {COLUMN_KEYS.map((k) => (
              <col key={k} className={`fleet-col-${k}`} style={{ width: `${COLUMNS[k].width}%` }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {COLUMN_KEYS.map((k) => {
                const col = COLUMNS[k];
                const on = sort === k;
                const next: Dir = on ? (dir === 'asc' ? 'desc' : 'asc') : col.first;
                return (
                  <th
                    key={k}
                    className={col.right ? 'r' : undefined}
                    title={col.title}
                    aria-sort={on ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  >
                    <Link className="th-sort" data-active={on} href={href({ sort: k, dir: next })} scroll={false}>
                      {col.label}
                      <span className="th-sort-arrow">{on ? (dir === 'asc' ? '▲' : '▼') : '↕'}</span>
                    </Link>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={COLUMN_KEYS.length} className="empty-inline">
                  No paper bots match this filter.
                </td>
              </tr>
            ) : (
              rows.map(({ b, gates, w, expected }, i) => {
                const status = statusOf(b);
                const live = b.wallets
                  .flatMap((x) => liveOf.get(x.toLowerCase()) ?? [])
                  .filter((l) => l.category === null || l.category === categoryOf(b.bot));
                const unreal = Number(b.unrealized);
                const pending = b.deferred.length;
                return (
                  <tr key={b.bot} className={lineClass(i)}>
                    <td className="fleet-bot">
                      <Link className="fleet-name" href={`/bots/${b.bot}`} title={b.label}>
                        <SlotLabel slot={b.bot} label={b.label} />
                      </Link>
                      <span className="fleet-tags">
                        <span className={`pill ${STATUS_PILL[status] ?? 'off'}`}>{status}</span>
                        {[...new Map(live.map((l) => [l.bot, l])).values()].map((l) => (
                          <span
                            key={l.bot}
                            className={`pill ${l.paused ? 'paused' : 'copying'}`}
                            title={l.paused ? `Target of live bot ${l.bot}, paused there` : `Target of live bot ${l.bot}`}
                          >
                            {l.paused ? 'live paused' : 'live'} · {l.bot}
                          </span>
                        ))}
                      </span>
                    </td>
                    <GateCell b={b} gates={gates} />
                    <td className="r n" data-label="Run">{runningDaysLabel(b.run_started_at)}</td>
                    <PnlCell label="Today" w={w.d1} />
                    <PnlCell label="Yest." w={w.d2} />
                    <PnlCell label="-2D" w={w.d3} />
                    <PnlCell label="7D" w={w.d7} chart={`${b.bot}-7`} />
                    <PnlCell label="14D" w={w.d14} chart={`${b.bot}-14`} />
                    <PnlCell label="30D" w={w.d30} chart={`${b.bot}-30`} />
                    <PnlCell label="All" w={w.all} chart={`${b.bot}-all`} />
                    <RoiCell all={w.all} d30={w.d30} />
                    <td
                      className="r n"
                      data-label="Open"
                      title={pending > 0 ? `${pending} more queued until near kickoff` : undefined}
                    >
                      {b.open_positions}
                      {pending > 0 ? <span className="fleet-n"> +{pending}</span> : null}
                      <span className="cell-sub">
                        <span className={tone(unreal)}>{shortSigned(unreal)}</span>
                      </span>
                    </td>
                    <ExpectedCell expected={expected} size={Number(b.size_usd)} />
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </section>
    </>
  );
}

/** min/slip; a bot whose targets carry their own gates cannot show just one pair. */
function GateCell({ b, gates }: { b: BotRow; gates: { minCopyUsd: number; maxSlippageCents: number } }) {
  const custom = b.targets.filter((t) => t.gates?.custom);
  if (custom.length > 0) {
    const list = custom
      .map((t) => `${t.name ?? t.wallet}${t.category ? ` (${t.category})` : ''}: ${t.gates!.minCopyUsd}/${t.gates!.maxSlippageCents}`)
      .join('\n');
    return (
      <td className="r n faint" data-label="Gate" title={list}>
        per target
      </td>
    );
  }
  return (
    <td className="r n" data-label="Gate" title={`Minimum fill $${gates.minCopyUsd}, slippage ${gates.maxSlippageCents}¢`}>
      {gates.minCopyUsd}/{gates.maxSlippageCents}
    </td>
  );
}

function PnlCell({ label, w, chart }: { label: string; w: Window; chart?: string }) {
  const none = w.entries === 0 && w.pnl === 0;
  return (
    <td
      className="r n fleet-pnl"
      data-label={label}
      title={`${label}: ${signed(w.pnl)} on ${w.entries} settled position${w.entries === 1 ? '' : 's'}`}
    >
      {none ? (
        <span className="faint">—</span>
      ) : (
        <>
          <span className={tone(w.pnl)}>{shortSigned(w.pnl)}</span>
          <wbr />
          <span className="fleet-n">/{w.entries}</span>
        </>
      )}
      {chart ? <SparkLine id={`fleet-${chart}`} days={w.days} label={label} width={72} height={20} /> : null}
    </td>
  );
}

/** Whole run on top, last 30 days under it - the window the review grades over, so it lines up with Exp. */
function RoiCell({ all, d30 }: { all: Window; d30: Window }) {
  const part = (w: Window) => {
    const roi = windowRoi(w);
    if (roi === null) return <span className="faint">—</span>;
    // A handful of settled bets swings ROI wildly; dim it below the promotion bar's sample.
    return <span className={w.entries < MIN_ROI_ENTRIES ? 'faint' : tone(roi)}>{pct(roi)}</span>;
  };
  const title = (label: string, w: Window) =>
    `${label}: ${signed(w.pnl)} on $${w.staked.toFixed(2)} staked across ${w.entries} settled position${w.entries === 1 ? '' : 's'}`;
  return (
    <td className="r n" data-label="ROI" title={`${title('This run', all)}\n${title('Last 30 days', d30)}`}>
      {part(all)}
      <span className="cell-sub">30D {part(d30)}</span>
    </td>
  );
}

function ExpectedCell({ expected, size }: { expected: Expected | null; size: number }) {
  if (!expected) {
    return (
      <td className="r n fleet-wide faint" data-label="Exp" title="Not graded in the latest review">
        —
      </td>
    );
  }
  const title =
    `Per month, from the latest review at 3 s copy speed: P&L at a $${size} stake / entries; ROI, which no stake changes` +
    (expected.ci ? ` (95% range ${pct(expected.ci[0], 0)} to ${pct(expected.ci[1], 0)})` : '') +
    (expected.letter ? `; grade ${expected.letter}` : '');
  return (
    <td className="r n fleet-wide fleet-pnl" data-label="Exp" title={title}>
      <span className={tone(expected.monthlyUsd)}>{shortSigned(expected.monthlyUsd)}</span>
      <wbr />
      <span className="fleet-n">/{Math.round(expected.perMonth)}</span>
      <span className="cell-sub">
        <span className={tone(expected.roi)}>{pct(expected.roi)}</span>
        {expected.letter ? ` · ${expected.letter}` : ''}
      </span>
    </td>
  );
}
