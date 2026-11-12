import type { DailyRow, TargetRow } from '@/lib/db';
import { currentPeriod, expectationsFor, overDays, PERIOD_DAY, type TargetExpectation } from '@/lib/expected';
import { money, shortAddress, signed, tone } from '@/lib/format';
import { MarkBadge } from '../../portfolio-meta';
import type { PortfolioMetaMap } from './portfolio-shared';

const dayName = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const pct = (v: number): string => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}%`;
const range = ([lo, hi]: [number, number]): string => `${signed(lo)} … ${signed(hi)}`;

/**
 * What this bot's targets are expected to make a month, and by the next 25th,
 * from weekly review grades at each target's current min/slip - beside what
 * the bot has actually booked since the last 25th.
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
  /** Live portfolio marks, keyed by lowercased wallet. */
  meta?: PortfolioMetaMap;
}) {
  const exp = await expectationsFor(bot, targets);
  const markOf = (wallet: string) => meta?.[wallet.toLowerCase()]?.mark;
  const period = currentPeriod(daily);
  const { total } = exp;
  const toEnd = overDays(total.profit, period.left);
  const toNow = overDays(total.profit, period.elapsed);
  const projected = period.realized + toEnd;
  const newest = exp.targets.reduce<TargetExpectation | null>(
    (a, t) => (t.known && t.generatedAt && (!a || t.generatedAt > a.generatedAt!) ? t : a),
    null,
  );
  const known = exp.targets.filter((t) => t.known).length;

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
              <div className="k">Per month</div>
              <div className={`v ${known ? tone(total.profit) : ''}`}>{known ? signed(total.profit) : '—'}</div>
              <div className="s">
                {known ? (
                  <>
                    {Math.round(total.entries)} entries · {money(total.stake)} staked
                    <br />
                    95% {range(total.range)}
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
                    ~{Math.round(overDays(total.entries, period.left))} entries · 95%{' '}
                    {range([overDays(total.range[0], period.left), overDays(total.range[1], period.left)])}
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
                  <th className="r exp-entries">Entries/mo</th>
                  <th className="r">ROI (95%)</th>
                  <th className="r">Size</th>
                  <th className="r">$/month</th>
                  <th className="r">To {dayName(period.end)}</th>
                </tr>
              </thead>
              <tbody>
                {exp.targets.map((t) =>
                  t.known && t.profit !== null && t.roi !== null && t.ci !== null && t.perMonth !== null ? (
                    <tr key={t.wallet}>
                      <td>
                        {markOf(t.wallet) != null ? (
                          <>
                            <MarkBadge mark={markOf(t.wallet)!} />{' '}
                          </>
                        ) : null}
                        {t.name}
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
                      <td className="r">{money(t.sizeUsd)}</td>
                      <td className={`r ${tone(t.profit)}`} title={`95% ${range(t.range!)}`}>
                        {signed(t.profit)}
                      </td>
                      <td className={`r ${tone(t.profit)}`}>{signed(overDays(t.profit, period.left))}</td>
                    </tr>
                  ) : (
                    <tr key={t.wallet} className="exp-unknown">
                      <td>
                        {markOf(t.wallet) != null ? (
                          <>
                            <MarkBadge mark={markOf(t.wallet)!} />{' '}
                          </>
                        ) : null}
                        {t.name}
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
                      <td className="r">{money(t.sizeUsd)}</td>
                      <td className="r faint">—</td>
                      <td className="r faint">—</td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
          <p className="faint card-note">
            Copies a month × ROI × copy size from a weekly report row at each target&apos;s current min / slip (live
            grade, else paper twin, else the report&apos;s suggested gates after a REGATE). Size alone differs from
            paper ($1). Totals sum known rows only. Periods run from the {PERIOD_DAY}th to the {PERIOD_DAY}th, JST.
            {exp.ungraded.length > 0 &&
              ` Marked (no matching report grade): ${exp.ungraded.map((w) => targets.find((t) => t.wallet === w)?.name ?? shortAddress(w)).join(', ')}.`}
          </p>
        </>
      )}
    </section>
  );
}
