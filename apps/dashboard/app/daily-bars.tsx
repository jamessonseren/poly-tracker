import { dayLabel, signed } from '@/lib/format';

/**
 * Daily realised P&L as a zero-centred bar strip.
 *
 * Zero-centred rather than stacked from the bottom, because a losing day is not
 * a small winning day — the axis has to make the sign visible at a glance. Bars
 * are scaled against the largest absolute day so a flat week still reads.
 */
export function DailyBars({ days }: { days: Array<[string, number]> }) {
  const max = Math.max(...days.map(([, v]) => Math.abs(v)), 0.01);

  const first = dayLabel(days[0]![0]);
  const last = dayLabel(days.at(-1)![0]);

  return (
    <div className="bar-chart" role="img" aria-label={`Daily realised profit and loss for the last ${days.length} days`}>
      <div className="bars">
        {days.map(([day, v]) => {
          const h = (Math.abs(v) / max) * 50;
          const t = v > 0.0001 ? 'up' : v < -0.0001 ? 'down' : 'flat';
          return (
            <div className="bar-col" key={day} title={`${day}  ${signed(v)}`}>
              <div className="mid" style={{ bottom: '50%' }} />
              <div
                className={`bar ${t}`}
                style={{
                  height: `${Math.max(h, 1)}%`,
                  marginBottom: v >= 0 ? '50%' : `calc(50% - ${Math.max(h, 1)}%)`,
                }}
              />
            </div>
          );
        })}
      </div>
      <div className="bar-axis">
        <span className="bar-axis-label bar-axis-start">{first}</span>
        <span className="bar-axis-label bar-axis-end">{last}</span>
      </div>
    </div>
  );
}
