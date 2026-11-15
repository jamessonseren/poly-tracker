/**
 * Checks for the Wallets page's pure part. Run from apps/dashboard:
 *   npx tsx lib/wallet-watch.check.ts
 */
import assert from 'node:assert/strict';
import {
  changeSince,
  cleanLabel,
  jstMidnight,
  parseWatchInput,
  sortByAllTime,
  watchTotals,
  windowChange,
  type WalletPnl,
} from './wallet-watch';

const a = '0x4f1d5ae26fc31472966e951af3183308736d8de2';
const b = '0x1c0f3e4c90a48e4dd93d0abcdf719a5a5f1599d0';
const c = '0x8c0b024c17831a0dde038547b7e791ae6a0d7aa5';

// One per line, name after it, checksummed case lowered.
assert.deepEqual(parseWatchInput(`${a.toUpperCase().replace('0X', '0x')} whale one\n${b}`), [
  { address: a, label: 'whale one' },
  { address: b, label: '' },
]);

// A name before the address, separators trimmed, a profile URL is not a name.
assert.deepEqual(parseWatchInput(`big fish - ${a}`), [{ address: a, label: 'big fish' }]);
assert.deepEqual(parseWatchInput(`https://polymarket.com/profile/${a}`), [{ address: a, label: '' }]);
assert.deepEqual(parseWatchInput(`https://polymarket.com/profile/${a} - mine`), [{ address: a, label: 'mine' }]);

// Several on one line (a comma list): no names, since none can be told apart.
assert.deepEqual(parseWatchInput(`${a}, ${b}, ${c}`).map((e) => e.label), ['', '', '']);
assert.equal(parseWatchInput(`${a}, ${b}, ${c}`).length, 3);

// Duplicates kept once; a later name wins, a later bare line does not erase it.
assert.deepEqual(parseWatchInput(`${a} first\n${a} second\n${a}`), [{ address: a, label: 'second' }]);

// A tx hash (64 hex) is not an address, nor is an address glued to letters.
assert.deepEqual(parseWatchInput(`0x${'ab'.repeat(32)}`), []);
assert.deepEqual(parseWatchInput(`x${a}`), []);
assert.deepEqual(parseWatchInput('nothing here'), []);

assert.equal(cleanLabel(`  ${'n'.repeat(60)}  `).length, 40);
assert.equal(cleanLabel(' | : name ; '), 'name');

// Totals skip unread figures and count them; zero (no trading) still counts.
const row = (address: string, all: number | null, day: number | null = 0): WalletPnl => ({
  address,
  name: null,
  pnl: { today: day, day, week: 0, month: 0, all },
  fees: all === null ? null : -2,
  known: true,
  error: all === null ? 'Polymarket answered 500' : null,
});
const rows = [row(a, 120.5, -3), row(b, null, null), row(c, -20)];
const t = watchTotals(rows);
assert.equal(t.pnl.all, 100.5);
assert.equal(t.pnl.day, -3);
assert.deepEqual(t.missing, { today: 1, day: 1, week: 0, month: 0, all: 1 });
assert.equal(t.fees, -4);

// A window is last minus first trade_pnl, as the profile shows it: b2b6's 1D
// on 2026-11-15 went 216.895 → 171.48 = -45.42 (the profile said -$45.42;
// the leaderboard said +$0.55). Nulls skipped; under two points = no change.
assert.equal(windowChange([{ trade_pnl: 216.895013 }, { trade_pnl: 190 }, { trade_pnl: 171.48 }]).toFixed(2), '-45.42');
assert.equal(windowChange([{ trade_pnl: null }, { trade_pnl: 5 }, { trade_pnl: 8 }, {}]), 3);
assert.equal(windowChange([{ trade_pnl: 7 }]), 0);
assert.equal(windowChange([]), 0);

// 00:00 JST is 15:00 UTC the day before, whatever the hour.
const utc = (s: string) => Date.parse(`${s}Z`) / 1000;
assert.equal(jstMidnight(Date.parse('2026-11-15T07:52:00Z')), utc('2026-11-14T15:00:00'));
assert.equal(jstMidnight(Date.parse('2026-11-15T14:59:59Z')), utc('2026-11-14T15:00:00')); // 23:59:59 JST
assert.equal(jstMidnight(Date.parse('2026-11-15T15:00:00Z')), utc('2026-11-15T15:00:00')); // 00:00 JST next day
assert.equal(jstMidnight(Date.parse('2026-11-14T15:00:00Z')), utc('2026-11-14T15:00:00'));

// Today = latest minus the snapshot at (or last before) midnight.
const mid = utc('2026-11-14T15:00:00');
const pt = (h: number, v: number) => ({ timestamp: mid + h * 3600, trade_pnl: v });
assert.equal(changeSince([pt(-7, 216.9), pt(-1, 200), pt(0, 190), pt(5, 180), pt(16, 171.48)], mid).toFixed(2), '-18.52');
// No snapshot at midnight: the last one before it.
assert.equal(changeSince([pt(-2, 10), pt(1, 12), pt(3, 15)], mid), 5);
// Series starting after midnight (hourly lagging): its first point.
assert.equal(changeSince([pt(1, 12), pt(3, 15)], mid), 3);
// Just past midnight, nothing newer than the midnight snapshot yet.
assert.equal(changeSince([pt(-1, 10), pt(0, 12)], mid), 0);
// 1W's 3 h point at midnight backs up an hourly series that starts later;
// order of the merged input does not matter.
assert.equal(changeSince([pt(-3, 9), pt(0, 10), pt(3, 14), pt(2, 13), pt(4, 16)], mid), 6);
assert.equal(changeSince([], mid), 0);

// Best all-time first, unread last.
assert.deepEqual(sortByAllTime(rows).map((r) => r.address), [a, c, b]);

console.log('wallet-watch checks passed');
