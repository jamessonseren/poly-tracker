import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
  detail: string;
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
 */
export class TradeLog {
  private readonly path: string;

  constructor(dir: string, paper: boolean) {
    const absolute = resolve(dir);
    if (!existsSync(absolute)) mkdirSync(absolute, { recursive: true });
    this.path = join(absolute, paper ? 'paper.log' : 'real.log');
    this.append(`──── session start · ${paper ? 'PAPER' : 'LIVE'} ────`);
    log.info(`trade log: ${this.path}`);
  }

  get file(): string {
    return this.path;
  }

  /**
   * Write one decision.
   *
   * `snapshot` is omitted for skips - nothing moved, so repeating the balance
   * would just make the interesting lines harder to find.
   */
  write(entry: TradeLogEntry, snapshot?: LedgerSnapshot): void {
    const parts: string[] = [
      formatDateTime(Date.now()),
      entry.action.padEnd(6),
      truncate(entry.outcome, 22).padEnd(22),
    ];

    if (entry.price !== undefined) {
      parts.push(`@${(entry.price * 100).toFixed(1).padStart(5)}¢`);
    } else {
      parts.push('       ');
    }

    parts.push(entry.usd !== undefined ? `$${entry.usd.toFixed(2).padStart(8)}` : ' '.repeat(9));
    parts.push(entry.shares !== undefined ? `${entry.shares.toFixed(2).padStart(9)}sh` : ' '.repeat(11));

    if (entry.sourcePrice !== undefined && entry.price !== undefined) {
      const slip = (entry.price - entry.sourcePrice) * 100;
      parts.push(`slip ${(slip >= 0 ? '+' : '') + slip.toFixed(1)}¢`.padEnd(12));
    } else {
      parts.push(' '.repeat(12));
    }

    if (snapshot) {
      parts.push(
        `| bal $${snapshot.balance.toFixed(2).padStart(8)}` +
          ` equity $${snapshot.equity.toFixed(2).padStart(8)}` +
          ` real ${signed(snapshot.realized)}` +
          ` unreal ${signed(snapshot.unrealized)}` +
          ` pnl ${signed(snapshot.totalPnl)}`,
      );
    } else {
      parts.push('|'.padEnd(2));
    }

    parts.push(`| ${truncate(entry.market, 46)}`);
    if (entry.detail) parts.push(`| ${entry.detail}`);

    this.append(parts.join(' '));
  }

  /** Periodic mark-to-market line, so an idle run still shows drift. */
  writeSnapshot(snapshot: LedgerSnapshot, note = 'mark-to-market'): void {
    this.append(
      `${formatDateTime(Date.now())} MARK ${' '.repeat(52)}` +
        `| bal $${snapshot.balance.toFixed(2)} equity $${snapshot.equity.toFixed(2)} ` +
        `real ${signed(snapshot.realized)} unreal ${signed(snapshot.unrealized)} ` +
        `pnl ${signed(snapshot.totalPnl)} · ${snapshot.openPositions} open · ${note}`,
    );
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
