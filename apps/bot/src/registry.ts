/**
 * The registry: automatic paper bots, and the queue of changes to them.
 *
 * The weekly review (and later the dashboard) never changes a bot directly. It
 * queues a request in `control_queue`; the running bot - the registry's only
 * writer - validates and applies it within a minute (CopyRunner.syncRegistry),
 * logs it in `registry_events` and says so in Telegram. A request that would
 * break a rule is rejected with the reason, never half-applied.
 *
 * What the queue may do, and what it may not:
 *   add_paper   a new automatic PAPER bot in its category's block (AUTO_RANGES)
 *   set_status  active / paused / retired - for automatic bots, and on/off for
 *               .env paper bots (their runtime switch, as /copy<N> off)
 *   regate      MIN_COPY_USD / MAX_SLIPPAGE_CENTS of an automatic bot
 * Live bots (100-110) are never touched through it: adding real money needs
 * the user's approval, a separate path.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTO_RANGES, autoBlock, autoRange, type CopyBotConfig, isLiveSlot } from './config.js';
import type { AutoBotRow, ControlItem, RegistryEvent, Store } from './store.js';

/** What the dashboard's /pipeline page shows, sent with every snapshot. */
export interface RegistrySnapshot {
  autoBots: (AutoBotRow & { code: string })[];
  events: RegistryEvent[];
  controls: ControlItem[];
  review: ReviewSummary | null;
  /** A weekly review in progress, scheduled or started from the dashboard. */
  reviewRunning: ReviewLock | null;
}

export interface ReviewSummary {
  date: string;
  generatedAt: string;
  counts: Record<string, number>;
  proposals: { kind: string; slot: number | null; label: string; wallet: string; action: string; reasons: string[]; queued: number | null }[];
}

/** Where the weekly review writes (docs/reviews), from the bot's working directory (apps/bot). */
const REVIEWS_DIR = join(process.cwd(), '..', '..', 'docs', 'reviews');
const ACTIONABLE = new Set(['RETIRE', 'REGATE', 'PROMOTE', 'DROP', 'ADD']);

/** The newest weekly review, cut to what the dashboard lists. Null when none can be read. */
export function latestReview(dir = REVIEWS_DIR): ReviewSummary | null {
  try {
    if (!existsSync(dir)) return null;
    const file = readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().at(-1);
    if (!file) return null;
    const snap = JSON.parse(readFileSync(join(dir, file), 'utf8')) as {
      generatedAt?: string;
      subjects?: { kind: string; slot: number | null; label: string; wallet: string; newLabel?: string | null; queued?: number | null; proposal: { action: string; reasons: string[] } }[];
    };
    const subjects = snap.subjects ?? [];
    const counts: Record<string, number> = {};
    for (const s of subjects) counts[s.kind] = (counts[s.kind] ?? 0) + 1;
    return {
      date: file.slice(0, 10),
      generatedAt: snap.generatedAt ?? '',
      counts,
      proposals: subjects
        .filter((s) => ACTIONABLE.has(s.proposal.action))
        .map((s) => ({
          kind: s.kind,
          slot: s.slot,
          label: s.newLabel ?? s.label,
          wallet: s.wallet,
          action: s.proposal.action,
          reasons: s.proposal.reasons,
          queued: s.queued ?? null,
        })),
    };
  } catch {
    return null;
  }
}

export function registrySnapshot(store: Store): RegistrySnapshot {
  return {
    autoBots: store.listAutoBots().map((b) => ({ ...b, code: slotCode(b.id) })),
    events: store.registryEvents(200),
    controls: store.recentControls(100),
    review: latestReview(),
    reviewRunning: reviewLock(store),
  };
}

// ── the weekly review's lock: one run at a time, scheduled or manual ──────

const REVIEW_LOCK_KEY = 'review_running';

export interface ReviewLock {
  pid: number;
  startedAt: number;
  actor: string;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists, it is just not ours to signal.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** The running review, or null - a lock left by a process that died is ignored. */
export function reviewLock(store: Store): ReviewLock | null {
  const raw = store.getMeta(REVIEW_LOCK_KEY);
  if (!raw) return null;
  try {
    const lock = JSON.parse(raw) as ReviewLock;
    return Number.isInteger(lock.pid) && alive(lock.pid) ? lock : null;
  } catch {
    return null;
  }
}

export function setReviewLock(store: Store, actor: string, pid = process.pid, now = Date.now()): void {
  store.setMeta(REVIEW_LOCK_KEY, JSON.stringify({ pid, startedAt: now, actor }));
}

export function clearReviewLock(store: Store, pid = process.pid): void {
  const lock = reviewLock(store);
  if (!lock || lock.pid === pid) store.deleteMeta(REVIEW_LOCK_KEY);
}

// ── commands from the dashboard ───────────────────────────────────────────

/** What the dashboard may ask for. Live changes are not among them (step 3: approval). */
export const DASHBOARD_KINDS = ['set_status', 'run_review'] as const;

/**
 * Queue the commands a dashboard reply carried. Each has the dashboard's own
 * id as `ref`; the dashboard re-sends a command until it sees that ref in the
 * registry it is sent, so a ref already queued is skipped - a command applies
 * once however often it is delivered. Returns how many were newly queued.
 */
export function acceptDashboardCommands(store: Store, commands: unknown, now = Date.now()): number {
  if (!Array.isArray(commands)) return 0;
  let queued = 0;
  for (const c of commands.slice(0, 50)) {
    if (!c || typeof c !== 'object') continue;
    const { ref, kind, payload, username } = c as { ref?: unknown; kind?: unknown; payload?: unknown; username?: unknown };
    const id = typeof ref === 'number' || typeof ref === 'string' ? `dash-${ref}` : null;
    if (!id || typeof kind !== 'string' || !(DASHBOARD_KINDS as readonly string[]).includes(kind)) continue;
    if (store.hasControlRef(id)) continue;
    const who = typeof username === 'string' && /^[\w.-]{1,40}$/.test(username) ? username : 'unknown';
    const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
    store.enqueueControl(`dashboard:${who}`, kind, { ...body, ref: id }, now);
    queued++;
  }
  return queued;
}

export const BOT_STATUSES = ['active', 'paused', 'retired'] as const;
export type BotStatus = (typeof BOT_STATUSES)[number];

/** What the applier needs from the running bot. */
export interface RegistryHost {
  /** Every bot it runs, .env and automatic. */
  bots(): CopyBotConfig[];
  /** The runtime on/off switch (module_copy<N>), as /copy<N> on|off. */
  setEnabled(id: number, on: boolean): void;
  /** Start the weekly review in the background; absent where it cannot be started. */
  runReview?(actor: string): ControlOutcome;
}

export interface ControlOutcome {
  status: 'applied' | 'rejected';
  result: string;
}

/** E-1000, S-4000, W-6000 for automatic bots; the bare number otherwise. */
export function slotCode(id: number): string {
  const r = autoRange(id);
  return r ? `${r.letter}-${id}` : String(id);
}

const ADDRESS_RE = /^0x[0-9a-f]{40}$/;
const LABEL_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function applyControl(store: Store, host: RegistryHost, item: ControlItem, now = Date.now()): ControlOutcome {
  const reject = (result: string): ControlOutcome => ({ status: 'rejected', result });
  const p = item.payload;
  const reason = str(p.reason).slice(0, 500);

  if (item.kind === 'add_paper') {
    const category = str(p.category);
    const block = autoBlock(category);
    if (!block) return reject(`unknown category "${category}" - one of ${AUTO_RANGES.map((r) => r.category).join(', ')}`);
    const wallet = str(p.wallet).toLowerCase();
    if (!ADDRESS_RE.test(wallet)) return reject(`"${str(p.wallet)}" is not a wallet address`);
    const label = str(p.label).toLowerCase();
    if (!LABEL_RE.test(label)) return reject(`label "${str(p.label)}" must be 3-48 of a-z, 0-9 and -`);
    const min = num(p.minCopyUsd);
    const cap = num(p.maxSlippageCents);
    if (min === null || min < 0 || min > 1_000_000) return reject('minCopyUsd must be 0-1,000,000');
    if (cap === null || cap < 0 || cap > 100) return reject('maxSlippageCents must be 0-100');
    // One bot per wallet and category: a second would double-count its signals.
    const auto = store.listAutoBots().find((b) => b.wallet === wallet && b.category === category && b.status === 'active');
    if (auto) return reject(`${wallet} is already copied by ${slotCode(auto.id)} ${auto.label}`);
    const manual = host
      .bots()
      .find((b) => b.paper && !isLiveSlot(b.id) && !autoRange(b.id) && b.enabled && b.wallets.includes(wallet));
    if (manual) return reject(`${wallet} is already copied by bot ${manual.id} ${manual.label}`);
    const id = store.insertAutoBot({ category, wallet, label, minCopyUsd: min, maxSlippageCents: cap, status: 'active', reason }, block, now);
    if (id === null) return reject(`the ${category} block ${block.first}-${block.last} is full`);
    store.setModuleEnabled(`copy${id}`, true);
    store.addRegistryEvent({ bot: id, wallet, action: 'added', detail: `min ${min} / ${cap}¢ · ${reason}`, actor: item.actor }, now);
    return { status: 'applied', result: `added ${slotCode(id)} ${label} (paper, min ${min} / ${cap}¢)` };
  }

  if (item.kind === 'set_status') {
    const id = num(p.bot);
    const status = str(p.status) as BotStatus;
    if (id === null) return reject('bot must be a number');
    if (!BOT_STATUSES.includes(status)) return reject(`status must be one of ${BOT_STATUSES.join(', ')}`);
    if (isLiveSlot(id)) return reject(`bot ${id} is live - live bots change only with the user's approval`);
    const auto = store.listAutoBots().find((b) => b.id === id);
    if (auto) {
      if (auto.status === status) return reject(`${slotCode(id)} is already ${status}`);
      if (auto.status === 'retired') return reject(`${slotCode(id)} is retired - reinstating one is a decision for the user`);
      store.updateAutoBot(id, { status, reason }, now);
      // The runtime switch follows, so a restart in between cannot undo it.
      store.setModuleEnabled(`copy${id}`, status === 'active');
      store.addRegistryEvent({ bot: id, wallet: auto.wallet, action: status, detail: reason, actor: item.actor }, now);
      return { status: 'applied', result: `${slotCode(id)} ${auto.label}: ${auto.status} → ${status}` };
    }
    const manual = host.bots().find((b) => b.id === id);
    if (!manual) return reject(`no bot ${id}`);
    if (!manual.paper) return reject(`bot ${id} is live`);
    host.setEnabled(id, status === 'active');
    store.addRegistryEvent({ bot: id, wallet: manual.wallets.join(','), action: status, detail: reason, actor: item.actor }, now);
    return { status: 'applied', result: `bot ${id} ${manual.label}: ${status === 'active' ? 'on' : 'off'} (${status})` };
  }

  if (item.kind === 'regate') {
    const id = num(p.bot);
    if (id === null) return reject('bot must be a number');
    const auto = store.listAutoBots().find((b) => b.id === id);
    if (!auto) return reject(`bot ${id} is not an automatic bot - .env bots are re-gated in .env`);
    if (auto.status === 'retired') return reject(`${slotCode(id)} is retired`);
    const min = num(p.minCopyUsd);
    const cap = num(p.maxSlippageCents);
    if (min === null || min < 0 || min > 1_000_000) return reject('minCopyUsd must be 0-1,000,000');
    if (cap === null || cap < 0 || cap > 100) return reject('maxSlippageCents must be 0-100');
    if (min === auto.minCopyUsd && cap === auto.maxSlippageCents) return reject(`${slotCode(id)} already runs min ${min} / ${cap}¢`);
    store.updateAutoBot(id, { minCopyUsd: min, maxSlippageCents: cap }, now);
    const detail = `min ${auto.minCopyUsd} / ${auto.maxSlippageCents}¢ → ${min} / ${cap}¢ · ${reason}`;
    store.addRegistryEvent({ bot: id, wallet: auto.wallet, action: 'regated', detail, actor: item.actor }, now);
    return { status: 'applied', result: `${slotCode(id)} ${auto.label}: ${detail}` };
  }

  if (item.kind === 'run_review') {
    if (!host.runReview) return reject('this process cannot start the review');
    const lock = reviewLock(store);
    if (lock) return reject(`a review is already running (pid ${lock.pid}, started by ${lock.actor})`);
    return host.runReview(item.actor);
  }

  return reject(`unknown request "${item.kind}"`);
}
