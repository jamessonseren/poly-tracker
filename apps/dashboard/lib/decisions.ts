/**
 * What a bot did with a target's fill, as the target card shows it. The kinds
 * are the bot's (apps/bot/src/copy/decisions.ts); a kind this list does not
 * know yet shows as a plain skip, with the bot's full reason on hover.
 */
export type DecisionTone = 'copy' | 'wait' | 'fail' | 'skip';

const KINDS: Record<string, { label: string; tone: DecisionTone }> = {
  copied: { label: 'Copied', tone: 'copy' },
  sold: { label: 'Sold', tone: 'copy' },
  pending: { label: 'Pending', tone: 'wait' },
  deferred: { label: 'Deferred', tone: 'wait' },
  failed: { label: 'Failed', tone: 'fail' },
  cancelled: { label: 'Cancelled', tone: 'skip' },
  floor: { label: 'Skip · floor', tone: 'skip' },
  slippage: { label: 'Skip · slippage', tone: 'skip' },
  'max-price': { label: 'Skip · max price', tone: 'skip' },
  scope: { label: 'Skip · scope', tone: 'skip' },
  'days-to-end': { label: 'Skip · ends late', tone: 'skip' },
  'sell-ignored': { label: 'Skip · sell', tone: 'skip' },
  held: { label: 'Skip · already in', tone: 'skip' },
  'daily-limit': { label: 'Skip · daily limit', tone: 'skip' },
  cash: { label: 'Skip · no cash', tone: 'skip' },
  'max-open': { label: 'Skip · max open', tone: 'skip' },
  paused: { label: 'Skip · paused', tone: 'skip' },
  maker: { label: 'Skip · maker fill', tone: 'skip' },
  'queue-full': { label: 'Skip · queue full', tone: 'skip' },
  'no-liquidity': { label: 'Skip · no liquidity', tone: 'skip' },
  'not-held': { label: 'Skip · not held', tone: 'skip' },
  skip: { label: 'Skip', tone: 'skip' },
};

export function decisionLabel(kind: string): { label: string; tone: DecisionTone } {
  return KINDS[kind] ?? KINDS.skip!;
}

/** The short word for a count chip: "floor", "slippage", "copied". */
export function decisionWord(kind: string): string {
  return decisionLabel(kind).label.replace(/^Skip · /, '').toLowerCase();
}
