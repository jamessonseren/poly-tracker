import { calendarDay } from './format';

export const RECENT_DAYS = 30;

/**
 * bot → realised P&L per day for the last 30 JST days, oldest first, today
 * last. A day with nothing settled is 0, so every sparkline has the same span.
 * Used by the 7d / 30d sparklines on Overview (list view) and Pipeline → Paper bots.
 */
export function recentDays(rows: { bot: number; day: string; realized: number | string }[]): Map<number, number[]> {
  const keys = Array.from({ length: RECENT_DAYS }, (_, i) =>
    calendarDay(Date.now() - (RECENT_DAYS - 1 - i) * 86_400_000),
  );
  const index = new Map(keys.map((k, i) => [k, i]));
  const out = new Map<number, number[]>();
  for (const r of rows) {
    const i = index.get(r.day);
    if (i === undefined) continue;
    let days = out.get(r.bot);
    if (!days) out.set(r.bot, (days = new Array<number>(RECENT_DAYS).fill(0)));
    days[i]! += Number(r.realized);
  }
  return out;
}
