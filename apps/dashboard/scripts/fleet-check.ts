/**
 * Checks the Bots page's figures (lib/fleet.ts). The bot's selftest cannot reach
 * dashboard code, so this runs on its own: `npx tsx scripts/fleet-check.ts`.
 */
import assert from 'node:assert/strict';
import type { SettledDay } from '../lib/db';
import { dayBack, expectedFor, lastDays, oneDay, shortSigned, wholeRun, windowRoi } from '../lib/fleet';
import type { ReviewRun, ReviewSubject } from '../lib/reviews';

const now = Date.now();
// $10 staked per settled position.
const row = (back: number, pnl: number, entries = 1): SettledDay => ({
  bot: 1,
  day: dayBack(back, now),
  pnl,
  entries,
  staked: 10 * entries,
});
const rows = [row(0, 3, 2), row(1, -1), row(6, 2), row(7, 10), row(35, 4)];

// One day is that day alone; a window takes today and the days before it.
assert.deepEqual([oneDay(rows, 0, now).pnl, oneDay(rows, 0, now).entries], [3, 2]);
assert.equal(oneDay(rows, 2, now).entries, 0);
const week = lastDays(rows, 7, now);
assert.deepEqual([week.pnl, week.entries, week.days.length], [4, 4, 7], 'day 7 back is outside 7D');
assert.equal(week.days.at(-1), 3, 'today is the last point');

// A whole run counts everything and starts its line on the run's first day.
const run = wholeRun(rows, new Date(now - 40 * 86_400_000).toISOString(), now);
assert.deepEqual([run.pnl, run.entries, run.days.length], [18, 6, 41]);
assert.equal(run.days.reduce((s, d) => s + d, 0), 18, 'the line ends on the total');
assert.equal(wholeRun([row(2, 5)], new Date(now - 2 * 86_400_000).toISOString(), now).pnl, 5, "a start day keeps its own result");
assert.equal(wholeRun([row(2, 5)], new Date(now - 2 * 86_400_000).toISOString(), now).days[0], 5);

// ROI is settled P&L over what those same positions cost.
assert.equal(windowRoi(week), 4 / 40);
assert.equal(windowRoi(run), 18 / 60);
assert.equal(windowRoi(oneDay(rows, 2, now)), null, 'nothing settled, no ROI');

// Expected monthly P&L is the graded $1 figure × the bot's own stake; entries do not scale.
const subject = (o: Partial<ReviewSubject>): ReviewSubject =>
  ({ kind: 'paper', wallet: '', slot: null, label: '', letter: 'A', r3: null, suggested: null, ...o }) as ReviewSubject;
const cell = { roi: 0.4, ci: [0.06, 0.76] as [number, number], perMonth: 32, monthlyProfit: 13, winRate: 0.7 };
const review = (subjects: ReviewSubject[]) => ({ subjects }) as Pick<ReviewRun, 'subjects'>;
const bot = { bot: 7, wallets: ['0xABC'], size_usd: 2 };
const gates = { minCopyUsd: 100, maxSlippageCents: 2 };

assert.equal(expectedFor(bot, gates, null), null);
const graded = expectedFor(bot, gates, review([subject({ slot: 7, r3: cell })]));
assert.deepEqual([graded?.monthlyUsd, graded?.perMonth], [26, 32]);
assert.equal(expectedFor(bot, gates, review([subject({ slot: 8, r3: cell })])), null, 'another slot says nothing');

// A candidate's grade counts only for a bot on the gates it suggested: its r3 is at the screen's defaults.
const cand = (minUsd: number) =>
  subject({ kind: 'candidate', wallet: '0xabc', r3: { ...cell, roi: 0.9 }, suggested: { minUsd, cap: 2, roi: 0.2, monthlyProfit: 5 } });
const added = expectedFor(bot, gates, review([cand(100)]));
assert.deepEqual([added?.monthlyUsd, added?.perMonth], [10, 25]);
assert.equal(expectedFor(bot, gates, review([cand(500)])), null);

assert.equal(shortSigned(3), '+$3.00');
assert.equal(shortSigned(-123.45), '−$123');
assert.equal(shortSigned(-0.001), '+$0.00');

console.log('fleet-check ok');
