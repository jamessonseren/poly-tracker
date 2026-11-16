/**
 * The bar a wallet clears on paper before it is copied with real money.
 *
 * A live target is promoted from its paper twin - a paper bot (slots 1-99)
 * mirroring the same wallet - and the twin's own book is the evidence. On
 * 2026-10-22 whatyouknow (8d9f) went live one day after its paper slot opened
 * and lost $2.83 of $5.12 before it was dropped; pepeludo went live after four.
 * Neither had a paper record that could have said no.
 *
 * This only WARNS. A target added on purpose below the bar still runs - the
 * point is that nobody adds one without being told. The grade check (paper ROI
 * inside the grade's 95% range) needs analyze-targets output and stays a review
 * step, not a check here.
 */
import {
  type Config,
  type CopyBotConfig,
  copyCategories,
  gatesFor,
  inCopyScope,
  isLiveSlot,
  livePortfolios,
  type MarketCategory,
  type MarketScope,
  slotCategory,
} from '../config.js';
import type { Store } from '../store.js';

export const PROMOTION_RULE = {
  /** Calendar days since the twin's first fill. The spec's minimum, not a sufficient sample. */
  minDays: 7,
  /** Settled round trips - the analyzer's 30-a-month floor, here as a total. */
  minClosed: 30,
  /** The recent window that must also be profitable, as in the 10-23 paper review. */
  recentDays: 7,
} as const;

export interface PaperRecord {
  bot: number;
  label: string;
  /** Unix ms of the twin's first fill, undefined if it never filled. */
  startedAt: number | undefined;
  closed: number;
  /** Cost of those closed trades, for paper ROI. */
  staked: number;
  /** Realised P&L of every closed trade, net of fees. */
  pnl: number;
  recentClosed: number;
  recentPnl: number;
}

const DAY_MS = 86_400_000;

/** What keeps a paper record short of the bar; empty = it clears it. */
export function promotionGaps(rec: PaperRecord, now = Date.now(), rule = PROMOTION_RULE): string[] {
  const gaps: string[] = [];
  const days = rec.startedAt === undefined ? 0 : (now - rec.startedAt) / DAY_MS;
  // Floored, so 6.97 days does not print as "7.0 days (< 7)".
  if (days < rule.minDays) gaps.push(`${(Math.floor(days * 10) / 10).toFixed(1)} days on paper (< ${rule.minDays})`);
  if (rec.closed < rule.minClosed) gaps.push(`${rec.closed} closed (< ${rule.minClosed})`);
  if (rec.closed > 0 && rec.pnl <= 0) gaps.push(`whole run $${rec.pnl.toFixed(2)}`);
  if (rec.recentClosed === 0) gaps.push(`nothing closed in the last ${rule.recentDays} days`);
  else if (rec.recentPnl <= 0) gaps.push(`last ${rule.recentDays} days $${rec.recentPnl.toFixed(2)}`);
  return gaps;
}

/**
 * What a live bot copies from one target (a portfolio key, or a wallet with
 * one portfolio): the portfolio's category or own scope, else the bot's. The
 * categories its paper twin's record is read on.
 */
export function liveTargetScope(live: CopyBotConfig, target: string, marketScope: MarketScope): MarketCategory[] {
  return [...(gatesFor(live, target).scope ?? copyCategories(live, marketScope))];
}

/**
 * A paper twin's category: its block's (E-/S-/W-, or the .env block), which
 * its scope keeps to. An E- twin is the evidence for an esports portfolio and
 * an S- twin for a sports one, even on the same wallet.
 */
export function twinCategory(b: CopyBotConfig): MarketCategory {
  const c = slotCategory(b.id);
  return c === 'live' ? 'esports' : c;
}

/**
 * A paper bot's record, optionally on `scope` only.
 *
 * A twin without its own SCOPE follows MARKET_SCOPE=both and copies its wallet's
 * NBA games too, while the live target is esports-only: on 2026-11-07 c49f's
 * twin (bot 13) showed +$4.23 over 28 closed, +$2.49 of it NBA - on what live
 * copies, +$1.74 over 23. Read on the live target's scope, the bar judges the
 * trades live would have taken. A trade whose event was never categorised is
 * left out: it is no evidence for either side.
 */
export function paperRecord(
  store: Store,
  bot: CopyBotConfig,
  now = Date.now(),
  rule = PROMOTION_RULE,
  scope?: readonly MarketCategory[],
): PaperRecord {
  let closed = store.closedTrades(bot.id, true);
  if (scope) {
    const cats = store.eventCategories(closed.map((t) => t.eventSlug));
    closed = closed.filter((t) => {
      const info = cats.get(t.eventSlug);
      return !!info && inCopyScope(scope, info);
    });
  }
  const recent = closed.filter((t) => t.closedAt >= now - rule.recentDays * DAY_MS);
  return {
    bot: bot.id,
    label: bot.label,
    startedAt: store.getRunStartedAt(bot.id, true),
    closed: closed.length,
    staked: closed.reduce((a, t) => a + t.cost, 0),
    pnl: closed.reduce((a, t) => a + t.pnl, 0),
    recentClosed: recent.length,
    recentPnl: recent.reduce((a, t) => a + t.pnl, 0),
  };
}

export interface PromotionCheck {
  liveBot: CopyBotConfig;
  wallet: string;
  /** The portfolio judged (config.ts targetKey) and its category. */
  key: string;
  category: MarketCategory | null;
  /** The twin judged: the one with the most closed trades. Undefined = no paper twin at all. */
  twin?: PaperRecord;
  gaps: string[];
}

/**
 * Every target of every live bot, judged on its paper twin.
 *
 * A single-wallet mirror twin is preferred, since its book is that wallet's
 * alone; a multi-wallet one is used only when there is nothing better.
 */
export function checkLivePromotion(cfg: Config, store: Store, now = Date.now()): PromotionCheck[] {
  const out: PromotionCheck[] = [];
  for (const live of cfg.copyBots.filter((b) => !b.paper)) {
    // Per portfolio: a wallet live in esports and sports is judged twice, each on its own twin.
    for (const p of livePortfolios(live, cfg.marketScope)) {
      out.push({ liveBot: live, wallet: p.wallet, key: p.key, category: p.category, ...twinOf(cfg.copyBots, store, p.wallet, now, p.scope) });
    }
  }
  return out;
}

/**
 * One wallet's paper twin among `bots` and what keeps it short of the bar.
 * Also what the live approval DM and the dashboard's candidates show.
 * `scope`: what the live bot copies (or would copy) from this wallet, see
 * {@link liveTargetScope}; unset for a wallet with no live target to read it on.
 */
export function twinOf(
  bots: readonly CopyBotConfig[],
  store: Store,
  wallet: string,
  now = Date.now(),
  scope?: readonly MarketCategory[],
): { twin?: PaperRecord; gaps: string[] } {
  const all = bots.filter((b) => b.paper && !isLiveSlot(b.id) && b.mode === 'mirror' && b.wallets.includes(wallet));
  // A twin of the portfolio's own category first: a wallet's E- twin is no
  // record of its sports trades (it never copied them), nor its S- twin of esports.
  const own = scope ? all.filter((b) => scope.includes(twinCategory(b))) : [];
  const twins = own.length ? own : all;
  const solo = twins.filter((b) => b.wallets.length === 1);
  const records = (solo.length > 0 ? solo : twins).map((b) => paperRecord(store, b, now, PROMOTION_RULE, scope));
  const twin = records.sort((a, b) => b.closed - a.closed)[0];
  return { twin, gaps: twin ? promotionGaps(twin, now) : ['no paper twin mirrors this wallet'] };
}

/** One line per check, for logs and preflight. */
export function formatPromotion(c: PromotionCheck, alias = (w: string) => `${w.slice(0, 6)}…${w.slice(-4)}`): string {
  const twin = c.twin ? ` (paper ${c.twin.bot} ${c.twin.label})` : '';
  const who = `${alias(c.wallet)}${c.category ? ` ${c.category}` : ''}`;
  return c.gaps.length === 0
    ? `${c.liveBot.label} · ${who}${twin}: clears the paper bar`
    : `${c.liveBot.label} · ${who}${twin}: below the paper bar - ${c.gaps.join(', ')}`;
}
