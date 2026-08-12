import { createHash } from 'node:crypto';
import type { Config } from './config.js';
import type { Store } from './store.js';
import type { PeerActivity, PositionEvent } from './types.js';

export interface ConsensusResult {
  /** Other tracked wallets on the same outcome and side, newest first. */
  peers: PeerActivity[];
  /**
   * True only the first time this exact set of wallets is seen agreeing.
   * Further top-ups by the same group report peers with `isNew` false, so the
   * channel gets one consensus banner per group rather than one per fill.
   */
  isNew: boolean;
  /** Every participating wallet including the triggering one. */
  totalSize: number;
  totalUsd: number;
}

/**
 * Look for other targets that took the same side of the same outcome inside
 * the configured window.
 *
 * Matching on (conditionId, outcomeIndex, side) means "both bought Gen.G to
 * win" counts as agreement while "one bought Gen.G, one bought T1" does not -
 * those are different outcomeIndex values on the same event.
 */
export function findConsensus(event: PositionEvent, store: Store, cfg: Config): ConsensusResult {
  const since = event.lastFillAt - cfg.overlapWindowMs;
  const peers = store.findPeers(event.conditionId, event.outcomeIndex, event.side, event.wallet, since);

  if (peers.length === 0) {
    return { peers, isNew: false, totalSize: event.size, totalUsd: event.usd };
  }

  const wallets = [event.wallet, ...peers.map((p) => p.wallet)].sort();
  const digest = createHash('sha1')
    .update([event.conditionId, event.outcomeIndex, event.side, wallets.join(',')].join('|'))
    .digest('hex');

  return {
    peers,
    isNew: store.claimConsensus(digest),
    totalSize: peers.reduce((sum, p) => sum + p.size, event.size),
    totalUsd: peers.reduce((sum, p) => sum + p.usd, event.usd),
  };
}
