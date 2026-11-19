import { getBotTargetDaily } from '@/lib/db';
import type { DailyRow, TargetRow } from '@/lib/db';
import { currentPeriod, expectationsFor, overDays, PERIOD_DAY, type TargetExpectation } from '@/lib/expected';
import { money, shortAddress, signed, tone } from '@/lib/format';
import { FILL_DAYS, PAPER_CLOSED } from '@/lib/realistic';
import { keyOf, portfolioResolver } from '@/lib/portfolio-key';
import { MarkBadge } from '../../portfolio-meta';
import { PortfolioCat } from '../../slot-label';
import type { PortfolioMetaMap } from './portfolio-shared';

const dayName = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const pct = (v: number): string => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}%`;
const range = ([lo, hi]: [number, number]): string => `${signed(lo)} … ${signed(hi)}`;
/** How a row's realistic figure was cut, for its tooltip. */
const realTitle = (t: TargetExpectation): string => {
  const r = t.realistic;
  if (!r) return '';
  const roi = r.roiBasis === 'paper' ? `paper twin ROI ${pct(r.roi)}` : `grade's lower 95% bound ${pct(r.roi)} (twin < ${PAPER_CLOSED} closed)`;
  const fill = r.fillBasis === 'paper' ? `${Math.round(r.fill * 100)}% of graded entries (twin's pace)` : `all graded entries (no twin with ${FILL_DAYS}+ days)`;
  return `${roi} · ${fill} · ~${Math.round(r.perMonth)} entries/mo`;
};

/**
 * What this bot's targets are expected to make a month, and by the next 25th,
 * from weekly review grades at each target's current min/slip - beside what
 * the bot has actually booked since the last 25th. A paused target still shows
 * its grade in the table but is left out of Per month / Until totals.
 */
export async function ExpectedProfit({
  bot,
  targets,
  daily,
  meta,
}: {
  bot: number;
  targets: TargetRow[];
  daily: DailyRow[];
  /** Live portfolio marks (+ pause), keyed by portfolio key (lib/portfolio-key.ts). */
  meta?: PortfolioMetaMap;
}) {
  const [exp, targetDaily] = await Promise.all([expectationsFor(bot, targets), getBotTargetDaily(bot).catch(() => [])]);
  const markOf = (key: string) => meta?.[key]?.mark;
  const pausedOf = (key: string) => meta?.[key]?.paused === true;
  const period = currentPeriod(daily);
  // Realised this 25th→25th period, per portfolio (JST days): a wallet's sports
  // lots count toward its sports portfolio only.
  const resolve = portfolioResolver(targets.map(keyOf));
  const currentByKey = new Map<string, number>();
  for (const r of targetDaily) {
    if (r.day < period.start || r.day >= period.end) continue;
    const k = resolve(r.wallet, r.category);
    if (!k) continue;
    currentByKey.set(k, (currentByKey.get(k) ?? 0) + r.realized);
  }
  // Row still shows each paused target's grade (ROI, $/mo, …); tiles omit them.
  const knownRows = exp.targets.filter((t) => t.known && t.profit !== null);
  const activeRows = knownRows.filter((t) => !pausedOf(t.key));
  const totalProfit = activeRows.reduce((a, t) => a + (t.profit ?? 0), 0);
  const totalEntries = activeRows.reduce((a, t) => a + (t.perMonth ?? 0), 0);
  const totalStake = activeRows.reduce((a, t) => a + (t.stake ?? 0), 0);
  const totalRange: [number, number] = activeRows.reduce(
    (a, t) => {
      if (!t.range) return a;
      return [a[0] + t.range[0], a[1] + t.range[1]] as [number, number];
    },
    [0, 0] as [number, number],
  );
  // The headline and the projections use the realistic figure (lib/realistic.ts):
  // grade × size alone read thousands a month on 101 while it booked -$116.
  const totalReal = activeRows.reduce((a, t) => a + (t.realistic?.profit ?? 0), 0);
  const totalRealEntries = activeRows.reduce((a, t) => a + (t.realistic?.perMonth ?? 0), 0);
  const known = knownRows.length;
  const toEnd = overDays(totalReal, period.left);
  const toNow = overDays(totalReal, period.elapsed);
  const projected = period.realized + toEnd;
  const newest = exp.targets.reduce<TargetExpectation | null>(
    (a, t) => (t.known && t.generatedAt && (!a || t.generatedAt > a.generatedAt!) ? t : a),
    null,
  );

  return (
    <section className="card expected">
      <div className="card-head">
        <h2>Expected profit</h2>
        <span className="spacer" />
        <span className="stamp" title="analyze-targets at 3 s copy delay, $1 flat, net of fees - scaled to each target's copy size">
          {newest ? `grade: review ${newest.reviewId} · 3 s · net of fees` : 'no matching grade'}
        </span>
      </div>
      {exp.targets.length === 0 ? (
        <div className="empty-inline">No followed targets on this bot.</div>
      ) : (
        <>
          <div className="exp-tiles">
            <div className="exp-tile">
              <div className="k" title="Grade cut to the paper twin: its ROI once it has 30 closed (else the grade's lower 95% bound) × its share of the graded entries">
                Per month · realistic
              </div>
              <div className={`v ${known ? tone(totalReal) : ''}`}>{known ? signed(totalReal) : '—'}</div>
              <div className="s">
                {known ? (
                  <>
                    ~{Math.round(totalRealEntries)} entries · grade says{' '}
                    <span className={tone(totalProfit)}>{signed(totalProfit)}</span>
                    <br />
                    grade: {Math.round(totalEntries)} entries · {money(totalStake)} staked · 95% {range(totalRange)}
                    {exp.ungraded.length > 0 ? ` · ${exp.ungraded.length} marked` : ''}
                  </>
                ) : (
                  'no target has a matching report grade'
                )}
              </div>
            </div>
            <div className="exp-tile">
              <div className="k">
                Until {dayName(period.end)} · {period.left.toFixed(1)} days
              </div>
              <div className={`v ${known ? tone(toEnd) : ''}`}>{known ? signed(toEnd) : '—'}</div>
              <div className="s">
                {known ? (
                  <>
                    ~{Math.round(overDays(totalRealEntries, period.left))} entries · grade{' '}
                    {signed(overDays(totalProfit, period.left))}
                  </>
                ) : (
                  '—'
                )}
              </div>
            </div>
            <div className="exp-tile">
              <div className="k">
                {dayName(period.start)} → {dayName(period.end)} so far
              </div>
              <div className={`v ${tone(period.realized)}`}>{signed(period.realized)}</div>
              <div className="s">
                realised · {period.entries} entries
                {known ? (
                  <>
                    {' '}
                    · expected by now {signed(toNow)}
                    <br />
                    projected to the {PERIOD_DAY}th <b className={tone(projected)}>{signed(projected)}</b>
                  </>
                ) : (
                  <>
                    <br />
                    expected projection needs matching grades
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="scroll">
            <table className="exp-table">
              <thead>
                <tr>
                  <th>Target</th>
                  <th className="exp-grade">Grade</th>
                  <th className="r exp-entries">Ent/mo</th>
                  <th className="r">ROI (95%)</th>
                  <th className="r exp-num" title="USD per copy">
                    Size
                  </th>
                  <th className="r exp-num" title="Grade: expected P&L per 30 days at this size (an upper bound)">
                    Grade $/mo
                  </th>
                  <th
                    className="r exp-num"
                    title="Realistic: the grade cut to the paper twin's ROI (30+ closed, else the grade's lower 95% bound) and its share of the graded entries"
                  >
                    Real $/mo
                  </th>
                  <th
                    className="r exp-num"
                    title={`Realistic, from now until the next ${PERIOD_DAY}th (settlement day each month, JST)`}
                  >
                    To 25th
                  </th>
                  <th
                    className="r exp-num"
                    title={`Realised P&L this period (${dayName(period.start)} → ${dayName(period.end)}, JST)`}
                  >
                    Now
                  </th>
                </tr>
              </thead>
              <tbody>
                {exp.targets.map((t) => {
                  const paused = pausedOf(t.key);
                  const current = currentByKey.get(t.key) ?? 0;
                  if (t.known && t.profit !== null && t.roi !== null && t.ci !== null && t.perMonth !== null) {
                    const profit = t.profit;
                    const real = t.realistic?.profit ?? 0;
                    return (
                      <tr key={t.key} className={paused ? 'exp-paused' : undefined}>
                        <td>
                          {markOf(t.key) != null && markOf(t.key)! > 0 ? (
                            <>
                              <MarkBadge mark={markOf(t.key)!} />{' '}
                            </>
                          ) : null}
                          {t.name} <PortfolioCat category={t.category} />
                          {paused ? (
                            <span className="pill paused" title="Paused — not buying; omitted from Per month totals">
                              {' '}
                              paused
                            </span>
                          ) : null}
                        </td>
                        <td className="exp-grade">
                          {t.letter ?? '—'}
                          {t.source === 'paper' ? (
                            <span className="faint" title={`Paper twin grade from review ${t.reviewId}`}>
                              {' '}
                              paper
                            </span>
                          ) : null}
                          {t.source === 'suggested' ? (
                            <span className="faint" title={`Suggested (90% rule) row from review ${t.reviewId}`}>
                              {' '}
                              suggested
                            </span>
                          ) : null}
                        </td>
                        <td className="r exp-entries">{t.perMonth.toFixed(0)}</td>
                        <td className="r" title={`95% ${pct(t.ci[0])} … ${pct(t.ci[1])}`}>
                          <span className={tone(t.roi)}>{pct(t.roi)}</span>{' '}
                          <span className="faint">
                            ({pct(t.ci[0])}…{pct(t.ci[1])})
                          </span>
                        </td>
                        <td className="r exp-num">{money(t.sizeUsd)}</td>
                        <td
                          className={`r exp-num ${tone(profit)}`}
                          title={paused ? `Paused — not in Per month totals · 95% ${range(t.range!)}` : `95% ${range(t.range!)}`}
                        >
                          {signed(profit)}
                        </td>
                        <td className={`r exp-num ${tone(real)}`} title={realTitle(t)}>
                          {signed(real)}
                        </td>
                        <td className={`r exp-num ${tone(real)}`}>{signed(overDays(real, period.left))}</td>
                        <td className={`r exp-num ${tone(current)}`}>{signed(current)}</td>
                      </tr>
                    );
                  }
                  return (
                    <tr key={t.key} className={`exp-unknown${paused ? ' exp-paused' : ''}`}>
                      <td>
                        {markOf(t.key) != null && markOf(t.key)! > 0 ? (
                          <>
                            <MarkBadge mark={markOf(t.key)!} />{' '}
                          </>
                        ) : null}
                        {t.name} <PortfolioCat category={t.category} />
                        {paused ? <span className="pill paused"> paused</span> : null}
                        <span
                          className="exp-flag"
                          title={`Runs at min $${t.current.minUsd} / ${t.current.cap}¢, but no kept review graded those gates. Change came outside a report, or the next review has not run yet.`}
                        >
                          {' '}
                          no matching grade
                        </span>
                      </td>
                      <td className="faint exp-grade">—</td>
                      <td className="r faint exp-entries">—</td>
                      <td className="r faint">—</td>
                      <td className="r exp-num">{money(t.sizeUsd)}</td>
                      <td className="r faint exp-num">—</td>
                      <td className="r faint exp-num">—</td>
                      <td className="r faint exp-num">—</td>
                      <td className={`r exp-num ${tone(current)}`}>{signed(current)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="faint card-note">
            <b>Grade</b>: copies a month × ROI × copy size from a weekly report row at each target&apos;s current min /
            slip (live grade, else paper twin, else the report&apos;s suggested gates after a REGATE) - an upper bound.{' '}
            <b>Real</b>: the same, with the ROI cut to the paper twin&apos;s once it has {PAPER_CLOSED} closed (before
            that the grade&apos;s lower 95% bound) and the copies cut to the twin&apos;s pace once it has run{' '}
            {FILL_DAYS} days. The tiles and To 25th use Real. Size alone differs from paper ($1). Paused targets still show their grade; they are left out of Per month / Until totals.{' '}
            <b>Now</b> is realised this period (
            {dayName(period.start)} → {dayName(period.end)}, JST). Periods run from the {PERIOD_DAY}th to the{' '}
            {PERIOD_DAY}th.
            {exp.ungraded.length > 0 &&
              ` Marked (no matching report grade): ${exp.ungraded
                .map((k) => {
                  const t = targets.find((x) => keyOf(x) === k);
                  const name = t?.name ?? shortAddress(k.split(':')[0]!);
                  return t?.category ? `${name} (${t.category})` : name;
                })
                .join(', ')}.`}
          </p>
        </>
      )}
    </section>
  );
}
