/**
 * Wall-clock rendering for alerts and logs.
 *
 * One process-wide zone, set once from config at startup. Timestamps are
 * always stored and compared as unix ms for trading logic - the zone decides
 * how they are shown, and where "today" begins for daily spend / P&L buckets.
 */

const DEFAULT_TIMEZONE = 'Asia/Tokyo';

interface Formatters {
  /** Alert stamps: date + hh:mm + zone. */
  stamp: Intl.DateTimeFormat;
  /** Log lines: date + hh:mm:ss, no zone suffix. */
  log: Intl.DateTimeFormat;
  /** Calendar day only: YYYY-MM-DD in the configured zone. */
  day: Intl.DateTimeFormat;
  /** Calendar month only: YYYY-MM in the configured zone. */
  month: Intl.DateTimeFormat;
  /** Overrides the zone abbreviation when set, e.g. "JST" instead of "GMT+9". */
  label?: string;
}

function build(timeZone: string, label?: string): Formatters {
  return {
    stamp: new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      // h23 rather than hour12:false - some ICU builds render midnight as 24:00
      // under the latter.
      hourCycle: 'h23',
      timeZoneName: 'shortOffset',
    }),
    log: new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }),
    day: new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }),
    month: new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
    }),
    label,
  };
}

let active = build(DEFAULT_TIMEZONE);
let activeZone = DEFAULT_TIMEZONE;

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function configureTimezone(timeZone: string, label?: string): void {
  active = build(timeZone, label);
  activeZone = timeZone;
}

export function currentTimeZone(): string {
  return activeZone;
}

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((p) => p.type === type)?.value ?? '';
}

/**
 * "2026-08-12 04:54 JST" (or "GMT+9" when no label is set).
 *
 * The zone suffix is read back out of the formatted parts rather than computed
 * once at startup, so zones that observe DST stay correct across the changeover
 * instead of being stamped with whatever offset was in force at boot.
 */
export function formatDateTime(ms: number): string {
  const parts = active.stamp.formatToParts(ms);
  const date = `${part(parts, 'year')}-${part(parts, 'month')}-${part(parts, 'day')}`;
  const time = `${part(parts, 'hour')}:${part(parts, 'minute')}`;
  const zone = active.label ?? part(parts, 'timeZoneName');
  return `${date} ${time} ${zone}`;
}

/** "2026-08-12 04:54:32" - no zone suffix, log lines are already dense. */
export function formatLogTime(ms: number): string {
  const parts = active.log.formatToParts(ms);
  return (
    `${part(parts, 'year')}-${part(parts, 'month')}-${part(parts, 'day')} ` +
    `${part(parts, 'hour')}:${part(parts, 'minute')}:${part(parts, 'second')}`
  );
}

/**
 * Calendar day in the configured zone: `2026-08-12`.
 *
 * Must not use `Date#toISOString().slice(0, 10)` — that is the UTC date of the
 * instant. East of Greenwich (JST), local midnight is still the previous UTC
 * day, so ISO slicing puts every evening's fixtures on the wrong chart day.
 */
export function formatDay(ms: number): string {
  const parts = active.day.formatToParts(ms);
  return `${part(parts, 'year')}-${part(parts, 'month')}-${part(parts, 'day')}`;
}

/** Calendar month in the configured zone: `2026-08`. */
export function formatMonth(ms: number): string {
  const parts = active.month.formatToParts(ms);
  return `${part(parts, 'year')}-${part(parts, 'month')}`;
}

/**
 * Monday of the week containing `ms`, as YYYY-MM-DD in the configured zone.
 *
 * Built from the wall-clock date so week buckets match JST days, not UTC weeks.
 */
export function formatWeekStart(ms: number): string {
  const day = formatDay(ms);
  // Noon UTC of that calendar date has a stable weekday for stepping.
  const noon = Date.parse(`${day}T12:00:00Z`);
  const dow = new Date(noon).getUTCDay(); // 0=Sun … 6=Sat
  const mondayNoon = noon - ((dow + 6) % 7) * 86_400_000;
  return new Date(mondayNoon).toISOString().slice(0, 10);
}

/**
 * The instant today began, in the CONFIGURED zone.
 *
 * The daily spend limit resets at midnight, and "midnight" must be the
 * operator's, not the host's — a server on UTC would roll the limit over
 * nine hours early for an operator in Tokyo.
 *
 * Derived from the wall clock rather than from a fixed offset, so a zone that
 * observes DST stays right across the changeover.
 */
export function startOfDayMs(now = Date.now()): number {
  const parts = active.log.formatToParts(now);
  const hours = Number(part(parts, 'hour'));
  const minutes = Number(part(parts, 'minute'));
  const seconds = Number(part(parts, 'second'));
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) {
    // Unformattable is not worth throwing over - fall back to the host's day.
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  const elapsed = ((hours * 60 + minutes) * 60 + seconds) * 1000 + (now % 1000);
  return now - elapsed;
}

export { DEFAULT_TIMEZONE };
