'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { PageLoader } from './page-loader';

/** Fast navigations finish before this and never flash the box. */
const SHOW_AFTER_MS = 150;
/** A navigation that never lands (offline, an error page) does not leave the box up. */
const GIVE_UP_MS = 20_000;

/**
 * The loading overlay for every in-app navigation: link clicks (pages, the
 * Pipeline tabs, range and category filters, paging) and back / forward.
 * There is no loading.tsx on purpose - it would swap the page for a loading
 * screen; without it Next keeps the old page until the new one is ready, and
 * this dims it with a spinner on top from the click until the new URL renders.
 * The very first load has no old page and shows the browser's own indicator.
 */
export function NavLoading() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [pending, setPending] = useState(false);
  const timers = useRef<number[]>([]);

  const clear = () => {
    for (const t of timers.current) window.clearTimeout(t);
    timers.current = [];
  };

  // The new URL rendered: the navigation is done.
  useEffect(() => {
    clear();
    setPending(false);
  }, [pathname, search]);

  useEffect(() => {
    const start = () => {
      clear();
      timers.current.push(window.setTimeout(() => setPending(true), SHOW_AFTER_MS));
      timers.current.push(window.setTimeout(() => setPending(false), GIVE_UP_MS));
    };
    // Capture phase, before React's handlers: next/link calls preventDefault()
    // on every click it navigates, so a bubbling listener (or one checking
    // defaultPrevented) never saw a single navigation.
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a');
      if (!a || !a.href || a.target === '_blank' || a.hasAttribute('download')) return;
      const to = new URL(a.href, window.location.href);
      if (to.origin !== window.location.origin) return;
      // Same page and query (a #anchor, or the page you are on): nothing loads.
      if (to.pathname === window.location.pathname && to.search === window.location.search) return;
      start();
    };
    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', start);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', start);
      clear();
    };
  }, []);

  return pending ? <PageLoader /> : null;
}
