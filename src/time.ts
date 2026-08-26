/**
 * Wall-clock rendering for alerts and logs.
 *
 * One process-wide zone, set once from config at startup. Timestamps are
 * always stored and compared as unix ms - this module only decides how they
 * are shown, so changing the zone can never affect dedup or windowing.
 */

const DEFAULT_TIMEZONE = 'America/Sao_Paulo';

interface Formatters {
  /** Alert stamps: date + hh:mm + zone. */
  stamp: Intl.DateTimeFormat;
  /** Log lines: date + hh:mm:ss, no zone suffix. */
  log: Intl.DateTimeFormat;
  /** Overrides the zone abbreviation when set, e.g. "BRT" instead of "GMT-3". */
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
 * "2026-08-11 16:54 GMT-3".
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

/** "2026-08-11 16:54:32" - no zone suffix, log lines are already dense. */
export function formatLogTime(ms: number): string {
  const parts = active.log.formatToParts(ms);
  return (
    `${part(parts, 'year')}-${part(parts, 'month')}-${part(parts, 'day')} ` +
    `${part(parts, 'hour')}:${part(parts, 'minute')}:${part(parts, 'second')}`
  );
}

/**
 * The instant today began, in the CONFIGURED zone.
 *
 * The daily spend limit resets at midnight, and "midnight" was the host's,
 * not the operator's - a server on UTC rolls the limit over three hours early
 * for an operator in São Paulo, in the middle of a European evening's fixtures.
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
