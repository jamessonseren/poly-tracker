/**
 * Where a review proposal stands, for Pipeline → Review and the Overview's
 * count of proposals still waiting for the user. In order:
 *
 *   review   - the run queued it itself: every paper action (new paper bots,
 *              retirements, re-gates) of a --apply run, no permission asked
 *   paper    - a paper action the run did not queue (a run without --apply,
 *              or an .env bot's re-gate): nothing for the user to press here
 *   decided  - a live proposal answered on the Review tab: a command sent, or
 *              a decline
 *   now      - a live proposal not answered there but already done elsewhere
 *              (the target paused or removed on Overview, re-gated by hand)
 *   open     - still the user's to decide; `refused` when an answer was sent
 *              and the bot (or an admin in Telegram) turned it down
 *
 * Only live proposals - and PROMOTE, which would put money on a wallet - are
 * the user's (2026-11-16): the review applies paper changes by itself.
 */
import type { ControlItem, LiveBot } from './registry';
import { subjectKey, type Decision, type DecisionRow } from './review-decisions';

export interface ProposalLike {
  kind: string;
  slot: number | null;
  wallet: string;
  action: string;
  queued: number | null;
  /** The review's gates for the wallet; a REGATE's new gates. Absent on the registry's short list. */
  suggested?: { minUsd: number; cap: number } | null;
}

export interface StateContext {
  /** The run's id and category. */
  review: string;
  category: string;
  decisions: Map<string, DecisionRow>;
  liveBots: LiveBot[];
  controls: ControlItem[];
}

export type ProposalState =
  | { kind: 'review'; done: Decision; control: ControlItem | null }
  | { kind: 'paper' }
  | { kind: 'decided'; row: DecisionRow }
  | { kind: 'now'; done: Decision; why: string }
  | { kind: 'open'; refused: DecisionRow | null };

/** What a review action is called once it is done. */
export const DONE: Record<string, Decision> = { REGATE: 'regated', RETIRE: 'retired', ADD: 'added', DROP: 'removed' };

/** A command that ended without doing anything: the proposal is open again. */
export const REFUSED = new Set(['rejected', 'expired', 'failed']);

/** A proposal that waits for the user: real money, never applied by the review. */
export const needsUser = (p: Pick<ProposalLike, 'kind' | 'action'>): boolean => p.kind === 'live' || p.action === 'PROMOTE';

/**
 * The live target a live proposal is about: the bot's portfolio in the run's
 * category, else the wallet's legacy target of no category. `target` is
 * undefined when the bot no longer follows it; null result = no such live bot.
 */
export function liveTargetOf(
  liveBots: LiveBot[],
  slot: number | null,
  wallet: string,
  category: string,
): { bot: LiveBot; target: LiveBot['targets'][number] | undefined } | null {
  const bot = liveBots.find((b) => b.bot === slot);
  if (!bot) return null;
  const w = wallet.toLowerCase();
  const mine = bot.targets.filter((t) => t.wallet.toLowerCase() === w);
  return { bot, target: mine.find((t) => t.category === category) ?? mine.find((t) => !t.category) };
}

export function proposalState(p: ProposalLike, ctx: StateContext): ProposalState {
  if (p.queued !== null) {
    const control = ctx.controls.find((c) => c.id === p.queued) ?? null;
    return { kind: 'review', done: DONE[p.action] ?? 'regated', control };
  }
  if (!needsUser(p)) return { kind: 'paper' };
  const row = ctx.decisions.get(`${ctx.review}|${subjectKey(p)}`) ?? null;
  if (row && !(row.status && REFUSED.has(row.status))) return { kind: 'decided', row };

  const sug = p.suggested;
  if (p.kind === 'live') {
    const found = liveTargetOf(ctx.liveBots, p.slot, p.wallet, ctx.category);
    if (found && !found.target) return { kind: 'now', done: 'removed', why: `no longer a target of ${found.bot.label}` };
    if (found?.target?.paused) return { kind: 'now', done: 'paused', why: `paused on ${found.bot.label}` };
    if (found?.target && p.action === 'REGATE' && sug) {
      const g = found.target.gates;
      const min = g.minCopyUsd ?? found.bot.defaults.minCopyUsd;
      const slip = g.maxSlippageCents ?? found.bot.defaults.maxSlippageCents;
      if (min === sug.minUsd && slip === sug.cap) return { kind: 'now', done: 'regated', why: `runs $${min} / ${slip}¢ now` };
    }
  }
  return { kind: 'open', refused: row };
}
