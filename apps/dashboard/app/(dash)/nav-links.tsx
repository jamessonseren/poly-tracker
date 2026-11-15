'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const LINKS = [
  { href: '/', label: 'Overview' },
  { href: '/bots', label: 'Bots' },
  { href: '/trades', label: 'Trades' },
  { href: '/pipeline', label: 'Pipeline' },
  { href: '/wallets', label: 'Wallets' },
  { href: '/apis', label: 'APIs' },
];

/** A bot's own page (/bots/123) counts as Bots; Overview only on / itself. */
function isActive(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

export function NavLinks() {
  const pathname = usePathname();
  return (
    <nav className="nav">
      {LINKS.map((l) => {
        const active = isActive(pathname, l.href);
        return (
          <Link key={l.href} href={l.href} data-active={active} aria-current={active ? 'page' : undefined}>
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
