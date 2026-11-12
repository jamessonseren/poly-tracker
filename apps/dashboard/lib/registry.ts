/**
 * The registry as the bot reports it in each snapshot (meta 'registry'):
 * automatic paper bots, the control queue, the event log, the latest weekly
 * review, the live bots with their targets, promotion candidates and the live
 * requests waiting for a Telegram confirmation. Shapes mirror
 * apps/bot/src/registry.ts (RegistrySnapshot); read by /pipeline and the bot page.
 */
import { ensureCommandsSchema, type CommandRow } from './commands';
import { getMeta } from './db';
import { shortAddress } from './format';
import { sql } from './sql';

export interface AutoBot {
  id: number;
  code: string;
  category: string;
  wallet: string;
  label: string;
  minCopyUsd: number;
  maxSlippageCents: number;
  status: string;
  reason: string;
  createdAt: number;
  updatedAt: number;
}
export interface RegistryEvent {
  id: number;
  at: number;
  bot: number | null;
  wallet: string;
  action: string;
  detail: string;
  actor: string;
}
export interface ControlItem {
  id: number;
  at: number;
  actor: string;
  kind: string;
  payload: Record<string, unknown>;
  status: string;
  result: string;
  doneAt: number | null;
}
export interface Proposal {
  kind: string;
  slot: number | null;
  label: string;
  wallet: string;
  action: string;
  reasons: string[];
  queued: number | null;
}
export interface PaperRecord {
  bot: number;
  label: string;
  startedAt?: number;
  closed: number;
  staked: number;
  pnl: number;
  recentClosed: number;
  recentPnl: number;
}
/** TargetSettings: a target's own gates; absent fields use the bot's. */
export interface Gates {
  minCopyUsd?: number;
  maxSlippageCents?: number;
  sizeUsd?: number;
  maxBuyPrice?: number;
  dailySpendLimitUsd?: number;
  /** The categories copied from this target, inside the bot's scope; absent = the bot's. */
  scope?: string[];
}
export interface LiveBot {
  bot: number;
  label: string;
  enabled: boolean;
  defaults: {
    minCopyUsd: number;
    maxSlippageCents: number;
    sizeUsd: number;
    maxBuyPrice: number;
    /** The categories the bot copies (its SCOPE, else MARKET_SCOPE); absent from bots older than 2026-11-04. */
    scope?: string[];
  };
  targets: Array<{
    wallet: string;
    label: string;
    gates: Gates;
    source: 'env' | 'approved';
    actor: string;
    since: number | null;
    twin: PaperRecord | null;
    gaps: string[];
    /** Paused on its own (live_pause); absent from bots older than 2026-10-28. */
    paused?: boolean;
    /** Per-bot portfolio mark (1 → "001"); absent from bots older than 2026-11-10. */
    mark?: number;
    /** Operator fav 0..13; absent from bots older than 2026-11-10. */
    fav?: number;
  }>;
  /** All mark/fav rows for the bot (incl. removed); absent from older bots. */
  portfolios?: Array<{ wallet: string; mark: number; fav: number }>;
}
/** The categories a live bot copies; bots older than 2026-11-04 do not send them (MARKET_SCOPE=both then). */
export const botCategories = (lb: Pick<LiveBot, 'defaults'>): string[] => lb.defaults.scope ?? ['esports', 'sports'];

export interface Candidate {
  bot: number;
  label: string;
  wallet: string;
  minCopyUsd: number;
  maxSlippageCents: number;
  twin: PaperRecord;
  gaps: string[];
}
/** A running review's place (ReviewProgress in apps/bot/src/review.ts). */
export interface ReviewProgress {
  step: number;
  steps: number;
  label: string;
  done: number;
  total: number;
  /** 0-1 over the whole run. */
  share: number;
  etaMs: number | null;
  updatedAt: number;
}
export interface Registry {
  autoBots: AutoBot[];
  events: RegistryEvent[];
  controls: ControlItem[];
  review: { date: string; generatedAt: string; counts: Record<string, number>; proposals: Proposal[] } | null;
  reviewRunning?: {
    pid: number;
    startedAt: number;
    actor: string;
    /** Absent from a bot or a run older than 2026-11-04 (esports). */
    category?: 'esports' | 'sports';
    progress?: ReviewProgress;
  } | null;
  /** From step 3 (2026-10-28): absent in snapshots from an older bot. */
  live?: LiveBot[];
  candidates?: Candidate[];
  approvals?: Array<{ control: number; kind: string; actor: string; expiresAt: number }>;
}

export async function getRegistry(): Promise<Registry | null> {
  const reg = await getMeta<Registry>('registry');
  if (!reg) return null;
  // Open live_fav commands win over a stale bot snapshot until the bot applies.
  await applyPendingLiveFavs(reg);
  return reg;
}

/** Latest queued/delivered live_fav per bot+wallet, painted onto a registry view. */
export async function applyPendingLiveFavs(reg: Registry): Promise<boolean> {
  if (!reg.live?.length) return false;
  await ensureCommandsSchema();
  const rows = (await sql()`
    SELECT id, payload FROM commands
     WHERE kind = 'live_fav' AND status IN ('queued', 'delivered')
     ORDER BY id ASC`) as unknown as Array<{ id: number; payload: Record<string, unknown> }>;
  if (rows.length === 0) return false;
  const want = new Map<string, number>();
  for (const r of rows) {
    const bot = Number(r.payload.bot);
    const wallet = typeof r.payload.wallet === 'string' ? r.payload.wallet.toLowerCase() : '';
    const fav = Number(r.payload.fav);
    if (!Number.isInteger(bot) || !wallet.startsWith('0x') || !Number.isInteger(fav)) continue;
    want.set(`${bot}:${wallet}`, fav);
  }
  if (want.size === 0) return false;
  let changed = false;
  for (const [key, fav] of want) {
    const [botStr, wallet] = key.split(':');
    if (setFavOnRegistry(reg, Number(botStr), wallet!, fav)) changed = true;
  }
  return changed;
}

function setFavOnRegistry(reg: Registry, bot: number, wallet: string, fav: number): boolean {
  const w = wallet.toLowerCase();
  let changed = false;
  for (const lb of reg.live ?? []) {
    if (lb.bot !== bot) continue;
    for (const t of lb.targets) {
      if (t.wallet.toLowerCase() !== w) continue;
      if (t.fav !== fav) {
        t.fav = fav;
        changed = true;
      }
    }
    for (const p of lb.portfolios ?? []) {
      if (p.wallet.toLowerCase() !== w) continue;
      if (p.fav !== fav) {
        p.fav = fav;
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Write a fav into the cached registry right away so the Pipeline / bot page
 * do not wait for the next bot snapshot (the command still rides to the bot
 * for Telegram tags and the durable store).
 */
export async function patchLiveFav(bot: number, wallet: string, fav: number): Promise<void> {
  const reg = await getMeta<Registry>('registry');
  if (!reg?.live) return;
  if (!setFavOnRegistry(reg, bot, wallet, fav)) return;
  await sql()`
    INSERT INTO meta (k, v) VALUES ('registry', ${JSON.stringify(reg)})
    ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`;
}

export const CONTROL_PILL: Record<string, string> = {
  applied: 'on',
  pending: 'paper',
  queued: 'paper',
  delivered: 'paper',
  awaiting: 'live',
  rejected: 'off',
  failed: 'off',
  expired: 'off',
};

export const money = (v: number) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;

/** A command in a few words: "set_status 7 → paused", "live_set 100 0x1234…abcd min 100 slip 2". */
export function describeCommand(c: Pick<CommandRow, 'kind' | 'payload'>): string {
  const p = c.payload;
  const parts: string[] = [c.kind];
  if (p.bot !== undefined) parts.push(String(p.bot));
  if (typeof p.wallet === 'string') parts.push(shortAddress(p.wallet));
  if (typeof p.status === 'string') parts.push(`→ ${p.status}`);
  if (typeof p.review === 'string') parts.push(`from review ${p.review}`);
  if (typeof p.category === 'string') parts.push(p.category);
  if (p.gates && typeof p.gates === 'object') {
    parts.push(Object.entries(p.gates as Record<string, unknown>).map(([k, v]) => `${k} ${String(v)}`).join(' '));
  }
  if (p.fav !== undefined) parts.push(`fav ${String(p.fav)}`);
  return parts.join(' ');
}
