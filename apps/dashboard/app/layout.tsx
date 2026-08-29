import type { Metadata, Viewport } from 'next';
import Link from 'next/link';
import './globals.css';
import { PushToggle } from './push-toggle';

export const metadata: Metadata = {
  title: 'poly-bot',
  description: 'Copy-trading bot performance',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f2f3f5' },
    { media: '(prefers-color-scheme: dark)', color: '#101319' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <div className="topbar-inner">
            <Link className="brand" href="/">
              <svg width="19" height="19" viewBox="0 0 64 64" aria-hidden="true">
                <rect width="64" height="64" rx="14" fill="currentColor" opacity=".08" />
                <path
                  d="M12 44 L24 30 L34 38 L52 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              poly-bot
            </Link>
            <nav className="nav">
              <Link href="/">Overview</Link>
              <Link href="/trades">Trades</Link>
            </nav>
            <span className="spacer" />
            <PushToggle />
          </div>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
