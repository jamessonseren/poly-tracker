/**
 * Shared performance window for overview + bot pages.
 * Drives realised, ROI, win rate, max DD, and the P&L chart together.
 */

export type PnlRange = '7d' | '30d' | 'all';

export const DEFAULT_PNL_RANGE: PnlRange = '30d';

export const PNL_RANGES: { id: PnlRange; label: string }[] = [
  { id: '7d', label: '7d' },
  { id: '30d', label: '30d' },
  { id: 'all', label: 'All' },
];

export function parseRange(value: string | string[] | undefined): PnlRange {
  const v = Array.isArray(value) ? value[0] : value;
  if (v === '7d' || v === 'all') return v;
  return '30d';
}

export function rangeLabel(range: PnlRange): string {
  if (range === '7d') return 'last 7 days';
  if (range === 'all') return 'all time';
  return 'last 30 days';
}

/** JST calendar day as YYYY-MM-DD — mirrors dashboard format.calendarDay. */
function jstDay(ms: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

/** Inclusive JST YYYY-MM-DD start of the window, or null for all-time. */
export function rangeStartDay(range: PnlRange, endMs = Date.now()): string | null {
  if (range === 'all') return null;
  const n = range === '7d' ? 7 : 30;
  const end = jstDay(endMs);
  const endUtc = Date.UTC(
    Number(end.slice(0, 4)),
    Number(end.slice(5, 7)) - 1,
    Number(end.slice(8, 10)),
  );
  return jstDay(endUtc + 12 * 3_600_000 - (n - 1) * 86_400_000);
}
