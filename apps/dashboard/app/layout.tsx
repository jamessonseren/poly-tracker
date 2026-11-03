import type { Metadata, Viewport } from 'next';
import './globals.css';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const metadata: Metadata = {
  // Pages set their own tab title (lib/title.ts); this covers the rest, e.g. 404.
  title: 'Prowl',
  description: 'Prowl: Polymarket copy-trading bots, paper and live',
  applicationName: 'Prowl',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#09090b',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body>{children}</body>
    </html>
  );
}
