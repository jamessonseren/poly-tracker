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
import { asPortfolioCategory, keyOf, portfolioKey, type PortfolioCategory } from './portfolio-key';
import { sql } from './sql';

export interface AutoBot {
  id: number;
  code: string;
  category: string;
  wallet: string;
  label: string;
  minCopyUsd: number;
  maxSlippageCents: number;
  /** Its own max buy price; null / absent = the shared COPY_MAX_BUY_PRICE / MAX_BUY_PRICE. From 2026-11-17. */
  maxBuyPrice?: number | null;
  /** Its own market filter (`spreads+totals.under`); null / absent = every market. From 2026-11-19. */
  markets?: string | null;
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
  /** A live subject's portfolio category, when the bot names one (from 2026-11-16). */
  category?: PortfolioCategory | null;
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
  /** The portfolio's order type, `usd` or `share`; absent = the bot's (defaults.sizeMode). */
  sizeMode?: string;
  /** The portfolio's sell mode (manual / auto / flip / sell999); absent = the bot's (defaults.exitMode). */
  exitMode?: string;
  /** The market types copied (the bot's market-filter.ts rules); absent = the bot's (defaults.markets), else every market. */
  markets?: ReadonlyArray<{ type: string; side?: string }>;
  /** Its entry timing (any / pregame / inplay, the bot's entry-timing.ts); absent = the bot's (defaults.timing). */
  timing?: string;
  /** The leagues copied (event slug prefixes, the bot's league-filter.ts); absent = the bot's (defaults.leagues), else every league. */
  leagues?: readonly string[];
}

// Lives in lib/markets.ts so browser components can use it without this module's database code.
export { marketsText } from './markets';
export interface LiveBot {
  bot: number;
  label: string;
  enabled: boolean;
  defaults: {
    minCopyUsd: number;
    maxSlippageCents: number;
    sizeUsd: number;
    maxBuyPrice: number;
    /** COPY<N>_SIZE_MODE, `usd` or `share`; absent from bots older than 2026-11-18 (= usd). */
    sizeMode?: string;
    /** COPY<N>_EXIT_MODE; absent from bots older than 2026-11-18 (= manual). */
    exitMode?: string;
    /** COPY<N>_MARKETS (`spreads+totals.under`); '' or absent = every market. */
    markets?: string;
    /** COPY<N>_PREGAME_ONLY / INPLAY_ONLY as a timing; absent from bots older than 2026-11-20 (= any). */
    timing?: string;
    /** COPY<N>_LEAGUES (`itf+wta`); '' or absent = every league. From 2026-11-21. */
    leagues?: string;
    /** The categories the bot copies (its SCOPE, else MARKET_SCOPE); absent from bots older than 2026-11-04. */
    scope?: string[];
  };
  targets: Array<{
    wallet: string;
    /**
     * The portfolio (lib/portfolio-key.ts): `<wallet>:<category>`, or the bare
     * wallet for a legacy target. One wallet can be two rows - its esports and
     * its sports portfolio. Absent from bots older than 2026-11-16.
     */
    key?: string;
    /** null / absent = a legacy target that copies the bot's whole scope. */
    category?: PortfolioCategory | null;
    label: string;
    gates: Gates;
    source: 'env' | 'approved';
    actor: string;
    since: number | null;
    twin: PaperRecord | null;
    gaps: string[];
    /** Set when the review's grade pass, not the paper record, clears the bar; absent from bots older than 2026-11-19. */
    clearedBy?: string | null;
    /** Paused on its own (live_pause); absent from bots older than 2026-10-28. */
    paused?: boolean;
    /** Per-bot portfolio mark (1 → "001"); absent from bots older than 2026-11-10. */
    mark?: number;
    /** Operator fav 0..13; absent from bots older than 2026-11-10. */
    fav?: number;
  }>;
  /** All mark/fav rows for the bot (incl. removed), one per portfolio; absent from older bots. */
  portfolios?: Array<{ wallet: string; key?: string; category?: PortfolioCategory | null; mark: number; fav: number }>;
}
/** The categories a live bot copies; bots older than 2026-11-04 do not send them (MARKET_SCOPE=both then). */
export const botCategories = (lb: Pick<LiveBot, 'defaults'>): string[] => lb.defaults.scope ?? ['esports', 'sports'];

export interface Candidate {
  bot: number;
  label: string;
  wallet: string;
  minCopyUsd: number;
  maxSlippageCents: number;
  /** The twin's market filter (`spreads+totals.under`); ''/absent = every market. From 2026-11-19. */
  markets?: string;
  /** The twin's entry timing (any / pregame / inplay); absent = any. From 2026-11-20. */
  timing?: string;
  /** The twin's league filter (`itf`); ''/absent = every league. From 2026-11-21. */
  leagues?: string;
  twin: PaperRecord;
  gaps: string[];
  /** Set when the review's grade pass, not the paper record, clears the bar; absent from bots older than 2026-11-19. */
  clearedBy?: string | null;
  /**
   * The paper twin's category - the portfolio it would become. A wallet with an
   * E- and an S- bot is two candidates. Absent from bots older than 2026-11-16
   * (read the slot's block then: twinScope in lib/category.ts).
   */
  category?: PortfolioCategory;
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
  review: {
    /** The run's id (2026-11-16_sports); absent from bots older than 2026-11-04. */
    id?: string;
    date: string;
    category?: 'esports' | 'sports';
    generatedAt: string;
    counts: Record<string, number>;
    proposals: Proposal[];
  } | null;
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

/** Latest queued/delivered live_fav per bot+portfolio, painted onto a registry view. */
export async function applyPendingLiveFavs(reg: Registry): Promise<boolean> {
  if (!reg.live?.length) return false;
  await ensureCommandsSchema();
  const rows = (await sql()`
    SELECT id, payload FROM commands
     WHERE kind = 'live_fav' AND status IN ('queued', 'delivered')
     ORDER BY id ASC`) as unknown as Array<{ id: number; payload: Record<string, unknown> }>;
  if (rows.length === 0) return false;
  const want = new Map<string, { bot: number; key: string; fav: number }>();
  for (const r of rows) {
    const bot = Number(r.payload.bot);
    const wallet = typeof r.payload.wallet === 'string' ? r.payload.wallet.toLowerCase() : '';
    const fav = Number(r.payload.fav);
    if (!Number.isInteger(bot) || !wallet.startsWith('0x') || !Number.isInteger(fav)) continue;
    const key = portfolioKey(wallet, asPortfolioCategory(r.payload.category));
    want.set(`${bot}|${key}`, { bot, key, fav });
  }
  if (want.size === 0) return false;
  let changed = false;
  for (const w of want.values()) {
    if (setFavOnRegistry(reg, w.bot, w.key, w.fav)) changed = true;
  }
  return changed;
}

/**
 * One portfolio's fav. `key` is the portfolio key; a bare wallet (a request
 * from before categories, or a legacy target) matches that wallet's rows only
 * when it has just one, so a fav meant for one portfolio never lands on both.
 */
function setFavOnRegistry(reg: Registry, bot: number, key: string, fav: number): boolean {
  const k = key.toLowerCase();
  let changed = false;
  const hits = <T extends { wallet: string; key?: string; category?: PortfolioCategory | null }>(rows: T[]): T[] => {
    const exact = rows.filter((r) => keyOf(r) === k);
    if (exact.length > 0 || k.includes(':')) return exact;
    const same = rows.filter((r) => r.wallet.toLowerCase() === k);
    return same.length === 1 ? same : [];
  };
  for (const lb of reg.live ?? []) {
    if (lb.bot !== bot) continue;
    for (const t of hits(lb.targets)) {
      if (t.fav !== fav) {
        t.fav = fav;
        changed = true;
      }
    }
    for (const p of hits(lb.portfolios ?? [])) {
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
export async function patchLiveFav(bot: number, wallet: string, category: PortfolioCategory | null, fav: number): Promise<void> {
  const reg = await getMeta<Registry>('registry');
  if (!reg?.live) return;
  if (!setFavOnRegistry(reg, bot, portfolioKey(wallet, category), fav)) return;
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
  if (c.kind === 'set_max_price') parts.push(typeof p.maxBuyPrice === 'number' ? `→ ${Math.round(p.maxBuyPrice * 100)}¢` : '→ shared');
  if (c.kind === 'set_markets') parts.push(typeof p.markets === 'string' && p.markets ? `→ ${p.markets}` : '→ every market');
  return parts.join(' ');
}
