/**
 * Checks for live portfolio keys (one wallet in one category). Run from apps/dashboard:
 *   npx tsx lib/portfolio-key.check.ts
 */
import assert from 'node:assert/strict';
import { buildActivityRows } from './activity';
import { keyOf, portfolioKey, portfolioResolver, portfoliosPerWallet } from './portfolio-key';

const w = '0x7d3b7ff761d046f5dc1d972e8a755dc1eccf55b8';
const other = '0x061c6b3bc0e58928b6280087ab064e39fa982df8';

// Keys: the bot's, else built; a bare wallet for a legacy target.
assert.equal(portfolioKey(w.toUpperCase().replace('0X', '0x'), 'sports'), `${w}:sports`);
assert.equal(portfolioKey(w, null), w);
assert.equal(portfolioKey(w, 'politics'), w, 'not a portfolio category: the legacy key');
assert.equal(portfolioKey(w, 'crypto'), `${w}:crypto`, 'crypto is a portfolio category (live 104/105)');
assert.equal(keyOf({ wallet: w, key: `${w}:esports` }), `${w}:esports`);
assert.equal(keyOf({ wallet: w, category: 'sports' }), `${w}:sports`, 'an older snapshot row without key');

// A wallet that is two portfolios: rows split by market category.
const two = portfolioResolver([`${w}:esports`, `${w}:sports`, other]);
assert.equal(two(w, 'esports'), `${w}:esports`);
assert.equal(two(w, 'sports'), `${w}:sports`);
assert.equal(two(w, ''), undefined, 'an unknown category is not credited to either portfolio');
assert.equal(two(w, 'weather'), undefined, 'no weather portfolio');
// A one-portfolio wallet keeps every row, whatever its category (all one book before categories).
assert.equal(two(other, ''), other);
assert.equal(two(other, 'sports'), other);
assert.equal(two('0x0000000000000000000000000000000000000001', 'esports'), undefined);

// A keyed portfolio beside a legacy one: the legacy one takes what the keyed one does not.
const mixed = portfolioResolver([`${w}:sports`, w]);
assert.equal(mixed(w, 'sports'), `${w}:sports`);
assert.equal(mixed(w, 'esports'), w);
assert.equal(mixed(w, ''), w);

assert.equal(portfoliosPerWallet([`${w}:esports`, `${w}:sports`, other]).get(w), 2);

// Activity rows carry their market's category, so a two-portfolio wallet's
// rows find the right mark.
const rows = buildActivityRows([
  { title: 'NBA: A vs B', outcome: 'A', event_slug: 'nba-a-b', side: 'BUY', shares: 10, usd: 5, fee: 0.1, at: '2026-11-16T00:00:00Z', source_wallet: w, category: 'sports', detail: '' },
  { title: 'CS2: X vs Y', outcome: 'X', event_slug: 'cs2-x-y', side: 'BUY', shares: 10, usd: 5, fee: 0.1, at: '2026-11-16T01:00:00Z', source_wallet: w, category: 'esports', detail: '' },
]);
assert.deepEqual(
  rows.map((r) => [r.event_slug, r.category, two(r.sources[0]!, r.category)]),
  [
    ['cs2-x-y', 'esports', `${w}:esports`],
    ['nba-a-b', 'sports', `${w}:sports`],
  ],
);

console.log('portfolio-key.check ok');
