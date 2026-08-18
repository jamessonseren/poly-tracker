/**
 * Preflight for TARGET_WALLETS.
 *
 * Confirms each address actually has trade history and reports how much of it
 * is esports. An address with zero trades is almost always an EOA / signer
 * address pasted instead of the Polymarket proxy wallet.
 *
 *   npm run check:wallets
 */
import { ConfigError, inScope, loadConfig } from '../config.js';
import { MarketClassifier } from '../markets.js';
import { shortAddress, walletLabel } from '../format.js';
import { fetchTrades } from '../polymarket.js';
import { Store } from '../store.js';

async function main(): Promise<void> {
  const cfg = loadConfig();
  const store = new Store(cfg.dbPath);
  const classifier = new MarketClassifier(cfg, store);

  console.log(`\nChecking ${cfg.targetWallets.length} wallet(s)\n`);
  let problems = 0;

  for (const wallet of cfg.targetWallets) {
    const label = walletLabel(wallet, cfg);
    process.stdout.write(`${label.padEnd(14)} ${shortAddress(wallet)}  `);

    try {
      const trades = await fetchTrades(wallet, 100);

      if (trades.length === 0) {
        problems++;
        console.log('❌ NO TRADES FOUND');
        console.log('     This is almost certainly not a Polymarket proxy wallet.');
        console.log(`     Open https://polymarket.com/profile/${wallet} to confirm,`);
        console.log('     and copy the address straight out of the profile URL.\n');
        continue;
      }

      // Sample the most recent trades so the esports share is meaningful
      // without spending a Gamma call on all 100 rows.
      const sample = trades.slice(0, 25);
      let esports = 0;
      const seenEvents = new Map<string, number>();

      for (const trade of sample) {
        const info = await classifier.classify(trade);
        if (inScope(cfg.marketScope, info)) {
          esports++;
          seenEvents.set(info.title, (seenEvents.get(info.title) ?? 0) + 1);
        }
      }

      const newest = trades[0]!;
      const age = Math.round((Date.now() / 1000 - newest.timestamp) / 3600);
      console.log(`✅ ${trades.length} recent trades, last ${age}h ago`);
      console.log(`     in-scope share (last ${sample.length}): ${esports}/${sample.length}`);

      if (esports === 0 && cfg.marketScope !== 'all') {
        console.log(`     ⚠️  nothing in the sample matches MARKET_SCOPE=${cfg.marketScope} -`);
        console.log('        this wallet may stay quiet for a long time.');
      }
      for (const [title, count] of [...seenEvents].slice(0, 3)) {
        console.log(`       • ${title} (${count})`);
      }
      console.log('');
    } catch (err) {
      problems++;
      console.log(`❌ lookup failed: ${String(err)}\n`);
    }
  }

  store.close();
  console.log(problems === 0 ? 'All wallets look good.\n' : `${problems} wallet(s) need attention.\n`);
  process.exit(problems === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? `\n❌ configuration error: ${err.message}\n` : err);
  process.exit(1);
});
