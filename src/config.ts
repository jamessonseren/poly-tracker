import 'dotenv/config';
import { setLogLevel } from './logger.js';
import { DEFAULT_TIMEZONE, configureTimezone, isValidTimeZone } from './time.js';

/**
 * How a bot decides a signal is worth copying.
 *
 * `mirror` copies any qualifying fill by any of its wallets. `consensus` waits
 * for several of them to buy the same thing before entering once - the bet is
 * not on any one wallet but on their agreement.
 */
export type CopyMode = 'mirror' | 'consensus';

/** What counts as two wallets backing the same thing. */
export type ConsensusScope = 'token' | 'event';

/** One independent copy bot. Configured as `COPY<N>_*` in the environment. */
export interface CopyBotConfig {
  /** 1-based slot from `COPY<N>_*`. Also its key in the database. */
  id: number;
  /** Shown in logs, the trade log and Telegram. */
  label: string;
  mode: CopyMode;
  /** Whether it starts on. The runtime toggle persists separately. */
  enabled: boolean;
  /** Whose trades this bot watches. Must be a subset of targetWallets. */
  wallets: string[];
  sizeUsd: number;
  minCopyUsd: number;
  minCopyWindowMs: number;
  maxOpenPositions: number;
  dailySpendLimitUsd: number;
  maxSlippageCents: number;
  exitMode: 'auto' | 'manual';
  /**
   * true = decide and log, place no real orders.
   *
   * Per bot, so a strategy that has proved itself on paper can be promoted to
   * real money on its own while the others keep running virtually beside it.
   */
  paper: boolean;
  /** Its own virtual bankroll, so each bot's result stands on its own. */
  paperStartBalance: number;
  /** consensus mode: how many distinct wallets must agree. */
  consensusCount: number;
  /** consensus mode: how long their buys may be apart and still agree. */
  consensusWindowMs: number;
  /** consensus mode: `token` = identical outcome, `event` = same team anywhere in the match. */
  consensusScope: ConsensusScope;
}

export interface Config {
  telegramBotToken: string;
  telegramChatId: string;
  targetWallets: string[];
  walletAliases: Map<string, string>;
  esportsOnly: boolean;
  esportsTagSlugs: Set<string>;
  minTradeUsd: number;
  /** Ignore BUYs whose merged average price exceeds this (0..1). 1 disables. */
  maxBuyPrice: number;
  /** 'market' = same market only; 'event' = also match a team across markets. */
  consensusScope: 'market' | 'event';
  trackSells: boolean;
  /** Post as soon as a fill is seen, then edit the same message as it completes. */
  fastAlerts: boolean;
  pollIntervalMs: number;
  aggregationWindowMs: number;
  overlapWindowMs: number;
  backfillOnStart: boolean;
  maxTradeAgeMs: number;
  // ── copy trading ──────────────────────────────────────────────────────
  /**
   * Independent copy bots, each with its own wallets, sizing and bankroll.
   *
   * Separate rather than one module with several wallets because the point is
   * to find out which logic works: a shared budget means one bot spending it
   * silently starves another, and their results stop being comparable.
   */
  copyBots: CopyBotConfig[];
  /** Union of every bot's wallets - what the chain watcher subscribes to. */
  copyWallets: string[];
  /** Dollars per entry. Market BUY amounts are USD, so small sizes are fine. */
  copySizeUsd: number;
  /**
   * Ignore a copy signal unless the wallet committed at least this much.
   * Independent of MIN_TRADE_USD, which only gates alerts. 0 disables.
   */
  minCopyUsd: number;
  /**
   * How long the wallet's fills on one outcome are summed together before
   * testing MIN_COPY_USD. They build a position over minutes, not in one fill,
   * so this is the difference between "one $80 fill" and "$1,200 over 12
   * minutes" - only the second is the signal worth copying.
   */
  minCopyWindowMs: number;
  /**
   * How often open copy positions are checked for settlement. Under
   * COPY_EXIT_MODE=manual this is the only thing that ever closes a position.
   */
  copySettleIntervalMs: number;
  copyMaxOpenPositions: number;
  copyDailySpendLimitUsd: number;
  /** Refuse the copy if the book has moved this far past their fill. */
  copyMaxSlippageCents: number;
  /** true = decide and log orders without placing them. */
  copyPaper: boolean;
  /** Virtual bankroll for paper mode. Spent down by paper buys. */
  paperStartBalance: number;
  /** Directory for paper.log / real.log. */
  logDir: string;
  /** 'auto' mirrors their exits; 'manual' means entries only. */
  copyExitMode: 'auto' | 'manual';
  copyPrivateKey?: string;
  /** Proxy address holding the funds. Signer signs on its behalf. */
  copyFunder?: string;
  /** 0 EOA, 1 POLY_PROXY (email login), 2 POLY_GNOSIS_SAFE. */
  copySignatureType: number;
  polygonRpcUrl: string;
  /** Telegram user ids allowed to run commands. Empty = commands disabled. */
  telegramAdminIds: Set<number>;
  /**
   * Accept commands typed directly in the alert channel. Channel posts carry
   * no user id, so this authorises by channel rather than by person - anyone
   * who can post there can control the bot.
   */
  telegramAllowChannelCommands: boolean;

  dbPath: string;
  logLevel: string;
  timezone: string;
  timezoneLabel?: string;
  tradesPageLimit: number;
  dryRun: boolean;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

class ConfigError extends Error {}

function raw(key: string): string | undefined {
  const v = process.env[key];
  if (v === undefined) return undefined;
  const trimmed = v.trim();
  return trimmed === '' ? undefined : trimmed;
}

function str(key: string, fallback?: string): string {
  const v = raw(key) ?? fallback;
  if (v === undefined) throw new ConfigError(`${key} is required but not set`);
  return v;
}

function bool(key: string, fallback: boolean): boolean {
  const v = raw(key);
  if (v === undefined) return fallback;
  const lowered = v.toLowerCase();
  if (['true', '1', 'yes', 'y', 'on'].includes(lowered)) return true;
  if (['false', '0', 'no', 'n', 'off'].includes(lowered)) return false;
  throw new ConfigError(`${key} must be true or false, got "${v}"`);
}

function num(key: string, fallback: number, min: number, max: number): number {
  const v = raw(key);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ConfigError(`${key} must be a number, got "${v}"`);
  if (n < min || n > max) throw new ConfigError(`${key} must be between ${min} and ${max}, got ${n}`);
  return n;
}

function choice<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  const v = raw(key);
  if (v === undefined) return fallback;
  const lowered = v.toLowerCase() as T;
  if (!allowed.includes(lowered)) {
    throw new ConfigError(`${key} must be one of ${allowed.join(' | ')}, got "${v}"`);
  }
  return lowered;
}

function list(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseWallets(): string[] {
  const entries = list(str('TARGET_WALLETS'));
  if (entries.length === 0) throw new ConfigError('TARGET_WALLETS is empty');

  const bad = entries.filter((a) => !ADDRESS_RE.test(a));
  if (bad.length > 0) {
    throw new ConfigError(
      `TARGET_WALLETS contains ${bad.length} malformed address(es): ${bad.join(', ')}\n` +
        '  Expected 0x followed by 40 hex characters.',
    );
  }

  // Addresses are compared as lowercase everywhere; the data API returns them
  // lowercased already, but operators paste checksummed forms.
  const normalised = entries.map((a) => a.toLowerCase());
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const addr of normalised) {
    if (seen.has(addr)) continue;
    seen.add(addr);
    unique.push(addr);
  }
  return unique;
}

function parseAliases(wallets: string[]): Map<string, string> {
  const aliases = new Map<string, string>();
  const value = raw('WALLET_ALIASES');
  if (!value) return aliases;

  for (const pair of list(value)) {
    const idx = pair.indexOf('=');
    if (idx === -1) {
      throw new ConfigError(`WALLET_ALIASES entry "${pair}" must look like 0xADDRESS=Label`);
    }
    const addr = pair.slice(0, idx).trim().toLowerCase();
    const label = pair.slice(idx + 1).trim();
    if (!ADDRESS_RE.test(addr)) {
      throw new ConfigError(`WALLET_ALIASES entry "${pair}" has a malformed address`);
    }
    if (label.length === 0) {
      throw new ConfigError(`WALLET_ALIASES entry "${pair}" has an empty label`);
    }
    aliases.set(addr, label);
  }

  const tracked = new Set(wallets);
  for (const addr of aliases.keys()) {
    if (!tracked.has(addr)) {
      // Not fatal - an operator may keep labels for wallets they rotate in and out.
      console.warn(`WARN  [config] WALLET_ALIASES has a label for ${addr}, which is not in TARGET_WALLETS`);
    }
  }
  return aliases;
}

/**
 * Wallets to mirror. Must already be tracked - the copy module reacts to the
 * same feed the alerts do, and copying an address you are not watching would
 * mean trading on a signal you never see.
 */
function parseCopyWallets(tracked: string[], key = 'COPY_WALLETS'): string[] {
  const value = raw(key);
  if (!value) return [];

  const wallets = list(value).map((a) => a.toLowerCase());
  const bad = wallets.filter((a) => !ADDRESS_RE.test(a));
  if (bad.length > 0) {
    throw new ConfigError(`${key} contains malformed address(es): ${bad.join(', ')}`);
  }

  const trackedSet = new Set(tracked);
  const untracked = wallets.filter((a) => !trackedSet.has(a));
  if (untracked.length > 0) {
    throw new ConfigError(
      `${key} contains ${untracked.length} address(es) missing from TARGET_WALLETS:\n` +
        `  ${untracked.join(', ')}\n` +
        `  Add them to TARGET_WALLETS, or drop them from ${key}.`,
    );
  }
  return [...new Set(wallets)];
}

/** Highest bot slot read from the environment. */
const MAX_COPY_BOTS = 9;

/**
 * Read `COPY<N>_*` into one bot per slot that defines wallets.
 *
 * Every value falls back to the bare `COPY_*` setting, so a bot only spells out
 * what differs from the shared baseline - three bots that vary only in wallets
 * need three lines, not thirty. A config with no `COPY<N>_WALLETS` at all but a
 * plain `COPY_WALLETS` is read as a single bot 1, so an existing setup keeps
 * working untouched.
 */
function parseCopyBots(tracked: string[]): CopyBotConfig[] {
  const bots: CopyBotConfig[] = [];

  for (let id = 1; id <= MAX_COPY_BOTS; id++) {
    const p = `COPY${id}_`;
    if (raw(`${p}WALLETS`) === undefined) continue;
    bots.push(readBot(id, p, tracked));
  }

  // No indexed bots: fall back to the single-module form.
  if (bots.length === 0 && raw('COPY_WALLETS') !== undefined) {
    bots.push(readBot(1, '', tracked));
  }
  return bots;
}

/**
 * Shared settings whose names do not start with `COPY_`.
 *
 * They predate the per-bot split, and reading only `COPY_<KEY>` silently misses
 * them - which is not a cosmetic miss: `MIN_COPY_USD` unread means the size
 * floor is 0 and every dust fill qualifies.
 */
const LEGACY_SHARED_KEYS = new Set(['MIN_COPY_USD', 'MIN_COPY_WINDOW_MS', 'PAPER_START_BALANCE']);

function readBot(id: number, prefix: string, tracked: string[]): CopyBotConfig {
  /** `COPY<N>_KEY`, else the shared `COPY_KEY`, else the bare legacy name. */
  const pick = (key: string): string | undefined => {
    const shared = raw(`COPY_${key}`) ?? (LEGACY_SHARED_KEYS.has(key) ? raw(key) : undefined);
    return prefix ? (raw(`${prefix}${key}`) ?? shared) : shared;
  };
  const pnum = (key: string, fallback: number, min: number, max: number): number => {
    const v = pick(key);
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new ConfigError(`${prefix || 'COPY_'}${key} must be a number, got "${v}"`);
    if (n < min || n > max) throw new ConfigError(`${prefix || 'COPY_'}${key} must be between ${min} and ${max}, got ${n}`);
    return n;
  };
  const pchoice = <T extends string>(key: string, fallback: T, allowed: readonly T[]): T => {
    const v = pick(key)?.toLowerCase();
    if (v === undefined) return fallback;
    if (!allowed.includes(v as T)) {
      throw new ConfigError(`${prefix || 'COPY_'}${key} must be one of ${allowed.join(', ')}, got "${v}"`);
    }
    return v as T;
  };

  const walletKey = prefix ? `${prefix}WALLETS` : 'COPY_WALLETS';
  const wallets = parseCopyWallets(tracked, walletKey);
  const mode = pchoice('MODE', 'mirror' as CopyMode, ['mirror', 'consensus']);
  const consensusCount = pnum('CONSENSUS_COUNT', 2, 2, 50);

  if (mode === 'consensus' && wallets.length < consensusCount) {
    throw new ConfigError(
      `${walletKey} has ${wallets.length} wallet(s) but ${prefix || 'COPY_'}CONSENSUS_COUNT is ${consensusCount} — ` +
        'this bot could never trigger.',
    );
  }

  return {
    id,
    label: pick('LABEL') ?? (prefix ? `copy${id}` : 'copy'),
    mode,
    enabled: (pick('ENABLED') ?? 'true').toLowerCase() !== 'false',
    wallets,
    sizeUsd: pnum('SIZE_USD', 1, 0.1, 100_000),
    minCopyUsd: pnum('MIN_COPY_USD', 0, 0, 1_000_000),
    minCopyWindowMs: pnum('MIN_COPY_WINDOW_MS', 900_000, 1_000, 6 * 3_600_000),
    maxOpenPositions: pnum('MAX_OPEN_POSITIONS', 5, 1, 1000),
    dailySpendLimitUsd: pnum('DAILY_SPEND_LIMIT_USD', 25, 0, 1_000_000),
    maxSlippageCents: pnum('MAX_SLIPPAGE_CENTS', 5, 0, 100),
    exitMode: pchoice('EXIT_MODE', 'manual' as 'auto' | 'manual', ['manual', 'auto']),
    // Defaults to paper, and stays paper unless a bot says otherwise. Real
    // money is never the fallback for a missing value.
    paper: pchoice('PAPER', 'true', ['true', 'false', '1', '0', 'yes', 'no', 'on', 'off']) !== 'false',
    paperStartBalance: pnum('PAPER_START_BALANCE', 100, 1, 1_000_000),
    consensusCount,
    consensusWindowMs: pnum('CONSENSUS_WINDOW_MS', 1_800_000, 60_000, 24 * 3_600_000),
    consensusScope: pchoice('CONSENSUS_SCOPE', 'token' as ConsensusScope, ['token', 'event']),
  };
}

function parseAdminIds(): Set<number> {
  const value = raw('TELEGRAM_ADMIN_IDS');
  if (!value) return new Set();

  const ids = new Set<number>();
  for (const part of list(value)) {
    const id = Number(part);
    if (!Number.isInteger(id)) {
      throw new ConfigError(`TELEGRAM_ADMIN_IDS entry "${part}" is not a numeric user id`);
    }
    ids.add(id);
  }
  return ids;
}

export function loadConfig(): Config {
  const logLevel = str('LOG_LEVEL', 'info');
  setLogLevel(logLevel);

  const timezone = str('TIMEZONE', DEFAULT_TIMEZONE);
  if (!isValidTimeZone(timezone)) {
    throw new ConfigError(
      `TIMEZONE "${timezone}" is not a recognised IANA zone.\n` +
        '  Use a name like America/Sao_Paulo, America/Manaus or UTC.',
    );
  }
  const timezoneLabel = raw('TIMEZONE_LABEL');
  // Applied before anything else formats a timestamp, so the first log line of
  // the run is already in the operator's zone.
  configureTimezone(timezone, timezoneLabel);

  const targetWallets = parseWallets();
  const copyBots = parseCopyBots(targetWallets);

  const cfg: Config = {
    telegramBotToken: str('TELEGRAM_BOT_TOKEN'),
    telegramChatId: str('TELEGRAM_CHAT_ID'),
    targetWallets,
    walletAliases: parseAliases(targetWallets),
    esportsOnly: bool('ESPORTS_ONLY', true),
    esportsTagSlugs: new Set(list(str('ESPORTS_TAG_SLUGS', 'esports')).map((s) => s.toLowerCase())),
    minTradeUsd: num('MIN_TRADE_USD', 50, 0, 1_000_000),
    maxBuyPrice: num('MAX_BUY_PRICE', 0.95, 0.01, 1),
    consensusScope: choice('CONSENSUS_SCOPE', 'event', ['market', 'event']),
    trackSells: bool('TRACK_SELLS', true),
    fastAlerts: bool('FAST_ALERTS', true),
    pollIntervalMs: num('POLL_INTERVAL_MS', 10_000, 2_000, 600_000),
    aggregationWindowMs: num('AGGREGATION_WINDOW_MS', 45_000, 0, 600_000),
    overlapWindowMs: num('OVERLAP_WINDOW_MS', 3_600_000, 60_000, 30 * 86_400_000),
    backfillOnStart: bool('BACKFILL_ON_START', false),
    maxTradeAgeMs: num('MAX_TRADE_AGE_MS', 21_600_000, 0, 30 * 86_400_000),
    copyBots,
    // The watcher subscribes once for everyone; a wallet two bots share is
    // still only one subscription.
    copyWallets: [...new Set(copyBots.flatMap((b) => b.wallets))],
    copySizeUsd: num('COPY_SIZE_USD', 1, 0.1, 100_000),
    minCopyUsd: num('MIN_COPY_USD', 0, 0, 1_000_000),
    minCopyWindowMs: num('MIN_COPY_WINDOW_MS', 900_000, 1_000, 6 * 3_600_000),
    copySettleIntervalMs: num('COPY_SETTLE_INTERVAL_MS', 1_800_000, 60_000, 24 * 3_600_000),
    copyMaxOpenPositions: num('COPY_MAX_OPEN_POSITIONS', 5, 1, 1000),
    copyDailySpendLimitUsd: num('COPY_DAILY_SPEND_LIMIT_USD', 25, 0, 1_000_000),
    copyMaxSlippageCents: num('COPY_MAX_SLIPPAGE_CENTS', 5, 0, 100),
    copyPaper: bool('COPY_PAPER', true),
    paperStartBalance: num('PAPER_START_BALANCE', 100, 1, 1_000_000),
    logDir: str('LOG_DIR', './logs'),
    copyExitMode: choice('COPY_EXIT_MODE', 'manual', ['manual', 'auto']),
    copyPrivateKey: raw('COPY_PRIVATE_KEY'),
    copyFunder: raw('COPY_FUNDER')?.toLowerCase(),
    copySignatureType: num('COPY_SIGNATURE_TYPE', 1, 0, 2),
    polygonRpcUrl: str('POLYGON_RPC_URL', 'https://polygon-bor-rpc.publicnode.com'),
    telegramAdminIds: parseAdminIds(),
    telegramAllowChannelCommands: bool('TELEGRAM_ALLOW_CHANNEL_COMMANDS', true),

    dbPath: str('DB_PATH', './data/poly-bot.db'),
    logLevel,
    timezone,
    timezoneLabel,
    tradesPageLimit: num('TRADES_PAGE_LIMIT', 100, 10, 500),
    dryRun: bool('DRY_RUN', false),
  };

  if (cfg.esportsOnly && cfg.esportsTagSlugs.size === 0) {
    throw new ConfigError('ESPORTS_ONLY is true but ESPORTS_TAG_SLUGS is empty - nothing would ever match');
  }

  return cfg;
}

export { ConfigError };
