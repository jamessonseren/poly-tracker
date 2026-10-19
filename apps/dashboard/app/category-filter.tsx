'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { CATEGORIES, CATEGORY_SHORT, type CategoryFilter as Category } from '@/lib/category';

export function CategoryFilter({ cat }: { cat: Category }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function href(next: Category): string {
    const params = new URLSearchParams(searchParams.toString());
    if (next === 'all') params.delete('cat');
    else params.set('cat', CATEGORY_SHORT[next].toLowerCase());
    const q = params.toString();
    return q ? `${pathname}?${q}` : pathname;
  }

  const options: { id: Category; label: string; title: string }[] = [
    { id: 'all', label: 'All', title: 'every category' },
    ...CATEGORIES.map((c) => ({ id: c, label: CATEGORY_SHORT[c], title: c })),
  ];

  return (
    <div className="mode-filter" role="tablist" aria-label="Filter by market category">
      {options.map((o) => (
        <Link
          key={o.id}
          href={href(o.id)}
          className="mode-filter-btn"
          data-active={cat === o.id ? 'true' : undefined}
          role="tab"
          aria-selected={cat === o.id}
          title={o.title}
        >
          {o.label}
        </Link>
      ))}
    </div>
  );
}
