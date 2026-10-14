/**
 * What each configured bot would actually have earned on a given bankroll.
 *
 * Backtests quote return per dollar STAKED, which is the right number for
 * comparing edges and the wrong one for choosing what to fund. A $10 account at
 * $1 an entry can hold ten positions; a wallet that opens fourteen on a busy
 * Saturday and holds them to the whistle spends a good part of the week with no
 * cash, and the entries it misses are not a random sample of its edge - they
 * are the ones that came during its busiest, most correlated bursts.
 *
 * So this replays every bot from its OWN config - `loadConfig()`, not a copy of
 * the numbers - through the copier's gates in the copier's order, carrying cash
 * and open positions forward, and reports what the account did rather than what
 * the edge was.
 *
 * Gates simulated, in copier.ts order: MAX_BUY_PRICE, MIN_COPY_USD over its
 * window, TAKER_ONLY, consensus, entered-before, MAX_OPEN_POSITIONS,
 * DAILY_SPEND_LIMIT_USD, then cash. Not simulated: MARKET_SCOPE (every
 * configured wallet is in scope already), DEFER_UNTIL_START_MS, and book depth.
 *
 *   npx tsx src/scripts/rank-bots.ts --bankroll=10
 *   npx tsx src/scripts/rank-bots.ts --bankroll=10,25,100 --slip=2
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type CopyBotConfig, loadConfig } from '../config.js';
import { formatDay } from '../time.js';

const argv = process.argv.slice(2);
const flag = (n: string): string | undefined => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const BANKROLLS = (flag('bankroll') ?? '10').split(',').map(Number);
const SLIP = Number(flag('slip') ?? 2);
const DAYS = Number(flag('days') ?? 90);
const CACHE = join(process.cwd(), '.analyze-cache');

/**
 * Measured median price move one minute after each wallet's fill, in cents.
 * Absent = fall back to the flat `--slip`.
 *
 * This is the empirical floor on what a late copier pays, and it is what
 * separates these bots far more sharply than their win rates do: e36 drifts
 * 7.25c against 3.8c of edge, so copying it loses money no matter how good the
 * backtest looks.
 */
const DRIFT: Record<string, number> = {
  '0x292f242d62653d674ffbb5a0782f035069067fc2': 4.0,
  '0xc65ca4755436f82d8eb461e65781584b8cadea39': 0.0,
  '0x258c8a3ab3f9dd5c1e3bb05f54a9187247b77c23': 0.0,
  '0xb589734f08a5b12a7b6f30b782a5deeace3f91e3': 0.75,
  '0xa9c4b118095a4f67ba9ba461aadf6a9cfe5e7433': 0.0,
  '0xe3611dada6c5ea53af7bf22e80e07c005f48ae44': 7.25,
  '0x8546a601f7c7cc3dae7141f20b0e09e42bbf35b8': 12.5,
  '0xc72d7dcdb23597d143a83536fb97b1d7db7efc21': 0.0,
  '0x82398835fe16616214d928ba87127e28fc1cd9a3': 0.0,
  '0xe30e74595517de48f1fb19f4553dd3d9f1e96b87': 1.0,
  '0x04d5524a0a5af2eca6e39e03defc261d42fe66d8': 2.0,
};

/**
 * Crossing the spread, on top of any drift.
 *
 * Drift measures where the price went; it does not measure that we buy at the
 * ask while their reported fill may be at the bid. A cent is the tight end of
 * what a liquid sports book costs to cross.
 */
const SPREAD_COST_CENTS = Number(flag('spread') ?? 1);

interface RawTrade {
  side: 'BUY' | 'SELL';
  asset: string;
  conditionId: string;
  size: number;
  price: number;
  timestamp: number;
  eventSlug: string;
  outcome: string;
  transactionHash: string;
}
interface Market {
  conditionId: string;
  settle: Record<string, number>;
  resolved: boolean;
  endMs: number;
}
interface Fill {
  wallet: string;
  tokenId: string;
  conditionId: string;
  eventSlug: string;
  outcome: string;
  price: number;
  usd: number;
  at: number;
  taker: boolean;
}

const read = <T>(key: string): T | null => {
  const f = join(CACHE, `${key}.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as T) : null;
};

const marketMemo = new Map<string, Market | null>();
const market = (id: string): Market | null => {
  if (!marketMemo.has(id)) marketMemo.set(id, read<Market>(`market-${id}`));
  return marketMemo.get(id) ?? null;
};

const fillMemo = new Map<string, Fill[]>();
function loadFills(wallet: string): Fill[] {
  const hit = fillMemo.get(wallet);
  if (hit) return hit;

  const h = read<{ trades: RawTrade[] }>(`trades-v2-${wallet}-all-${DAYS}`);
  if (!h) {
    console.error(`  ⚠ no cached history for ${wallet} — run analyze-targets.ts on it first`);
    fillMemo.set(wallet, []);
    return [];
  }
  const taker = read<{ trades: RawTrade[] }>(`trades-v2-${wallet}-taker-${DAYS}`);
  const takerKeys = new Set(
    (taker?.trades ?? []).map((t) => `${t.transactionHash}|${t.asset}|${t.size}|${t.price}`),
  );

  const out = h.trades
    .filter((t) => t.side === 'BUY')
    .map((t) => ({
      wallet,
      tokenId: t.asset,
      conditionId: t.conditionId,
      eventSlug: t.eventSlug ?? '',
      outcome: t.outcome ?? '',
      price: t.price,
      usd: t.size * t.price,
      at: t.timestamp * 1000,
      taker: takerKeys.has(`${t.transactionHash}|${t.asset}|${t.size}|${t.price}`),
    }))
    .sort((a, b) => a.at - b.at);
  fillMemo.set(wallet, out);
  return out;
}

interface Result {
  bot: CopyBotConfig;
  /** Entries the gates alone would have allowed, before any money ran out. */
  unconstrained: number;
  taken: number;
  missedCash: number;
  missedOpen: number;
  missedDaily: number;
  resolved: number;
  wins: number;
  pnl: number;
  staked: number;
  peakOpen: number;
  /** Fraction of the window spent unable to afford an entry. */
  brokeShare: number;
  perMonth: number;
  spanDays: number;
}

/**
 * Replay one bot. `bankroll` of Infinity measures the edge with no cash limit,
 * which is what makes the constrained run readable - the gap between the two is
 * exactly what the account size costs.
 */
function simulate(bot: CopyBotConfig, bankroll: number, cfgMaxBuyPrice: number): Result {
  const all: Fill[] = [];
  for (const w of bot.wallets) all.push(...loadFills(w));
  all.sort((a, b) => a.at - b.at);
  if (all.length === 0) {
    return {
      bot, unconstrained: 0, taken: 0, missedCash: 0, missedOpen: 0, missedDaily: 0,
      resolved: 0, wins: 0, pnl: 0, staked: 0, peakOpen: 0, brokeShare: 0, perMonth: 0, spanDays: DAYS,
    };
  }

  const recent = new Map<string, { usd: number; at: number }>();
  const groups = new Map<string, Map<string, number>>();
  const entered = new Set<string>();
  const spentOn = new Map<string, number>();

  // Open positions, kept sorted-by-settlement via a linear sweep. Small enough
  // that a heap would be ceremony.
  let open: { settleAt: number; payout: number }[] = [];
  let cash = bankroll;
  let peakOpen = 0;
  let brokeMs = 0;
  let lastAt = all[0]?.at ?? 0;

  const res: Result = {
    bot, unconstrained: 0, taken: 0, missedCash: 0, missedOpen: 0, missedDaily: 0,
    resolved: 0, wins: 0, pnl: 0, staked: 0, peakOpen: 0, brokeShare: 0, perMonth: 0,
    spanDays: Math.max(1, ((all[all.length - 1]?.at ?? 0) - (all[0]?.at ?? 0)) / 86_400_000),
  };

  for (const fill of all) {
    // Settle anything that resolved since the last fill, returning its cash.
    const still: typeof open = [];
    for (const p of open) {
      if (p.settleAt <= fill.at) cash += p.payout;
      else still.push(p);
    }
    open = still;
    if (cash < bot.sizeUsd && Number.isFinite(bankroll)) brokeMs += fill.at - lastAt;
    lastAt = fill.at;

    // ── the copier's gates, in the copier's order ──────────────────────
    if (fill.price > cfgMaxBuyPrice) continue;

    const sizeKey = `${fill.wallet}|${fill.tokenId}`;
    const prior = recent.get(sizeKey);
    const committed = (prior && fill.at - prior.at <= bot.minCopyWindowMs ? prior.usd : 0) + fill.usd;
    recent.set(sizeKey, { usd: committed, at: fill.at });
    if (bot.minCopyUsd > 0 && committed < bot.minCopyUsd) continue;

    if (bot.takerOnly && !fill.taker) continue;

    if (bot.mode === 'consensus') {
      const key = bot.consensusScope === 'event' ? `${fill.eventSlug}|${fill.outcome.toLowerCase()}` : fill.tokenId;
      let group = groups.get(key);
      if (!group) {
        group = new Map();
        groups.set(key, group);
      }
      group.set(fill.wallet, fill.at);
      for (const [w, at] of group) if (fill.at - at > bot.consensusWindowMs) group.delete(w);
      if (group.size < bot.consensusCount) continue;
    }

    if (entered.has(fill.tokenId)) continue;
    entered.add(fill.tokenId);
    res.unconstrained++;

    // ── the limits that depend on money and state ──────────────────────
    if (open.length >= bot.maxOpenPositions) {
      res.missedOpen++;
      continue;
    }
    const day = formatDay(fill.at);
    const spent = spentOn.get(day) ?? 0;
    if (spent + bot.sizeUsd > bot.dailySpendLimitUsd) {
      res.missedDaily++;
      continue;
    }
    if (cash < bot.sizeUsd) {
      res.missedCash++;
      continue;
    }

    // ── taken ──────────────────────────────────────────────────────────
    const m = market(fill.conditionId);
    const slipCents = (DRIFT[fill.wallet] ?? SLIP) + SPREAD_COST_CENTS;
    const price = Math.min(0.995, fill.price + slipCents / 100);
    const shares = bot.sizeUsd / price;

    cash -= bot.sizeUsd;
    spentOn.set(day, spent + bot.sizeUsd);
    res.taken++;
    res.staked += bot.sizeUsd;

    const settle = m?.resolved ? m.settle[fill.tokenId] : undefined;
    if (settle === undefined) {
      // Unresolved: the cash stays tied up for good, which is the honest
      // treatment - it is capital the account cannot redeploy.
      open.push({ settleAt: Number.POSITIVE_INFINITY, payout: 0 });
    } else {
      res.resolved++;
      if (settle > 0.5) res.wins++;
      const payout = shares * settle;
      res.pnl += payout - bot.sizeUsd;
      open.push({ settleAt: Math.max(m?.endMs ?? fill.at, fill.at + 1), payout });
    }
    peakOpen = Math.max(peakOpen, open.length);
  }

  res.peakOpen = peakOpen;
  res.perMonth = (res.taken / res.spanDays) * 30.44;
  const span = (all[all.length - 1]?.at ?? 0) - (all[0]?.at ?? 0);
  res.brokeShare = span > 0 ? brokeMs / span : 0;
  return res;
}

const pct = (v: number, dp = 1): string => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(dp)}%`;
const money = (v: number): string => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;

function main(): void {
  const cfg = loadConfig();
  console.log(`\nBot ranking — ${cfg.copyBots.length} bots · ${DAYS}d · MAX_BUY_PRICE=${cfg.maxBuyPrice}`);
  console.log('slippage: measured per-wallet drift where known, else ' + `${SLIP}¢\n`);

  for (const bankroll of BANKROLLS) {
    const label = Number.isFinite(bankroll) ? `$${bankroll}` : 'unlimited';
    console.log(`${'─'.repeat(116)}`);
    console.log(`BANKROLL ${label}`);
    console.log(
      'bot'.padEnd(24) + 'size'.padStart(6) + 'took'.padStart(7) + 'miss$'.padStart(7) +
        'missO'.padStart(7) + '/mo'.padStart(7) + 'res'.padStart(6) + 'win'.padStart(6) +
        'ROI'.padStart(9) + 'P&L'.padStart(10) + 'return'.padStart(9) + 'peak'.padStart(6) + 'broke'.padStart(7),
    );

    const rows = cfg.copyBots
      .map((b) => simulate(b, bankroll, cfg.maxBuyPrice))
      .sort((a, b) => b.pnl - a.pnl);

    for (const r of rows) {
      const roi = r.staked > 0 ? r.pnl / r.staked : 0;
      // Return on the money at risk, which is the number that decides what to
      // fund - a 30% edge on an account that can only place six bets a month
      // earns less than a 10% edge that stays busy.
      const onCapital = Number.isFinite(bankroll) && bankroll > 0 ? r.pnl / bankroll : 0;
      console.log(
        r.bot.label.slice(0, 23).padEnd(24) +
          `$${r.bot.sizeUsd}`.padStart(6) +
          String(r.taken).padStart(7) +
          String(r.missedCash).padStart(7) +
          String(r.missedOpen).padStart(7) +
          r.perMonth.toFixed(0).padStart(7) +
          String(r.resolved).padStart(6) +
          `${((r.wins / Math.max(1, r.resolved)) * 100).toFixed(0)}%`.padStart(6) +
          pct(roi).padStart(9) +
          money(r.pnl).padStart(10) +
          (Number.isFinite(bankroll) ? pct(onCapital, 0).padStart(9) : '—'.padStart(9)) +
          String(r.peakOpen).padStart(6) +
          `${(r.brokeShare * 100).toFixed(0)}%`.padStart(7),
      );
    }
    console.log('');
  }

  console.log('took = entries actually made · miss$ = skipped for no cash · missO = skipped at MAX_OPEN_POSITIONS');
  console.log('ROI = return per $1 staked · return = P&L against the whole bankroll · broke = share of time unable to enter');
}

main();
