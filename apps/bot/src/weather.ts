/**
 * Polymarket's daily temperature ladders ("Highest temperature in New York City
 * on November 15?"): a bucket's range, a METAR's temperature and the settlement
 * rule, as the markets' rules text states them (read 2026-11-17).
 *
 * The rules settle on the station's ROUTINE METAR reports for the local day:
 * the hourly T-group remark in tenths of °C (`T01390133` = 13.9°C), or the body's
 * whole °C (`18/12`, `M11/M17`) where a report carries no T-group; SPECI reports
 * do not count. The day's highest (lowest) value is converted to °F where the
 * ladder is in °F, then rounded half up (−8.5 → −8). Not Weather Underground:
 * that is only the fallback when the Aviation Weather Center has published no
 * routine report by the next day's deadline.
 *
 * Pure (no network), so the self-test holds it to the rules' own examples.
 */

export type TempUnit = 'F' | 'C';

/** A bucket in whole degrees of its unit, both ends inclusive; ±Infinity for "or below" / "or higher". */
export interface BucketRange {
  lo: number;
  hi: number;
  unit: TempUnit;
}

/**
 * A bucket's range from its Gamma `groupItemTitle`: `39°F or below`, `40-41°F`,
 * `58°F or higher`, `2°C`, `-3--2°F`. Null for anything else, so a ladder with a
 * new title shape is skipped rather than misread.
 */
export function parseBucket(title: string): BucketRange | null {
  const t = title.replace(/[−–]/g, '-').replace(/\s+/g, ' ').trim();
  let m = /^(-?\d+) ?°([FC]) or (below|higher)$/i.exec(t);
  if (m) {
    const v = Number(m[1]);
    const unit = m[2]!.toUpperCase() as TempUnit;
    return m[3]!.toLowerCase() === 'below' ? { lo: -Infinity, hi: v, unit } : { lo: v, hi: Infinity, unit };
  }
  m = /^(-?\d+) ?- ?(-?\d+) ?°([FC])$/i.exec(t);
  if (m) {
    const lo = Number(m[1]);
    const hi = Number(m[2]);
    return lo <= hi ? { lo, hi, unit: m[3]!.toUpperCase() as TempUnit } : null;
  }
  m = /^(-?\d+) ?°([FC])$/i.exec(t);
  if (m) {
    const v = Number(m[1]);
    return { lo: v, hi: v, unit: m[2]!.toUpperCase() as TempUnit };
  }
  return null;
}

/**
 * "Rounded to the nearest whole degree, with a value ending in exactly half
 * rounded up to the next higher whole degree": −8.5 → −8, 64.5 → 65. The
 * epsilon keeps a half that floating point lands a hair under from rounding down.
 */
export function roundHalfUp(x: number): number {
  return Math.floor(x + 0.5 + 1e-9);
}

/**
 * The whole-degree value a temperature in °C settles as, in the ladder's unit.
 * Converted from tenths (an integer) so 18.3°C is 64.94°F, not 64.9399…
 */
export function qualifyingValue(celsius: number, unit: TempUnit): number {
  const tenths = Math.round(celsius * 10);
  return roundHalfUp(unit === 'F' ? (tenths * 9) / 50 + 32 : tenths / 10);
}

/** Whether a bucket holds a settled whole-degree value. */
export function bucketHolds(b: BucketRange, value: number): boolean {
  return value >= b.lo && value <= b.hi;
}

export interface MetarTemp {
  celsius: number;
  /** From the T-group remark (tenths), not the body's whole degrees. */
  tenths: boolean;
}

/**
 * A METAR's temperature as the rules read it: the remark "T followed by exactly
 * eight digits" (sign digit, three of tenths, then the dew point), else the
 * body's `TT/DD` group with M for minus. Null when the report has neither.
 */
export function metarTemperature(raw: string): MetarTemp | null {
  const at = raw.indexOf(' RMK ');
  const body = at >= 0 ? raw.slice(0, at) : raw;
  const remarks = at >= 0 ? raw.slice(at) : '';
  const t = /\sT([01])(\d{3})[01]\d{3}(?=\s|$)/.exec(remarks);
  if (t) return { celsius: (t[1] === '1' ? -1 : 1) * (Number(t[2]) / 10), tenths: true };
  // Two digits each side, so visibility (`1/2SM`) and runway groups never match.
  const b = /\s(M?)(\d{2})\/(?:M?\d{2})?(?=\s|$)/.exec(body);
  if (b) return { celsius: (b[1] === 'M' ? -1 : 1) * Number(b[2]), tenths: false };
  return null;
}

/** "A report whose line begins with SPECI is a special observation and does not count." */
export function isRoutineMetar(raw: string, metarType?: string): boolean {
  return metarType?.toUpperCase() !== 'SPECI' && !/^SPECI\b/i.test(raw.trim());
}

/** A bucket's bounds in °C on the continuous scale: the values that round into it. */
export function celsiusBounds(b: BucketRange): [number, number] {
  const toC = (v: number): number => (b.unit === 'F' ? ((v - 32) * 5) / 9 : v);
  return [toC(b.lo - 0.5), toC(b.hi + 0.5)];
}

/** Standard normal CDF (Abramowitz-Stegun 7.1.26, error < 1.5e-7). */
export function normCdf(z: number): number {
  if (z === Infinity) return 1;
  if (z === -Infinity) return 0;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/** P(the day's value settles in this bucket) when it is N(mu, sigma), both in °C. */
export function bucketProbability(b: BucketRange, muC: number, sigmaC: number): number {
  const [lo, hi] = celsiusBounds(b);
  return Math.max(0, normCdf((hi - muC) / sigmaC) - normCdf((lo - muC) / sigmaC));
}

/**
 * The same, given what the day's reports have already shown: the high is at
 * least the highest seen so far (`atLeastC`), the low at most the lowest
 * (`atMostC`). Without it, a forecast priced at 08:00 still gave 2-10% to
 * buckets the night's reports had already ruled out, and bought them at 1c.
 * When the forecast has no mass left past what is seen, the day settles where
 * it already stands.
 */
export function bucketProbabilityGiven(b: BucketRange, muC: number, sigmaC: number, atLeastC = -Infinity, atMostC = Infinity): number {
  const [lo, hi] = celsiusBounds(b);
  const from = Math.max(lo, atLeastC);
  const to = Math.min(hi, atMostC);
  if (from >= to) return 0;
  const cdf = (x: number): number => normCdf((x - muC) / sigmaC);
  const mass = cdf(atMostC) - cdf(atLeastC);
  if (mass < 1e-9) {
    const edge = Number.isFinite(atLeastC) ? atLeastC : atMostC;
    return edge >= lo && edge < hi ? 1 : 0;
  }
  return Math.max(0, cdf(to) - cdf(from)) / mass;
}

// ── local time ──────────────────────────────────────────────────────────────
//
// "An observation counts if its time stamp, converted to the station's local
// time (including any daylight-saving shift in effect), falls on the
// observation date." Done through the IANA zone, never a fixed offset: Open-Meteo
// applies one offset to a whole series, which puts every hour before a DST change
// an hour off.

const formatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(tz, f);
  }
  return f;
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function localParts(utcMs: number, tz: string): LocalParts {
  const out: Record<string, number> = {};
  for (const p of partsFormatter(tz).formatToParts(new Date(utcMs))) if (p.type !== 'literal') out[p.type] = Number(p.value);
  return out as unknown as LocalParts;
}

/** The local calendar date (YYYY-MM-DD) of an instant. */
export function localDate(utcMs: number, tz: string): string {
  const p = localParts(utcMs, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** The local hour (0-23) of an instant. */
export function localHour(utcMs: number, tz: string): number {
  return localParts(utcMs, tz).hour;
}

function offsetMs(utcMs: number, tz: string): number {
  const p = localParts(utcMs, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(utcMs / 1000) * 1000;
}

/** The instant of a local wall-clock hour on a date, in the zone's offset of that moment. */
export function localToUtcMs(date: string, hour: number, tz: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d, hour);
  const first = wall - offsetMs(wall, tz);
  return wall - offsetMs(first, tz);
}

/** A YYYY-MM-DD date moved by whole days. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
