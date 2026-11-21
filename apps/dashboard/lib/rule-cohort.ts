/**
 * Paper rule-test cohorts (bot paper-rule-tests.ts: rule-a / rule-b40 /
 * rule-b60 / rule-c). They mirror the same wallets as real twins under fixed
 * gates and must not win "the paper twin" for a wallet in the UI - or live
 * REGATE / Live targets rows show rule-c-… instead of the real target
 * (sports review 2026-11-19).
 */
export function isRuleCohort(label: string): boolean {
  return label.startsWith('rule-');
}
