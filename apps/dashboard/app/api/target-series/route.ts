import { NextResponse } from 'next/server';
import { getTargetJstSeries } from '@/lib/target';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * A copied wallet's daily P&L and volume on JST days, for the bot page's
 * "compare with target" chart. Fetched by the browser only when the box is
 * ticked, so the page itself never waits on it.
 */
export async function GET(req: Request): Promise<NextResponse> {
  const address = new URL(req.url).searchParams.get('address')?.toLowerCase() ?? '';
  if (!/^0x[0-9a-f]{40}$/.test(address)) {
    return NextResponse.json({ error: 'address must be 0x followed by 40 hex characters' }, { status: 400 });
  }
  try {
    const days = await getTargetJstSeries(address);
    return NextResponse.json({ days }, { headers: { 'cache-control': 'public, s-maxage=180' } });
  } catch {
    return NextResponse.json({ error: 'Polymarket did not answer' }, { status: 502 });
  }
}
