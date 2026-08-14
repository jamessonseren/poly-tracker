import { createHash } from 'node:crypto';
import type { Config } from './config.js';
import type { Store } from './store.js';
import type { PeerActivity, PositionEvent, RelatedPeer } from './types.js';

/**
 * Outcome names that repeat across unrelated markets inside one event.
 *
 * A Counter-Strike match carries several "Over/Under" markets (map 1 rounds,
 * map 2 rounds, games total) and neg-risk events list every contender as its
 * own Yes/No market. Matching a team name across markets is a real signal;
 * matching "Yes" or "Over" would pair up completely different bets - and on a
 * neg-risk event it would report two targets backing OPPOSITE teams as
 * agreement, since both sit at outcome "Yes".
 */
const GENERIC_OUTCOMES = new Set(['yes', 'no', 'over', 'under', 'draw', 'other', 'tie']);

export function isGenericOutcome(outcome: string): boolean {
  return GENERIC_OUTCOMES.has(outcome.trim().toLowerCase());
}

export interface ConsensusResult {
  /** Same market, same outcome, same side - the strong signal. */
  peers: PeerActivity[];
  /** Same team elsewhere in the same event. Empty when scope is 'market'. */
  related: RelatedPeer[];
  /**
   * True only the first time this exact set of wallets is seen agreeing.
   * Further top-ups by the same group report peers with `isNew` false, so the
   * channel gets one consensus banner per group rather than one per fill.
   */
  isNew: boolean;
  /** Totals across the exact-market participants, including the trigger. */
  totalSize: number;
  totalUsd: number;
}

/**
 * Look for other targets that took the same side of the same outcome inside
 * the configured window.
 *
 * Two tiers:
 *   - `peers`   - identical market and outcome. "Both bought Gen.G to win."
 *   - `related` - same team, same event, different market. "One backed Astralis
 *                 on map 1, the other on the series." Only populated when
 *                 CONSENSUS_SCOPE=event.
 *
 * Opposite outcomes never match: "one bought Gen.G, one bought T1" are
 * different outcomeIndex values and different outcome names.
 */
export function findConsensus(event: PositionEvent, store: Store, cfg: Config): ConsensusResult {
  const since = event.lastFillAt - cfg.overlapWindowMs;
  const peers = store.findPeers(event.conditionId, event.outcomeIndex, event.side, event.wallet, since);

  const related =
    cfg.consensusScope === 'event' && !isGenericOutcome(event.outcome)
      ? store.findRelatedPeers(
          event.eventSlug,
          event.outcome,
          event.side,
          event.conditionId,
          event.wallet,
          since,
        )
      : [];

  if (peers.length === 0 && related.length === 0) {
    return { peers, related, isNew: false, totalSize: event.size, totalUsd: event.usd };
  }

  // The banner is claimed per participating wallet set. Related wallets are
  // part of the set, so a cross-market join announces itself once too.
  const wallets = [event.wallet, ...peers.map((p) => p.wallet), ...related.map((r) => r.wallet)];
  const unique = [...new Set(wallets)].sort();
  const digest = createHash('sha1')
    .update([event.eventSlug || event.conditionId, event.outcome, event.side, unique.join(',')].join('|'))
    .digest('hex');

  return {
    peers,
    related,
    isNew: store.claimConsensus(digest),
    totalSize: peers.reduce((sum, p) => sum + p.size, event.size),
    totalUsd: peers.reduce((sum, p) => sum + p.usd, event.usd),
  };
}
