/**
 * Backfill copy rows the bot missed (e.g. delayed orders marked unconfirmed).
 *
 *   npx tsx src/scripts/reconcile-fills.ts --bot=10 --ids=1149,1150,1152,1153 --settle
 */
import { resolve } from 'node:path';
import { loadConfig } from '../config.js';
import { Store } from '../store.js';

const argv = process.argv.slice(2);
const bot = Number(argv.find((a) => a.startsWith('--bot='))?.slice(6));
const ids = argv
  .find((a) => a.startsWith('--ids='))
  ?.slice(6)
  .split(',')
  .map(Number)
  .filter(Number.isInteger);
const settle = argv.includes('--settle');

if (!Number.isInteger(bot) || !ids?.length) {
  console.error('Usage: npx tsx src/scripts/reconcile-fills.ts --bot=N --ids=1,2,3 [--settle]');
  process.exit(1);
}

/** Polymarket trade history for bot 10 · TLN Pirates BO5 · 2026-09-01 */
const FILLS: Record<number, { shares: number; price: number; tx: string }> = {
  1149: { shares: 2.127658, price: 0.4699998778, tx: '0x2161232f5011066f8c4db40c192be317ef486081753b3a70dc447d1da35e7d89' },
  1150: { shares: 2.173912, price: 0.4599997608, tx: '0x563b240fc13ac60da4dfb2d02e2be8d5c5334d66c3858187866903ad759d3036' },
  1152: { shares: 2.173912, price: 0.4599997608, tx: '0x5a7a1b4bfc0b87169d7de0eec39cb9f498d21b38df4b595da2f8b29f85fd295e' },
  1153: { shares: 2.173912, price: 0.4599997608, tx: '0xf6f7f015854a8d72ed4deb83ced82a7c499ec07882b0fca3c897844bbe2774f1' },
};

const cfg = loadConfig();
const dbPath = resolve(cfg.dbPath);
const store = new Store(dbPath);

const TOKEN =
  '86520942033792616511064618160261523447333110259466950853775832634616253553336';
const META = {
  conditionId: '0x3bc31ce8891bc2253b0b9ba10b4f09c44e48afeaa3b05125f30b4e040578d80e',
  outcome: 'TLN Pirates',
  title: 'LoL: TLN Pirates vs Karmine Corp Blue (BO5) - LFL Playoffs',
  eventSlug: 'lol-tlnpir-kcb-2026-09-01',
};

let totalShares = 0;
let totalCost = 0;

for (const id of ids) {
  const fill = FILLS[id];
  if (!fill) {
    console.error(`No fill data for row ${id}`);
    process.exit(1);
  }
  const usd = fill.shares * fill.price;
  const ok = store.confirmUnconfirmed(id, {
    fillPrice: fill.price,
    usd,
    shares: fill.shares,
    detail: `manual reconcile · tx ${fill.tx.slice(0, 10)}…`,
  });
  if (!ok) {
    console.error(`Row ${id} is not unconfirmed or was not found`);
    process.exit(1);
  }
  totalShares += fill.shares;
  totalCost += usd;
  console.log(`✓ row ${id}: ${fill.shares.toFixed(3)} sh @ ${(fill.price * 100).toFixed(1)}¢ = $${usd.toFixed(2)}`);
}

console.log(`\nBooked ${ids.length} fills · ${totalShares.toFixed(3)} sh · $${totalCost.toFixed(2)} cost`);

if (settle) {
  const pnl = totalShares - totalCost;
  store.recordCopy({
    bot,
    tokenId: TOKEN,
    conditionId: META.conditionId,
    outcome: META.outcome,
    title: META.title,
    eventSlug: META.eventSlug,
    sourceWallet: 'resolution',
    side: 'SELL',
    sourcePrice: 1,
    fillPrice: 1,
    usd: totalShares,
    shares: totalShares,
    paper: false,
    status: 'filled',
    detail: `settled WON · +$${pnl.toFixed(2)}`,
  });
  console.log(`✓ settled WON · proceeds $${totalShares.toFixed(2)} · P&L +$${pnl.toFixed(2)}`);
}

const realized = store.realizedPnl(bot, false);
const closed = store.closedTrades(bot, false);
const wins = closed.filter((t) => t.pnl > 0).length;
const losses = closed.filter((t) => t.pnl < 0).length;
const decided = wins + losses;
const rate = decided > 0 ? ((wins / decided) * 100).toFixed(1) : '—';

console.log('\nUpdated bot stats (live):');
console.log(`  Realised P&L: $${realized.toFixed(2)}`);
console.log(`  Closed trades: ${closed.length} · ${wins}W ${losses}L · ${rate}% win rate`);
