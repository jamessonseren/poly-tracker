import type { BotRow, ClosedRecord, DailyRow } from './db';
import { emptyClosedRecord } from './db';
import type { PnlRange } from './range';
import { rangeStartDay } from './range';

/** Per-bot figures for the selected performance window. */
export interface PeriodStats {
  realized: number;
  staked: number;
  wins: number;
  losses: number;
  maxDrawdown: number;
}

export function emptyPeriodStats(): PeriodStats {
  return { realized: 0, staked: 0, wins: 0, losses: 0, maxDrawdown: 0 };
}

/** Daily rows whose JST day falls inside the range. */
export function filterDailyByRange(daily: DailyRow[], range: PnlRange): DailyRow[] {
  const start = rangeStartDay(range);
  if (!start) return daily;
  return daily.filter((d) => d.day >= start);
}

/**
 * Build period stats: realised from bot_daily (matches the chart; for `all`
 * uses bot_state.realized), win/loss/MDD/staked from range-filtered closes.
 */
export function buildPeriodStats(
  bots: BotRow[],
  daily: DailyRow[],
  records: Map<number, ClosedRecord>,
  range: PnlRange,
): Map<number, PeriodStats> {
  const out = new Map<number, PeriodStats>();
  for (const b of bots) {
    const rec = records.get(b.bot) ?? emptyClosedRecord();
    out.set(b.bot, {
      realized: 0,
      staked: Number(rec.staked) || 0,
      wins: rec.wins,
      losses: rec.losses,
      maxDrawdown: Number(rec.maxDrawdown) || 0,
    });
  }

  if (range === 'all') {
    for (const b of bots) {
      const prev = out.get(b.bot) ?? emptyPeriodStats();
      out.set(b.bot, { ...prev, realized: Number(b.realized) || 0 });
    }
    return out;
  }

  for (const d of filterDailyByRange(daily, range)) {
    const prev = out.get(d.bot) ?? emptyPeriodStats();
    out.set(d.bot, {
      ...prev,
      realized: prev.realized + Number(d.realized),
    });
  }
  return out;
}

export function sumPeriodRealized(
  stats: Map<number, PeriodStats>,
  bots: Array<{ bot: number }>,
): number {
  return bots.reduce((s, b) => s + (stats.get(b.bot)?.realized ?? 0), 0);
}
