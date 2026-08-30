'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import type { BotMode } from '@/lib/mode';

const MODES: { id: BotMode; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'live', label: 'Live' },
  { id: 'paper', label: 'Paper' },
];

export function ModeFilter({ mode }: { mode: BotMode }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function href(next: BotMode): string {
    const params = new URLSearchParams(searchParams.toString());
    if (next === 'all') params.delete('mode');
    else params.set('mode', next);
    const q = params.toString();
    return q ? `${pathname}?${q}` : pathname;
  }

  return (
    <div className="mode-filter" role="tablist" aria-label="Filter by bot mode">
      {MODES.map((m) => (
        <Link
          key={m.id}
          href={href(m.id)}
          className="mode-filter-btn"
          data-active={mode === m.id ? 'true' : undefined}
          role="tab"
          aria-selected={mode === m.id}
        >
          {m.label}
        </Link>
      ))}
    </div>
  );
}
