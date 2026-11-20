/**
 * Dormant wallets: a followed wallet whose money is gone.
 *
 * A trader who went broke, or moved on to a new wallet, leaves an address
 * with no cash and no positions. Copying it costs nothing (no trades, no
 * copies), but three things matter (user, 2026-11-20):
 *
 *   - live: a trader who comes back after going broke, with a small deposit,
 *     may trade differently (chasing losses) from what the grade measured. A
 *     dormant wallet's live portfolios are paused - that only cuts exposure,
 *     so it applies at once - and stay paused until an admin resumes them
 *     (Telegram confirmation), even after the wallet trades again;
 *   - paper keeps running: it costs nothing, and shows a return first;
 *   - the review does not add a dormant candidate (weekly-review.ts).
 *
 * Balance alone is no signal: many active traders keep little cash between
 * sessions, and cash is only part of the money. Dormant = cash + open
 * positions under maxFundsUsd AND no fill for idleDays. A failed read never
 * marks a wallet: missing data is no reason to act.
 *
 * The first fill of a dormant wallet is reported at once: the bot already sees
 * every followed wallet's fills (handle → onFill). Retired automatic bots with
 * a good paper record are not followed any more, so their wallets are checked
 * once a day instead.
 */
import type { CopyBotConfig, MarketCategory } from '../config.js';
import { mapLimit } from '../concurrency.js';
import { logger } from '../logger.js';
import { botRef, renderNotice, type Notice } from '../notice.js';
import { fetchPositions, fetchTrades, walkPositions } from '../polymarket.js';
import type { Store } from '../store.js';
import { CollateralReader } from './collateral.js';

const log = logger('dormancy');

export const DORMANCY_RULE = {
  /** Cash + open positions under this many dollars (user, 2026-11-20). */
  maxFundsUsd: 20,
  /** And no fill for this many days (user, 2026-11-20). */
  idleDays: 3,
  /** How often the balances are read: once a day is enough for a 3-day rule. */
  checkEveryMs: 24 * 3_600_000,
  /** A retired bot's wallet is watched when its paper book made money on at least this many closed trades. */
  retiredMinClosed: 30,
} as const;

const DAY_MS = 86_400_000;

/** One wallet's money and activity, as read once a day. */
export interface WalletFunds {
  /** pUSD the wallet holds. */
  cash: number;
  /** Value of its open positions (settled winners not yet redeemed included). */
  positions: number;
  /** Unix ms of its newest fill, null when it has none. */
  lastTradeAt: number | null;
  /** Realised over the 7 days before its last trade, through now (closed and settled positions); null if unreadable. */
  weekPnl: number | null;
}

export function isDormant(f: WalletFunds, now: number, rule: Pick<typeof DORMANCY_RULE, 'maxFundsUsd' | 'idleDays'> = DORMANCY_RULE): boolean {
  const idle = f.lastTradeAt === null || now - f.lastTradeAt >= rule.idleDays * DAY_MS;
  return f.cash + f.positions < rule.maxFundsUsd && idle;
}

/**
 * How the money went, from the wallet's last week: a loss is likely a bust,
 * a gain means the money was likely withdrawn. Only a label for the alert -
 * the balance cannot tell the two apart.
 */
export function howItWent(weekPnl: number | null): string {
  if (weekPnl === null) return 'unknown (its last active week could not be read)';
  if (weekPnl < -1) return `lost $${Math.abs(weekPnl).toFixed(2)} over its last active week - likely went broke`;
  if (weekPnl > 1) return `made $${weekPnl.toFixed(2)} over its last active week - the money was likely withdrawn`;
  return 'about even over its last active week - the money was likely withdrawn';
}

/** Read a wallet's funds; null when any part could not be read. */
export async function readWalletFunds(rpcUrl: string, wallet: string, now = Date.now()): Promise<WalletFunds | null> {
  try {
    const cash = await new CollateralReader(rpcUrl, wallet).balance();
    if (cash === null) return null;
    const open = await fetchPositions(wallet);
    const positions = open.reduce((a, p) => a + (Number.isFinite(p.currentValue) ? p.currentValue : 0), 0);
    const last = (await fetchTrades(wallet, 1))[0];
    let weekPnl: number | null = null;
    try {
      // Closed positions and settled ones still held, each counted only when
      // its last event falls in the week. Held settled losers pile up for
      // good (most are never redeemed): counting them all read a $1M active
      // wallet as "lost $3.9M last week" on 2026-11-20.
      // The week up to its last trade, through now: for a wallet idle 8 days
      // the last calendar week holds only the quiet days after it stopped.
      const anchor = last ? last.timestamp * 1000 : now;
      const cutoff = Math.floor((anchor - 7 * DAY_MS) / 1000);
      const inWeek = (p: { last_event_at?: number }) => (p.last_event_at ?? 0) >= cutoff;
      const closed = await walkPositions(wallet, 'CLOSED', { stopBeforeSec: cutoff, maxPages: 3 });
      const settled = await walkPositions(wallet, 'REDEEMABLE', { stopBeforeSec: cutoff, maxPages: 3 });
      weekPnl =
        closed.filter(inWeek).reduce((a, p) => a + p.realized_pnl, 0) +
        settled.filter(inWeek).reduce((a, p) => a + (p.total_pnl ?? p.realized_pnl + p.unrealized_pnl), 0);
    } catch {
      weekPnl = null;
    }
    return { cash, positions, lastTradeAt: last ? last.timestamp * 1000 : null, weekPnl };
  } catch (err) {
    log.warn(`could not read the funds of ${wallet}`, err);
    return null;
  }
}

/** A followed wallet: the live portfolios and paper bots that copy it. */
export interface FollowedWallet {
  wallet: string;
  live: Array<{ bot: CopyBotConfig; key: string; category: MarketCategory | null; paused: boolean }>;
  paper: CopyBotConfig[];
}

/** A retired automatic bot whose paper record was good: its wallet is watched for a comeback. */
export interface RetiredWallet {
  wallet: string;
  bot: { id: number; label: string };
  closed: number;
  pnl: number;
}

export interface DormantEntry {
  since: number;
  funds: number;
  lastTradeAt: number | null;
  weekPnl: number | null;
  /** Set once a daily check found it funded again (before any fill). */
  fundedAt?: number;
}

export interface RetiredEntry {
  /** Newest fill seen; a newer one is a comeback. */
  lastTradeAt: number | null;
  alertedAt?: number;
}

export interface DormancyDeps {
  store: Pick<Store, 'getMeta' | 'setMeta'>;
  send: (html: string) => Promise<unknown>;
  followed: () => FollowedWallet[];
  retired: () => RetiredWallet[];
  /** Pause one live portfolio (live_pause through the queue); returns the outcome line. */
  pause: (bot: CopyBotConfig, wallet: string, category: MarketCategory | null, reason: string) => { ok: boolean; result: string };
  read: (wallet: string) => Promise<WalletFunds | null>;
  alias: (wallet: string) => string;
  now?: () => number;
}

const KEY_DORMANT = 'dormant_wallets';
const KEY_RETIRED = 'retired_watch';
const KEY_CHECKED = 'dormancy_checked_at';

const money = (v: number): string => `$${v.toFixed(2)}`;
const ago = (ms: number | null, now: number): string =>
  ms === null ? 'never' : `${((now - ms) / DAY_MS).toFixed(1)} days ago`;

export class DormancyWatch {
  private dormant: Record<string, DormantEntry>;
  private running = false;

  constructor(private readonly deps: DormancyDeps) {
    this.dormant = parse<Record<string, DormantEntry>>(deps.store.getMeta(KEY_DORMANT)) ?? {};
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Wallets marked dormant now (lowercase), for the review and tests. */
  dormantWallets(): string[] {
    return Object.keys(this.dormant);
  }

  isDormant(wallet: string): boolean {
    return wallet.toLowerCase() in this.dormant;
  }

  /**
   * A followed wallet filled: if it was dormant, say so at once. Live stays
   * paused (a comeback after a bust is when the grade may no longer hold);
   * paper copies it as usual. Synchronous check, so the fill path pays nothing.
   */
  onFill(wallet: string, fill: { side: string; usd: number; price: number }): void {
    const w = wallet.toLowerCase();
    const was = this.dormant[w];
    if (!was) return;
    delete this.dormant[w];
    this.save();
    const now = this.now();
    const f = this.deps.followed().find((x) => x.wallet.toLowerCase() === w);
    const pausedLive = (f?.live ?? []).filter((l) => l.paused);
    void this.deps
      .send(
        renderNotice({
          icon: '🔔',
          title: 'Dormant wallet traded again',
          fields: [
            { label: 'Wallet', value: `${this.deps.alias(w)} (${w})` },
            { label: 'Trade', value: `${fill.side} ${money(fill.usd)} at ${(fill.price * 100).toFixed(1)}¢` },
            { label: 'Dormant since', value: `${new Date(was.since).toISOString().slice(0, 10)} (${ago(was.since, now)})` },
            ...(was.fundedAt ? [{ label: 'Funded again', value: ago(was.fundedAt, now) }] : []),
          ],
          notes: [
            ...(f?.paper.length ? [`Paper copies it as usual: ${f.paper.map((b) => botRef(b)).join(', ')}.`] : []),
            ...(pausedLive.length
              ? [
                  `Live stays paused: ${pausedLive.map((l) => `${botRef(l.bot)}${l.category ? ` (${l.category})` : ''}`).join(', ')}. ` +
                    'Resume it from the dashboard (Telegram confirmation) once you trust it again.',
                ]
              : []),
          ],
        }),
      )
      .catch((err) => log.warn('could not send the comeback alert', err));
  }

  /** The daily check. Skips when it ran less than checkEveryMs ago, unless forced. */
  async tick(force = false): Promise<void> {
    const now = this.now();
    const last = Number(this.deps.store.getMeta(KEY_CHECKED) ?? 0);
    if (this.running || (!force && now - last < DORMANCY_RULE.checkEveryMs)) return;
    this.running = true;
    try {
      this.deps.store.setMeta(KEY_CHECKED, String(now));
      await this.checkFollowed(now);
      await this.checkRetired(now);
    } finally {
      this.running = false;
    }
  }

  private async checkFollowed(now: number): Promise<void> {
    const followed = this.deps.followed();
    const reads = await mapLimit(followed, 3, async (f) => ({ f, funds: await this.deps.read(f.wallet) }));
    let marked = 0;
    for (const { f, funds } of reads) {
      if (!funds) continue;
      const w = f.wallet.toLowerCase();
      const prev = this.dormant[w];
      const dormant = isDormant(funds, now);
      const total = funds.cash + funds.positions;
      if (dormant && !prev) {
        this.dormant[w] = { since: now, funds: total, lastTradeAt: funds.lastTradeAt, weekPnl: funds.weekPnl };
        marked++;
        await this.announceDormant(f, funds, now);
      } else if (dormant && prev?.fundedAt) {
        // Emptied again before it traded: the next refill is news again.
        delete prev.fundedAt;
      } else if (!dormant && prev && !prev.fundedAt) {
        prev.fundedAt = now;
        await this.deps.send(
          renderNotice({
            icon: '🔔',
            title: 'Dormant wallet funded again',
            fields: [
              { label: 'Wallet', value: `${this.deps.alias(w)} (${w})` },
              { label: 'Funds', value: `${money(funds.cash)} cash + ${money(funds.positions)} in positions` },
              { label: 'Last trade', value: ago(funds.lastTradeAt, now) },
            ],
            notes: ['No trade yet. Its first trade is reported at once; live stays paused until you resume it.'],
          }),
        );
      }
    }
    this.save();
    log.info(`dormancy check: ${reads.filter((r) => r.funds).length}/${followed.length} wallets read, ${marked} newly dormant, ${Object.keys(this.dormant).length} dormant`);
  }

  private async announceDormant(f: FollowedWallet, funds: WalletFunds, now: number): Promise<void> {
    const w = f.wallet.toLowerCase();
    const changes: Notice['changes'] = [];
    const notes: string[] = [];
    for (const l of f.live) {
      const where = `${botRef(l.bot)}${l.category ? ` (${l.category})` : ''}`;
      if (l.paused) {
        notes.push(`${where} was already paused.`);
        continue;
      }
      const reason = `dormant wallet: ${money(funds.cash + funds.positions)} left, no trade for ${DORMANCY_RULE.idleDays}+ days`;
      const r = this.deps.pause(l.bot, w, l.category, reason);
      if (r.ok) changes.push({ label: where, from: 'Active', to: 'Paused' });
      else notes.push(`${where} NOT paused: ${r.result}`);
    }
    if (f.paper.length) notes.push(`Paper keeps running: ${f.paper.map((b) => botRef(b)).join(', ')}.`);
    notes.push(
      "The weekly review won't add it as a new bot.",
      'Its first trade is reported at once. Live stays paused until you resume it (Telegram confirmation).',
    );
    await this.deps.send(
      renderNotice({
        icon: '💤',
        title: 'Wallet dormant',
        changes,
        fields: [
          { label: 'Wallet', value: `${this.deps.alias(w)} (${w})` },
          { label: 'Funds', value: `${money(funds.cash)} cash + ${money(funds.positions)} in positions (< ${money(DORMANCY_RULE.maxFundsUsd)})` },
          { label: 'Last trade', value: ago(funds.lastTradeAt, now) },
          { label: 'How', value: howItWent(funds.weekPnl) },
        ],
        notes,
      }),
    );
  }

  /** Retired bots with a good paper record: a newer fill AND money back is a comeback worth knowing. */
  private async checkRetired(now: number): Promise<void> {
    const state = parse<Record<string, RetiredEntry>>(this.deps.store.getMeta(KEY_RETIRED)) ?? {};
    const followed = new Set(this.deps.followed().map((f) => f.wallet.toLowerCase()));
    const list = this.deps.retired().filter((r) => !followed.has(r.wallet.toLowerCase()));
    const reads = await mapLimit(list, 3, async (r) => ({ r, funds: await this.deps.read(r.wallet) }));
    for (const { r, funds } of reads) {
      if (!funds) continue;
      const w = r.wallet.toLowerCase();
      const prev = state[w];
      if (!prev) {
        // First sight: the baseline, silently - its old trades are no comeback.
        state[w] = { lastTradeAt: funds.lastTradeAt };
        continue;
      }
      const newer = funds.lastTradeAt !== null && (prev.lastTradeAt === null || funds.lastTradeAt > prev.lastTradeAt);
      const funded = funds.cash + funds.positions >= DORMANCY_RULE.maxFundsUsd;
      if (newer && funded) {
        state[w] = { lastTradeAt: funds.lastTradeAt, alertedAt: now };
        await this.deps.send(
          renderNotice({
            icon: '🔔',
            title: 'Retired wallet is trading again',
            bot: botRef({ ...r.bot, paper: true }),
            fields: [
              { label: 'Wallet', value: `${this.deps.alias(w)} (${w})` },
              { label: 'Funds', value: `${money(funds.cash)} cash + ${money(funds.positions)} in positions` },
              { label: 'Last trade', value: ago(funds.lastTradeAt, now) },
              { label: 'Its paper record', value: `${r.closed} closed · ${r.pnl >= 0 ? '+' : '-'}${money(Math.abs(r.pnl))}` },
            ],
            notes: ['Retired bots keep their number and book. To copy it again, the next review can grade it, or add a new paper bot.'],
          }),
        );
      } else if (newer) {
        state[w] = { ...prev, lastTradeAt: funds.lastTradeAt };
      }
    }
    this.deps.store.setMeta(KEY_RETIRED, JSON.stringify(state));
  }

  private save(): void {
    this.deps.store.setMeta(KEY_DORMANT, JSON.stringify(this.dormant));
  }
}

/** The dormant wallets the bot has marked, read from the store (the review reads it too). */
export function storedDormant(store: Pick<Store, 'getMeta'>): Record<string, DormantEntry> {
  return parse<Record<string, DormantEntry>>(store.getMeta(KEY_DORMANT)) ?? {};
}

function parse<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
