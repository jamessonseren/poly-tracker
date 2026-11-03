/**
 * The weekly review: discover, grade, compare with paper, PROPOSE.
 *
 * Phase 1 of the automated workflow (docs/ref/Polymarket Esports Copy-Trading
 * Bot.md). It reads public data and the bot's database, and writes a report;
 * it never edits .env, restarts the bot or touches money. Each proposal says
 * why, and a person applies the ones they agree with. The decisions themselves
 * live in src/review.ts, where the selftest pins them.
 *
 *   1. discovery    esports-leaderboard.ts (top --top, 1000, by 30-day P&L),
 *                   every wallet passing R.discoverable (≥30 held to
 *                   resolution, prediction score ≥1 SE above 0, active in the last 4
 *                   days) that has no bot and never had one. All of them are
 *                   graded, every week: a reject is graded again next week
 *                   (its 30-day window has moved), and there is no cap
 *   2. grading      analyze-targets.ts --copy-slip at 3 s and 6 s, each bot at
 *                   its OWN filters (defer, max price, max days to end, scope)
 *   3. comparison   each paper bot's book against the grade at its gates;
 *                   each live target against its paper twin (promotion.ts)
 *   4. report       docs/reviews/<date>.md, plus <date>.json - an append-only
 *                   snapshot of every evaluation (the doc's §12.2)
 *
 *   npx tsx src/scripts/weekly-review.ts
 *   npx tsx src/scripts/weekly-review.ts --skip-discovery     (existing bots only)
 *   npx tsx src/scripts/weekly-review.ts --reuse              (re-read today's grades)
 *   npx tsx src/scripts/weekly-review.ts --telegram           (also post the summary)
 *
 * Runs from apps/bot. Safe while the bot runs: it opens no polynode socket.
 */
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { autoBotConfig, autoRange, type CopyBotConfig, gatesFor, isLiveSlot, loadConfig, slotRange, SLOT_RANGES } from '../config.js';
import { checkLivePromotion, paperRecord, PROMOTION_RULE, promotionGaps, type PaperRecord } from '../copy/promotion.js';
import { escapeHtml, walletLabel } from '../format.js';
import * as R from '../review.js';
import { clearReviewLock, reviewLock, setReviewLock } from '../registry.js';
import { Store } from '../store.js';
import { TelegramNotifier } from '../telegram.js';

const argv = process.argv.slice(2);
const flag = (n: string): string | undefined => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const SKIP_DISCOVERY = argv.includes('--skip-discovery');
/** Also set for the one automatic retry, so it redoes only the steps that did not finish. */
let REUSE = argv.includes('--reuse');
const TELEGRAM = argv.includes('--telegram');
/** For the schedule: pm2 runs a cron app once on start too, and that must not repeat a review. */
const SKIP_IF_DONE = argv.includes('--skip-if-done');
/**
 * Queue the paper actions (new paper bots, retirements, automatic bots'
 * re-gates) for the running bot instead of only reporting them. Live never.
 */
const APPLY = argv.includes('--apply');
/** Who the queued actions are from: the schedule, or a dashboard user's "run now". */
const ACTOR = `review ${new Date().toLocaleDateString('sv-SE')}${flag('actor') ? ` (${flag('actor')})` : ''}`;
const TOP = Number(flag('top') ?? 1000);
/** No cap by default: every wallet that passes is graded (~30 s each at both latencies). */
const MAX_CANDIDATES = Number(flag('candidates') ?? Infinity);
const DAYS = Number(flag('days') ?? 30);
const LATENCIES = [3, 6] as const;
const DAY_MS = 86_400_000;

const ROOT = process.cwd();
const REPO = join(ROOT, '..', '..');
/** Host-local date (the pm2 cron's clock, US Eastern on this host), so a run is filed under the day it started. */
const DATE = new Date().toLocaleDateString('sv-SE');
const STARTED = new Date();
/**
 * Which run this is. The schedule is the run started with --skip-if-done
 * (pm2's cron); anything else - "Run review now" on the dashboard, a hand run -
 * is manual. A scheduled report keeps the plain date name; a manual one adds
 * its start time, so no run overwrites another (a Monday-afternoon "run now"
 * used to replace that morning's scheduled report).
 */
const RUN_KIND: 'scheduled' | 'manual' = SKIP_IF_DONE ? 'scheduled' : 'manual';
const RUN_ID = RUN_KIND === 'scheduled' ? DATE : `${DATE}_${STARTED.toTimeString().slice(0, 5).replace(':', '')}`;
const RUN_ACTOR = flag('actor') ?? (RUN_KIND === 'scheduled' ? 'schedule' : 'console');
const REPORTS = join(REPO, 'docs', 'reviews');
const RAW = join(ROOT, '.analyze-cache', 'reviews', DATE);
const TSX = join(REPO, 'node_modules', 'tsx', 'dist', 'cli.mjs');

/** Run one of the existing scripts under tsx, its output to a log next to the raw results. */
function run(script: string, args: string[], name: string): void {
  const log = join(RAW, `${name}.log`);
  const fd = openSync(log, 'a');
  const started = Date.now();
  process.stdout.write(`  ${name}…`);
  const r = spawnSync(process.execPath, [TSX, join('src', 'scripts', script), ...args], { cwd: ROOT, stdio: ['ignore', fd, fd] });
  closeSync(fd);
  process.stdout.write(` ${Math.round((Date.now() - started) / 1000)}s\n`);
  if (r.status !== 0) throw new Error(`${script} exited ${r.status ?? r.signal} - see ${log}`);
}

// ── grading profiles ───────────────────────────────────────────────────────

/** The analyzer flags that mirror one bot's filters, so the grade is of what it runs. */
function profile(scope: Scope, deferMs: number, maxPrice: number, maxDaysToEnd: number): string[] {
  return [
    '--copy-slip', '--max-slip=99', `--days=${DAYS}`, `--defer=${deferMs}`, `--max-price=${maxPrice}`,
    ...(maxDaysToEnd > 0 ? [`--max-days-to-end=${maxDaysToEnd}`] : []),
    ...(scope === 'sports' ? ['--scope=sports', '--fee=market'] : scope === 'esports' ? ['--scope=esports'] : []),
  ];
}
type Scope = 'esports' | 'sports' | undefined;
/**
 * The markets a bot copies, so its grade counts only those. An automatic E-bot
 * copies esports only; graded on every trade, a wallet with a profitable
 * politics book would have passed for an esports edge it may not have.
 */
const scopeOf = (b: CopyBotConfig): Scope => {
  const only = (c: string) => Array.isArray(b.scope) && b.scope.length > 0 && b.scope.every((s) => s === c);
  if (slotRange(b.id).category === 'sports' || only('sports')) return 'sports';
  return only('esports') ? 'esports' : undefined;
};

interface Subject {
  kind: 'paper' | 'live' | 'candidate';
  wallet: string;
  bot?: CopyBotConfig;
  gates: R.Gates;
  args: string[];
  name?: string;
}

const profiles = new Map<string, { args: string[]; wallets: Set<string> }>();
const grades = new Map<string, Map<number, R.WalletGrade>>(); // `${profileKey}|${wallet}` → latency → grade
const keyOf = (args: string[]): string => args.join(' ');
function want(s: Subject): void {
  const k = keyOf(s.args);
  const p = profiles.get(k) ?? { args: s.args, wallets: new Set<string>() };
  p.wallets.add(s.wallet);
  profiles.set(k, p);
}
function gradeOf(s: Subject, latency: number): R.WalletGrade | undefined {
  return grades.get(`${keyOf(s.args)}|${s.wallet}`)?.get(latency);
}

function readGrades(file: string, k: string, latency: number): void {
  const report = JSON.parse(readFileSync(file, 'utf8')) as { wallets: Record<string, Record<string, unknown>> };
  for (const [wallet, w] of Object.entries(report.wallets)) {
    const copySlip = w.copySlip as { sweeps?: Record<string, R.CapRow[]> } | null;
    const last = w.lastFillAt as number | string;
    const g: R.WalletGrade = {
      sweeps: copySlip?.sweeps ?? {},
      rows: (w.rows as R.WalletGrade['rows']) ?? [],
      leagueMix: String(w.leagueMix ?? ''),
      lastFillAt: typeof last === 'number' ? last : Date.parse(last),
      spanDays: typeof w.spanDays === 'number' ? w.spanDays : undefined,
    };
    const id = `${k}|${wallet.toLowerCase()}`;
    const m = grades.get(id) ?? new Map<number, R.WalletGrade>();
    m.set(latency, g);
    grades.set(id, m);
  }
}

// ── discovery ──────────────────────────────────────────────────────────────

/** Every address named in a file: retired and parked wallets are not re-discovered. */
function addressesIn(file: string): Set<string> {
  if (!existsSync(file)) return new Set();
  return new Set((readFileSync(file, 'utf8').match(/0x[0-9a-fA-F]{40}/g) ?? []).map((a) => a.toLowerCase()));
}

function discover(known: Set<string>): { wallet: string; name: string; predScore: number }[] {
  const csv = join(RAW, 'leaderboard.csv');
  if (!(REUSE && existsSync(csv))) run('esports-leaderboard.ts', [`--top=${TOP}`, `--out=${csv}`], 'leaderboard');
  const now = Date.now();
  return R.parseCsv(readFileSync(csv, 'utf8'))
    .filter((r) => R.discoverable(r, now) && !known.has((r.address ?? '').toLowerCase()))
    .map((r) => ({ wallet: r.address!.toLowerCase(), name: r.name ?? '', predScore: Number(r.prediction_score) }))
    .sort((a, b) => b.predScore - a.predScore)
    .slice(0, MAX_CANDIDATES);
}

// ── report helpers ─────────────────────────────────────────────────────────

const pct = (x: number | undefined): string => (x === undefined || !Number.isFinite(x) ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`);
const cell = (r: R.CapRow | undefined): string =>
  r ? `${pct(r.roi)} (${pct(r.ci[0])}…${pct(r.ci[1])}) ${Math.round(r.perMonth)}/mo` : '—';
const gatesStr = (g: R.Gates | undefined): string => (g ? `min ${g.minUsd} / ${g.cap}¢` : '—');
const toPaper = (rec: PaperRecord | undefined): R.Paper | undefined =>
  rec && {
    closed: rec.closed,
    staked: rec.staked,
    pnl: rec.pnl,
    recentClosed: rec.recentClosed,
    recentPnl: rec.recentPnl,
    days: rec.startedAt === undefined ? 0 : (Date.now() - rec.startedAt) / DAY_MS,
  };
const paperStr = (p: R.Paper | undefined): string =>
  !p || p.closed === 0
    ? '—'
    : `${p.days.toFixed(0)}d · ${p.closed} closed · ${pct(p.pnl / p.staked)} ($${p.pnl.toFixed(2)}) · 7d $${p.recentPnl.toFixed(2)}`;

interface Evaluated {
  subject: Subject;
  slot?: number;
  label: string;
  r3: R.CapRow | undefined;
  r6: R.CapRow | undefined;
  letter: R.Letter;
  suggested: (R.Gates & { row: R.CapRow }) | null;
  suggestedLetter: R.Letter | null;
  paper?: R.Paper;
  gaps: string[];
  daysSinceFill: number;
  proposal: R.Proposal;
  leagueMix: string;
  /** For an ADD: the slot and label it would take. */
  newSlot?: number;
  newLabel?: string;
  /** With --apply: the control_queue id this proposal was queued as. */
  queued?: number;
}

function evaluate(s: Subject): Omit<Evaluated, 'slot' | 'label' | 'paper' | 'gaps' | 'proposal'> {
  const g3 = gradeOf(s, 3);
  const g6 = gradeOf(s, 6);
  const r3 = R.rowAt(g3, s.gates);
  const r6 = R.rowAt(g6, s.gates);
  const suggested = R.pickGates(g3);
  const suggestedLetter = suggested
    ? R.gradeLetter(suggested.row, R.rowAt(g6, suggested), R.halvesAt(g3, suggested.minUsd))
    : g3
      ? 'REJECT'
      : null;
  return {
    subject: s,
    r3,
    r6,
    letter: R.gradeLetter(r3, r6, R.halvesAt(g3, s.gates.minUsd)),
    suggested,
    suggestedLetter,
    daysSinceFill: g3 ? (Date.now() - g3.lastFillAt) / DAY_MS : 999,
    leagueMix: g3?.leagueMix ?? '',
  };
}

// ── main ───────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (SKIP_IF_DONE && existsSync(join(REPORTS, `${DATE}.json`))) {
    console.log(`review for ${DATE} already exists - skipping`);
    return;
  }
  mkdirSync(RAW, { recursive: true });
  mkdirSync(REPORTS, { recursive: true });
  const cfg = loadConfig();
  const store = new Store(cfg.dbPath);
  // One review at a time - the Monday schedule and a dashboard "run now" can meet.
  const running = reviewLock(store);
  if (running) {
    console.log(`a review is already running (pid ${running.pid}, started by ${running.actor}) - not starting another`);
    store.close();
    return;
  }
  setReviewLock(store, ACTOR);
  const alias = (w: string): string => walletLabel(w, cfg);
  console.log(`\nweekly review ${DATE} · raw output → ${RAW}\n`);

  // Subjects: every enabled single-wallet paper mirror bot in a graded block,
  // every target of every live bot, then the discovered candidates.
  const subjects: Subject[] = [];
  const skipped: string[] = [];
  for (const b of cfg.copyBots.filter((b) => b.paper && !isLiveSlot(b.id))) {
    const cat = slotRange(b.id).category;
    if (cat === 'weather') skipped.push(`${b.id} ${b.label}: weather is graded by its own model, not this review`);
    else if (!b.enabled) skipped.push(`${b.id} ${b.label}: disabled`);
    else if (b.mode !== 'mirror' || b.wallets.length !== 1) skipped.push(`${b.id} ${b.label}: not a single-wallet mirror`);
    else {
      subjects.push({
        kind: 'paper',
        wallet: b.wallets[0]!,
        bot: b,
        gates: { minUsd: b.minCopyUsd, cap: b.maxSlippageCents },
        args: profile(scopeOf(b), b.deferUntilStartMs, b.maxBuyPrice, b.maxDaysToEnd),
      });
    }
  }
  // The registry's automatic paper bots: active ones are reviewed like any
  // other; paused and retired ones are left alone.
  for (const row of store.listAutoBots()) {
    if (row.status !== 'active') continue;
    let b: CopyBotConfig;
    try {
      b = autoBotConfig(row);
    } catch (err) {
      skipped.push(`${row.id} ${row.label}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (slotRange(b.id).category === 'weather' || b.scope?.includes('weather')) {
      skipped.push(`${b.id} ${b.label}: weather is graded by its own model, not this review`);
      continue;
    }
    cfg.copyBots.push(b);
    subjects.push({
      kind: 'paper',
      wallet: b.wallets[0]!,
      bot: b,
      gates: { minUsd: b.minCopyUsd, cap: b.maxSlippageCents },
      args: profile(scopeOf(b), b.deferUntilStartMs, b.maxBuyPrice, b.maxDaysToEnd),
    });
  }
  for (const live of cfg.copyBots.filter((b) => !b.paper)) {
    for (const w of live.wallets) {
      const g = gatesFor(live, w);
      subjects.push({
        kind: 'live',
        wallet: w,
        bot: live,
        gates: { minUsd: g.minCopyUsd, cap: g.maxSlippageCents },
        args: profile(scopeOf(live), live.deferUntilStartMs, g.maxBuyPrice, live.maxDaysToEnd),
      });
    }
  }

  let candidates: { wallet: string; name: string; predScore: number }[] = [];
  if (!SKIP_DISCOVERY) {
    console.log('discovery');
    const known = new Set([
      ...cfg.targetWallets.map((w) => w.toLowerCase()),
      ...cfg.copyWallets.map((w) => w.toLowerCase()),
      ...addressesIn(join(REPO, 'docs', 'SLOT-HISTORY.md')),
      ...addressesIn(join(ROOT, 'saved-bots.md')),
      // Every automatic bot, retired ones too: one bot per wallet, and a retired
      // wallet is not re-added by the next week's grade.
      ...store.listAutoBots().map((b) => b.wallet.toLowerCase()),
    ]);
    candidates = discover(known);
    console.log(`  ${candidates.length} new candidate(s) pass the filters\n`);
    // Graded as the live bots run: that is where an A would eventually go.
    const live = cfg.copyBots.find((b) => !b.paper);
    for (const c of candidates) {
      subjects.push({
        kind: 'candidate',
        wallet: c.wallet,
        name: c.name,
        gates: { minUsd: 0, cap: 99 },
        args: profile('esports', live?.deferUntilStartMs ?? 900_000, live?.maxBuyPrice ?? 0.9, 3),
      });
    }
  }

  console.log('grading');
  for (const s of subjects) want(s);
  let i = 0;
  for (const [k, p] of profiles) {
    i++;
    for (const latency of LATENCIES) {
      const out = join(RAW, `grade-${i}-L${latency}.json`);
      if (!(REUSE && existsSync(out))) {
        run('analyze-targets.ts', [[...p.wallets].join(','), ...p.args, `--latency=${latency}`, `--out=${out}`], `grade-${i}-L${latency}`);
      }
      readGrades(out, k, latency);
    }
  }

  // Comparison.
  const promo = checkLivePromotion(cfg, store);
  const evaluated: Evaluated[] = [];
  for (const s of subjects) {
    const e = evaluate(s);
    if (s.kind === 'paper') {
      const rec = paperRecord(store, s.bot!);
      const paper = toPaper(rec);
      const gaps = promotionGaps(rec);
      const isLiveTarget = cfg.copyBots.some((b) => !b.paper && b.wallets.includes(s.wallet));
      const proposal = R.proposePaper({ ...e, gates: s.gates, paper, gaps, isLiveTarget });
      // The analyzer grades hold-to-resolution; a flip bot sells on a target's flip.
      if (s.bot!.exitMode === 'flip') proposal.reasons.push('graded as hold-to-resolution - its EXIT_MODE=flip is not modelled');
      evaluated.push({ ...e, slot: s.bot!.id, label: s.bot!.label, paper, gaps, proposal });
    } else if (s.kind === 'live') {
      const c = promo.find((c) => c.liveBot.id === s.bot!.id && c.wallet === s.wallet);
      const paper = toPaper(c?.twin);
      const gaps = c?.gaps ?? [];
      const proposal = R.proposeLive({ ...e, gates: s.gates, paper, gaps, hasTwin: !!c?.twin });
      evaluated.push({ ...e, slot: s.bot!.id, label: `${s.bot!.label} · ${alias(s.wallet)}`, paper, gaps, proposal });
    } else {
      const proposal = R.proposeCandidate(e.suggestedLetter ?? 'WATCH', e.suggested, gradeOf(s, 3)?.spanDays);
      evaluated.push({ ...e, label: s.name || s.wallet.slice(0, 10), gaps: [], proposal });
    }
  }

  // Slots and labels for the A's: the lowest esports slots with no config and no history.
  const adds = evaluated.filter((e) => e.proposal.action === 'ADD');
  if (adds.length) {
    const block = SLOT_RANGES[0];
    const taken = new Set(cfg.copyBots.map((b) => b.id));
    for (let id = block.first; id <= block.last; id++) {
      const st = store.copyStats(id);
      if (st.filled + st.skipped + st.failed + st.unconfirmed > 0) taken.add(id);
    }
    const free = R.lowestFreeSlots(block.first, block.last, taken, adds.length);
    // m01, m02 for runs started by hand; a01, a02 for the scheduled Monday run.
    const prefix = R.runPrefix(RUN_KIND, store.listAutoBots().map((b) => b.label));
    adds.forEach((e, j) => {
      // With --apply the registry numbers it (AUTO_RANGES); without, an .env slot is suggested.
      if (!APPLY) e.newSlot = free[j];
      e.newLabel = R.labelFor(prefix, e.leagueMix, e.subject.name ?? '', e.subject.wallet);
    });
  }

  // --apply: queue the paper actions for the running bot, which validates and
  // applies them within a minute (src/registry.ts). Live stays a proposal - real
  // money needs the user's approval. Nothing is queued on a wallet the grade
  // could not read: missing data is never a reason to act.
  if (APPLY) {
    const actor = ACTOR;
    for (const e of evaluated) {
      const why = e.proposal.reasons.join('; ');
      if (!gradeOf(e.subject, 3)) continue;
      if (e.subject.kind === 'candidate' && e.proposal.action === 'ADD' && e.newLabel) {
        e.queued = store.enqueueControl(actor, 'add_paper', {
          category: 'esports', wallet: e.subject.wallet, label: e.newLabel,
          minCopyUsd: e.proposal.gates!.minUsd, maxSlippageCents: e.proposal.gates!.cap, reason: why,
        });
      } else if (e.subject.kind === 'paper' && e.proposal.action === 'RETIRE') {
        e.queued = store.enqueueControl(actor, 'set_status', { bot: e.slot, status: 'retired', reason: why });
      } else if (e.subject.kind === 'paper' && e.proposal.action === 'REGATE' && autoRange(e.slot ?? 0)) {
        e.queued = store.enqueueControl(actor, 'regate', {
          bot: e.slot, minCopyUsd: e.proposal.gates!.minUsd, maxSlippageCents: e.proposal.gates!.cap, reason: why,
        });
      }
    }
    const n = evaluated.filter((e) => e.queued !== undefined).length;
    console.log(`queued ${n} paper action(s) for the running bot`);
  }
  clearReviewLock(store);
  store.close();

  // ── report ──
  const md = renderMarkdown(evaluated, skipped, candidates.length);
  writeFileSync(join(REPORTS, `${RUN_ID}.md`), md);
  writeFileSync(
    join(REPORTS, `${RUN_ID}.json`),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        run: { id: RUN_ID, kind: RUN_KIND, actor: RUN_ACTOR, startedAt: STARTED.toISOString() },
        rule: R.REVIEW_RULE,
        promotionRule: PROMOTION_RULE,
        days: DAYS,
        latencies: LATENCIES,
        profiles: [...profiles.keys()],
        subjects: evaluated.map((e) => ({
          kind: e.subject.kind,
          wallet: e.subject.wallet,
          slot: e.slot ?? null,
          label: e.label,
          gates: e.subject.kind === 'candidate' ? null : e.subject.gates,
          args: e.subject.args.join(' '),
          letter: e.subject.kind === 'candidate' ? e.suggestedLetter : e.letter,
          r3: e.r3 ?? null,
          r6: e.r6 ?? null,
          suggested: e.suggested,
          suggestedLetter: e.suggestedLetter,
          paper: e.paper ?? null,
          gaps: e.gaps,
          daysSinceFill: Number.isFinite(e.daysSinceFill) ? Math.round(e.daysSinceFill * 10) / 10 : null,
          leagueMix: e.leagueMix,
          proposal: e.proposal,
          newSlot: e.newSlot ?? null,
          newLabel: e.newLabel ?? null,
          queued: e.queued ?? null,
        })),
      },
      null,
      2,
    ),
  );
  const actionable = evaluated.filter((e) => ['RETIRE', 'REGATE', 'PROMOTE', 'DROP', 'ADD'].includes(e.proposal.action));
  console.log(`\nreport → ${join(REPORTS, `${RUN_ID}.md`)}\n${actionable.length} proposal(s)`);
  for (const e of actionable) console.log(`  ${e.proposal.action.padEnd(7)} ${e.slot ?? e.newSlot ?? ''} ${e.newLabel ?? e.label}: ${e.proposal.reasons.join('; ')}`);

  if (TELEGRAM) {
    const tg = new TelegramNotifier(cfg.telegramBotToken, cfg.telegramChatId, cfg.dryRun);
    const lines = [
      `<b>Weekly review ${DATE}</b>${RUN_KIND === 'manual' ? ` · manual run (${escapeHtml(RUN_ACTOR)})` : ''}`,
      `${evaluated.filter((e) => e.subject.kind === 'paper').length} paper bots · ${evaluated.filter((e) => e.subject.kind === 'live').length} live targets · ${candidates.length} candidates`,
      actionable.length ? '' : 'No proposals.',
      ...actionable.map(
        (e) => `<b>${e.proposal.action}</b> ${escapeHtml(`${e.slot ?? e.newSlot ?? ''} ${e.newLabel ?? e.label}`)} - ${escapeHtml(e.proposal.reasons.join('; '))}`,
      ),
      '',
      `Report: docs/reviews/${RUN_ID}.md · Pipeline → Review on the dashboard`,
    ];
    await tg.sendLong(lines.join('\n'));
  }
}

function renderMarkdown(ev: Evaluated[], skipped: string[], nCandidates: number): string {
  const by = (k: Subject['kind']) => ev.filter((e) => e.subject.kind === k);
  const actionable = ev.filter((e) => ['RETIRE', 'REGATE', 'PROMOTE', 'DROP', 'ADD'].includes(e.proposal.action));
  const out: string[] = [];
  out.push(`# Weekly review ${DATE}${RUN_KIND === 'manual' ? ` (manual run ${STARTED.toTimeString().slice(0, 5)}, ${RUN_ACTOR})` : ''}`, '');
  out.push(
    `${by('paper').length} paper bots, ${by('live').length} live targets and ${nCandidates} new candidates graded over ${DAYS} days ` +
      `(\`analyze-targets --copy-slip\` at ${LATENCIES.join(' s and ')} s, each at its own bot's filters). ` +
      (APPLY
        ? 'Paper actions marked *queued* went to the running bot, which applies them within a minute (new paper bots, retirements, re-gates of automatic bots); everything else - live above all - needs your decision.'
        : 'Nothing here has been applied: each proposal needs your decision.'),
    '',
  );

  out.push('## Proposals', '');
  if (!actionable.length) out.push('None this week.', '');
  else {
    out.push('| Action | Slot | Bot / wallet | Why | Status |', '|---|---|---|---|---|');
    for (const e of actionable) {
      const status = e.queued !== undefined ? `queued #${e.queued}` : 'your decision';
      out.push(`| **${e.proposal.action}** | ${e.slot ?? e.newSlot ?? '—'} | ${e.newLabel ?? e.label} | ${e.proposal.reasons.join('; ')} | ${status} |`);
    }
    out.push('');
    for (const e of actionable.filter((e) => e.proposal.action === 'REGATE' && e.queued === undefined)) {
      const g = e.proposal.gates!;
      out.push(
        `Re-gate ${e.label}:`,
        '```',
        e.subject.kind === 'live'
          ? `COPY${e.slot}_TARGET_${e.subject.wallet}=min:${g.minUsd},slip:${g.cap}   # review ${DATE}`
          : `COPY${e.slot}_MIN_COPY_USD=${g.minUsd}   # review ${DATE}\nCOPY${e.slot}_MAX_SLIPPAGE_CENTS=${g.cap}   # review ${DATE}`,
        '```',
        '',
      );
    }
    for (const e of actionable.filter((e) => e.proposal.action === 'ADD' && e.queued === undefined && !APPLY)) {
      const g = e.proposal.gates!;
      const n = e.newSlot;
      if (n === undefined) {
        out.push(`No free esports slot for ${e.newLabel} - clean one with \`slot-admin.ts clean\` first.`, '');
        continue;
      }
      const s = e.suggested!.row;
      out.push(
        `Add ${e.newLabel} (also add \`${e.subject.wallet}\` to \`TARGET_WALLETS\`, and \`${e.subject.wallet}=${e.newLabel}\` to \`WALLET_ALIASES\`):`,
        '```',
        `# ${n} — ${e.subject.name || 'anon'} · ${e.leagueMix} · ${pct(s.roi)} at ${g.cap}c (95% ${pct(s.ci[0])}..${pct(s.ci[1])}) · ${Math.round(s.perMonth)}/mo · review ${DATE}`,
        `COPY${n}_LABEL=${e.newLabel}`,
        `COPY${n}_WALLETS=${e.subject.wallet}`,
        `COPY${n}_MODE=mirror`,
        `COPY${n}_PAPER=true`,
        `COPY${n}_MIN_COPY_USD=${g.minUsd}`,
        `COPY${n}_MAX_SLIPPAGE_CENTS=${g.cap}`,
        `COPY${n}_MAX_OPEN_POSITIONS=1000   # paper: no position cap, bankroll is the limit`,
        `COPY${n}_PAPER_START_BALANCE=100`,
        `COPY${n}_ENABLED=true`,
        `COPY${n}_MAX_DAYS_TO_END=3`,
        '```',
        '',
      );
    }
  }

  out.push('## Live targets', '');
  out.push('| Slot | Target | Gates | Paper twin | 3 s at its gates | 6 s | Grade | Proposal |', '|---|---|---|---|---|---|---|---|');
  for (const e of by('live')) {
    out.push(
      `| ${e.slot} | ${e.label} | ${gatesStr(e.subject.gates)} | ${paperStr(e.paper)} | ${cell(e.r3)} | ${cell(e.r6)} | ${e.letter} | ${e.proposal.action}: ${e.proposal.reasons.join('; ')} |`,
    );
  }
  out.push('');

  out.push('## Paper bots', '');
  out.push(
    '| Slot | Bot | Gates | Paper | 3 s at its gates | 6 s | Grade | Suggested (90% rule) | Proposal |',
    '|---|---|---|---|---|---|---|---|---|',
  );
  for (const e of by('paper').sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))) {
    const sug = e.suggested ? `${gatesStr(e.suggested)} ${cell(e.suggested.row)} (${e.suggestedLetter})` : '—';
    out.push(
      `| ${e.slot} | ${e.label} | ${gatesStr(e.subject.gates)} | ${paperStr(e.paper)} | ${cell(e.r3)} | ${cell(e.r6)} | ${e.letter} | ${sug} | ${e.proposal.action}: ${e.proposal.reasons.join('; ')} |`,
    );
  }
  out.push('');

  if (by('candidate').length) {
    out.push('## New candidates', '');
    out.push(
      '| Wallet | Name | Mix | Suggested gates, 3 s | Top trade | Grade | Proposal |',
      '|---|---|---|---|---|---|---|',
    );
    const order: R.Action[] = ['ADD', 'WATCH', 'REJECT'];
    for (const e of by('candidate').sort((a, b) => order.indexOf(a.proposal.action) - order.indexOf(b.proposal.action))) {
      // Share of gross profit from the single best trade, at the suggested
      // MIN_COPY_USD (flat 2¢): a lucky longshot shows here before it shows in paper.
      const flat = e.suggested ? (gradeOf(e.subject, 3)?.rows ?? []).find((r) => r.minUsd === e.suggested!.minUsd) : undefined;
      const top = flat?.topTradeShare === undefined ? '—' : `${Math.round(flat.topTradeShare * 100)}%`;
      out.push(
        `| \`${e.subject.wallet}\` | ${(e.subject.name || '—').slice(0, 24)} | ${e.leagueMix || '—'} | ${e.suggested ? `${gatesStr(e.suggested)} ${cell(e.suggested.row)}` : '—'} | ${top} | ${e.suggestedLetter ?? '—'} | ${e.proposal.action}: ${e.proposal.reasons.join('; ')} |`,
      );
    }
    out.push(
      '',
      'Before adding a candidate, audit its entries (`analyze-targets <wallet> --copy-slip --dump-entries`, as CLAUDE.md asks): ' +
        'an in-play entry under 20¢ that no one else traded after is a stale snipe a copier never gets.',
      '',
    );
  }

  if (skipped.length) out.push('## Not reviewed', '', ...skipped.map((s) => `- ${s}`), '');

  out.push(
    '## How to read this',
    '',
    `- Grade A: the 95% range is above zero at 3 s and 6 s, and both halves of the month made money. B: profitable at both, not A. WATCH: fewer than ${R.MIN_PER_MONTH} entries a month or ${R.MIN_RESOLVED} resolved. REJECT: not profitable.`,
    `- Paper is judged against the grade's 95% range once it has ${R.REVIEW_RULE.minJudged} closed trades; a paper bot is proposed for retirement below that range only with ${R.REVIEW_RULE.minRetire}+ closed and a loss. A losing week alone proposes nothing.`,
    `- A re-gate is proposed only when the current gates earn under ${R.REVIEW_RULE.regateMargin * 100}% of the 90%-rule gates, because the best cap moves between overlapping windows.`,
    `- PROMOTE also needs the paper bar (≥${PROMOTION_RULE.minDays} days, ≥${PROMOTION_RULE.minClosed} closed, profitable overall and over the last ${PROMOTION_RULE.recentDays} days).`,
    `- Rules: ${R.REVIEW_RULE.version}. Raw grades: \`apps/bot/.analyze-cache/reviews/${DATE}/\`. Snapshot: \`docs/reviews/${RUN_ID}.json\`.`,
    '',
  );
  return out.join('\n');
}

/**
 * A failed run is said, and retried once. The run takes about two hours at
 * top 1000; one that died on a network error was otherwise silent - no
 * report, nothing queued - until the next Monday.
 */
const RETRY_AFTER_MS = 15 * 60_000;

/** Scheduled and dashboard runs (--apply / --telegram) tell the channel; a hand run at the console does not. */
async function alertFailure(text: string): Promise<void> {
  if (!(TELEGRAM || APPLY)) return;
  try {
    const cfg = loadConfig();
    await new TelegramNotifier(cfg.telegramBotToken, cfg.telegramChatId, cfg.dryRun).send(text);
  } catch (err) {
    console.error('could not send the failure alert', err);
  }
}

/** The failed attempt's lock, so the retry (same pid) is not refused as "already running". */
function releaseOwnLock(): void {
  try {
    const store = new Store(loadConfig().dbPath);
    try {
      if (reviewLock(store)?.pid === process.pid) clearReviewLock(store);
    } finally {
      store.close();
    }
  } catch (err) {
    console.error('could not release the review lock', err);
  }
}

const why = (err: unknown): string => escapeHtml((err instanceof Error ? err.message : String(err)).slice(0, 400));

async function runWithRetry(): Promise<void> {
  try {
    await main();
    return;
  } catch (err) {
    console.error(err);
    releaseOwnLock();
    await alertFailure(
      `⚠️ <b>Weekly review ${DATE} failed</b>\n${why(err)}\n\nRetrying once in ${RETRY_AFTER_MS / 60_000} min; the steps that finished are reused.`,
    );
  }
  await new Promise((r) => setTimeout(r, RETRY_AFTER_MS));
  REUSE = true;
  console.log('\nretrying the review');
  try {
    await main();
    await alertFailure(`✅ <b>Weekly review ${DATE}</b> finished on the retry.`);
  } catch (err) {
    releaseOwnLock();
    await alertFailure(
      `🛑 <b>Weekly review ${DATE} failed again</b>\n${why(err)}\n\nNothing more was queued. Run it from the Pipeline page (Run review now) once the cause is fixed; log: apps/bot/logs/review-error.log`,
    );
    throw err;
  }
}

runWithRetry()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
