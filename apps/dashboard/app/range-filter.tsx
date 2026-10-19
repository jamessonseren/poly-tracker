'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { DEFAULT_PNL_RANGE, PNL_RANGES, type PnlRange } from '@/lib/range';

export function RangeFilter({ range }: { range: PnlRange }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function href(next: PnlRange): string {
    const params = new URLSearchParams(searchParams.toString());
    if (next === DEFAULT_PNL_RANGE) params.delete('range');
    else params.set('range', next);
    const q = params.toString();
    return q ? `${pathname}?${q}` : pathname;
  }

  return (
    <div className="mode-filter" role="tablist" aria-label="Performance window">
      {PNL_RANGES.map((r) => (
        <Link
          key={r.id}
          href={href(r.id)}
          className="mode-filter-btn"
          data-active={range === r.id ? 'true' : undefined}
          role="tab"
          aria-selected={range === r.id}
        >
          {r.label}
        </Link>
      ))}
    </div>
  );
}
