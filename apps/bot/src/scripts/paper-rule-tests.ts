/**
 * Start forward paper cohorts for Step 3 (PROJECT-REVIEW-2026-11-19).
 *
 * Measurement of A/B/C/D on history is:
 *   node .analyze-cache/audit-2026-11-19/a16-paper-rules.cjs
 *
 * After `npm run build` and a bot restart (new PREGAME_ONLY / MIN_BUY_PRICE
 * gates), clone the busiest automatic wallets into rule-tagged twins:
 *
 *   npx tsx src/scripts/paper-rule-tests.ts --apply-cohorts
 *   npx tsx src/scripts/paper-rule-tests.ts --apply-cohorts --cohorts=10
 *
 *   rule-a    PREGAME_ONLY (esports)
 *   rule-b40  MIN_BUY_PRICE=0.40 (esports)
 *   rule-b60  MIN_BUY_PRICE=0.60 (esports)
 *   rule-c    MIN_BUY_PRICE=0.60 + MAX_BUY_PRICE=0.97 (sports)
 *
 *   --rules=b40,b60,c   only those tags (default: all four)
 *
 * Existing bots are left alone (control). Do not change a cohort mid-test.
 * Pool evidence by rule, not by wallet (≥1,500 copies / ≥500 matches).
 */
import { autoRange, loadConfig } from '../config.js';
import { Store } from '../store.js';

const argv = process.argv.slice(2);
const flag = (n: string): string | undefined => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const APPLY = argv.includes('--apply-cohorts');
const COHORT_N = Number(flag('cohorts') ?? 15);
const RULES = new Set(
  (flag('rules') ?? 'a,b40,b60,c')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map((s) => (s.startsWith('rule-') ? s.slice(5) : s)),
);

function main(): void {
  if (!APPLY) {
    console.log(`Measure A/B/C/D on history first:
  node .analyze-cache/audit-2026-11-19/a16-paper-rules.cjs

Then, after build + bot restart with the new gates:
  npx tsx src/scripts/paper-rule-tests.ts --apply-cohorts`);
    process.exit(0);
  }

  const cfg = loadConfig();
  const store = new Store(cfg.dbPath);
  const autos = store.listAutoBots().filter((b) => b.status === 'active');
  const vol = (id: number) => store.closedTrades(id, true).length;
  const top = (cat: string, n: number) =>
    autos.filter((b) => b.category === cat).sort((a, b) => vol(b.id) - vol(a.id)).slice(0, n);

  type Plan = {
    key: string;
    tag: string;
    cat: 'esports' | 'sports';
    minBuy: number | null;
    maxBuy: number | null;
    pregame: boolean | null;
    seeds: typeof autos;
  };
  const allPlans: Plan[] = [
    { key: 'a', tag: 'rule-a', cat: 'esports', minBuy: null, maxBuy: null, pregame: true, seeds: top('esports', COHORT_N) },
    { key: 'b40', tag: 'rule-b40', cat: 'esports', minBuy: 0.4, maxBuy: null, pregame: null, seeds: top('esports', COHORT_N) },
    { key: 'b60', tag: 'rule-b60', cat: 'esports', minBuy: 0.6, maxBuy: null, pregame: null, seeds: top('esports', COHORT_N) },
    { key: 'c', tag: 'rule-c', cat: 'sports', minBuy: 0.6, maxBuy: 0.97, pregame: null, seeds: top('sports', COHORT_N) },
  ];
  const plans = allPlans.filter((p) => RULES.has(p.key));

  if (!plans.length) {
    console.error(`no rules selected — --rules= got [${[...RULES].join(',')}]`);
    process.exit(1);
  }

  const now = Date.now();
  let added = 0;
  for (const plan of plans) {
    const probeId = plan.cat === 'esports' ? 1000 : 4000;
    const block = autoRange(probeId);
    if (!block) throw new Error(`no auto range for ${plan.cat}`);
    console.log(`\n${plan.tag} (${plan.cat}) · ${plan.seeds.length} seeds`);
    for (const seed of plan.seeds) {
      const label = `${plan.tag}-${seed.label.replace(/^[am]\d+-/, '')}`.slice(0, 64);
      if (store.listAutoBots().some((b) => b.label === label)) {
        console.log(`  skip existing ${label}`);
        continue;
      }
      const id = store.insertAutoBot(
        {
          category: plan.cat,
          wallet: seed.wallet,
          label,
          minCopyUsd: seed.minCopyUsd,
          maxSlippageCents: seed.maxSlippageCents,
          status: 'active',
          reason: `Step 3 paper test ${plan.tag} · twin of ${seed.id} ${seed.label}`,
        },
        block,
        now,
      );
      if (id === null) {
        console.log(`  ${plan.cat} block full — stopped`);
        break;
      }
      if (plan.maxBuy !== null) store.setAutoBotMaxBuy(id, plan.maxBuy, now);
      if (plan.minBuy !== null) store.setAutoBotMinBuy(id, plan.minBuy, now);
      if (plan.pregame !== null) store.setAutoBotPregame(id, plan.pregame, now);
      store.addRegistryEvent(
        { bot: id, wallet: seed.wallet, action: 'added', detail: `paper rule ${plan.tag}`, actor: 'paper-rule-tests' },
        now,
      );
      console.log(`  + ${plan.cat === 'esports' ? 'E' : 'S'}-${id} ${label}`);
      added++;
    }
  }
  store.close();
  console.log(`\nAdded ${added} paper-rule bots. Ensure the bot was rebuilt and restarted so syncRegistry loads PREGAME_ONLY / MIN_BUY_PRICE.`);
}

main();
