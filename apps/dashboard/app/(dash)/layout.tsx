import Link from 'next/link';
import { cookies } from 'next/headers';
import { Suspense } from 'react';
import { getMeta } from '@/lib/db';
import { SESSION_COOKIE, readSessionToken } from '@/lib/auth';
import { ago, feedHealth } from '@/lib/format';
import { FeedBadge } from './live-badge';
import { NavLinks } from './nav-links';
import { NavLoading } from './nav-loading';
import { PushToggle } from './push-toggle';
import { RefreshTimer, type SettleSchedule } from './refresh-timer';
import { UserMenu } from './user-menu';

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
            {/* eslint-disable-next-line @next/next/no-img-element -- a 96px static logo needs no optimiser */}
            <img src="/logo.png" width={28} height={28} alt="" />
            Prowl
          </Link>
          <NavLinks />
          <span className="spacer" />
          <RefreshTimer settle={settle} serverNow={Date.now()} />
          <FeedBadge state={feed.state} label={feed.label} detail={detail} />
          <PushToggle />
          {who ? <UserMenu username={who} /> : null}
        </div>
      </header>
      <main>{children}</main>
      <Suspense fallback={null}>
        <NavLoading />
      </Suspense>
    </>
  );
}
