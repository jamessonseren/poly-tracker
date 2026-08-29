import { Suspense } from 'react';
import { getBots, getTrades } from '@/lib/db';
import { modeLabel, parseMode } from '@/lib/mode';
import { ModeFilter } from '../mode-filter';
import { TradeTable } from '../trade-table';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function TradesPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
}) {
  const mode = parseMode((await searchParams).mode);
  const trades = await getTrades(200);
  const filteredTrades =
    mode === 'all' ? trades : trades.filter((t) => (mode === 'live' ? !t.paper : t.paper));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Trades</h1>
          <p className="sub">
            {filteredTrades.length} trades · {modeLabel(mode)} · newest first. Failures included.
          </p>
        </div>
        <Suspense fallback={null}>
          <ModeFilter mode={mode} />
        </Suspense>
      </div>
      <section className="card">
        <TradeTable trades={filteredTrades} showBot />
      </section>
    </>
  );
}
