/**
 * The registry as the bot reports it in each snapshot (meta 'registry'):
 * automatic paper bots, the control queue, the event log, the latest weekly
 * review, the live bots with their targets, promotion candidates and the live
 * requests waiting for a Telegram confirmation. Shapes mirror
 * apps/bot/src/registry.ts (RegistrySnapshot); read by /pipeline and the bot page.
 */
import type { CommandRow } from './commands';
import { getMeta } from './db';
import { shortAddress } from './format';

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
}
export interface LiveBot {
  bot: number;
  label: string;
  enabled: boolean;
  defaults: { minCopyUsd: number; maxSlippageCents: number; sizeUsd: number; maxBuyPrice: number };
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
  }>;
}
export interface Candidate {
  bot: number;
  label: string;
  wallet: string;
  minCopyUsd: number;
  maxSlippageCents: number;
  twin: PaperRecord;
  gaps: string[];
}
export interface Registry {
  autoBots: AutoBot[];
  events: RegistryEvent[];
  controls: ControlItem[];
  review: { date: string; generatedAt: string; counts: Record<string, number>; proposals: Proposal[] } | null;
  reviewRunning?: { pid: number; startedAt: number; actor: string } | null;
  /** From step 3 (2026-10-28): absent in snapshots from an older bot. */
  live?: LiveBot[];
  candidates?: Candidate[];
  approvals?: Array<{ control: number; kind: string; actor: string; expiresAt: number }>;
}

export function getRegistry(): Promise<Registry | null> {
  return getMeta<Registry>('registry');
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
  if (p.gates && typeof p.gates === 'object') {
    parts.push(Object.entries(p.gates as Record<string, unknown>).map(([k, v]) => `${k} ${String(v)}`).join(' '));
  }
  return parts.join(' ');
}
