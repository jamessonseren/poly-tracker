import { NextResponse, type NextRequest } from 'next/server';
import { jwtVerify } from 'jose';

const SESSION_COOKIE = 'poly_dash_session';

/** Icons and the logo: the login page shows them before anyone is signed in. */
const BRAND_FILES = new Set(['/favicon.ico', '/icon.png', '/apple-icon.png', '/logo.png']);

/** Public paths — bot ingest and auth APIs stay open. */
function isPublic(pathname: string): boolean {
  if (pathname === '/login') return true;
  if (pathname.startsWith('/api/auth/')) return true;
  if (pathname.startsWith('/api/ingest')) return true;
  // The bot's command poll: checks DASHBOARD_SECRET itself, like ingest.
  if (pathname === '/api/commands/sync') return true;
  // The daily backup's export (and restore): checks DASHBOARD_SECRET itself.
  if (pathname === '/api/backup') return true;
  // Static / Next internals
  if (pathname.startsWith('/_next')) return true;
  if (BRAND_FILES.has(pathname)) return true;
  return false;
}

/** Null without a usable secret: then no session is valid (fails closed, as lib/auth does). */
function secretKey(): Uint8Array | null {
  const raw = process.env.SESSION_SECRET ?? process.env.DASHBOARD_SECRET ?? '';
  return raw.length >= 16 ? new TextEncoder().encode(raw) : null;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (isPublic(pathname)) return NextResponse.next();

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const key = secretKey();
  if (token && key) {
    try {
      await jwtVerify(token, key);
      return NextResponse.next();
    } catch {
      /* fall through to login */
    }
  }

  if (pathname.startsWith('/api/')) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const login = new URL('/login', req.url);
  login.searchParams.set('next', pathname);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.png|apple-icon.png|logo.png).*)'],
};
