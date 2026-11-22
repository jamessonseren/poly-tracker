import 'dotenv/config';
import { setLogLevel } from './logger.js';
import { DEFAULT_TIMEZONE, configureTimezone, isValidTimeZone } from './time.js';
import { type MarketFilter, parseMarketFilter } from './market-filter.js';
import { ENTRY_TIMINGS, type EntryTiming, parseEntryTiming } from './entry-timing.js';
import { type LeagueFilter, parseLeagueFilter } from './league-filter.js';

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

/**
 * Whether the copy size is a fixed dollar amount or "the smallest legal order".
 *
 * Polymarket's minimum is denominated in shares, so a fixed dollar size is not
 * a legal order at every price. See `CopyBotConfig.sizeMode`.
 */
export type CopySizeMode = 'usd' | 'share';

/**
 * Which markets the bot is allowed to touch at all.
 *
 * `both` is the useful setting for a sports copy bot and `all` is not its
 * synonym - `all` also lets in politics, crypto and every other Polymarket
 * category, where none of the target analysis applies.
 */
/**
 * How a position is left. `manual` holds to resolution, `auto` mirrors the
 * target's sells, `flip` sells the old side when a target flips (copier.ts),
 * `sell999` rests a 99.9c limit sell on every live position (copy/exit999.ts):
 * a won market sits at 99.9c for hours until it resolves and is redeemed, and
 * the sell frees that cash early for 0.1c a share (user, 2026-11-18). Paper
 * holds under `sell999`, as under `manual`.
 */
export type ExitMode = 'manual' | 'auto' | 'flip' | 'sell999';
export const EXIT_MODES: readonly ExitMode[] = ['manual', 'auto', 'flip', 'sell999'];
export type TargetWatch = 'alert' | 'pause' | 'remove';

export type MarketScope = 'esports' | 'sports' | 'both' | 'all';

/** Does this event fall inside the configured scope? */
export function inScope(scope: MarketScope, info: { isEsports: boolean; isSport: boolean }): boolean {
  switch (scope) {
    case 'all':
      return true;
    case 'esports':
      return info.isEsports;
    case 'sports':
      return info.isSport;
    case 'both':
      return info.isEsports || info.isSport;
  }
}

/** One market category a copy bot can be scoped to. */
export type MarketCategory = 'esports' | 'sports' | 'weather';

export const MARKET_CATEGORIES: readonly MarketCategory[] = ['esports', 'sports', 'weather'];

/**
 * A copy bot's own scope: a list of categories, or everything.
 *
 * A list rather than MARKET_SCOPE's named combinations, because a third
 * category turns `both` into four more names (`esports+weather`, ...) and a
 * fourth into eleven.
 */
export type CopyScope = 'all' | readonly MarketCategory[];

/** MARKET_SCOPE read as a CopyScope - what a bot without its own SCOPE follows. */
export function copyScopeOf(scope: MarketScope): CopyScope {
  switch (scope) {
    case 'all':
      return 'all';
    case 'both':
      return ['esports', 'sports'];
    default:
      return [scope];
  }
}

/**
 * The named categories a bot copies, from its own SCOPE or else MARKET_SCOPE.
 * `all` reads as all three: it also copies politics, crypto and the rest, but
 * no grade or target scope is ever set on those.
 */
export function copyCategories(bot: Pick<CopyBotConfig, 'scope'>, marketScope: MarketScope): MarketCategory[] {
  const s = bot.scope ?? copyScopeOf(marketScope);
  return s === 'all' ? [...MARKET_CATEGORIES] : MARKET_CATEGORIES.filter((c) => s.includes(c));
}

/** Does this market fall inside a copy bot's scope? */
export function inCopyScope(
  scope: CopyScope,
  info: { isEsports: boolean; isSport: boolean; isWeather: boolean },
): boolean {
  if (scope === 'all') return true;
  return scope.some((c) => (c === 'esports' ? info.isEsports : c === 'sports' ? info.isSport : info.isWeather));
}

export function formatCopyScope(scope: CopyScope): string {
  return scope === 'all' ? 'all' : scope.join(',');
}

/** One target's own gates inside a bot. Unset fields fall back to the bot's. */
export interface TargetSettings {
  minCopyUsd?: number;
  maxSlippageCents?: number;
  sizeUsd?: number;
  maxBuyPrice?: number;
  /** Skip buys below this price for this target; unset = the bot's. */
  minBuyPrice?: number;
  /** This target's own daily spend limit, inside the bot's. */
  dailySpendLimitUsd?: number;
  /**
   * The categories copied from this target, inside the bot's own scope. Unset =
   * the bot's. Why: slot 100 follows MARKET_SCOPE=both, so 8c0b - added on an
   * esports grade and an esports paper twin - was copied on two NFL games on
   * 2026-11-02 that neither had measured.
   */
  scope?: readonly MarketCategory[];
  /**
   * This portfolio's order type (`mode:usd|share`); unset = the bot's
   * COPY<N>_SIZE_MODE. Per portfolio so one live funder can copy one target
   * with market orders for dollars and another with limit orders for shares
   * (user, 2026-11-18, slot 102).
   */
  sizeMode?: CopySizeMode;
  /**
   * This portfolio's sell mode (`exit:manual|auto|flip|sell999`); unset = the
   * bot's COPY<N>_EXIT_MODE (user, 2026-11-18).
   */
  exitMode?: ExitMode;
  /**
   * The market types copied from this target (`markets:spreads+totals.under`,
   * market-filter.ts); unset = the bot's COPY<N>_MARKETS, else every market.
   */
  markets?: MarketFilter;
  /**
   * When its buys are copied relative to kickoff (`timing:any|pregame|inplay`,
   * entry-timing.ts); unset = the bot's (PREGAME_ONLY / INPLAY_ONLY, else any).
   * Per portfolio since 2026-11-20 (user): 101's NBA portfolios lost 32% on
   * pre-tip-off buys and made 12% in-play, while soccer ran the other way.
   */
  timing?: EntryTiming;
  /**
   * The leagues copied from this target (`leagues:itf+wta`, league-filter.ts:
   * the event slug's first part); unset = the bot's COPY<N>_LEAGUES, else every
   * league. Since 2026-11-21 (user): eFMBS's edge is ITF, not ATP.
   */
  leagues?: LeagueFilter;
}

/**
 * A target's key inside its bot - one PORTFOLIO: `<wallet>:<category>`, or the
 * bare wallet for a target with no category of its own (a paper bot's wallet,
 * an unscoped .env line). One wallet can be two portfolios of one live bot, an
 * esports and a sports one, each with its own gates, pause, mark and P&L: a
 * wallet strong at both is graded on each category apart, and its best gates
 * differ (user, 2026-11-16). A market is in one category only, so every fill
 * belongs to exactly one portfolio and is never copied twice.
 */
export const targetKey = (wallet: string, category?: MarketCategory | '' | null): string =>
  category ? `${wallet.toLowerCase()}:${category}` : wallet.toLowerCase();

export function parseTargetKey(key: string): { wallet: string; category: MarketCategory | null } {
  const [wallet = '', cat = ''] = key.toLowerCase().split(':');
  return { wallet, category: MARKET_CATEGORIES.includes(cat as MarketCategory) ? (cat as MarketCategory) : null };
}

/** The category a market belongs to, if any (esports wins over sports, as the tags are read). */
export function marketCategoryOf(info: { isEsports: boolean; isSport: boolean; isWeather?: boolean }): MarketCategory | null {
  return info.isEsports ? 'esports' : info.isSport ? 'sports' : info.isWeather ? 'weather' : null;
}

/** One wallet's portfolios in a bot: its target lines, or the wallet alone (the bot's own gates). */
export function walletPortfolios(bot: CopyBotConfig, wallet: string): string[] {
  const w = wallet.toLowerCase();
  const keys = [...bot.targets.keys()].filter((k) => k === w || k.startsWith(`${w}:`));
  return keys.length ? keys : [w];
}

/**
 * The portfolio a fill of `wallet` in a market of `category` belongs to.
 * One portfolio: that one (its scope: gate then skips another category, as
 * before). Several: the one of this category, else an unkeyed line; none =
 * the wallet is followed here in other categories only.
 */
export function portfolioFor(bot: CopyBotConfig, wallet: string, category: MarketCategory | null): string | undefined {
  const keys = walletPortfolios(bot, wallet);
  if (keys.length === 1) return keys[0];
  const exact = category ? targetKey(wallet, category) : undefined;
  if (exact && keys.includes(exact)) return exact;
  return keys.find((k) => !k.includes(':'));
}

/** A target's own settings, by key; a bare wallet finds its one portfolio when it has exactly one. */
export function targetSettings(bot: CopyBotConfig, keyOrWallet: string): TargetSettings | undefined {
  const k = keyOrWallet.toLowerCase();
  const exact = bot.targets.get(k);
  if (exact || k.includes(':')) return exact;
  const keys = walletPortfolios(bot, k);
  return keys.length === 1 ? bot.targets.get(keys[0]!) : undefined;
}

/** Paused on its own (live_pause): this portfolio, or a pause from before portfolios had a category (the whole wallet). */
export function isTargetPaused(bot: CopyBotConfig, key: string): boolean {
  const k = key.toLowerCase();
  if (bot.pausedTargets.has(k)) return true;
  const { wallet } = parseTargetKey(k);
  if (k.includes(':')) return bot.pausedTargets.has(wallet);
  // A bare wallet with one keyed portfolio is asked about that one.
  const keys = walletPortfolios(bot, wallet);
  return keys.length === 1 && bot.pausedTargets.has(keys[0]!);
}

/**
 * A live bot's portfolios: every (wallet, category) it copies, with what each
 * copies. `category` is the key's, else its scope's when that is one category,
 * else null (an unscoped target on a multi-category bot - graded on the
 * categories the bot copies).
 */
export function livePortfolios(
  bot: CopyBotConfig,
  marketScope: MarketScope,
): Array<{ key: string; wallet: string; category: MarketCategory | null; scope: MarketCategory[] }> {
  const botScope = copyCategories(bot, marketScope);
  return bot.wallets.flatMap((wallet) =>
    walletPortfolios(bot, wallet).map((key) => {
      const own = parseTargetKey(key).category;
      const t = bot.targets.get(key);
      const inside = (own ? [own] : (t?.scope ?? botScope)).filter((c) => botScope.includes(c));
      const scope = inside.length ? inside : own ? [own] : botScope;
      return { key, wallet: wallet.toLowerCase(), category: own ?? (scope.length === 1 ? scope[0]! : null), scope };
    }),
  );
}

/** The gates that apply to one signal: the target's overrides over the bot's values. `target` is a portfolio key or a wallet. */
export function gatesFor(
  bot: CopyBotConfig,
  target: string,
): {
  minCopyUsd: number;
  maxSlippageCents: number;
  sizeUsd: number;
  maxBuyPrice: number;
  minBuyPrice: number;
  targetDailyLimitUsd: number;
  /** The target's own scope; undefined = the bot's. */
  scope: readonly MarketCategory[] | undefined;
  /** The portfolio's order type: its own `mode:`, else the bot's SIZE_MODE. */
  sizeMode: CopySizeMode;
  /** The portfolio's sell mode: its own `exit:`, else the bot's EXIT_MODE. */
  exitMode: ExitMode;
  /** The market types copied: its own `markets:`, else the bot's; undefined = every market. */
  markets: MarketFilter | undefined;
  /** When buys are copied relative to kickoff: its own `timing:`, else the bot's. */
  timing: EntryTiming;
  /** The leagues copied: its own `leagues:`, else the bot's; undefined = every league. */
  leagues: LeagueFilter | undefined;
} {
  const t = targetSettings(bot, target) ?? {};
  return {
    minCopyUsd: t.minCopyUsd ?? bot.minCopyUsd,
    maxSlippageCents: t.maxSlippageCents ?? bot.maxSlippageCents,
    sizeUsd: t.sizeUsd ?? bot.sizeUsd,
    maxBuyPrice: t.maxBuyPrice ?? bot.maxBuyPrice,
    minBuyPrice: t.minBuyPrice ?? bot.minBuyPrice,
    targetDailyLimitUsd: t.dailySpendLimitUsd ?? 0,
    // A portfolio of one category copies that category, whatever its line says.
    scope: categoryOfTarget(bot, target) ? [categoryOfTarget(bot, target)!] : t.scope,
    sizeMode: t.sizeMode ?? bot.sizeMode,
    exitMode: t.exitMode ?? bot.exitMode,
    markets: t.markets ?? bot.markets,
    timing: t.timing ?? botTiming(bot),
    leagues: t.leagues ?? bot.leagues,
  };
}

/** The bot's own entry timing: COPY<N>_PREGAME_ONLY / INPLAY_ONLY (loadConfig refuses both), else any. */
export function botTiming(bot: Pick<CopyBotConfig, 'pregameOnly' | 'inplayOnly'>): EntryTiming {
  return bot.pregameOnly ? 'pregame' : bot.inplayOnly ? 'inplay' : 'any';
}

/** The category of the portfolio `target` names (a key, or a wallet with one keyed portfolio). */
function categoryOfTarget(bot: CopyBotConfig, target: string): MarketCategory | null {
  const k = target.toLowerCase();
  if (k.includes(':')) return parseTargetKey(k).category;
  const keys = walletPortfolios(bot, k);
  return keys.length === 1 ? parseTargetKey(keys[0]!).category : null;
}

/**
 * A target's `scope:` gate - `esports`, `sports`, or `esports+sports` (`+`,
 * since a comma separates the gates). Returns the categories, or why not.
 */
export function parseTargetScope(value: string): MarketCategory[] | string {
  const parts = value
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  const bad = parts.filter((p) => !MARKET_CATEGORIES.includes(p as MarketCategory));
  if (parts.length === 0 || bad.length > 0) return `scope must be ${MARKET_CATEGORIES.join(', ')} or a + list of them, got "${value}"`;
  return MARKET_CATEGORIES.filter((c) => parts.includes(c));
}

export const formatTargetScope = (scope: readonly MarketCategory[]): string => scope.join('+');

export const SIZE_MODES: readonly CopySizeMode[] = ['usd', 'share'];

/** A target's `mode:` gate - `usd` or `share`. Returns the mode, or null when it is neither. */
export function parseTargetSizeMode(value: string): CopySizeMode | null {
  const v = value.trim().toLowerCase();
  return (SIZE_MODES as readonly string[]).includes(v) ? (v as CopySizeMode) : null;
}

/** How a sell mode reads in Telegram and logs. */
export const exitLabel = (m: ExitMode): string => (m === 'sell999' ? 'sell at 99.9¢' : m);

/** A target's `exit:` gate - manual, auto, flip or sell999. Null when it is none of them. */
export function parseTargetExitMode(value: string): ExitMode | null {
  const v = value.trim().toLowerCase();
  return (EXIT_MODES as readonly string[]).includes(v) ? (v as ExitMode) : null;
}

/**
 * The sell mode the fills of `wallet` follow in this bot, when every portfolio
 * of the wallet agrees on it - then no market is needed to know. Undefined
 * when its portfolios differ (the market's category decides; portfolioFor).
 */
export function walletExitMode(bot: CopyBotConfig, wallet: string): ExitMode | undefined {
  const modes = new Set(walletPortfolios(bot, wallet).map((k) => gatesFor(bot, k).exitMode));
  return modes.size === 1 ? [...modes][0] : undefined;
}

/** Does any portfolio of this bot use `mode`? */
export function botUsesExitMode(bot: CopyBotConfig, mode: ExitMode): boolean {
  if (bot.exitMode === mode) return true;
  for (const t of bot.targets.values()) if (t.exitMode === mode) return true;
  return false;
}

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
  /**
   * Which market categories this bot copies. Unset = follow MARKET_SCOPE.
   *
   * Per bot because the global setting also drives the alert channel: letting
   * weather in there meant every esports bot copying its wallets' weather (and
   * politics, and crypto) trades too.
   */
  scope?: CopyScope;
  /**
   * Which market types it copies (COPY<N>_MARKETS, or set_markets for an
   * automatic bot; market-filter.ts). Unset = every market. A target's own
   * `markets:` overrides it.
   */
  markets?: MarketFilter;
  /**
   * Which leagues it copies (COPY<N>_LEAGUES, or a twin synced from a live
   * `leagues:` portfolio; league-filter.ts). Unset = every league. A target's
   * own `leagues:` overrides it.
   */
  leagues?: LeagueFilter;
  /** Skip buys above this price. Falls back to MAX_BUY_PRICE. */
  maxBuyPrice: number;
  /**
   * Skip buys below this price. 0 = off. Paper rule B/C (PROJECT-REVIEW-2026-11-19
   * §5 Step 3): cost of a fixed-cent slip falls as price rises; a 40¢ / 60¢
   * floor is the test.
   */
  minBuyPrice: number;
  /**
   * Skip any buy at or after kickoff (markets with no kickoff still copy).
   * Paper rule A: in-play copies had ~0 edge at the target's price; pre-match
   * kept it. Was a former gate; analyze-targets `--pregame` graded the what-if
   * until the bot grew it back for the Step 3 paper tests.
   */
  pregameOnly: boolean;
  /**
   * The mirror image: skip any buy whose target fill came before kickoff, and
   * markets with no kickoff (entry-timing.ts). A portfolio's own `timing:`
   * overrides either flag.
   */
  inplayOnly: boolean;
  /**
   * The Polygon endpoint this bot's wallets are watched on. Unset = POLYGON_RPC_URL.
   *
   * Bots sharing a URL share one subscription. A separate URL isolates a busy
   * category's feed - an outage or a rate limit there blinds only its own bots.
   */
  rpcUrl?: string;
  /**
   * Per-target overrides of the bot's gates, from `COPY<N>_TARGET_<wallet>`
   * (and `..._<CATEGORY>`), keyed by portfolio ({@link targetKey}).
   *
   * A portfolio bot follows several targets whose best settings differ - one
   * survives 1¢ of slippage, another 6¢ - and one set of gates for all of them
   * mis-copies most. A target without a line uses the bot's own values.
   */
  targets: Map<string, TargetSettings>;
  /**
   * Most dollars this bot puts on one outcome across all its targets. 0 = no
   * limit. A rail for when several targets pile onto the same result - every
   * target is still copied up to it, and a capped copy is logged, never silent.
   */
  maxUsdPerOutcome: number;
  /**
   * Skip markets scheduled to end more than this many days away. 0 = no limit.
   * Measured 2026-10-21 on 150 markets the live targets bought: every match
   * market ended within 0.3 days of the entry; the "win Worlds 2026" outrights
   * 6918 started buying ended 38.7 days out - cash locked for five weeks on a
   * kind of bet none of its 1,442 graded positions was.
   */
  maxDaysToEnd: number;
  /**
   * Live only: stop buying (a live_stop through the registry queue) once the
   * bot's realised P&L over the last `lossWindowDays` reaches −maxLossUsd.
   * 0 = off. The spend limits cap what goes in, not what is lost: slot 100
   * lost $11.40 and $12.28 on 2026-10-25/26, each inside its $60 daily limit.
   * After a resume the window restarts, so the same losses do not stop it again.
   */
  maxLossUsd: number;
  lossWindowDays: number;
  /**
   * Live only: what happens when a target's paper twin falls below the
   * promotion bar (checked after every settlement sweep, so within minutes of
   * the trade that moved it). 'alert' tells the admins; 'pause' also pauses
   * the target (live_pause - gates kept, resume needs a Telegram confirm);
   * 'remove' takes it off (live_remove). Both only reduce exposure.
   */
  targetWatch: TargetWatch;
  /**
   * Live targets paused one by one (registry live_pause): still in WALLETS with
   * their gates, but no new buys from them; their open positions are held and
   * a flip still sells. Runtime state from the live_paused table, never .env.
   */
  pausedTargets: Set<string>;
  /** Detect through polynode (pending trades) as well as the chain. On for the live block. */
  polynode: boolean;
  sizeUsd: number;
  /**
   * What `sizeUsd` means when the market's minimum gets in the way.
   *
   * Polymarket's minimum order size is denominated in SHARES - 5 on every open
   * market sampled - and a market BUY declares `dollars / limit price` shares.
   * So a fixed $1 is only a legal order at 20c or cheaper; at 50c it declares
   * 2 shares and the exchange refuses it.
   *
   * `usd`   - spend exactly `sizeUsd`, and pass on any signal too expensive to
   *           reach the minimum with it. Predictable cost, missed entries.
   * `share` - let the spend float up to whatever the smallest legal order
   *           costs (`minimum × limit`). Every signal is reachable, but a 90c
   *           outcome commits ~4.5x what a 20c one does for the same 5 shares.
   */
  sizeMode: CopySizeMode;
  minCopyUsd: number;
  minCopyWindowMs: number;
  maxOpenPositions: number;
  dailySpendLimitUsd: number;
  maxSlippageCents: number;
  /**
   * manual = entries only, held to resolution; auto = mirror every sell, scaled;
   * flip = manual, except that when a target sells out of an outcome and buys the
   * other side of the same market, the bot sells what it holds from that target
   * first. Holding both sides of a flip is a hedge the target never had: over 28
   * settled flips (slots 10/100, 19; 2026-10-23) mirroring them beat holding both
   * by ~$7-10 at 1-2c exit slip, while mirroring every sell lost (2026-10-17).
   */
  exitMode: ExitMode;
  /**
   * Enter only on fills where the wallet CROSSED the spread.
   *
   * A maker fill is a resting order that got hit, so the wallet was paid the
   * spread you would have to pay. Copying it means buying what they sold you
   * the other side of, seconds later and a spread worse. Measured on one of the
   * tracked wallets: +21.4% on its 199 taker entries against -10.0% on its 212
   * maker entries, from the same account in the same window.
   *
   * Applies to ENTRIES only. An exit is never blocked by it - refusing to sell
   * because their sell was passive leaves you holding something you decided to
   * be out of.
   */
  takerOnly: boolean;
  /**
   * Hold a qualifying entry until this many ms before kickoff, then buy.
   *
   * 0 = act on the signal immediately (default). Useful when the tracked wallet
   * buys hours early and the book is flat until near start: cash stays free
   * for nearer games instead of locking into early positions. Markets with no
   * kickoff time, and signals that arrive after the window has opened (in-play
   * included), are bought immediately.
   */
  deferUntilStartMs: number;
  /**
   * Cap on queued deferred entries. When full, a farther kickoff is dropped in
   * favour of a sooner one; an even farther new signal is refused.
   */
  deferMaxPending: number;
  /**
   * true = decide and log, place no real orders.
   *
   * Per bot, so a strategy that has proved itself on paper can be promoted to
   * real money on its own while the others keep running virtually beside it.
   */
  paper: boolean;
  /** Its own virtual bankroll (paper), or P&L start when sharing a live funder. */
  paperStartBalance: number;
  /** consensus mode: how many distinct wallets must agree. */
  consensusCount: number;
  /** consensus mode: how long their buys may be apart and still agree. */
  consensusWindowMs: number;
  /** consensus mode: `token` = identical outcome, `event` = same team anywhere in the match. */
  consensusScope: ConsensusScope;
  /**
   * Live trading credentials for THIS bot.
   *
   * Falls back to the shared `COPY_PRIVATE_KEY` / `COPY_FUNDER` /
   * `COPY_SIGNATURE_TYPE` when unset, so one account still serves every bot
   * by default. Set `COPY<N>_PRIVATE_KEY` + `COPY<N>_FUNDER` to give a bot its
   * own account; leave them matching (or unset) across bots to share one.
   *
   * PnL is always per-bot either way — sharing an account does not merge books.
   */
  privateKey?: string;
  funder?: string;
  /** 0 EOA, 1 POLY_PROXY, 2 POLY_GNOSIS_SAFE, 3 Deposit Wallet. */
  signatureType: number;
}

export interface Config {
  telegramBotToken: string;
  telegramChatId: string;
  targetWallets: string[];
  walletAliases: Map<string, string>;
  /**
   * Wallets whose alerts start muted.
   *
   * A starting value only. `/mute` and `/unmute` write to the database, and the
   * database wins from then on - otherwise unmuting something in Telegram would
   * silently re-mute it at the next restart.
   */
  alertMutedWallets: string[];
  /** Which market categories the alert and copy modules will act on. */
  marketScope: MarketScope;
  esportsTagSlugs: Set<string>;
  /** Tags that mark a traditional sport, e.g. `sports`. */
  sportsTagSlugs: Set<string>;
  /**
   * Tags that mark a weather market a bot can scope to with `weather`.
   *
   * `daily-temperature` by default, which is the daily highest/lowest city
   * ladders only. The broader `weather` tag also covers hurricanes, earthquakes,
   * NASA climate and river-level markets, which trade nothing like the ladders.
   */
  weatherTagSlugs: Set<string>;
  minTradeUsd: number;
  /** Ignore BUYs whose merged average price exceeds this (0..1). 1 disables. */
  maxBuyPrice: number;
  trackSells: boolean;
  /** Post as soon as a fill is seen, then edit the same message as it completes. */
  fastAlerts: boolean;
  /**
   * Read fills straight off Polygon instead of waiting for the REST feed.
   * The poller stays on behind it as backfill either way.
   */
  chainAlerts: boolean;
  pollIntervalMs: number;
  aggregationWindowMs: number;
  overlapWindowMs: number;
  backfillOnStart: boolean;
  maxTradeAgeMs: number;
  // ── copy trading ──────────────────────────────────────────────────────
  /**
   * Independent copy bots, each with its own wallets, sizing, bankroll and
   * (optionally) trading account. Bots may share one funder or each use a
   * different one; P&L is always tracked per bot either way.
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
  /** 'auto' mirrors their exits; 'manual' means entries only; 'flip' see CopyBotConfig.exitMode. */
  copyExitMode: ExitMode;
  /**
   * Shared live credentials. Used when a bot does not set its own
   * `COPY<N>_PRIVATE_KEY` / `COPY<N>_FUNDER`. Prefer per-bot fields for
   * multi-account setups; these remain so a single-account `.env` keeps working.
   */
  copyPrivateKey?: string;
  /** Proxy address holding the funds. Signer signs on its behalf. */
  copyFunder?: string;
  /** 0 EOA, 1 POLY_PROXY (email login), 2 POLY_GNOSIS_SAFE, 3 Deposit Wallet. */
  copySignatureType: number;
  /**
   * How long a GTC limit order is given to fill before it is cancelled.
   *
   * COPY_SIZE_MODE=share only. The order is priced to cross the book, so it
   * should match on the first poll; this bounds the case where the book moved
   * between the quote and the post. A resting order that fills much later is
   * not a copy, it is a different trade on a stale thesis - and the copier is
   * blocked for this long while it waits, so it stays short.
   */
  limitFillWaitMs: number;
  polygonRpcUrl: string;
  /**
   * polynode streams Polymarket fills from pending transactions, ~3s before
   * they are in a block. Unset = the chain alone. Bots with `polynode` (the
   * live block) are watched on it as well as on the chain; a fill reported by
   * both is copied once.
   */
  polynodeApiKey?: string;
  /**
   * shadow  = connect and log how much earlier each fill arrived, act on the
   *           chain alone (the default: the mapping is checked before money
   *           depends on it);
   * primary = act on whichever feed reports a fill first.
   */
  polynodeMode: 'shadow' | 'primary';
  /**
   * The polynode plan, for its monthly allowance on the dashboard's APIs page.
   * polynode has no usage API, so the bot measures the delivered bytes itself.
   */
  polynodePlan?: 'free' | 'starter' | 'growth' | 'enterprise';
  /**
   * Alchemy access keys with the Usage scope (Alchemy dashboard → Security), NOT
   * RPC app keys, by the feed they cover: POLYGON_RPC_URL takes
   * ALCHEMY_ACCESS_KEY, POLYGON_RPC_URL_<n> takes ALCHEMY_ACCESS_KEY_<n>.
   * No fallback across feeds: an unset key leaves that feed unlinked on the
   * APIs page (CU empty; the bot's own call counts still show). Sharing one
   * account across feeds means setting the same access key on each of them.
   */
  alchemyAccessKeys: Record<string, string>;
  /**
   * CU a month each Alchemy account may use, for the APIs page's gauges when an
   * account sets no hard cap: the free tier's 30M (support.alchemy.com, 2026-10).
   */
  alchemyMonthlyCu: number;
  /** Telegram user ids allowed to run commands. Empty = commands disabled. */
  telegramAdminIds: Set<number>;
  /**
   * Accept commands typed directly in the alert channel. Channel posts carry
   * no user id, so this authorises by channel rather than by person - anyone
   * who can post there can control the bot.
   */
  telegramAllowChannelCommands: boolean;

  /**
   * Where to POST bot snapshots. Empty disables reporting entirely.
   *
   * Outbound only - the dashboard never reaches back into this host.
   */
  dashboardUrl?: string;
  /** Shared secret sent as a bearer token. Reporting is off without it. */
  dashboardSecret?: string;
  /** How often a snapshot is pushed. Telemetry, so it is paced, not immediate. */
  dashboardIntervalMs: number;
  /**
   * How often the bot asks the dashboard for commands queued there (pause,
   * the live kill switch, approvals). Separate from the snapshot so a "stop
   * live" waits seconds, not a whole DASHBOARD_INTERVAL_MS. 0 = only with snapshots.
   */
  dashboardCommandPollMs: number;
  /**
   * How often each copied wallet's settled P&L is topped up for the
   * dashboard's target cards (target-pnl.ts). 0 = off. Runs only with a
   * dashboard configured.
   */
  targetPnlSyncMs: number;

  dbPath: string;
  logLevel: string;
  timezone: string;
  timezoneLabel?: string;
  tradesPageLimit: number;
  dryRun: boolean;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

class ConfigError extends Error {}

/**
 * Each chain feed's Alchemy access key, by its RPC variable. Only an explicitly
 * set ALCHEMY_ACCESS_KEY / _2 / _3 / _4 links that feed; empty means the APIs
 * page shows that feed with no CU (two keys + two empty → two credits, two blank).
 */
function alchemyAccessKeys(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of ['', '_2', '_3', '_4']) {
    const key = raw(n === '' ? 'ALCHEMY_ACCESS_KEY' : `ALCHEMY_ACCESS_KEY${n}`);
    if (key) out[`POLYGON_RPC_URL${n}`] = key;
  }
  return out;
}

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
 * A comma-separated wallet list that must be a subset of TARGET_WALLETS.
 *
 * Used for COPY_WALLETS - copying an address you are not watching would mean
 * trading on a signal you never see - and for ALERT_MUTED_WALLETS, where
 * naming an untracked address is a typo that would otherwise silently do
 * nothing.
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

/**
 * Highest bot slot read from the environment.
 *
 * Slots are cheap - an unused one costs a `raw()` lookup at boot and nothing
 * afterwards - so this is a ceiling, not a target. What does NOT scale with it
 * is the Telegram budget: every filled or failed copy sends a message, the send
 * is awaited inside the serialised signal queue, and the channel takes 20 sends
 * a minute. Bots sharing a wallet all decide on the same fill, so a wallet
 * followed by ten bots turns one fill into ten messages and holds every later
 * signal behind them. Spread bots across distinct wallets rather than stacking
 * variants of one.
 */
export const MAX_COPY_BOTS = 110;

/**
 * The slot layout: each block of slots is one category on its own chain feed,
 * so a category's traffic or outage stays inside its block.
 *
 * Defaults only. A bot's own `COPY<N>_SCOPE` / `COPY<N>_RPC_URL` still wins,
 * and a scope outside its block's category is warned about, not refused. A
 * block whose URL is unset runs on POLYGON_RPC_URL, so its bots can start
 * before their socket exists. Slots 1-50 keep following MARKET_SCOPE, which is
 * what every bot there was built and graded under.
 *
 * 100-110 is not a market category but the LIVE block: real-money portfolio
 * bots, each following several already-proven targets with per-target
 * settings, detected through polynode first and their own chain feed
 * (POLYGON_RPC_URL_4) as fallback, so a paper block's traffic never slows them. Their
 * scope is whatever their targets trade - set COPY<N>_SCOPE.
 */
export const SLOT_RANGES = [
  { first: 1, last: 50, category: 'esports', rpcKey: 'POLYGON_RPC_URL', scope: undefined },
  { first: 51, last: 70, category: 'weather', rpcKey: 'POLYGON_RPC_URL_2', scope: ['weather'] },
  { first: 71, last: 99, category: 'sports', rpcKey: 'POLYGON_RPC_URL_3', scope: ['sports'] },
  { first: 100, last: 110, category: 'live', rpcKey: 'POLYGON_RPC_URL_4', scope: undefined },
] as const satisfies ReadonlyArray<{
  first: number;
  last: number;
  category: MarketCategory | 'live';
  rpcKey: string;
  scope: CopyScope | undefined;
}>;

/** Slots whose bots are detected through polynode first (see SLOT_RANGES). */
export const isLiveSlot = (id: number): boolean => id >= 100 && id <= 110;

export function slotRange(id: number): (typeof SLOT_RANGES)[number] {
  return SLOT_RANGES.find((r) => id >= r.first && id <= r.last) ?? SLOT_RANGES[0];
}

/**
 * Automatic paper bots: created by the weekly review through the registry
 * (src/registry.ts), never in .env. Each block takes its category's chain feed.
 * A number is never reused - a retired bot keeps it and its book - so no slot
 * ever needs `slot-admin clean`. Shown in the dashboard as E-1000, S-4000, W-6000.
 *
 * Paper only, and never on polynode: paper bots measure on the Alchemy chain
 * feed alone, and polynode stays for the live block (user, 2026-10-28).
 */
export const AUTO_RANGES = [
  { first: 1000, last: 3999, category: 'esports', rpcKey: 'POLYGON_RPC_URL', letter: 'E' },
  { first: 4000, last: 5999, category: 'sports', rpcKey: 'POLYGON_RPC_URL_3', letter: 'S' },
  { first: 6000, last: 6999, category: 'weather', rpcKey: 'POLYGON_RPC_URL_2', letter: 'W' },
] as const satisfies ReadonlyArray<{ first: number; last: number; category: MarketCategory; rpcKey: string; letter: string }>;

export const autoRange = (id: number): (typeof AUTO_RANGES)[number] | undefined =>
  AUTO_RANGES.find((r) => id >= r.first && id <= r.last);
export const autoBlock = (category: string): (typeof AUTO_RANGES)[number] | undefined =>
  AUTO_RANGES.find((r) => r.category === category);
/** Any slot's category - .env blocks and automatic ones (slotRange alone reads E-/S-/W- numbers as esports). */
export const slotCategory = (id: number): MarketCategory | 'live' => autoRange(id)?.category ?? slotRange(id).category;

/** The registry's view of an automatic bot - the fields a CopyBotConfig is built from. */
export interface AutoBotSpec {
  id: number;
  category: string;
  wallet: string;
  label: string;
  minCopyUsd: number;
  maxSlippageCents: number;
  /** Its own max buy price; null / absent = the shared baseline's. */
  maxBuyPrice?: number | null;
  /** Its own min buy price; null / absent = the shared baseline's (0 = off). */
  minBuyPrice?: number | null;
  /** Skip in-play buys; null / absent = the shared COPY_PREGAME_ONLY. DB stores 0/1. */
  pregameOnly?: boolean | number | null;
  /** Skip pre-game buys and markets with no kickoff; null / absent = the shared COPY_INPLAY_ONLY. DB stores 0/1. */
  inplayOnly?: boolean | number | null;
  /** Its own market filter (`spreads+totals.under`, set_markets); null / absent = every market. */
  markets?: string | null;
  /** Its own league filter (`itf+wta`, synced from a live portfolio); null / absent = every league. */
  leagues?: string | null;
  status: string;
}

/**
 * An automatic bot's full config: its own wallet and gates, everything else
 * from the shared `COPY_*` baseline, and the paper rules CLAUDE.md sets -
 * limits that never bind (MAX_OPEN_POSITIONS 1000, no daily cap), no deferral
 * for weather (its gameStartTime is local midnight), no season outrights.
 */
/** A stored filter was checked when set_markets wrote it; a bad one is a hand edit of the database. */
function autoMarkets(id: number, value: string): MarketFilter {
  const f = parseMarketFilter(value);
  if (typeof f === 'string') throw new ConfigError(`bot ${id}: ${f}`);
  return f;
}

/** A stored league filter was checked when the twin sync wrote it; a bad one is a hand edit of the database. */
function autoLeagues(id: number, value: string): LeagueFilter {
  const f = parseLeagueFilter(value);
  if (typeof f === 'string') throw new ConfigError(`bot ${id}: ${f}`);
  return f;
}

export function autoBotConfig(spec: AutoBotSpec): CopyBotConfig {
  const range = autoRange(spec.id);
  if (!range) throw new ConfigError(`bot ${spec.id} is outside the automatic blocks`);
  if (range.category !== spec.category) {
    throw new ConfigError(`bot ${spec.id} is in the ${range.category} block but registered as ${spec.category}`);
  }
  const wallet = spec.wallet.toLowerCase();
  if (!ADDRESS_RE.test(wallet)) throw new ConfigError(`bot ${spec.id}: "${spec.wallet}" is not a wallet address`);
  const { pnum, pflag, pchoice } = readers('');
  const weather = range.category === 'weather';
  return {
    id: spec.id,
    label: spec.label,
    mode: 'mirror',
    enabled: spec.status === 'active',
    wallets: [wallet],
    scope: [range.category],
    // Its own when the registry has one (set_max_price), else the shared one.
    maxBuyPrice: spec.maxBuyPrice ?? pnum('MAX_BUY_PRICE', 0.95, 0.01, 1),
    minBuyPrice: spec.minBuyPrice ?? pnum('MIN_BUY_PRICE', 0, 0, 1),
    pregameOnly: spec.pregameOnly == null ? pflag('PREGAME_ONLY', false) : Boolean(spec.pregameOnly),
    // Its own in-play-only flag (a twin synced from a live timing:inplay
    // portfolio, or a rule cohort), else the shared one. Its own pregame flag
    // wins over a shared in-play one, so a bot never carries both.
    inplayOnly: spec.inplayOnly == null ? !spec.pregameOnly && pflag('INPLAY_ONLY', false) : Boolean(spec.inplayOnly) && !spec.pregameOnly,
    // Never the shared COPY_MARKETS: a filter is chosen for one wallet's trades.
    markets: spec.markets ? autoMarkets(spec.id, spec.markets) : undefined,
    // Likewise never a shared COPY_LEAGUES.
    leagues: spec.leagues ? autoLeagues(spec.id, spec.leagues) : undefined,
    rpcUrl: range.rpcKey === 'POLYGON_RPC_URL' ? undefined : raw(range.rpcKey),
    targets: new Map(),
    maxUsdPerOutcome: 0,
    maxDaysToEnd: 3,
    maxLossUsd: 0,
    lossWindowDays: 7,
    targetWatch: 'alert',
    pausedTargets: new Set(),
    polynode: false,
    sizeUsd: 1,
    sizeMode: pchoice('SIZE_MODE', 'usd' as CopySizeMode, ['usd', 'share']),
    minCopyUsd: spec.minCopyUsd,
    minCopyWindowMs: pnum('MIN_COPY_WINDOW_MS', 900_000, 1_000, 6 * 3_600_000),
    maxOpenPositions: 1000,
    dailySpendLimitUsd: 1_000_000,
    maxSlippageCents: spec.maxSlippageCents,
    exitMode: 'manual',
    takerOnly: false,
    deferUntilStartMs: weather ? 0 : pnum('DEFER_UNTIL_START_MS', 0, 0, 7 * 24 * 3_600_000),
    deferMaxPending: pnum('DEFER_MAX_PENDING', 8, 1, 100),
    paper: true,
    paperStartBalance: 100,
    consensusCount: 2,
    consensusWindowMs: 1_800_000,
    consensusScope: 'token',
    privateKey: undefined,
    funder: undefined,
    signatureType: 3,
  };
}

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
    // Presence of the key matters, not a non-empty value: a live bot whose
    // targets all live in live_targets (applyLiveOverlay) keeps COPY<N>_WALLETS=
    // empty so .env is not a second source of truth. raw() treats '' as unset.
    if (process.env[`${p}WALLETS`] === undefined) continue;
    bots.push(readBot(id, p, tracked));
  }

  // Said once per block rather than once per bot: a block running on the
  // shared socket is a deliberate interim state, not a per-bot problem.
  for (const range of SLOT_RANGES) {
    if (range.rpcKey === 'POLYGON_RPC_URL' || raw(range.rpcKey) !== undefined) continue;
    const onShared = bots.filter((b) => b.id >= range.first && b.id <= range.last && b.rpcUrl === undefined);
    if (onShared.length > 0) {
      console.warn(
        `WARN  [config] ${range.rpcKey} is not set - ${onShared.length} ${range.category} bot(s) in slots ` +
          `${range.first}-${range.last} run on POLYGON_RPC_URL until it is`,
      );
    }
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
const LEGACY_SHARED_KEYS = new Set(['MIN_COPY_USD', 'MIN_COPY_WINDOW_MS', 'PAPER_START_BALANCE', 'MAX_BUY_PRICE']);

/** The numeric gates. `scope`, `mode`, `exit`, `markets`, `timing` and `leagues` are the ones that are not numbers (parseTargetScope, parseTargetSizeMode, parseTargetExitMode, parseMarketFilter, parseEntryTiming, parseLeagueFilter). */
export const TARGET_FIELDS: Record<string, { key: Exclude<keyof TargetSettings, 'scope' | 'sizeMode' | 'exitMode' | 'markets' | 'timing' | 'leagues'>; min: number; max: number }> = {
  min: { key: 'minCopyUsd', min: 0, max: 1_000_000 },
  slip: { key: 'maxSlippageCents', min: 0, max: 100 },
  size: { key: 'sizeUsd', min: 0.1, max: 100_000 },
  maxbuy: { key: 'maxBuyPrice', min: 0.01, max: 1 },
  minbuy: { key: 'minBuyPrice', min: 0, max: 1 },
  daily: { key: 'dailySpendLimitUsd', min: 0, max: 1_000_000 },
};

/**
 * `COPY<N>_TARGET_<wallet>=min:100,slip:1,size:1,daily:10,maxbuy:0.9,scope:esports,mode:share,exit:sell999,markets:spreads+totals.under,timing:inplay,leagues:itf`,
 * or `COPY<N>_TARGET_<wallet>_SPORTS=...` for a wallet's second portfolio.
 *
 * The address in the key must be one of the bot's wallets: an override for a
 * wallet it does not follow is a typo that would otherwise silently do nothing.
 * A line of one category (by its suffix or its scope:) is that category's
 * portfolio; on a live bot a line must be one category - two categories are
 * two portfolios with their own gates, so two lines (user, 2026-11-16).
 */
export function parseTargets(id: number, wallets: string[]): Map<string, TargetSettings> {
  const out = new Map<string, TargetSettings>();
  const prefix = `COPY${id}_TARGET_`;
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.toUpperCase().startsWith(prefix) || value === undefined || value.trim() === '') continue;
    const [walletRaw = '', suffix] = key.slice(prefix.length).toLowerCase().split('_');
    const wallet = walletRaw;
    if (!ADDRESS_RE.test(wallet)) throw new ConfigError(`${key}: "${wallet}" is not a wallet address`);
    if (suffix !== undefined && !MARKET_CATEGORIES.includes(suffix as MarketCategory)) {
      throw new ConfigError(`${key}: "_${suffix.toUpperCase()}" is not a category - use _${MARKET_CATEGORIES.join(', _').toUpperCase()}`);
    }
    if (!wallets.includes(wallet)) {
      throw new ConfigError(`${key}: ${wallet} is not in COPY${id}_WALLETS - add it there or drop the line`);
    }
    const settings: TargetSettings = {};
    for (const part of list(value.split('#')[0] ?? '')) {
      const [name, raw] = part.split(':').map((s) => s.trim());
      if ((name ?? '').toLowerCase() === 'scope') {
        const scope = parseTargetScope(raw ?? '');
        if (typeof scope === 'string') throw new ConfigError(`${key}: ${scope}`);
        settings.scope = scope;
        continue;
      }
      if ((name ?? '').toLowerCase() === 'mode') {
        const mode = parseTargetSizeMode(raw ?? '');
        if (!mode) throw new ConfigError(`${key}: mode must be ${SIZE_MODES.join(' or ')}, got "${raw ?? ''}"`);
        settings.sizeMode = mode;
        continue;
      }
      if ((name ?? '').toLowerCase() === 'exit') {
        const exit = parseTargetExitMode(raw ?? '');
        if (!exit) throw new ConfigError(`${key}: exit must be ${EXIT_MODES.join(', ')}, got "${raw ?? ''}"`);
        settings.exitMode = exit;
        continue;
      }
      if ((name ?? '').toLowerCase() === 'markets') {
        const markets = parseMarketFilter(raw ?? '');
        if (typeof markets === 'string') throw new ConfigError(`${key}: ${markets}`);
        settings.markets = markets;
        continue;
      }
      if ((name ?? '').toLowerCase() === 'timing') {
        const timing = parseEntryTiming(raw ?? '');
        if (!timing) throw new ConfigError(`${key}: timing must be ${ENTRY_TIMINGS.join(', ')}, got "${raw ?? ''}"`);
        settings.timing = timing;
        continue;
      }
      if ((name ?? '').toLowerCase() === 'leagues') {
        const leagues = parseLeagueFilter(raw ?? '');
        if (typeof leagues === 'string') throw new ConfigError(`${key}: ${leagues}`);
        settings.leagues = leagues;
        continue;
      }
      const field = TARGET_FIELDS[(name ?? '').toLowerCase()];
      const n = Number(raw);
      if (!field) throw new ConfigError(`${key}: unknown setting "${name}" - use ${Object.keys(TARGET_FIELDS).join(', ')}, scope, mode, exit, markets, timing, leagues`);
      if (!Number.isFinite(n) || n < field.min || n > field.max) {
        throw new ConfigError(`${key}: ${name} must be between ${field.min} and ${field.max}, got "${raw}"`);
      }
      settings[field.key] = n;
    }
    const category = (suffix as MarketCategory | undefined) ?? (settings.scope?.length === 1 ? settings.scope[0] : undefined);
    if (suffix && settings.scope && (settings.scope.length !== 1 || settings.scope[0] !== suffix)) {
      throw new ConfigError(`${key}: scope:${formatTargetScope(settings.scope)} contradicts its _${suffix.toUpperCase()} suffix - drop the scope`);
    }
    if (!category && settings.scope && settings.scope.length > 1 && isLiveSlot(id)) {
      throw new ConfigError(
        `${key}: scope:${formatTargetScope(settings.scope)} - a live portfolio is one category. ` +
          `Write one line per category (${prefix}${wallet}_ESPORTS=..., ${prefix}${wallet}_SPORTS=...)`,
      );
    }
    if (category) settings.scope = [category];
    const k = targetKey(wallet, category);
    if (out.has(k)) throw new ConfigError(`${key}: a second line for the same portfolio (${k})`);
    out.set(k, settings);
  }
  return out;
}

/** `COPY<N>_MARKETS` (market-filter.ts); unset or empty = every market. */
function readMarkets(prefix: string, value: string | undefined): MarketFilter | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const f = parseMarketFilter(value.split('#')[0] ?? '');
  if (typeof f === 'string') throw new ConfigError(`${prefix || 'COPY_'}MARKETS: ${f}`);
  return f;
}

function readLeagues(prefix: string, value: string | undefined): LeagueFilter | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const f = parseLeagueFilter(value.split('#')[0] ?? '');
  if (typeof f === 'string') throw new ConfigError(`${prefix || 'COPY_'}LEAGUES: ${f}`);
  return f;
}

/**
 * `COPY<N>_SCOPE`: `all`, or a comma list of categories. `both` is accepted as
 * the MARKET_SCOPE spelling of `esports,sports`.
 */
function parseCopyScope(key: string, value: string): CopyScope {
  const parts = list(value.toLowerCase()).flatMap((p) => (p === 'both' ? ['esports', 'sports'] : [p]));
  if (parts.includes('all')) {
    if (parts.length > 1) throw new ConfigError(`${key} is "${value}" - "all" cannot be combined with categories`);
    return 'all';
  }
  const bad = parts.filter((p) => !MARKET_CATEGORIES.includes(p as MarketCategory));
  if (bad.length > 0 || parts.length === 0) {
    throw new ConfigError(
      `${key} must be "all" or a comma list of ${MARKET_CATEGORIES.join(', ')}, got "${value}"`,
    );
  }
  return [...new Set(parts as MarketCategory[])];
}

/** The value readers behind every per-bot setting, for `COPY<N>_` (prefix) or the shared baseline (''). */
function readers(prefix: string) {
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
  const pflag = (key: string, fallback: boolean): boolean => {
    const v = pick(key)?.toLowerCase();
    if (v === undefined) return fallback;
    if (['true', '1', 'yes', 'y', 'on'].includes(v)) return true;
    if (['false', '0', 'no', 'n', 'off'].includes(v)) return false;
    throw new ConfigError(`${prefix || 'COPY_'}${key} must be true or false, got "${v}"`);
  };
  const pchoice = <T extends string>(key: string, fallback: T, allowed: readonly T[]): T => {
    const v = pick(key)?.toLowerCase();
    if (v === undefined) return fallback;
    if (!allowed.includes(v as T)) {
      throw new ConfigError(`${prefix || 'COPY_'}${key} must be one of ${allowed.join(', ')}, got "${v}"`);
    }
    return v as T;
  };
  return { pick, pnum, pflag, pchoice };
}

function readBot(id: number, prefix: string, tracked: string[]): CopyBotConfig {
  const { pick, pnum, pflag, pchoice } = readers(prefix);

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

  // A bot-specific key with an inherited funder - or the reverse - is not a
  // partial override, it is a broken account: the new signer has no authority
  // over the shared proxy, so every order it sends comes back unauthorised.
  // Refused here because the symptom (a live bot that logs rejections and
  // never fills) looks nothing like the cause.
  if (prefix) {
    const ownKey = raw(`${prefix}PRIVATE_KEY`) !== undefined;
    const ownFunder = raw(`${prefix}FUNDER`) !== undefined;
    if (ownKey !== ownFunder) {
      const set = ownKey ? 'PRIVATE_KEY' : 'FUNDER';
      const missing = ownKey ? 'FUNDER' : 'PRIVATE_KEY';
      throw new ConfigError(
        `${prefix}${set} is set but ${prefix}${missing} is not.\n` +
          '  A per-bot account needs BOTH - a signer only has authority over its own funder,\n' +
          `  so ${prefix}${set} alone would sign for the shared account and every order would\n` +
          '  be rejected as unauthorised.\n' +
          `  Set ${prefix}${missing} too, or drop ${prefix}${set} to inherit COPY_PRIVATE_KEY / COPY_FUNDER.`,
      );
    }
    // Its own account but the shared signature type. Types are per ACCOUNT, not
    // per deployment: a new deposit wallet is type 3 while an older email proxy
    // is type 1, and inheriting the wrong one fails at authentication.
    if (ownKey && raw(`${prefix}SIGNATURE_TYPE`) === undefined && raw('COPY_SIGNATURE_TYPE') !== undefined) {
      console.warn(
        `WARN  [config] ${prefix}PRIVATE_KEY/${prefix}FUNDER set their own account, but ` +
          `${prefix}SIGNATURE_TYPE is not - inheriting COPY_SIGNATURE_TYPE=${raw('COPY_SIGNATURE_TYPE')}. ` +
          'Run `npm run preflight` to confirm that type authenticates for this account.',
      );
    }
  }

  const privateKey = pick('PRIVATE_KEY');
  const funderRaw = pick('FUNDER');
  const funder = funderRaw?.toLowerCase();
  if (funder !== undefined && !ADDRESS_RE.test(funder)) {
    throw new ConfigError(
      `${prefix || 'COPY_'}FUNDER is not a valid address: ${funderRaw}`,
    );
  }

  // Its own setting, else its slot block's default (see SLOT_RANGES).
  const range = slotRange(id);
  const scopeRaw = pick('SCOPE');
  const scope = scopeRaw === undefined ? range.scope : parseCopyScope(`${prefix || 'COPY_'}SCOPE`, scopeRaw);
  if (range.category !== 'live' && scope !== undefined && scope !== 'all' && !scope.includes(range.category)) {
    console.warn(
      `WARN  [config] slot ${id} is in the ${range.category} block (${range.first}-${range.last}) ` +
        `but is scoped to ${formatCopyScope(scope)}`,
    );
  }
  // The block's URL applies only when set; POLYGON_RPC_URL is the fallback
  // either way, through the runner's `bot.rpcUrl ?? cfg.polygonRpcUrl`.
  const rpcUrl = pick('RPC_URL') ?? (range.rpcKey === 'POLYGON_RPC_URL' ? undefined : raw(range.rpcKey));
  if (rpcUrl !== undefined && !/^(wss?|https?):\/\//i.test(rpcUrl)) {
    throw new ConfigError(`${prefix || 'COPY_'}RPC_URL must be a ws(s):// or http(s):// URL, got "${rpcUrl}"`);
  }

  const targets = prefix ? parseTargets(id, wallets) : new Map<string, TargetSettings>();
  const pregameOnly = pflag('PREGAME_ONLY', false);
  const inplayOnly = pflag('INPLAY_ONLY', false);
  if (pregameOnly && inplayOnly) {
    throw new ConfigError(`${prefix || 'COPY_'}PREGAME_ONLY and INPLAY_ONLY are both on - together they copy nothing; keep one`);
  }
  const paperRaw = pchoice('PAPER', 'true', ['true', 'false', '1', '0', 'yes', 'no', 'on', 'off']);
  // Only 'false' makes a bot live, as below - real money is never a fallback.
  if (paperRaw === 'false' && !isLiveSlot(id)) {
    console.warn(`WARN  [config] slot ${id} is LIVE but outside the live block (100-110) - move it with slot-admin`);
  }

  return {
    id,
    label: pick('LABEL') ?? (prefix ? `copy${id}` : 'copy'),
    mode,
    enabled: (pick('ENABLED') ?? 'true').toLowerCase() !== 'false',
    wallets,
    scope,
    markets: readMarkets(prefix, pick('MARKETS')),
    leagues: readLeagues(prefix, pick('LEAGUES')),
    maxBuyPrice: pnum('MAX_BUY_PRICE', 0.95, 0.01, 1),
    minBuyPrice: pnum('MIN_BUY_PRICE', 0, 0, 1),
    pregameOnly,
    inplayOnly,
    rpcUrl,
    targets,
    maxUsdPerOutcome: pnum('MAX_USD_PER_OUTCOME', 0, 0, 1_000_000),
    maxDaysToEnd: pnum('MAX_DAYS_TO_END', 0, 0, 3650),
    maxLossUsd: pnum('MAX_LOSS_USD', 0, 0, 1_000_000),
    lossWindowDays: pnum('LOSS_WINDOW_DAYS', 7, 1, 90),
    // Not TARGET_WATCH: every COPY<N>_TARGET_<x> line is read as a target's gates.
    targetWatch: pchoice('BELOW_BAR_ACTION', 'alert' as TargetWatch, ['alert', 'pause', 'remove']),
    pausedTargets: new Set(),
    polynode: isLiveSlot(id) || pflag('POLYNODE', false),
    sizeUsd: pnum('SIZE_USD', 1, 0.1, 100_000),
    sizeMode: pchoice('SIZE_MODE', 'usd' as CopySizeMode, ['usd', 'share']),
    minCopyUsd: pnum('MIN_COPY_USD', 0, 0, 1_000_000),
    minCopyWindowMs: pnum('MIN_COPY_WINDOW_MS', 900_000, 1_000, 6 * 3_600_000),
    maxOpenPositions: pnum('MAX_OPEN_POSITIONS', 5, 1, 1000),
    dailySpendLimitUsd: pnum('DAILY_SPEND_LIMIT_USD', 25, 0, 1_000_000),
    maxSlippageCents: pnum('MAX_SLIPPAGE_CENTS', 5, 0, 100),
    exitMode: pchoice('EXIT_MODE', 'manual' as ExitMode, [...EXIT_MODES]),
    takerOnly: pflag('TAKER_ONLY', false),
    deferUntilStartMs: pnum('DEFER_UNTIL_START_MS', 0, 0, 7 * 24 * 3_600_000),
    deferMaxPending: pnum('DEFER_MAX_PENDING', 8, 1, 100),
    // Defaults to paper, and stays paper unless a bot says otherwise. Real
    // money is never the fallback for a missing value.
    paper: paperRaw !== 'false',
    paperStartBalance: pnum('PAPER_START_BALANCE', 100, 1, 1_000_000),
    consensusCount,
    consensusWindowMs: pnum('CONSENSUS_WINDOW_MS', 1_800_000, 60_000, 24 * 3_600_000),
    consensusScope: pchoice('CONSENSUS_SCOPE', 'token' as ConsensusScope, ['token', 'event']),
    privateKey,
    funder,
    signatureType: pnum('SIGNATURE_TYPE', 3, 0, 3),
  };
}

/**
 * MARKET_SCOPE, honouring the ESPORTS_ONLY flag it replaces.
 *
 * The old flag was a boolean, so it could only say "esports" or "everything" -
 * there was no way to ask for traditional sport, which is what the copy targets
 * actually trade. It keeps working: an existing deployment that sets it gets
 * exactly the behaviour it had, and only a config that says nothing at all gets
 * the new default. Setting both is a contradiction rather than a precedence
 * puzzle, so it is refused outright.
 */
function parseMarketScope(): MarketScope {
  const explicit = raw('MARKET_SCOPE');
  const legacy = raw('ESPORTS_ONLY');

  if (explicit !== undefined && legacy !== undefined) {
    throw new ConfigError(
      `MARKET_SCOPE ("${explicit}") and ESPORTS_ONLY ("${legacy}") are both set.\n` +
        '  ESPORTS_ONLY is the old name for the same setting - drop it and keep MARKET_SCOPE.',
    );
  }
  if (explicit !== undefined) {
    return choice('MARKET_SCOPE', 'both' as MarketScope, ['esports', 'sports', 'both', 'all']);
  }
  if (legacy !== undefined) {
    const only = bool('ESPORTS_ONLY', true);
    console.warn(
      `WARN  [config] ESPORTS_ONLY is deprecated - use MARKET_SCOPE=${only ? 'esports' : 'all'} instead`,
    );
    return only ? 'esports' : 'all';
  }
  return 'both';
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
        '  Use a name like Asia/Tokyo, America/New_York or UTC.',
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
    alertMutedWallets: parseCopyWallets(targetWallets, 'ALERT_MUTED_WALLETS'),
    marketScope: parseMarketScope(),
    esportsTagSlugs: new Set(list(str('ESPORTS_TAG_SLUGS', 'esports')).map((s) => s.toLowerCase())),
    sportsTagSlugs: new Set(list(str('SPORTS_TAG_SLUGS', 'sports')).map((s) => s.toLowerCase())),
    weatherTagSlugs: new Set(list(str('WEATHER_TAG_SLUGS', 'daily-temperature')).map((s) => s.toLowerCase())),
    minTradeUsd: num('MIN_TRADE_USD', 50, 0, 1_000_000),
    maxBuyPrice: num('MAX_BUY_PRICE', 0.95, 0.01, 1),
    trackSells: bool('TRACK_SELLS', true),
    fastAlerts: bool('FAST_ALERTS', true),
    chainAlerts: bool('CHAIN_ALERTS', true),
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
    copySettleIntervalMs: num('COPY_SETTLE_INTERVAL_MS', 300_000, 60_000, 24 * 3_600_000),
    copyMaxOpenPositions: num('COPY_MAX_OPEN_POSITIONS', 5, 1, 1000),
    copyDailySpendLimitUsd: num('COPY_DAILY_SPEND_LIMIT_USD', 25, 0, 1_000_000),
    copyMaxSlippageCents: num('COPY_MAX_SLIPPAGE_CENTS', 5, 0, 100),
    copyPaper: bool('COPY_PAPER', true),
    paperStartBalance: num('PAPER_START_BALANCE', 100, 1, 1_000_000),
    logDir: str('LOG_DIR', './logs'),
    copyExitMode: choice('COPY_EXIT_MODE', 'manual' as ExitMode, [...EXIT_MODES]),
    copyPrivateKey: raw('COPY_PRIVATE_KEY'),
    copyFunder: raw('COPY_FUNDER')?.toLowerCase(),
    // 0=EOA, 1=legacy Magic/email proxy, 2=Gnosis Safe, 3=Deposit Wallet (POLY_1271).
    // V2 rejects type 1 for post-May-2026 accounts with "use the deposit wallet flow".
    copySignatureType: num('COPY_SIGNATURE_TYPE', 3, 0, 3),
    limitFillWaitMs: num('COPY_LIMIT_FILL_WAIT_MS', 5_000, 500, 60_000),
    polygonRpcUrl: str('POLYGON_RPC_URL', 'https://polygon-bor-rpc.publicnode.com'),
    polynodeApiKey: raw('POLYNODE_API_KEY'),
    polynodeMode: choice('POLYNODE_MODE', 'shadow', ['shadow', 'primary']),
    polynodePlan:
      raw('POLYNODE_PLAN') === undefined
        ? undefined
        : choice<'free' | 'starter' | 'growth' | 'enterprise'>('POLYNODE_PLAN', 'starter', ['free', 'starter', 'growth', 'enterprise']),
    alchemyAccessKeys: alchemyAccessKeys(),
    alchemyMonthlyCu: num('ALCHEMY_MONTHLY_CU', 30_000_000, 1, 1e13),
    telegramAdminIds: parseAdminIds(),
    // Off by default: a channel post carries no user id, so allowing it trusts
    // everyone who can post there. /kill, /stoplive, /status and /help are
    // taken from the channel regardless - stopping is always safe.
    telegramAllowChannelCommands: bool('TELEGRAM_ALLOW_CHANNEL_COMMANDS', false),

    dashboardUrl: raw('DASHBOARD_URL'),
    dashboardSecret: raw('DASHBOARD_SECRET'),
    dashboardIntervalMs: num('DASHBOARD_INTERVAL_MS', 120_000, 15_000, 3_600_000),
    dashboardCommandPollMs: num('DASHBOARD_COMMAND_POLL_MS', 15_000, 0, 600_000),
    // 0 = off; otherwise at least 10 minutes - a settled result does not move faster.
    targetPnlSyncMs: (() => {
      const v = num('TARGET_PNL_SYNC_MS', 3_600_000, 0, 7 * 86_400_000);
      if (v > 0 && v < 600_000) throw new ConfigError(`TARGET_PNL_SYNC_MS must be 0 (off) or at least 600000, got ${v}`);
      return v;
    })(),

    dbPath: str('DB_PATH', './data/poly-bot.db'),
    logLevel,
    timezone,
    timezoneLabel,
    tradesPageLimit: num('TRADES_PAGE_LIMIT', 100, 10, 500),
    dryRun: bool('DRY_RUN', false),
  };

  if ((cfg.marketScope === 'esports' || cfg.marketScope === 'both') && cfg.esportsTagSlugs.size === 0) {
    throw new ConfigError(`MARKET_SCOPE is "${cfg.marketScope}" but ESPORTS_TAG_SLUGS is empty - nothing would ever match`);
  }
  if ((cfg.marketScope === 'sports' || cfg.marketScope === 'both') && cfg.sportsTagSlugs.size === 0) {
    throw new ConfigError(`MARKET_SCOPE is "${cfg.marketScope}" but SPORTS_TAG_SLUGS is empty - nothing would ever match`);
  }
  for (const b of copyBots) {
    if (b.scope === undefined || b.scope === 'all') continue;
    const empty = b.scope.find(
      (c) =>
        (c === 'esports' ? cfg.esportsTagSlugs : c === 'sports' ? cfg.sportsTagSlugs : cfg.weatherTagSlugs).size === 0,
    );
    if (empty) {
      throw new ConfigError(
        `${b.label} is scoped to ${empty} but ${empty.toUpperCase()}_TAG_SLUGS is empty - nothing would ever match`,
      );
    }
  }

  return cfg;
}

export { ConfigError };
