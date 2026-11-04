import type { Metadata } from 'next';
import { Suspense } from 'react';
import { getFilteredTrades } from '@/lib/db';
import { categoryStamp, parseCategory } from '@/lib/category';
import { modeLabel, parseMode } from '@/lib/mode';
import { categoryName, modeName, tabTitle } from '@/lib/title';
import { CategoryFilter } from '../category-filter';
import { ModeFilter } from '../mode-filter';
import { TradeTable } from '../trade-table';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string; cat?: string }>;
}): Promise<Metadata> {
  const sp = await searchParams;
  return { title: tabTitle('Trades', categoryName(parseCategory(sp.cat)), modeName(parseMode(sp.mode))) };
}

export default async function TradesPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string; cat?: string }>;
}) {
  const sp = await searchParams;
  const mode = parseMode(sp.mode);
  const cat = parseCategory(sp.cat);
  const filteredTrades = await getFilteredTrades(200, mode, cat);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Trades</h1>
          <p className="sub">
            {filteredTrades.length} trades · {categoryStamp(cat)}{modeLabel(mode)} · newest first. Failures included.
          </p>
        </div>
        <div className="page-head-filters">
          <Suspense fallback={null}>
            <CategoryFilter cat={cat} />
          </Suspense>
          <Suspense fallback={null}>
            <ModeFilter mode={mode} />
          </Suspense>
        </div>
      </div>
      <section className="card">
        <TradeTable trades={filteredTrades} showBot />
      </section>
    </>
  );
}
