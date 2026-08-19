import { createHash } from 'node:crypto';
import type { Config } from './config.js';
import type { Store } from './store.js';
import type { MarketPeer, PositionEvent } from './types.js';

export interface ConsensusResult {
  /** Other tracked wallets active in this same market, within the window. */
  peers: MarketPeer[];
  /**
   * Are all participants - including the trigger - on the same outcome and
   * side? Agreement and disagreement are both worth reporting, but they mean
   * opposite things and must never share a headline.
   */
  agree: boolean;
  /**
   * True only the first time this exact set of wallets is seen in this market.
   * Later top-ups by the same group report peers with `isNew` false, so the
   * channel gets one banner per group rather than one per fill.
   */
  isNew: boolean;
  /** Totals across everyone in the market, including the trigger. */
  totalSize: number;
  totalUsd: number;
}

/**
 * Find other tracked wallets trading the SAME MARKET inside the window.
 *
 * Scope is one market - one `conditionId` - and nothing wider. A fixture is
 * listed as roughly twenty markets (Game 1 winner, Game 2 winner, the series,
 * handicaps, totals, "to advance"), and a wallet backing a team on Game 2 has
 * bought a different contract from one backing it on Game 1. Reporting those
 * together read as agreement when the two had taken unrelated positions, so
 * cross-market matching is gone.
 *
 * Opposite outcomes inside one market DO count. "X bought A, Y bought B, both
 * on Game 1 winner" is two wallets you follow taking opposite sides of the
 * same contract - a disagreement, and worth seeing precisely because it is
 * one. `agree` distinguishes the two cases for the caller.
 */
export function findConsensus(event: PositionEvent, store: Store, cfg: Config): ConsensusResult {
  const since = event.lastFillAt - cfg.overlapWindowMs;
  const peers = store.findMarketPeers(event.conditionId, event.wallet, since);

  if (peers.length === 0) {
    return { peers, agree: true, isNew: false, totalSize: event.size, totalUsd: event.usd };
  }

  const agree = peers.every((p) => p.outcomeIndex === event.outcomeIndex && p.side === event.side);

  // Claimed per participating wallet set, per market. A new wallet joining
  // changes the set and earns a fresh banner; the same group adding does not.
  const wallets = [event.wallet, ...peers.map((p) => p.wallet)];
  const unique = [...new Set(wallets)].sort();
  const digest = createHash('sha1')
    .update([event.conditionId, agree ? 'agree' : 'split', unique.join(',')].join('|'))
    .digest('hex');

  return {
    peers,
    agree,
    isNew: store.claimConsensus(digest),
    totalSize: peers.reduce((sum, p) => sum + p.size, event.size),
    totalUsd: peers.reduce((sum, p) => sum + p.usd, event.usd),
  };
}
