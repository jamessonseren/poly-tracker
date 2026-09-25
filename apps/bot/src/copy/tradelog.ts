import { appendFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { eventUrl, shortAddress } from '../format.js';
import { logger } from '../logger.js';
import { formatDateTime } from '../time.js';
import type { LedgerSnapshot, MarkedPosition } from './ledger.js';

const log = logger('tradelog');

export interface TradeLogEntry {
  action: 'BUY' | 'SELL' | 'SKIP' | 'FAIL' | 'REDEEM' | 'DEFER';
  outcome: string;
  market: string;
  /** Price we transacted at, or the book price for a skip. */
  price?: number;
  shares?: number;
  usd?: number;
  /** Cost basis of the closed / redeemed slice (exits only). */
  cost?: number;
  /** Booked P&L on an exit or redeem. */
  realizedPnl?: number;
  /** The price the copied wallet got, for slippage. */
  sourcePrice?: number;
  /** Their fill size / notional, for context. */
  sourceShares?: number;
  sourceUsd?: number;
  sourceWallet?: string;
  /** Polymarket token / condition ids — required to join logs across VPS. */
  tokenId?: string;
  conditionId?: string;
  /** Event slug, rendered as a polymarket.com link on acted-on lines. */
  eventSlug?: string;
  /** ms from on-chain fill to our decision. */
  latencyMs?: number;
  detail: string;
}

/** Session metadata written once at bot start so a log file is self-describing. */
export interface TradeLogSession {
  botId: number;
  label: string;
  paper: boolean;
  mode: string;
  sizeUsd: number;
  exitMode: string;
  wallets: string[];
  startBalance: number;
}

/** Identical back-to-back skips are collapsed until this many are pending. */
const MAX_PENDING_SKIPS = 999;

interface PendingSkip {
  key: string;
  line: string;
  count: number;
  firstAt: number;
}

/**
 * Append-only record of what the copy module did, and what it did to the money.
 *
 * Paper and live runs write to separate files so a paper run's virtual results
 * can never be mistaken for real ones when reading back a history - the two
 * are never interleaved in one file.
 *
 * Every balance-changing line carries the balance and P&L *after* the action,
 * plus token/condition ids and source wallet, so the file is enough to analyse
 * a bot across VPS instances without sharing the SQLite database.
 *
 * Repeated skips are collapsed rather than written one per fill. A wallet
 * building a position emits a fill per resting order it crosses - one entry
 * produced 108 - and each one re-derives the same verdict. Writing all of them
 * buried the eleven lines that mattered under 184 that did not; they are now
 * counted and emitted once as `SKIP ×108`.
 */
export class TradeLog {
  private readonly path: string;
  private pending: PendingSkip | null = null;

  constructor(dir: string, label: string, paper: boolean) {
    const absolute = resolve(dir);
    if (!existsSync(absolute)) mkdirSync(absolute, { recursive: true });
    // The mode is in the FILENAME, not just inside: a paper result must never
    // be readable as a real one, however the file is later opened or copied.
    const safe = label.replace(/[^a-z0-9_-]+/gi, '-').toLowerCase() || 'copy';
    this.path = join(absolute, `${safe}-${paper ? 'paper' : 'real'}.log`);
    this.append(
      `\n──── session start · ${paper ? 'PAPER' : 'LIVE'} · ${formatDateTime(Date.now())} ────`,
    );
    log.info(`trade log: ${this.path}`);
  }

  get file(): string {
    return this.path;
  }

  /**
   * Describe the bot so a log copied off a VPS is self-contained for analysis.
   * Written once after construction, before any fills.
   */
  writeSession(session: TradeLogSession): void {
    const wallets = session.wallets.map((w) => shortAddress(w)).join(', ') || '(none)';
    this.append(
      `bot #${session.botId} · ${session.label} · ${session.paper ? 'PAPER' : 'LIVE'} · ` +
        `${session.mode} · size $${session.sizeUsd} · exit ${session.exitMode} · ` +
        `start $${session.startBalance.toFixed(2)} · wallets ${wallets}`,
    );
  }

  /**
   * Write one decision.
   *
   * Skips carry no balance block - nothing moved, and the reason is the whole
   * point of recording them - so they are laid out narrow instead of padded
   * out to columns that would all be empty.
   */
  write(entry: TradeLogEntry, snapshot?: LedgerSnapshot): void {
    if (entry.action === 'SKIP' || entry.action === 'DEFER') {
      this.pushSkip(entry);
      return;
    }

    // Anything that actually happened ends the run of skips before it, so the
    // file stays in chronological order.
    this.flush();

    const money = entry.usd !== undefined ? `$${entry.usd.toFixed(2)}` : '';
    const size = entry.shares !== undefined ? `${entry.shares.toFixed(2)}sh` : '';
    const price = entry.price !== undefined ? `${(entry.price * 100).toFixed(1)}¢` : '';

    const cols = [
      formatDateTime(Date.now()),
      entry.action.padEnd(6),
      truncate(entry.outcome, 20).padEnd(20),
      price.padStart(6),
      money.padStart(9),
      size.padStart(10),
      this.slip(entry).padStart(11),
    ];

    if (snapshot) {
      cols.push(
        `│ bal ${`$${snapshot.balance.toFixed(2)}`.padStart(8)}` +
          ` eq ${`$${snapshot.equity.toFixed(2)}`.padStart(8)}` +
          ` pnl ${signed(snapshot.totalPnl).padStart(7)}` +
          ` real ${signed(snapshot.realized).padStart(7)}` +
          ` open ${signed(snapshot.unrealized).padStart(7)}`,
      );
    }

    cols.push(`│ ${truncate(entry.market, 52)}`);
    if (entry.detail) cols.push(`│ ${entry.detail}`);

    // Stable analysis keys — keep these last so grep/awk can pick them up.
    const tags: string[] = [];
    if (entry.tokenId) tags.push(`token=${entry.tokenId}`);
    if (entry.conditionId) tags.push(`cond=${entry.conditionId}`);
    if (entry.sourceWallet && entry.sourceWallet !== 'resolution') {
      tags.push(`src=${entry.sourceWallet.toLowerCase()}`);
    }
    if (entry.sourceShares !== undefined || entry.sourceUsd !== undefined) {
      const sh = entry.sourceShares !== undefined ? `${entry.sourceShares.toFixed(2)}sh` : '';
      const usd = entry.sourceUsd !== undefined ? `$${entry.sourceUsd.toFixed(2)}` : '';
      tags.push(`their ${[sh, usd].filter(Boolean).join('/')}`);
    }
    if (entry.cost !== undefined) tags.push(`cost=$${entry.cost.toFixed(2)}`);
    if (entry.realizedPnl !== undefined) tags.push(`tradePnl=${signed(entry.realizedPnl)}`);
    if (entry.latencyMs !== undefined) tags.push(`lat=${entry.latencyMs}ms`);
    if (tags.length > 0) cols.push(`│ ${tags.join(' ')}`);

    const url = eventUrl(entry.eventSlug ?? '');
    if (url) cols.push(`│ ${url}`);

    this.append(cols.join(' '));
  }

  /**
   * Periodic mark-to-market line, so an idle run still shows drift.
   *
   * When open positions are supplied, each is listed so the inventory can be
   * reconstructed from the log alone.
   */
  writeSnapshot(snapshot: LedgerSnapshot, note = 'mark-to-market', open: MarkedPosition[] = []): void {
    this.flush();
    this.append(
      `${formatDateTime(Date.now())} ${'MARK'.padEnd(6)} ${' '.repeat(20)} ` +
        `${' '.repeat(6)} ${' '.repeat(9)} ${' '.repeat(10)} ${' '.repeat(11)} ` +
        `│ bal ${`$${snapshot.balance.toFixed(2)}`.padStart(8)}` +
        ` eq ${`$${snapshot.equity.toFixed(2)}`.padStart(8)}` +
        ` pnl ${signed(snapshot.totalPnl).padStart(7)} ` +
        `│ real ${signed(snapshot.realized)} · open ${signed(snapshot.unrealized)} · ` +
        `${snapshot.openPositions} position${snapshot.openPositions === 1 ? '' : 's'} · ${note}`,
    );

    for (const p of open) {
      const mark = p.mark === null ? '?' : `${(p.mark * 100).toFixed(1)}¢`;
      this.append(
        `  OPEN   ${truncate(p.outcome, 20).padEnd(20)} ` +
          `${p.shares.toFixed(2).padStart(8)}sh ` +
          `cost $${p.cost.toFixed(2).padStart(7)} ` +
          `entry ${(p.entryPrice * 100).toFixed(1).padStart(5)}¢ ` +
          `mark ${mark.padStart(6)} ` +
          `unreal ${signed(p.unrealized).padStart(7)} ` +
          `│ token=${p.tokenId}` +
          (p.eventSlug ? ` │ ${eventUrl(p.eventSlug) ?? p.eventSlug}` : ''),
      );
    }
  }

  /**
   * Emit any collapsed skips.
   *
   * Must be called before the process exits, or a trailing burst is never
   * written and the file ends mid-story.
   */
  flush(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    if (p.count === 1) {
      this.append(p.line);
      return;
    }
    const mins = Math.max(1, Math.round((Date.now() - p.firstAt) / 60_000));
    this.append(`${p.line}  ×${p.count} over ${mins}m`);
  }

  /**
   * Archive the current file and start a blank log for a new paper run.
   *
   * The previous file is kept as `*.log.bak` so nothing is lost on disk, but
   * the active log — and anything that reads it as "this run" — is empty.
   */
  startNewRun(session?: TradeLogSession): void {
    this.flush();
    try {
      if (existsSync(this.path)) {
        const bak = `${this.path}.bak`;
        try {
          if (existsSync(bak)) renameSync(bak, `${this.path}.${Date.now()}.bak`);
        } catch {
          // Best-effort rotate of an older backup.
        }
        renameSync(this.path, bak);
      }
    } catch (err) {
      log.warn(`could not archive ${this.path} — truncating instead`, err);
      try {
        appendFileSync(this.path, '', { flag: 'w' });
      } catch (err2) {
        log.error(`could not truncate ${this.path}`, err2);
      }
    }
    this.append(
      `\n──── session start · PAPER · ${formatDateTime(Date.now())} · run reset ────`,
    );
    if (session) this.writeSession(session);
  }

  private pushSkip(entry: TradeLogEntry): void {
    // Same outcome and same verdict is the same non-event repeating, whatever
    // the price did in between.
    const key = `${entry.outcome}|${entry.detail}`;
    if (this.pending && this.pending.key === key && this.pending.count < MAX_PENDING_SKIPS) {
      this.pending.count++;
      return;
    }
    this.flush();
    const tags: string[] = [];
    if (entry.tokenId) tags.push(`token=${entry.tokenId}`);
    if (entry.sourceWallet) tags.push(`src=${entry.sourceWallet.toLowerCase()}`);
    this.pending = {
      key,
      line:
        `${formatDateTime(Date.now())} ${entry.action.padEnd(6)} ${truncate(entry.outcome, 20).padEnd(20)} ` +
        `│ ${truncate(entry.market, 52)} │ ${entry.detail}` +
        (tags.length ? ` │ ${tags.join(' ')}` : ''),
      count: 1,
      firstAt: Date.now(),
    };
  }

  private slip(entry: TradeLogEntry): string {
    if (entry.sourcePrice === undefined || entry.price === undefined) return '';
    const slip = (entry.price - entry.sourcePrice) * 100;
    return `slip ${slip >= 0 ? '+' : ''}${slip.toFixed(1)}¢`;
  }

  private append(line: string): void {
    try {
      appendFileSync(this.path, `${line}\n`, 'utf8');
    } catch (err) {
      // A log write must never take the bot down.
      log.error(`could not write to ${this.path}`, err);
    }
  }
}

function signed(value: number): string {
  return `${value >= 0 ? '+' : '-'}$${Math.abs(value).toFixed(2)}`;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
