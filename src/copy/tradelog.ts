import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { eventUrl } from '../format.js';
import { logger } from '../logger.js';
import { formatDateTime } from '../time.js';
import type { LedgerSnapshot } from './ledger.js';

const log = logger('tradelog');

export interface TradeLogEntry {
  action: 'BUY' | 'SELL' | 'SKIP' | 'FAIL' | 'REDEEM';
  outcome: string;
  market: string;
  /** Price we transacted at, or the book price for a skip. */
  price?: number;
  shares?: number;
  usd?: number;
  /** The price the copied wallet got, for slippage. */
  sourcePrice?: number;
  sourceWallet?: string;
  /** Event slug, rendered as a polymarket.com link on acted-on lines. */
  eventSlug?: string;
  detail: string;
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
 * so the file is a self-contained account of the run and can be read without
 * replaying anything.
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
   * Write one decision.
   *
   * Skips carry no balance block - nothing moved, and the reason is the whole
   * point of recording them - so they are laid out narrow instead of padded
   * out to columns that would all be empty.
   */
  write(entry: TradeLogEntry, snapshot?: LedgerSnapshot): void {
    if (entry.action === 'SKIP') {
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
          ` pnl ${signed(snapshot.totalPnl).padStart(7)}`,
      );
    }

    cols.push(`│ ${truncate(entry.market, 52)}`);
    if (entry.detail) cols.push(`│ ${entry.detail}`);

    const url = eventUrl(entry.eventSlug ?? '');
    if (url) cols.push(`│ ${url}`);

    this.append(cols.join(' '));
  }

  /** Periodic mark-to-market line, so an idle run still shows drift. */
  writeSnapshot(snapshot: LedgerSnapshot, note = 'mark-to-market'): void {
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

  private pushSkip(entry: TradeLogEntry): void {
    // Same outcome and same verdict is the same non-event repeating, whatever
    // the price did in between.
    const key = `${entry.outcome}|${entry.detail}`;
    if (this.pending && this.pending.key === key && this.pending.count < MAX_PENDING_SKIPS) {
      this.pending.count++;
      return;
    }
    this.flush();
    this.pending = {
      key,
      line:
        `${formatDateTime(Date.now())} ${'SKIP'.padEnd(6)} ${truncate(entry.outcome, 20).padEnd(20)} ` +
        `│ ${truncate(entry.market, 52)} │ ${entry.detail}`,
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
