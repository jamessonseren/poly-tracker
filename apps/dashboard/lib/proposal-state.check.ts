/**
 * Checks for lib/proposal-state.ts and the pure parts of lib/review-decisions.ts:
 * where a review proposal stands on Pipeline → Review, and so whether the
 * Overview still counts it as open. No database is opened.
 *
 *   npx tsx lib/proposal-state.check.ts
 */
import assert from 'node:assert/strict';
import { liveTargetOf, needsUser, proposalState, type ProposalLike, type StateContext } from './proposal-state';
import type { ControlItem, LiveBot } from './registry';
import { decisionFor, SUBJECT_KEY, subjectKey, type DecisionRow } from './review-decisions';

const W = '0x7d3b7ff761d046f5dc1d972e8a755dc1eccf55b8';
const W2 = '0x061c6b3bc0e58928b6280087ab064e39fa982df8';
const RUN = '2026-11-16_sports';

const live = (targets: Partial<LiveBot['targets'][number]>[]): LiveBot => ({
  bot: 100,
  label: 'live-esports-portfolio',
  enabled: true,
  defaults: { minCopyUsd: 100, maxSlippageCents: 2, sizeUsd: 1, maxBuyPrice: 0.9, scope: ['esports', 'sports'] },
  targets: targets.map((t) => ({
    wallet: W,
    label: 'x',
    gates: {},
    source: 'approved' as const,
    actor: '',
    since: null,
    twin: null,
    gaps: [],
    ...t,
  })),
});
const ctx = (over: Partial<StateContext> = {}): StateContext => ({
  review: RUN,
  category: 'sports',
  decisions: new Map(),
  liveBots: [],
  controls: [],
  ...over,
});
const decided = (p: ProposalLike, d: Partial<DecisionRow>): Map<string, DecisionRow> =>
  new Map([
    [
      `${RUN}|${subjectKey(p)}`,
      { review: RUN, subject: subjectKey(p), decision: 'regated', username: 'rio', at: '', commandId: 7, status: 'applied', result: '', ...d },
    ],
  ]);

const regate: ProposalLike = { kind: 'live', slot: 100, wallet: W, action: 'REGATE', queued: null, suggested: { minUsd: 500, cap: 3 } };

// Keys: one per proposal, accepted by the API's pattern.
assert.equal(subjectKey({ kind: 'live', slot: 100, wallet: W.toUpperCase().replace('0X', '0x') }), `live:100:${W}`);
assert.ok(SUBJECT_KEY.test(subjectKey(regate)));
assert.ok(SUBJECT_KEY.test(subjectKey({ kind: 'candidate', slot: null, wallet: W })), 'a candidate has no slot');
assert.ok(!SUBJECT_KEY.test(`live:100:${W}' OR 1=1`));

// What each command records.
assert.equal(decisionFor('live_set'), 'regated');
assert.equal(decisionFor('live_pause'), 'paused');
assert.equal(decisionFor('live_remove'), 'removed');
assert.equal(decisionFor('set_status'), null, 'paper proposals are applied by the review, not answered here');
assert.equal(decisionFor('add_candidate'), null);
assert.equal(decisionFor('live_stop'), null, 'stopping every live bot is not an answer to one proposal');

// Untouched: open, with the target found by the run's category.
const both = [live([{ category: 'esports', gates: { minCopyUsd: 100 } }, { category: 'sports', gates: { minCopyUsd: 50, maxSlippageCents: 1 } }])];
assert.equal(proposalState(regate, ctx({ liveBots: both })).kind, 'open');
assert.equal(liveTargetOf(both, 100, W, 'sports')?.target?.gates.minCopyUsd, 50, "a sports run acts on the wallet's sports portfolio");
assert.equal(liveTargetOf([live([{ category: null }])], 100, W, 'sports')?.target?.category, null, 'a legacy target stands in');
assert.equal(liveTargetOf(both, 101, W, 'sports'), null, 'no such live bot');

// Answered here: decided while sent, waiting or done; open again once refused.
for (const status of ['queued', 'awaiting', 'applied']) {
  assert.equal(proposalState(regate, ctx({ liveBots: both, decisions: decided(regate, { status }) })).kind, 'decided', status);
}
const refused = proposalState(regate, ctx({ liveBots: both, decisions: decided(regate, { status: 'rejected', result: 'admin rejected' }) }));
assert.equal(refused.kind, 'open');
assert.equal(refused.kind === 'open' && refused.refused?.result, 'admin rejected', 'the refusal is shown with the buttons');
assert.equal(
  proposalState(regate, ctx({ decisions: decided(regate, { decision: 'declined', commandId: null, status: null }) })).kind,
  'decided',
  'a decline needs no command',
);
assert.equal(
  proposalState(regate, ctx({ review: '2026-11-16', liveBots: both, decisions: decided(regate, { status: 'applied' }) })).kind,
  'open',
  "another run's decision does not answer this one",
);

// Done elsewhere: shown as it stands now.
const st = (c: Partial<StateContext>, p: ProposalLike = regate) => proposalState(p, ctx(c));
assert.deepEqual(
  (({ kind, done }) => ({ kind, done }))(st({ liveBots: [live([{ category: 'esports' }])] }) as { kind: string; done: string }),
  { kind: 'now', done: 'removed' },
  'its sports portfolio is gone',
);
assert.equal((st({ liveBots: [live([{ category: 'sports', paused: true }])] }) as { done?: string }).done, 'paused');
assert.equal(
  (st({ liveBots: [live([{ category: 'sports', gates: { minCopyUsd: 500, maxSlippageCents: 3 } }])] }) as { done?: string }).done,
  'regated',
  'already on the suggested gates',
);
assert.equal(st({ liveBots: [live([{ category: 'sports', gates: { minCopyUsd: 500 } }])] }).kind, 'open', 'slip still the default 2¢');

// Paper and candidates: the review applies them, so never open for the user.
const retire: ProposalLike = { kind: 'paper', slot: 4002, wallet: W, action: 'RETIRE', queued: null };
assert.equal(st({}, retire).kind, 'paper', 'a paper action the run did not queue has no buttons');
assert.equal(st({}, { kind: 'candidate', slot: null, wallet: W2, action: 'ADD', queued: null }).kind, 'paper');
assert.equal(st({}, { kind: 'paper', slot: 4002, wallet: W, action: 'PROMOTE', queued: null }).kind, 'open', 'going live is for the user to decide');
assert.ok(!needsUser(retire) && needsUser(regate));

// Queued by the run itself: never open, whatever the control did.
const queued: ProposalLike = { ...retire, queued: 439 };
const control = (status: string): ControlItem => ({ id: 439, at: 0, actor: 'a', kind: 'set_status', payload: {}, status, result: '', doneAt: null });
assert.equal(st({}, queued).kind, 'review');
assert.equal(st({ controls: [control('rejected')] }, queued).kind, 'review');
assert.equal((st({ controls: [control('applied')] }, queued) as { done?: string }).done, 'retired');

console.log('proposal-state checks passed');
