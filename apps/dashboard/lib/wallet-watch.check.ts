/**
 * Checks for the Wallets page's pure part. Run from apps/dashboard:
 *   npx tsx lib/wallet-watch.check.ts
 */
import assert from 'node:assert/strict';
import {
  alignDaily,
  cleanLabel,
  conditionsToResolve,
  fromStart,
  holdsAny,
  jstDayKey,
  jstDayStart,
  jstMonthStart,
  jstWeekStart,
  parseWatchInput,
  sortByAllTime,
  summarize,
  walletLedger,
  watchTotals,
  type ActivityRow,
  type HeldPrice,
  type WalletPnl,
} from './wallet-watch';

const a = '0x4f1d5ae26fc31472966e951af3183308736d8de2';
const b = '0x1c0f3e4c90a48e4dd93d0abcdf719a5a5f1599d0';
const c = '0x8c0b024c17831a0dde038547b7e791ae6a0d7aa5';
const near = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-9, `${x} != ${y}`);

// ── parsing ──
assert.deepEqual(parseWatchInput(`${a.toUpperCase().replace('0X', '0x')} whale one\n${b}`), [
  { address: a, label: 'whale one' },
  { address: b, label: '' },
]);
assert.deepEqual(parseWatchInput(`https://polymarket.com/profile/${a} - mine`), [{ address: a, label: 'mine' }]);
assert.deepEqual(parseWatchInput(`${a}, ${b}, ${c}`).map((e) => e.label), ['', '', '']);
assert.deepEqual(parseWatchInput(`0x${'ab'.repeat(32)}`), []);
assert.deepEqual(parseWatchInput(`x${a}`), []);
assert.equal(cleanLabel(' | : name ; '), 'name');

// ── JST calendar: 00:00 JST = 15:00 UTC the day before ──
const utc = (s: string) => Date.parse(`${s}Z`) / 1000;
const ms = (s: string) => Date.parse(`${s}Z`);
assert.equal(jstDayStart(ms('2026-11-15T07:52:00')), utc('2026-11-14T15:00:00'));
assert.equal(jstDayStart(ms('2026-11-15T14:59:59')), utc('2026-11-14T15:00:00')); // 23:59:59 JST
assert.equal(jstWeekStart(ms('2026-11-15T07:52:00')), utc('2026-11-08T15:00:00')); // Sun → Mon 11-09
assert.equal(jstWeekStart(ms('2026-11-15T23:59:00')), utc('2026-11-15T15:00:00')); // Mon 08:59 JST, Sun in UTC
assert.equal(jstMonthStart(ms('2026-11-30T20:00:00')), utc('2026-11-30T15:00:00')); // 1 Dec 05:00 JST
assert.equal(jstWeekStart(ms('2026-12-31T15:30:00')), utc('2026-12-27T15:00:00')); // Fri 1 Jan 2027 → Mon 28 Dec
assert.equal(jstDayKey(utc('2026-11-14T15:00:00')), '2026-11-15');

// ── the ledger: the bot's rule on Polymarket activity ──
const T = (s: string) => utc(s);
const buy = (token: string, cond: string, size: number, price: number, usdc: number, at: string): ActivityRow => ({
  type: 'TRADE', side: 'BUY', token_id: token, condition_id: cond, size, price, usdc_size: usdc, timestamp: T(at),
});
const sell = (token: string, cond: string, size: number, price: number, usdc: number, at: string): ActivityRow => ({
  type: 'TRADE', side: 'SELL', token_id: token, condition_id: cond, size, price, usdc_size: usdc, timestamp: T(at),
});
const redeem = (token: string, cond: string, size: number, usdc: number, at: string): ActivityRow => ({
  type: 'REDEEM', side: '', token_id: token, condition_id: cond, size, price: 0, usdc_size: usdc, timestamp: T(at),
});
const rows: ActivityRow[] = [
  // W: bought 10 + 10 at a fee, half sold on 11-14 JST, the rest redeemed as a winner.
  buy('W', '0xC1', 10, 0.5, 5.125, '2026-11-13T01:00:00'),
  buy('W', '0xC1', 10, 0.6, 6.12, '2026-11-13T02:00:00'),
  sell('W', '0xC1', 10, 0.7, 6.895, '2026-11-14T01:00:00'),
  redeem('W', '0xC1', 10, 10, '2026-11-14T03:00:00'),
  // L: a loser, resolved 11-13 JST but redeemed for $0 two days later in a batch.
  buy('L', '0xC2', 8, 0.25, 2.075, '2026-11-12T23:00:00'),
  redeem('L', '0xC2', 8, 0, '2026-11-15T06:16:00'),
  // S: resolved, never redeemed: booked at its payout ($0) on the day it resolved.
  buy('S', '0xC3', 4, 0.5, 2.05, '2026-11-14T10:00:00'),
  // O: still open, marked at 0.8.
  buy('O', '0xC4', 5, 0.4, 2.06, '2026-11-15T01:00:00'),
  // X: shares that never came from a buy (a split): no cost to book against, skipped.
  sell('X', '0xC5', 3, 0.5, 1.5, '2026-11-15T02:00:00'),
  // Not trades: left out, as the bot's ledger has none.
  { type: 'REWARD', token_id: '', condition_id: '', size: 0, usdc_size: 9, timestamp: T('2026-11-15T03:00:00') },
];
const held = new Map<string, HeldPrice>([
  ['S', { current_price: 0, redeemable: true }],
  ['O', { current_price: 0.8, redeemable: false }],
  // Listed though already redeemed (the positions list lags): shares left are 0, so not booked twice.
  ['L', { current_price: 0, redeemable: true }],
]);
assert.deepEqual(conditionsToResolve(rows, held).sort(), ['0xc1', '0xc2', '0xc3']);
const resolvedAt = new Map([
  ['0xc1', T('2026-11-14T02:30:00')], // 11-14 JST
  ['0xc2', T('2026-11-13T05:00:00')], // 11-13 JST - not the 11-15 redeem
  ['0xc3', T('2026-11-14T20:00:00')], // 11-15 05:00 JST
]);
const now = ms('2026-11-15T07:52:00'); // Sun 11-15 16:52 JST
const L = walletLedger(rows, held, resolvedAt, now / 1000);
const avgW = (5.125 + 6.12) / 20;
// W's sell and redemption, each against W's average buy cost (fees in).
near(L.closes[1]![1], 6.895 - avgW * 10);
near(L.closes[2]![1], 10 - avgW * 10);
// L dated by its market's resolution, not its redeem.
assert.equal(L.closes[0]![0], T('2026-11-13T05:00:00'));
near(L.closes[0]![1], -2.075);
// S booked at its payout when it resolved.
assert.equal(L.closes[3]![0], T('2026-11-14T20:00:00'));
near(L.closes[3]![1], -2.05);
assert.equal(L.closes.length, 4); // X skipped, REWARD ignored, L not twice
near(L.unrealized, 5 * 0.8 - 2.06);
near(L.realized, 6.895 + 10 - 5.125 - 6.12 - 2.075 - 2.05);
assert.equal(L.firstAt, T('2026-11-12T23:00:00'));

const sm = summarize(b, 'num1110', L, now);
near(sm.pnl.day!, -2.05); // only S settled today (11-15 JST)
near(sm.pnl.week!, L.realized); // all since Mon 11-09
near(sm.pnl.month!, L.realized);
near(sm.pnl.all!, L.realized + L.unrealized);
assert.deepEqual(sm.daily.map(([d]) => d), ['2026-11-13', '2026-11-14', '2026-11-15']);
near(sm.daily[0]![1], -2.075);
near(sm.daily[1]![1], 6.895 + 10 - avgW * 20);
near(sm.daily[2]![1], -2.05);
near(sm.daily.reduce((s, [, v]) => s + v, 0), L.realized); // days add up to the realised total
assert.equal(sm.known, true);
// A redemption with no resolution time known falls back to its own time.
const fallback = walletLedger([buy('L', '0xC2', 8, 0.25, 2.075, '2026-11-12T23:00:00'), redeem('L', '0xC2', 8, 0, '2026-11-15T06:16:00')], new Map(), new Map(), now / 1000);
assert.equal(fallback.closes[0]![0], T('2026-11-15T06:16:00'));
// The start: nothing before it counts. From 11-14 00:00 JST, W's buys (11-13)
// are gone, so its sale and redemption have no cost on record and book
// nothing - as in a bot's ledger, which holds only its own run; L's buy is
// gone too. S (bought 11-14 19:00 JST) and O remain.
const start = T('2026-11-13T15:00:00');
const kept = fromStart(rows, start);
assert.ok(kept.every((r) => r.timestamp >= start)); // W's 11-13 buys and L's buy dropped...
assert.equal(rows.length - kept.length, 3);
const Ls = walletLedger(kept, held, resolvedAt, now / 1000);
assert.equal(Ls.closes.length, 1); // ...but only S books: W and L have no buys left
near(Ls.realized, -2.05);
near(Ls.unrealized, 5 * 0.8 - 2.06);
assert.equal(Ls.firstAt, T('2026-11-14T01:00:00')); // W's sale: the first trade after the start, though it books nothing
const ss = summarize(b, null, Ls, now);
assert.deepEqual(ss.daily.map(([d]) => d), ['2026-11-14', '2026-11-15']); // from the first trade after the start
near(ss.pnl.all!, -2.05 + 5 * 0.8 - 2.06);
assert.equal(fromStart(rows, null), rows);

// The positions list is asked for only while something bought is still held.
assert.equal(holdsAny(rows), true); // S and O
const doneRows = rows.filter((r) => r.token_id === 'W' || r.token_id === 'L' || r.token_id === 'X');
assert.equal(holdsAny(doneRows), false); // W sold + redeemed, L redeemed, X never bought
assert.equal(holdsAny([buy('D', '0xC6', 5, 0.5, 2.5, '2026-11-15T01:00:00'), sell('D', '0xC6', 4.995, 0.6, 3, '2026-11-15T02:00:00')]), false); // dust
assert.equal(holdsAny([]), false);

// No trades: no record.
const none = summarize(c, null, walletLedger([], new Map(), new Map(), now / 1000), now);
assert.equal(none.known, false);
assert.deepEqual(none.daily, []);

// ── totals and order ──
const row = (address: string, all: number | null, day: number | null = 0): WalletPnl => ({
  address,
  name: null,
  pnl: { day, week: 0, month: 0, all },
  daily: [],
  known: true,
  error: all === null ? 'Polymarket answered 500' : null,
});
const rs = [row(a, 120.5, -3), row(b, null, null), row(c, -20)];
const t = watchTotals(rs);
assert.equal(t.pnl.all, 100.5);
assert.deepEqual(t.missing, { day: 1, week: 0, month: 0, all: 1 });
assert.deepEqual(sortByAllTime(rs).map((r) => r.address), [a, c, b]);

// ── alignment: one run of days, 0 before a wallet started, summed ──
const al = alignDaily([
  { address: a, daily: [['2026-11-13', 1], ['2026-11-14', 2], ['2026-11-15', 3]] },
  { address: b, daily: [['2026-11-15', 10]] },
]);
assert.deepEqual(al.total, [['2026-11-13', 1], ['2026-11-14', 2], ['2026-11-15', 13]]);
assert.deepEqual(al.byWallet.get(b), [['2026-11-13', 0], ['2026-11-14', 0], ['2026-11-15', 10]]);

console.log('wallet-watch checks passed');
