/**
 * When a portfolio's buys may be copied, relative to the market's kickoff
 * (Gamma `gameStartTime`), judged by the TARGET's fill time:
 *
 *   timing:any      every buy (the default)
 *   timing:pregame  only fills before kickoff (the old COPY<N>_PREGAME_ONLY)
 *   timing:inplay   only fills at or after kickoff
 *
 * A market with no kickoff (an outright, a non-sports market) is copied under
 * `pregame` - it was never in play - and skipped under `inplay`, which by
 * definition copies only games under way.
 *
 * Why `inplay` (user, 2026-11-20): on live slot 101 (11-12..11-20) basketball
 * buys whose target filled before tip-off lost $223 on 74 copies (-32%), in
 * both halves (-20% before 11-16, -31% after) and on 4 of its 5 NBA wallets,
 * while the same portfolios' in-play buys made +12%. Slippage on those buys was
 * ~0c, so it is the targets' pregame picks, not our price. Across slots 100 and
 * 101, a copy of any target fill made 1-6h, 6h+ or <1h before kickoff lost 11-20%;
 * in-play fills made +4%. Soccer ran the other way, so it is a per-portfolio
 * gate, not a bot-wide one.
 */

export const ENTRY_TIMINGS = ['any', 'pregame', 'inplay'] as const;
export type EntryTiming = (typeof ENTRY_TIMINGS)[number];

/** `inplay`, `in-play`, `pregame`, `pre`, `any`, ... → the timing, or null. */
export function parseEntryTiming(value: string): EntryTiming | null {
  const v = value.trim().toLowerCase().replace(/[-_\s]/g, '');
  if (v === 'any' || v === 'all') return 'any';
  if (v === 'pregame' || v === 'pre' || v === 'prematch') return 'pregame';
  if (v === 'inplay' || v === 'live' || v === 'ingame') return 'inplay';
  return null;
}

/** Human name, for notices and the dashboard. */
export const entryTimingLabel = (t: EntryTiming): string =>
  t === 'pregame' ? 'pre-game only' : t === 'inplay' ? 'in-play only' : 'any time';

/**
 * Why this buy is skipped under `timing`, or null when it is copied.
 * `fillAt` is the target's fill (block time when known), `gameStartMs` the
 * market's kickoff (0 = none).
 */
export function entryTimingSkip(timing: EntryTiming, fillAt: number, gameStartMs: number): string | null {
  if (timing === 'pregame') {
    return gameStartMs > 0 && fillAt >= gameStartMs ? 'in-play - kickoff has passed (timing:pregame)' : null;
  }
  if (timing === 'inplay') {
    if (gameStartMs <= 0) return 'no kickoff - never in play (timing:inplay)';
    if (fillAt < gameStartMs) {
      const mins = Math.round((gameStartMs - fillAt) / 60_000);
      return `pre-game - their fill was ${mins >= 120 ? `${(mins / 60).toFixed(1)}h` : `${mins}m`} before kickoff (timing:inplay)`;
    }
  }
  return null;
}
