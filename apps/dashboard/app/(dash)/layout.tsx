import Link from 'next/link';
import { cookies } from 'next/headers';
import { Suspense } from 'react';
import { getMeta } from '@/lib/db';
import { SESSION_COOKIE, readSessionToken } from '@/lib/auth';
import { ago, feedHealth } from '@/lib/format';
import { FeedBadge } from './live-badge';
import { LogoutButton } from './logout-button';
import { NavLoading } from './nav-loading';
import { PushToggle } from './push-toggle';
import { RefreshTimer, type SettleSchedule } from './refresh-timer';

export default async function DashLayout({ children }: { children: React.ReactNode }) {
  let feed = feedHealth(null);
  let detail: string | undefined;
  let settle: SettleSchedule | null = null;
  try {
    const snap = await getMeta<{ at: number; settle?: SettleSchedule | null }>('last_snapshot');
    feed = feedHealth(snap?.at ?? null);
    if (snap?.at) detail = `last push ${ago(snap.at)}`;
    settle = snap?.settle ?? null;
  } catch {
    // DB down — leave offline; page body will explain.
  }

  const jar = await cookies();
  const session = await readSessionToken(jar.get(SESSION_COOKIE)?.value);
  const who = session?.username ?? null;

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <Link className="brand" href="/">
            <svg width="20" height="20" viewBox="0 0 64 64" aria-hidden="true">
              <rect width="64" height="64" rx="14" fill="currentColor" opacity=".12" />
              <path
                d="M12 44 L24 30 L34 38 L52 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="52" cy="16" r="5" fill="currentColor" />
            </svg>
            poly-bot
          </Link>
          <nav className="nav">
            <Link href="/">Overview</Link>
            <Link href="/trades">Trades</Link>
            <Link href="/pipeline">Pipeline</Link>
          </nav>
          <span className="spacer" />
          <RefreshTimer settle={settle} serverNow={Date.now()} />
          <FeedBadge state={feed.state} label={feed.label} detail={detail} />
          <PushToggle />
          {who ? (
            <Link className="logout-btn" href="/account" title="Change password">
              <span>Account</span>
            </Link>
          ) : null}
          {who ? <LogoutButton username={who} /> : null}
        </div>
      </header>
      <main>{children}</main>
      <Suspense fallback={null}>
        <NavLoading />
      </Suspense>
    </>
  );
}
