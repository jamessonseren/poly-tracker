/**
 * What a bot did with one of its targets' fills, in a word the dashboard can
 * show beside the trade: copied, deferred, or skipped and why.
 *
 * Until 2026-11-06 a skip lived only in the bot's text trade log (~1,800 a
 * day across the bots), so the dashboard could show what a bot bought but not
 * what it passed on - a target's card said nothing about why its trades were
 * not copied. The copier's reasons are free text, written for the log; this
 * reads them back into a fixed set the page can colour and count. A new skip
 * reason that matches nothing here shows as plain "skip" with its full text.
 */
import type { CopyDecision } from './copier.js';

export type DecisionKind =
  | 'copied'
  | 'sold'
  | 'pending'
  | 'deferred'
  | 'failed'
  | 'cancelled'
  | 'floor'
  | 'slippage'
  | 'max-price'
  | 'scope'
  | 'days-to-end'
  | 'sell-ignored'
  | 'held'
  | 'daily-limit'
  | 'cash'
  | 'max-open'
  | 'paused'
  | 'maker'
  | 'queue-full'
  | 'no-liquidity'
  | 'not-held'
  | 'skip';

/** Skip reasons, first match wins - each pattern is the copier's own wording. */
const SKIPS: Array<[RegExp, DecisionKind]> = [
  [/below its MIN_COPY_USD/, 'floor'],
  // Up past the cap, or (a deferred entry) down past it while it waited.
  [/^book (moved .* past|fell .* below) their/, 'slippage'],
  [/above MAX_BUY_PRICE/, 'max-price'],
  [/^outside (its SCOPE|this target's scope)/, 'scope'],
  // A market type its markets: filter leaves out (market-filter.ts) - a narrower scope.
  [/ is outside markets:/, 'scope'],
  // A league its leagues: filter leaves out (league-filter.ts) - likewise.
  [/ is outside leagues:/, 'scope'],
  // A buy outside its timing: (entry-timing.ts) - pre-game under inplay, in-play under pregame.
  [/\(timing:(inplay|pregame)\)$/, 'scope'],
  [/MAX_DAYS_TO_END/, 'days-to-end'],
  [/^sell ignored/, 'sell-ignored'],
  [/^deferred entry cancelled/, 'cancelled'],
  // Joined an entry already waiting for kickoff: the same trade, still deferred.
  [/^already deferred until/, 'deferred'],
  [/^(already entered this outcome|another signal claimed|capped: )/, 'held'],
  [/daily limit reached/, 'daily-limit'],
  [/exhausted \(/, 'cash'],
  [/^at MAX_OPEN_POSITIONS/, 'max-open'],
  [/target is paused/, 'paused'],
  [/TAKER_ONLY/, 'maker'],
  [/^defer queue full/, 'queue-full'],
  [/^no (book liquidity|bids|bid depth)/, 'no-liquidity'],
  [/^no open position in this outcome/, 'not-held'],
];

export function decisionKind(d: Pick<CopyDecision, 'action' | 'reason'> & { signal: { side: string } }): DecisionKind {
  switch (d.action) {
    case 'filled':
      return d.signal.side === 'SELL' ? 'sold' : 'copied';
    case 'pending':
    case 'deferred':
    case 'failed':
      return d.action;
    default:
      return SKIPS.find(([re]) => re.test(d.reason))?.[1] ?? 'skip';
  }
}
