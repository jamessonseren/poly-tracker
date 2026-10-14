/**
 * What a BASKET of targets does, which is not what its members do separately.
 *
 * Per-wallet numbers do not add up, for three reasons that all bite here:
 *
 *   - One bot enters a token ONCE (`hasEnteredBefore`). Two targets backing the
 *     same outcome produce one position, not two, so portfolio entries are
 *     strictly fewer than the sum and the second wallet's fill is discarded.
 *   - Whichever wallet crosses its own MIN_COPY_USD first sets the entry price.
 *     A cheap-and-early wallet therefore silently overrides an expensive-and-late
 *     one on every shared market.
 *   - Drawdown does not average, it correlates. Five soccer wallets on one
 *     Saturday slate lose together.
 *
 * It also answers the other half: does CONSENSUS mode work on these wallets at
 * all? That is not a modelling question but a measurement one - it depends
 * entirely on whether they trade the same things close enough in time.
 *
 *   npx tsx src/scripts/portfolio.ts 0xaaa:0,0xbbb:10000
 *   npx tsx src/scripts/portfolio.ts --consensus 0xaaa,0xbbb,0xccc
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_TIMEZONE, configureTimezone, formatDay } from '../time.js';

configureTimezone(DEFAULT_TIMEZONE, 'JST');

const argv = process.argv.slice(2);
const flag = (n: string): string | undefined => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const CONSENSUS = argv.includes('--consensus');
const DAYS = Number(flag('days') ?? 90);
const SLIP = Number(flag('slip') ?? 2);
const MAX_BUY_PRICE = Number(flag('max-price') ?? 0.95);
const MIN_WINDOW_MS = 900_000;
const CACHE = join(process.cwd(), '.analyze-cache');
const SPEC = argv.find((a) => a.startsWith('0x')) ?? '';

/**
 * Measured median price move one minute after the wallet's fill, in cents.
 *
 * MEASURED AT THE FILTER THE BASKET ACTUALLY USES, which is not a detail. Drift
 * is a property of the trades a filter selects, not of the wallet, and a size
 * filter selects the wallet's biggest orders - the ones that move the book most.
 * 0x8546a601 drifts 3.5c across all its entries and 12.5c across the ones a
 * $10,000 filter keeps, because raising the filter concentrates it into exactly
 * the fills whose own size is the slippage. Reusing an unfiltered figure here
 * would have shown that wallet as profitable when it is not.
 */
const DRIFT: Record<string, number> = {
  '0xe30e74595517de48f1fb19f4553dd3d9f1e96b87': 1.0, // at min$0,      n=55
  '0xfea31bc088000ff909be1dfd8d0e3f2c7ef2d227': 0.0, // unfiltered
  '0x4bff30af91642dc7d2b19a8664378fe55c45fc26': 0.0, // unfiltered
  '0x8546a601f7c7cc3dae7141f20b0e09e42bbf35b8': 12.5, // at min$10,000, n=33
  '0x27f738fe203827445690339104aae35b20bc44b0': 0.0, // unfiltered
  '0xc72d7dcdb23597d143a83536fb97b1d7db7efc21': 0.0, // at min$0,      n=155
  '0x82398835fe16616214d928ba87127e28fc1cd9a3': 0.0, // at min$5,000,  n=40
  '0xbc43c8bfbc4d77c2fc9011adad38ba43b88996d3': 1.0, // unfiltered
  '0x076daa87c4fe1a85402a9b6b8e0a866224388d4c': 1.0, // unfiltered
  '0x04d5524a0a5af2eca6e39e03defc261d42fe66d8': 2.0, // at min$10,000, n=104
};
/** Crossing the spread on a liquid sports book, on top of any drift. */
const SPREAD_COST_CENTS = 1;

interface RawTrade {
  side: 'BUY' | 'SELL';
  asset: string;
  conditionId: string;
  size: number;
  price: number;
  timestamp: number;
  title: string;
  slug: string;
  eventSlug: string;
  outcome: string;
}
interface Market {
  conditionId: string;
  question: string;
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
  title: string;
  price: number;
  usd: number;
  at: number;
}
interface Entry {
  wallet: string;
  tokenId: string;
  conditionId: string;
  outcome: string;
  title: string;
  price: number;
  at: number;
  /** Other wallets in the basket that also bought this token, ever. */
  alsoBought: string[];
}

const read = <T>(key: string): T | null => {
  const f = join(CACHE, `${key}.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as T) : null;
};

const marketCache = new Map<string, Market | null>();
function market(conditionId: string): Market | null {
  if (!marketCache.has(conditionId)) marketCache.set(conditionId, read<Market>(`market-${conditionId}`));
  return marketCache.get(conditionId) ?? null;
}

function loadFills(wallet: string): Fill[] {
  const h = read<{ trades: RawTrade[] }>(`trades-v2-${wallet}-all-${DAYS}`);
  if (!h) {
    console.error(`no cached history for ${wallet} — run analyze-targets.ts first`);
    process.exit(1);
  }
  return h.trades
    .filter((t) => t.side === 'BUY' && t.price <= MAX_BUY_PRICE)
    .map((t) => ({
      wallet,
      tokenId: t.asset,
      conditionId: t.conditionId,
      eventSlug: t.eventSlug ?? '',
      outcome: t.outcome ?? '',
      title: t.title ?? '',
      price: t.price,
      usd: t.size * t.price,
      at: t.timestamp * 1000,
    }))
    .sort((a, b) => a.at - b.at);
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : (((s[m - 1] as number) + (s[m] as number)) / 2);
};

function bootstrapCI(xs: number[], iters = 4000): [number, number] {
  if (xs.length < 2) return [0, 0];
  const means: number[] = [];
  for (let i = 0; i < iters; i++) {
    let sum = 0;
    for (let k = 0; k < xs.length; k++) sum += xs[(Math.random() * xs.length) | 0] as number;
    means.push(sum / xs.length);
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(iters * 0.025)] as number, means[Math.floor(iters * 0.975)] as number];
}

const pct = (v: number, dp = 1): string => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(dp)}%`;
const money = (v: number): string => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;

/** Profit on $1 at a given per-entry slippage in cents. */
function profit(price: number, settle: number, slipCents: number): number {
  return settle / Math.min(0.995, price + slipCents / 100) - 1;
}

interface Graded {
  entry: Entry;
  settle: number;
  closedAt: number;
}

function grade(entries: Entry[]): Graded[] {
  const out: Graded[] = [];
  for (const entry of entries) {
    const m = market(entry.conditionId);
    if (!m?.resolved) continue;
    const settle = m.settle[entry.tokenId];
    if (settle === undefined) continue;
    out.push({ entry, settle, closedAt: m.endMs || entry.at });
  }
  return out;
}

/** Peak-to-trough of the $1-flat equity curve, ordered by settlement. */
function curve(gs: Graded[], slipOf: (w: string) => number): { dd: number; streak: number; total: number } {
  const ordered = [...gs].sort((a, b) => a.closedAt - b.closedAt);
  let eq = 0;
  let peak = 0;
  let dd = 0;
  let run = 0;
  let worst = 0;
  for (const g of ordered) {
    const p = profit(g.entry.price, g.settle, slipOf(g.entry.wallet));
    eq += p;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
    if (p < 0) {
      run++;
      worst = Math.max(worst, run);
    } else run = 0;
  }
  return { dd, streak: worst, total: eq };
}

/** Max positions held at once, and the busiest calendar day. */
function pressure(gs: Graded[]): { concurrent: number; busiestDay: number; p90Day: number; activeDays: number } {
  const ev: [number, number][] = [];
  for (const g of gs) {
    ev.push([g.entry.at, 1]);
    ev.push([Math.max(g.closedAt, g.entry.at + 1), -1]);
  }
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0;
  let max = 0;
  for (const [, d] of ev) {
    cur += d;
    max = Math.max(max, cur);
  }
  const perDay = new Map<string, number>();
  for (const g of gs) {
    const k = formatDay(g.entry.at);
    perDay.set(k, (perDay.get(k) ?? 0) + 1);
  }
  const days = [...perDay.values()].sort((a, b) => b - a);
  return {
    concurrent: max,
    busiestDay: days[0] ?? 0,
    p90Day: days[Math.floor(days.length * 0.1)] ?? 0,
    activeDays: days.length,
  };
}

// ── mirror portfolio ──────────────────────────────────────────────────────

/**
 * One bot, several wallets, each with its own size filter.
 *
 * The dedupe is the whole point: `entered` is keyed on token id alone and
 * shared across wallets, exactly as `hasEnteredBefore(botId, tokenId)` is.
 */
function mirrorPortfolio(specs: { wallet: string; minUsd: number }[]): {
  entries: Entry[];
  perWallet: Map<string, number>;
  suppressed: number;
} {
  const all: (Fill & { minUsd: number })[] = [];
  for (const s of specs) for (const f of loadFills(s.wallet)) all.push({ ...f, minUsd: s.minUsd });
  all.sort((a, b) => a.at - b.at);

  // Which wallets ever bought each token, for the overlap report.
  const buyers = new Map<string, Set<string>>();
  for (const f of all) {
    if (!buyers.has(f.tokenId)) buyers.set(f.tokenId, new Set());
    (buyers.get(f.tokenId) as Set<string>).add(f.wallet);
  }

  const recent = new Map<string, { usd: number; at: number }>();
  const entered = new Set<string>();
  const entries: Entry[] = [];
  const perWallet = new Map<string, number>();
  let suppressed = 0;

  for (const f of all) {
    const key = `${f.wallet}|${f.tokenId}`;
    const prior = recent.get(key);
    const committed = (prior && f.at - prior.at <= MIN_WINDOW_MS ? prior.usd : 0) + f.usd;
    recent.set(key, { usd: committed, at: f.at });
    if (f.minUsd > 0 && committed < f.minUsd) continue;

    if (entered.has(f.tokenId)) {
      suppressed++;
      continue;
    }
    entered.add(f.tokenId);
    perWallet.set(f.wallet, (perWallet.get(f.wallet) ?? 0) + 1);
    entries.push({
      wallet: f.wallet,
      tokenId: f.tokenId,
      conditionId: f.conditionId,
      outcome: f.outcome,
      title: f.title,
      price: f.price,
      at: f.at,
      alsoBought: [...(buyers.get(f.tokenId) as Set<string>)].filter((w) => w !== f.wallet),
    });
  }

  return { entries, perWallet, suppressed };
}

// ── consensus ─────────────────────────────────────────────────────────────

const WINDOWS_MIN = [30, 60, 180, 360, 720, 1440];
const COUNTS = [2, 3];

function consensus(
  wallets: string[],
  opts: { minUsd: number; count: number; windowMs: number; scope: 'token' | 'event' },
): Entry[] {
  const all: Fill[] = [];
  for (const w of wallets) all.push(...loadFills(w));
  all.sort((a, b) => a.at - b.at);

  const recent = new Map<string, { usd: number; at: number }>();
  const groups = new Map<string, Map<string, number>>();
  const entered = new Set<string>();
  const entries: Entry[] = [];

  for (const f of all) {
    const sizeKey = `${f.wallet}|${f.tokenId}`;
    const prior = recent.get(sizeKey);
    const committed = (prior && f.at - prior.at <= MIN_WINDOW_MS ? prior.usd : 0) + f.usd;
    recent.set(sizeKey, { usd: committed, at: f.at });
    if (opts.minUsd > 0 && committed < opts.minUsd) continue;

    const key = opts.scope === 'event' ? `${f.eventSlug}|${f.outcome.toLowerCase()}` : f.tokenId;
    let group = groups.get(key);
    if (!group) {
      group = new Map();
      groups.set(key, group);
    }
    group.set(f.wallet, f.at);
    for (const [w, at] of group) if (f.at - at > opts.windowMs) group.delete(w);

    if (group.size < opts.count) continue;
    if (entered.has(f.tokenId)) continue;
    entered.add(f.tokenId);
    entries.push({
      wallet: f.wallet,
      tokenId: f.tokenId,
      conditionId: f.conditionId,
      outcome: f.outcome,
      title: f.title,
      price: f.price,
      at: f.at,
      alsoBought: [...group.keys()].filter((w) => w !== f.wallet),
    });
  }
  return entries;
}

// ── main ──────────────────────────────────────────────────────────────────

const SHORT = (w: string): string => w.slice(0, 10);

function report(label: string, entries: Entry[], slipOf: (w: string) => number, spanDays: number): void {
  const gs = grade(entries);
  const profits = gs.map((g) => profit(g.entry.price, g.settle, slipOf(g.entry.wallet)));
  const perMonth = (entries.length / spanDays) * 30.44;
  const roi = mean(profits);
  const ci = bootstrapCI(profits);
  const wins = gs.filter((g) => g.settle > 0.5).length;
  const { dd, streak } = curve(gs, slipOf);
  const p = pressure(gs);

  console.log(
    `${label.padEnd(30)}${String(entries.length).padStart(6)}${String(gs.length).padStart(7)}` +
      `${((wins / Math.max(1, gs.length)) * 100).toFixed(0).padStart(6)}%` +
      `${perMonth.toFixed(0).padStart(8)}${pct(roi).padStart(9)}` +
      `${`${pct(ci[0], 0)}..${pct(ci[1], 0)}`.padStart(16)}` +
      `${money(roi * perMonth).padStart(10)}${`$${dd.toFixed(0)}`.padStart(7)}${String(p.concurrent).padStart(6)}`,
  );
}

function main(): void {
  const spanDays = DAYS;

  if (CONSENSUS) {
    const wallets = SPEC.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
    console.log(`\nCONSENSUS SWEEP — ${wallets.length} wallets, ${DAYS}d, ${SLIP}¢ flat slippage\n`);

    // How much do these wallets actually overlap? Without this, everything else
    // is noise: consensus cannot fire on wallets that never meet.
    const tokenBuyers = new Map<string, Set<string>>();
    const eventBuyers = new Map<string, Set<string>>();
    for (const w of wallets) {
      for (const f of loadFills(w)) {
        const tk = f.tokenId;
        if (!tokenBuyers.has(tk)) tokenBuyers.set(tk, new Set());
        (tokenBuyers.get(tk) as Set<string>).add(w);
        const ek = `${f.eventSlug}|${f.outcome.toLowerCase()}`;
        if (!eventBuyers.has(ek)) eventBuyers.set(ek, new Set());
        (eventBuyers.get(ek) as Set<string>).add(w);
      }
    }
    const shared2 = [...tokenBuyers.values()].filter((s) => s.size >= 2).length;
    const shared3 = [...tokenBuyers.values()].filter((s) => s.size >= 3).length;
    const ev2 = [...eventBuyers.values()].filter((s) => s.size >= 2).length;
    const ev3 = [...eventBuyers.values()].filter((s) => s.size >= 3).length;
    console.log(
      `overlap (ignoring time): ${tokenBuyers.size} distinct tokens · ` +
        `${shared2} touched by 2+ wallets · ${shared3} by 3+`,
    );
    console.log(
      `                         ${eventBuyers.size} event+outcome keys · ${ev2} by 2+ · ${ev3} by 3+\n`,
    );

    // Which pairs actually co-occur, so a basket can be chosen deliberately.
    const pairs = new Map<string, number>();
    for (const s of tokenBuyers.values()) {
      const list = [...s].sort();
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) pairs.set(`${SHORT(list[i] as string)} + ${SHORT(list[j] as string)}`, (pairs.get(`${SHORT(list[i] as string)} + ${SHORT(list[j] as string)}`) ?? 0) + 1);
      }
    }
    const top = [...pairs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    if (top.length) {
      console.log('most-overlapping pairs (shared tokens):');
      for (const [k, v] of top) console.log(`  ${k}   ${v}`);
      console.log('');
    }

    console.log(
      'config'.padEnd(30) + 'ent'.padStart(6) + 'res'.padStart(7) + 'win'.padStart(7) +
        '/mo'.padStart(8) + 'ROI'.padStart(9) + '95% CI'.padStart(16) + '$/mo'.padStart(10) +
        'DD'.padStart(7) + 'open'.padStart(6),
    );
    const slipOf = (): number => SLIP;
    for (const scope of ['token', 'event'] as const) {
      for (const count of COUNTS) {
        for (const win of WINDOWS_MIN) {
          const e = consensus(wallets, { minUsd: 0, count, windowMs: win * 60_000, scope });
          if (e.length === 0) continue;
          report(`${scope} ${count}+ within ${win}m`, e, slipOf, spanDays);
        }
      }
    }
    return;
  }

  // ── mirror basket ──────────────────────────────────────────────────────
  const specs = SPEC.split(',')
    .map((part) => {
      const [w, m] = part.split(':');
      return { wallet: (w ?? '').trim().toLowerCase(), minUsd: Number(m ?? 0) };
    })
    .filter((s) => s.wallet.startsWith('0x'));

  if (specs.length === 0) {
    console.error('usage: npx tsx src/scripts/portfolio.ts 0xaaa:0,0xbbb:10000  [--consensus 0xa,0xb]');
    process.exit(1);
  }

  console.log(`\nBASKET — ${specs.length} wallets on ONE bot, ${DAYS}d, $1 flat\n`);
  for (const s of specs) {
    console.log(`  ${s.wallet}  MIN_COPY_USD=${s.minUsd}  measured drift ${(DRIFT[s.wallet] ?? 0).toFixed(1)}¢`);
  }

  const { entries, perWallet, suppressed } = mirrorPortfolio(specs);
  const flat = (): number => SLIP;
  // Honest per-wallet cost: what the price actually did after them, plus a
  // spread to cross. A flat 2c flatters the in-play wallets and penalises
  // the ones nothing moves behind.
  const real = (w: string): number => (DRIFT[w] ?? 0) + SPREAD_COST_CENTS;

  console.log(
    `\n${entries.length} entries · ${suppressed} duplicate signals suppressed by one-entry-per-token\n`,
  );

  console.log('contribution by wallet (entries actually taken by the basket):');
  for (const s of specs) {
    const solo = mirrorPortfolio([s]);
    const took = perWallet.get(s.wallet) ?? 0;
    const lost = solo.entries.length - took;
    const gs = grade(entries.filter((e) => e.wallet === s.wallet));
    const roiFlat = mean(gs.map((g) => profit(g.entry.price, g.settle, SLIP)));
    const roiReal = mean(gs.map((g) => profit(g.entry.price, g.settle, real(s.wallet))));
    console.log(
      `  ${SHORT(s.wallet)}  ${String(took).padStart(4)} taken` +
        `${lost > 0 ? ` (${lost} lost to another wallet)` : ''}`.padEnd(30) +
        `  ${((took / spanDays) * 30.44).toFixed(0).padStart(3)}/mo` +
        `  ROI@${SLIP}¢ ${pct(roiFlat).padStart(7)}  ROI@drift ${pct(roiReal).padStart(7)}  n=${gs.length}`,
    );
  }

  const overlap = entries.filter((e) => e.alsoBought.length > 0).length;
  console.log(
    `\n${overlap} of ${entries.length} entries (${((overlap / Math.max(1, entries.length)) * 100).toFixed(0)}%) ` +
      'were on tokens more than one target bought — those are the consensus candidates.',
  );

  console.log(
    `\n${'basket'.padEnd(30)}${'ent'.padStart(6)}${'res'.padStart(7)}${'win'.padStart(7)}` +
      `${'/mo'.padStart(8)}${'ROI'.padStart(9)}${'95% CI'.padStart(16)}${'$/mo'.padStart(10)}` +
      `${'DD'.padStart(7)}${'open'.padStart(6)}`,
  );
  report(`all ${specs.length}, flat ${SLIP}¢`, entries, flat, spanDays);
  report(`all ${specs.length}, measured drift`, entries, real, spanDays);

  // Leave-one-out: the only way to see whether a member is carrying the basket
  // or riding it.
  console.log('\nleave-one-out (measured drift):');
  for (const s of specs) {
    const rest = specs.filter((x) => x.wallet !== s.wallet);
    const sub = mirrorPortfolio(rest);
    report(`without ${SHORT(s.wallet)}`, sub.entries, real, spanDays);
  }

  const gs = grade(entries);
  const p = pressure(gs);
  const { dd, streak, total } = curve(gs, real);
  console.log(
    `\nsizing: peak ${p.concurrent} positions open at once · busiest day ${p.busiestDay} entries · ` +
      `p90 day ${p.p90Day} · ${p.activeDays} active days in ${DAYS}`,
  );
  console.log(
    `risk:   worst drawdown $${dd.toFixed(2)} · ${streak} straight losses · ` +
      `total ${money(total)} over ${gs.length} resolved bets`,
  );
  console.log(
    `config: COPY_MAX_OPEN_POSITIONS ≥ ${Math.ceil(p.concurrent * 1.3)} · ` +
      `COPY_DAILY_SPEND_LIMIT_USD ≥ ${Math.ceil(p.busiestDay * 1.3)} · ` +
      `bankroll ≥ $${Math.ceil(p.concurrent * 1.3 + dd)}`,
  );
}

main();
