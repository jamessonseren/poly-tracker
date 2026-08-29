import { getTrades } from '@/lib/db';
import { TradeTable } from '../trade-table';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function TradesPage() {
  const trades = await getTrades(200);
  return (
    <>
      <h1>Trades</h1>
      <p className="sub">Every bot, newest first. Failures included — a rejected order is worth seeing.</p>
      <section className="card">
        <TradeTable trades={trades} showBot />
      </section>
    </>
  );
}
