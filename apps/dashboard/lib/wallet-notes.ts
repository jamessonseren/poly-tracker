/**
 * Hand-written context for the wallet-analysis page: the things the screening
 * numbers cannot say on their own. Keyed by lower-case address.
 *
 * Grades and most pros / cons are derived from the numbers in
 * `wallet-analysis.ts`; add a note here only for what a rule would get wrong.
 */
export interface WalletNote {
  /** Shown instead of the future.news name, e.g. for wallets that never set one. */
  alias?: string;
  /** Replaces the rule-derived one-line reason. */
  reason?: string;
  /** Listed before the rule-derived pros / cons. */
  pros?: string[];
  cons?: string[];
}

export const NOTES: Record<string, WalletNote> = {
  '0x258c8a3ab3f9dd5c1e3bb05f54a9187247b77c23': { alias: 'hold-258' },
  '0xc72d7dcdb23597d143a83536fb97b1d7db7efc21': { alias: 'hold-soccer-c72' },
  '0x04d5524a0a5af2eca6e39e03defc261d42fe66d8': { alias: 'hold-soccer-04d' },
  '0x6ac5bb06a9eb05641fd5e82640268b92f3ab4b6e': {
    cons: ['Profit is maker rebates + spread, not picks'],
  },
  '0x6e2c0e9474af7d720e5aba2a5b0bb6f723b7787c': {
    reason: '388k transactions in 30 days — history truncated, ungradeable',
  },
  '0xcd30f4698c6f5f3829893e68e183a8e5ea18f316': {
    pros: ['Best CI of the August batch'],
  },
};

/**
 * Bots that were parked or retired, with what they had done when they stopped.
 * From apps/bot/saved-bots.md. The page joins each to the wallet's current
 * re-grade, so a wallet worth reconsidering shows up here.
 */
export interface DroppedBot {
  slot: number;
  label: string;
  wallet: string;
  stoppedAt: string;
  why: string;
  /** P&L when it was parked, as recorded then. */
  result: string;
}

export const DROPPED: DroppedBot[] = [
  { slot: 1, label: 'solo-c65', wallet: '0xc65ca4755436f82d8eb461e65781584b8cadea39', stoppedAt: '2026-09-23', why: 'Flat, idle', result: '≈ $0' },
  { slot: 3, label: 'solo-b58 (live)', wallet: '0xb589734f08a5b12a7b6f30b782a5deeace3f91e3', stoppedAt: '2026-09-23', why: 'Live cash exhausted', result: '−$9.81 live' },
  { slot: 6, label: '3rd-hold-mlbufc-823', wallet: '0x82398835fe16616214d928ba87127e28fc1cd9a3', stoppedAt: '2026-09-23', why: 'Losing', result: '−$5.05' },
  { slot: 7, label: '3rd-hold-tennis-e30', wallet: '0xe30e74595517de48f1fb19f4553dd3d9f1e96b87', stoppedAt: '2026-09-23', why: 'Flat, idle', result: '≈ $0' },
  { slot: 8, label: 'solo-258', wallet: '0x258c8a3ab3f9dd5c1e3bb05f54a9187247b77c23', stoppedAt: '2026-09-23', why: 'Flat; still a consensus vote', result: '≈ $0' },
  { slot: 12, label: '4th-mixed-65c1', wallet: '0x65c18d740c8246af3353741c0b32e4b6da552988', stoppedAt: '2026-09-23', why: 'Losing', result: '−$1.81' },
  { slot: 13, label: 'cs2-6e2c', wallet: '0x6e2c0e9474af7d720e5aba2a5b0bb6f723b7787c', stoppedAt: '2026-09-23', why: 'Never enabled — breakeven below our p90 fill', result: '—' },
  { slot: 14, label: '4th-lol-f23c', wallet: '0xf23c5bc7b547867eb6532920144562718aa49f81', stoppedAt: '2026-09-23', why: 'Losing', result: '−$9.28' },
  { slot: 16, label: '5th-lol-tarot-10ef', wallet: '0x10ef48324b3ebc06d9137794c70285e8e37a7d7b', stoppedAt: '2026-09-23', why: 'Worst paper bot', result: '−$27' },
  { slot: 17, label: '5th-lol-johnb-3186', wallet: '0x31864feb9d25dee93728c6225ba891530967e9ca', stoppedAt: '2026-09-23', why: 'Losing', result: '−$7.43' },
  { slot: 2, label: 'consensus3-fast', wallet: '0x292f242d62653d674ffbb5a0782f035069067fc2', stoppedAt: '2026-10-11', why: 'A voter stopped trading; no entries since 09-24', result: '≈ $0' },
  { slot: 4, label: '3rd-hold-soccer-c72', wallet: '0xc72d7dcdb23597d143a83536fb97b1d7db7efc21', stoppedAt: '2026-10-11', why: 'Source stopped trading 09-15', result: '≈ $0' },
  { slot: 5, label: '3rd-hold-soccer-04d', wallet: '0x04d5524a0a5af2eca6e39e03defc261d42fe66d8', stoppedAt: '2026-10-11', why: 'Source stopped trading 09-07', result: '≈ $0' },
];
