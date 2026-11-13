/**
 * One-shot: copy every active live-100 target onto live-101 with the same
 * gates/label/fav, then pause each on 101 so the new funder does not buy
 * while slot 100's book is still the reference. DB only - restart the bot
 * afterward so applyLiveOverlay / applyPausedTargets pick them up.
 *
 *   npx tsx src/scripts/seed-live-101-from-100.ts
 */
import { Store } from '../store.js';

const FROM = 100;
const TO = 101;
const actor = 'agent:cursor (copy from slot 100, paused to avoid dual-slot confusion)';
const reason = 'seeded paused from live-100 so slot-101 can take over without overlapping buys';

const store = new Store(process.env.BOT_DB_PATH || './data/poly-bot.db');
const now = Date.now();

const from = store.listLiveTargets().filter((r) => r.bot === FROM && r.status === 'active');
if (from.length === 0) {
  console.error(`no active targets on bot ${FROM}`);
  process.exit(1);
}

const favByWallet = new Map(store.listLivePortfolios(FROM).map((p) => [p.wallet, p.fav]));
const before101 = new Map(
  store
    .listLiveTargets()
    .filter((r) => r.bot === TO)
    .map((r) => [r.wallet, r]),
);

const added: string[] = [];
const updated: string[] = [];

for (const t of from) {
  const prior = before101.get(t.wallet);
  store.upsertLiveTarget(
    {
      bot: TO,
      wallet: t.wallet,
      label: t.label,
      gates: { ...t.gates },
      status: 'active',
      actor,
      controlId: null,
    },
    now,
  );
  store.ensureLivePortfolio(TO, t.wallet, now);
  const fav = favByWallet.get(t.wallet);
  if (fav !== undefined && fav > 0) store.setLiveFav(TO, t.wallet, fav, now);
  store.setTargetPaused(TO, t.wallet, true, actor, reason, now);
  store.addRegistryEvent(
    {
      bot: TO,
      wallet: t.wallet,
      action: prior?.status === 'active' ? 'gates changed' : 'live target added',
      detail: `${JSON.stringify(t.gates)} · paused · ${reason}`,
      actor,
    },
    now,
  );
  (prior?.status === 'active' ? updated : added).push(t.label || t.wallet);
}

const on101 = store.listLiveTargets().filter((r) => r.bot === TO && r.status === 'active');
const paused101 = new Set(store.listPausedTargets().filter((r) => r.bot === TO).map((r) => r.wallet));
const missingPause = on101.filter((t) => !paused101.has(t.wallet)).map((t) => t.label || t.wallet);

console.log(
  JSON.stringify(
    {
      from: from.length,
      added: added.length,
      updated: updated.length,
      addedLabels: added,
      updatedLabels: updated,
      activeOn101: on101.map((t) => ({
        label: t.label,
        gates: t.gates,
        paused: paused101.has(t.wallet),
      })),
      missingPause,
    },
    null,
    2,
  ),
);

if (missingPause.length) process.exit(2);
