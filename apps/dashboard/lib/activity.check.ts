/**
 * Checks for the Activity split. Run from apps/dashboard:
 *   npx tsx lib/activity.check.ts
 */
import assert from 'node:assert/strict';
import { buildActivityRows, type ActivityFill } from './activity';

const slug = 'lol-blg-t1-2026-11-08';
const title = 'LoL: Bilibili Gaming vs T1 - Game 3 Winner';
const eight = '0x8c0b024c17831a0dde038547b7e791ae6a0d7aa5';
const other = '0x061c6b3bc0e58928b6280087ab064e39fa982df8';
const buyAt = '2026-11-09T00:00:40.857Z';
const flipAt = '2026-11-09T00:34:49.344Z';
const redeemAt = '2026-11-09T02:20:33.000Z';

function fill(partial: Partial<ActivityFill> & Pick<ActivityFill, 'side' | 'source_wallet'>): ActivityFill {
  return {
    title,
    outcome: 'T1',
    event_slug: slug,
    shares: 0,
    usd: 0,
    fee: 0,
    at: buyAt,
    detail: '',
    ...partial,
  };
}

const mixed = buildActivityRows([
  fill({ side: 'BUY', source_wallet: eight, shares: 18.519, usd: 10.23, fee: 0.23, at: buyAt }),
  fill({
    side: 'SELL',
    source_wallet: eight,
    shares: 18.51,
    usd: 0.882,
    fee: 0.044,
    at: flipAt,
    detail: 'FLIP · they left T1 for Bilibili Gaming (their exit est. ~6.0¢) · 55.2¢ → 5.0¢ · -$9.30 (-90.9%)',
  }),
  fill({ side: 'BUY', source_wallet: other, shares: 20, usd: 10, fee: 0.2, at: '2026-11-09T00:10:00.000Z' }),
  fill({
    side: 'SELL',
    source_wallet: 'resolution',
    shares: 20.009,
    usd: 0,
    fee: 0,
    at: redeemAt,
    detail: 'settled LOST · −$10.00',
  }),
]);

assert.equal(mixed.length, 2, 'flip and redeem are two rows');
const flip = mixed.find((r) => r.exit_kind === 'flip');
const redeem = mixed.find((r) => r.exit_kind === 'redeem');
assert.ok(flip && redeem);
assert.equal(flip.final_exit, flipAt);
assert.equal(redeem.final_exit, redeemAt);
assert.deepEqual(flip.sources, [eight]);
assert.deepEqual(redeem.sources, [other]);
assert.ok(Math.abs(flip.buy_shares - 18.519) < 1e-9, 'dust stays on the flip');
assert.ok(Math.abs(flip.bet - 10.23) < 1e-9);
// Live bet includes fee: avg_buy is (bet − fee)÷shares = fill, not bet÷shares.
assert.ok(Math.abs(flip.avg_buy - (10.23 - 0.23) / 18.519) < 1e-9, `avg_buy ${flip.avg_buy}`);
assert.ok(Math.abs(flip.amount - 0.882) < 1e-9);
assert.equal(flip.sell_shares >= flip.buy_shares - 0.01, true);
assert.ok(Math.abs(redeem.buy_shares - 20) < 1e-9);
assert.equal(redeem.amount, 0);
assert.ok(mixed[0]!.first_entry > mixed[1]!.first_entry, 'later first entry sorts first');
assert.equal(mixed[0]!.exit_kind, 'redeem');
assert.equal(mixed[1]!.exit_kind, 'flip');

const held = buildActivityRows([
  fill({ side: 'BUY', source_wallet: eight, shares: 2, usd: 1, fee: 0.02 }),
  fill({
    side: 'SELL',
    source_wallet: 'resolution',
    shares: 2,
    usd: 0,
    fee: 0,
    at: redeemAt,
    detail: 'settled LOST · −$1.00',
  }),
]);
assert.equal(held.length, 1);
assert.equal(held[0]!.exit_kind, null, 'a plain redeem is not labelled');
assert.equal(held[0]!.final_exit, redeemAt);
assert.ok(Math.abs(held[0]!.bet - 1) < 1e-9);

const openRemainder = buildActivityRows([
  fill({ side: 'BUY', source_wallet: eight, shares: 10, usd: 5, fee: 0.1 }),
  fill({
    side: 'SELL',
    source_wallet: eight,
    shares: 6,
    usd: 1.2,
    fee: 0.02,
    at: flipAt,
    detail: 'FLIP · they left T1 for Bilibili Gaming',
  }),
]);
assert.equal(openRemainder.length, 2);
const partialFlip = openRemainder.find((r) => r.exit_kind === 'flip')!;
const stillOpen = openRemainder.find((r) => r.exit_kind === null)!;
assert.ok(Math.abs(partialFlip.buy_shares - 6) < 1e-9);
assert.equal(partialFlip.final_exit, flipAt);
assert.ok(Math.abs(stillOpen.buy_shares - 4) < 1e-9);
assert.equal(stillOpen.sell_shares, 0);
assert.equal(stillOpen.final_exit, null);
assert.deepEqual(stillOpen.sources, [eight]);

console.log('activity.check ok');
