/**
 * Checks for the Wallets page's pure part. Run from apps/dashboard:
 *   npx tsx lib/wallet-watch.check.ts
 */
import assert from 'node:assert/strict';
import {
  alignDaily,
  changeSince,
  cleanLabel,
  dailyPnl,
  fromLedger,
  jstDayKey,
  jstDayStart,
  jstMonthStart,
  jstWeekStart,
  parseWatchInput,
  sortByAllTime,
  summarize,
  valueAt,
  watchTotals,
  type WalletPnl,
} from './wallet-watch';

const a = '0x4f1d5ae26fc31472966e951af3183308736d8de2';
const b = '0x1c0f3e4c90a48e4dd93d0abcdf719a5a5f1599d0';
const c = '0x8c0b024c17831a0dde038547b7e791ae6a0d7aa5';

// ── parsing ──
assert.deepEqual(parseWatchInput(`${a.toUpperCase().replace('0X', '0x')} whale one\n${b}`), [
  { address: a, label: 'whale one' },
  { address: b, label: '' },
]);
assert.deepEqual(parseWatchInput(`big fish - ${a}`), [{ address: a, label: 'big fish' }]);
assert.deepEqual(parseWatchInput(`https://polymarket.com/profile/${a}`), [{ address: a, label: '' }]);
assert.deepEqual(parseWatchInput(`https://polymarket.com/profile/${a} - mine`), [{ address: a, label: 'mine' }]);
assert.deepEqual(parseWatchInput(`${a}, ${b}, ${c}`).map((e) => e.label), ['', '', '']);
assert.deepEqual(parseWatchInput(`${a} first\n${a} second\n${a}`), [{ address: a, label: 'second' }]);
assert.deepEqual(parseWatchInput(`0x${'ab'.repeat(32)}`), []);
assert.deepEqual(parseWatchInput(`x${a}`), []);
assert.deepEqual(parseWatchInput('nothing here'), []);
assert.equal(cleanLabel(`  ${'n'.repeat(60)}  `).length, 40);
assert.equal(cleanLabel(' | : name ; '), 'name');

// ── JST calendar: 00:00 JST = 15:00 UTC the day before ──
const utc = (s: string) => Date.parse(`${s}Z`) / 1000;
const ms = (s: string) => Date.parse(`${s}Z`);
// Sun 2026-11-15 16:52 JST
assert.equal(jstDayStart(ms('2026-11-15T07:52:00')), utc('2026-11-14T15:00:00'));
assert.equal(jstDayStart(ms('2026-11-15T14:59:59')), utc('2026-11-14T15:00:00')); // 23:59:59 JST
assert.equal(jstDayStart(ms('2026-11-15T15:00:00')), utc('2026-11-15T15:00:00')); // 00:00 JST Mon
// Week from Monday: Sun 11-15 JST belongs to the week of Mon 11-09.
assert.equal(jstWeekStart(ms('2026-11-15T07:52:00')), utc('2026-11-08T15:00:00'));
// Mon 11-16 00:00 JST starts a new week, at that very second.
assert.equal(jstWeekStart(ms('2026-11-15T15:00:00')), utc('2026-11-15T15:00:00'));
// Mon 11-16 08:59 JST is still Sunday 23:59 UTC - JST decides, not UTC.
assert.equal(jstWeekStart(ms('2026-11-15T23:59:00')), utc('2026-11-15T15:00:00'));
// Month from the 1st 00:00 JST.
assert.equal(jstMonthStart(ms('2026-11-15T07:52:00')), utc('2026-10-31T15:00:00'));
// 1 Dec 05:00 JST is still 30 Nov in UTC.
assert.equal(jstMonthStart(ms('2026-11-30T20:00:00')), utc('2026-11-30T15:00:00'));
// Across a year: 1 Jan 2027 00:30 JST.
assert.equal(jstMonthStart(ms('2026-12-31T15:30:00')), utc('2026-12-31T15:00:00'));
assert.equal(jstWeekStart(ms('2026-12-31T15:30:00')), utc('2026-12-27T15:00:00')); // Fri 1 Jan → Mon 28 Dec
assert.equal(jstDayKey(utc('2026-11-14T15:00:00')), '2026-11-15');
assert.equal(jstDayKey(utc('2026-11-14T14:59:59')), '2026-11-14');

// ── baselines ──
const s = (pts: Array<[string, number]>) => pts.map(([t, v]) => ({ timestamp: utc(t), v }));
const hist = s([
  ['2026-11-13T15:00:00', 10], // 11-14 00:00 JST
  ['2026-11-14T12:00:00', 30],
  ['2026-11-14T15:00:00', 25], // 11-15 00:00 JST
  ['2026-11-15T06:59:00', 4], // live
]);
assert.equal(valueAt(hist, utc('2026-11-14T15:00:00')), 25);
assert.equal(valueAt(hist, utc('2026-11-14T14:00:00')), 30);
assert.equal(valueAt(hist, utc('2026-11-01T00:00:00')), 0); // before the first trade
assert.equal(changeSince(hist, utc('2026-11-14T15:00:00')), -21);
assert.equal(changeSince(hist, utc('2026-11-15T07:00:00')), 0); // nothing newer yet
assert.equal(changeSince(hist, utc('2026-10-31T15:00:00')), 4); // wallet began inside the period: from 0
assert.equal(changeSince([], 0), 0);

// ── daily: per JST day, today to the latest point ──
// The first point sits exactly at 11-14 00:00 JST, so its 10 was made on 11-13.
assert.deepEqual(dailyPnl(hist, ms('2026-11-15T07:52:00')), [
  ['2026-11-13', 10],
  ['2026-11-14', 15],
  ['2026-11-15', -21],
]);
// The first day starts from 0: the history begins with the first trade.
assert.deepEqual(dailyPnl(s([['2026-11-14T03:00:00', -2.55]]), ms('2026-11-15T07:52:00')), [
  ['2026-11-14', -2.55],
  ['2026-11-15', 0],
]);
// Days sum to the all-time figure.
const days = dailyPnl(hist, ms('2026-11-15T07:52:00'));
assert.equal(days.reduce((x, [, v]) => x + v, 0), 4);

// ── summarize: num1110 on 2026-11-15, from its real JST-midnight points ──
const n1110 = [
  { timestamp: utc('2026-10-09T21:00:00'), economic_pnl: -2.55, fees: -0.1 },
  { timestamp: utc('2026-10-31T15:00:00'), economic_pnl: -14.14, fees: -1.2 },
  { timestamp: utc('2026-11-08T15:00:00'), economic_pnl: -17.38, fees: -1.5 },
  { timestamp: utc('2026-11-14T15:00:00'), economic_pnl: 2.98, fees: -16.09 },
  { timestamp: utc('2026-11-15T06:59:00'), economic_pnl: -72.21, fees: -23.52 },
];
const sm = summarize(b, 'num1110', n1110, ms('2026-11-15T07:52:00'));
assert.equal(sm.pnl.day!.toFixed(2), '-75.19');
assert.equal(sm.pnl.week!.toFixed(2), '-54.83');
assert.equal(sm.pnl.month!.toFixed(2), '-58.07');
assert.equal(sm.pnl.all, -72.21);
assert.equal(sm.fees, -23.52);
assert.equal(sm.known, true);
assert.equal(sm.daily[0]![0], '2026-10-10');
assert.equal(sm.daily[sm.daily.length - 1]![0], '2026-11-15');
assert.equal(sm.daily.reduce((x, [, v]) => x + v, 0).toFixed(2), '-72.21');
const none = summarize(c, null, [], ms('2026-11-15T07:52:00'));
assert.equal(none.known, false);
assert.deepEqual(none.daily, []);

// ── totals and order ──
const row = (address: string, all: number | null, day: number | null = 0): WalletPnl => ({
  address,
  name: null,
  pnl: { day, week: 0, month: 0, all },
  fees: all === null ? null : -2,
  daily: [],
  known: true,
  error: all === null ? 'Polymarket answered 500' : null,
  source: { kind: 'polymarket' },
});
const rows = [row(a, 120.5, -3), row(b, null, null), row(c, -20)];
const t = watchTotals(rows);
assert.equal(t.pnl.all, 100.5);
assert.equal(t.pnl.day, -3);
assert.deepEqual(t.missing, { day: 1, week: 0, month: 0, all: 1 });
assert.equal(t.fees, -4);
assert.deepEqual(sortByAllTime(rows).map((r) => r.address), [a, c, b]);

// ── alignment: one run of days, 0 before a wallet started, summed ──
const al = alignDaily([
  { address: a, daily: [['2026-11-13', 1], ['2026-11-14', 2], ['2026-11-15', 3]] },
  { address: b, daily: [['2026-11-15', 10]] },
]);
assert.deepEqual(al.total, [['2026-11-13', 1], ['2026-11-14', 2], ['2026-11-15', 13]]);
assert.deepEqual(al.byWallet.get(b), [['2026-11-13', 0], ['2026-11-14', 0], ['2026-11-15', 10]]);

// ── bot-linked: the ledger as the bot page reads it ──
// Slot 101 on 2026-11-15 (Sun): closed-position P&L per JST day 11/13 +26.3,
// 11/14 -0.3, 11/15 -74.25; Overview: Realised -48.23, Total -48.38.
const led = fromLedger(
  b,
  'num1110',
  { bot: 101, label: 'live-esports-portfolio-101' },
  [
    ['2026-11-15', -74.25],
    ['2026-11-13', 26.32],
    ['2026-11-14', -0.3],
  ],
  -48.38,
  ms('2026-11-15T07:52:00'),
);
assert.equal(led.pnl.day!.toFixed(2), '-74.25'); // the bot page's 11/15 bar
assert.equal(led.pnl.week!.toFixed(2), '-48.23'); // Mon 11/9 on: all three days
assert.equal(led.pnl.month!.toFixed(2), '-48.23');
assert.equal(led.pnl.all, -48.38); // bot_state.total_pnl = the Overview's Total
assert.deepEqual(led.daily.map(([d]) => d), ['2026-11-13', '2026-11-14', '2026-11-15']);
assert.deepEqual(led.source, { kind: 'bot', bot: 101, label: 'live-esports-portfolio-101' });
assert.equal(led.fees, null);
// Quiet days are filled with 0 through today; a close dated after today is ignored.
const gap = fromLedger(b, null, { bot: 100, label: 'x' }, [['2026-11-12', 5], ['2026-11-16', 9]], 0, ms('2026-11-15T07:52:00'));
assert.deepEqual(gap.daily, [['2026-11-12', 5], ['2026-11-13', 0], ['2026-11-14', 0], ['2026-11-15', 0]]);
assert.equal(gap.pnl.day, 0);
// The week turns on Monday JST: on Mon 11-16 09:00 JST only that day counts.
const mon = fromLedger(b, null, { bot: 100, label: 'x' }, [['2026-11-15', -3], ['2026-11-16', 2]], -1, ms('2026-11-16T00:00:00'));
assert.equal(mon.pnl.week, 2);
assert.equal(mon.pnl.month, -1);
assert.equal(mon.pnl.all, -1);

console.log('wallet-watch checks passed');
