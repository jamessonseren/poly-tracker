/**
 * Empirical tuning for `COPY<N>_MODE=consensus`.
 *
 * CONSENSUS_COUNT, CONSENSUS_WINDOW_MS and CONSENSUS_SCOPE cannot be reasoned
 * out from first principles - they depend entirely on how often these
 * particular wallets actually agree, and how far apart. This replays their real
 * trade history through the same gates the live copier applies, in the same
 * order, and reports what each configuration would have entered.
 *
 * The simulation is deliberately faithful to src/copy/copier.ts:
 *   1. MAX_BUY_PRICE          (a rejected fill never counts toward the size gate)
 *   2. MIN_COPY_USD           summed over MIN_COPY_WINDOW_MS, per wallet+token
 *   3. esports filter
 *   4. consensus              distinct wallets on one key inside the window
 *   5. entered-before         one entry per token id, ever
 *
 * Not simulated: MAX_OPEN_POSITIONS, DAILY_SPEND_LIMIT_USD and book depth /
 * slippage. Those cap what a config can spend but do not change which signals
 * qualify, so entry counts here are an upper bound.
 *
 *   npx tsx src/scripts/check-consensus.ts
 *   npx tsx src/scripts/check-consensus.ts 0xaaa,0xbbb --days=60
 *   npx tsx src/scripts/check-consensus.ts --min-usd=0,300 --no-resolve
 */
import { ConfigError, inScope, loadConfig } from '../config.js';
import { MarketClassifier } from '../markets.js';
import { cents, shortAddress, walletLabel } from '../format.js';
import { PolymarketApiError, fetchResolution, fetchTrades } from '../polymarket.js';
import { Store } from '../store.js';
import type { RawTrade } from '../types.js';

/** Grid searched for the window, in minutes. */
const WINDOWS_MIN = [15, 30, 60, 180, 360, 720];
/** Grid searched for how many distinct wallets must agree. */
const COUNTS = [2, 3, 4];
/** Ceiling on resolution lookups, which are one Gamma call per token. */
const MAX_RESOLVE = 2000;

/**
 * The data API refuses `offset` past this, so a wallet trading more than this
 * inside the lookback simply cannot be read all the way back.
 */
const MAX_HISTORY_OFFSET = 10_000;

interface Fill {
  wallet: string;
  tokenId: string;
  conditionId: string;
  eventSlug: string;
  outcome: string;
  title: string;
  price: number;
  usd: number;
  /** Unix ms. */
  at: number;
  isEsports: boolean;
}

interface Entry {
  tokenId: string;
  wallet: string;
  outcome: string;
  title: string;
  price: number;
  at: number;
  /** Wallets backing it when the entry fired. */
  agreeing: string[];
  /** What the triggering wallet had committed to this outcome by then. */
  committedUsd: number;
  /** How long between the first vote in the group and this trigger, in ms. */
  spreadMs: number;
}

interface Grade {
  entries: number;
  resolved: number;
  wins: number;
  /** Mean return per $1 at their fill price, resolved entries only. */
  ev: number;
  /** Same, after a 2c slippage haircut on every entry. */
  evSlipped: number;
  medianSpreadMin: number;
  genericShare: number;
}

// ── argv ──────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
};
const days = Number(flag('days') ?? 45);
const resolveOutcomes = !argv.includes('--no-resolve');
const walletArg = argv.find((a) => !a.startsWith('--'));

// ── helpers ───────────────────────────────────────────────────────────────

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2 : (sorted[mid] ?? 0);
}

/** Outcome names that repeat across unrelated markets in one event. */
const GENERIC = new Set(['yes', 'no', 'over', 'under', 'draw', 'other', 'tie']);

/**
 * Every trade for a wallet back to `since`, newest first.
 *
 * The data API caps a page well below the history we need, so this pages
 * through until it runs past the cutoff or the wallet runs out of trades.
 */
async function fetchHistory(wallet: string, sinceSec: number): Promise<{ trades: RawTrade[]; truncated: boolean }> {
  const all: RawTrade[] = [];
  let pageSize = 500;
  let offset = 0;
  let truncated = false;

  for (let page = 0; page < 100; page++) {
    if (offset >= MAX_HISTORY_OFFSET) {
      truncated = true;
      break;
    }
    let rows: RawTrade[];
    try {
      rows = await fetchTrades(wallet, Math.min(pageSize, MAX_HISTORY_OFFSET - offset), offset);
    } catch (err) {
      // Some deployments cap `limit`; drop to the conservative page size once
      // and carry on rather than losing the whole wallet.
      if (pageSize > 100 && err instanceof PolymarketApiError) {
        pageSize = 100;
        continue;
      }
      // A wallet busy enough to hit the offset ceiling still gives us its most
      // recent history - a shorter window is worth far more than dropping it.
      if (err instanceof PolymarketApiError && err.status === 400) {
        truncated = true;
        break;
      }
      throw err;
    }

    all.push(...rows);
    if (rows.length < pageSize) break;
    if ((rows[rows.length - 1]?.timestamp ?? 0) < sinceSec) break;
    offset += rows.length;
  }

  return { trades: all.filter((t) => t.timestamp >= sinceSec), truncated };
}

/**
 * Replay the fills through one configuration.
 *
 * `count = 1` reproduces mirror mode, which is the baseline every consensus
 * setting has to beat to be worth running.
 */
function simulate(
  fills: Fill[],
  opts: { minUsd: number; minWindowMs: number; scope: 'token' | 'event'; count: number; windowMs: number },
): Entry[] {
  const recent = new Map<string, { usd: number; at: number }>();
  const groups = new Map<string, Map<string, number>>();
  const entered = new Set<string>();
  const entries: Entry[] = [];

  for (const fill of fills) {
    // MIN_COPY_USD, as a running total per wallet+token (copier.ts RecentSize).
    const sizeKey = `${fill.wallet}|${fill.tokenId}`;
    const prior = recent.get(sizeKey);
    const committed = (prior && fill.at - prior.at <= opts.minWindowMs ? prior.usd : 0) + fill.usd;
    recent.set(sizeKey, { usd: committed, at: fill.at });
    if (opts.minUsd > 0 && committed < opts.minUsd) continue;

    // Consensus, counted in distinct wallets and only over qualifying fills.
    const key = opts.scope === 'event' ? `${fill.eventSlug}|${fill.outcome.toLowerCase()}` : fill.tokenId;
    let group = groups.get(key);
    if (!group) {
      group = new Map();
      groups.set(key, group);
    }
    group.set(fill.wallet, fill.at);
    for (const [w, at] of group) if (fill.at - at > opts.windowMs) group.delete(w);

    if (group.size < opts.count) continue;
    if (entered.has(fill.tokenId)) continue;
    entered.add(fill.tokenId);

    const earliest = Math.min(...group.values());
    entries.push({
      tokenId: fill.tokenId,
      wallet: fill.wallet,
      outcome: fill.outcome,
      title: fill.title,
      price: fill.price,
      at: fill.at,
      agreeing: [...group.keys()],
      committedUsd: committed,
      spreadMs: fill.at - earliest,
    });
  }

  return entries;
}

/** Settlement price per token: 1 = won, 0 = lost, null = still open. */
async function resolveAll(tokenIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const queue = tokenIds.slice(0, MAX_RESOLVE);
  let index = 0;

  const worker = async (): Promise<void> => {
    while (index < queue.length) {
      const tokenId = queue[index++];
      if (!tokenId) continue;
      try {
        const res = await fetchResolution(tokenId);
        if (res) out.set(tokenId, res.price);
      } catch {
        // An unresolvable token is simply left out of the graded set.
      }
      if (index % 25 === 0) process.stdout.write('.');
    }
  };

  await Promise.all(Array.from({ length: 6 }, worker));
  process.stdout.write('\n');
  return out;
}

function grade(entries: Entry[], resolutions: Map<string, number>): Grade {
  let resolved = 0;
  let wins = 0;
  let ret = 0;
  let retSlipped = 0;

  for (const entry of entries) {
    const settle = resolutions.get(entry.tokenId);
    if (settle === undefined) continue;
    resolved++;
    if (settle > 0.5) wins++;
    ret += settle / entry.price - 1;
    // You never get their price - their order is why it moved. 2c is the
    // optimistic end of what the live copier actually pays.
    retSlipped += settle / Math.min(0.99, entry.price + 0.02) - 1;
  }

  const generic = entries.filter((e) => GENERIC.has(e.outcome.trim().toLowerCase())).length;

  return {
    entries: entries.length,
    resolved,
    wins,
    ev: resolved ? ret / resolved : 0,
    evSlipped: resolved ? retSlipped / resolved : 0,
    medianSpreadMin: median(entries.map((e) => e.spreadMs / 60_000)),
    genericShare: entries.length ? generic / entries.length : 0,
  };
}

function pct(value: number): string {
  return `${(value * 100).toFixed(0)}%`;
}

function signedPct(value: number): string {
  return `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)}%`;
}

// ── main ──────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const cfg = loadConfig();
  const store = new Store(cfg.dbPath);
  const classifier = new MarketClassifier(cfg, store);

  const wallets = (walletArg ? walletArg.split(',') : cfg.targetWallets)
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);
  const label = (w: string): string => walletLabel(w, cfg);

  const sinceSec = Math.floor(Date.now() / 1000) - days * 86_400;
  const minWindowMs = cfg.minCopyWindowMs;

  console.log(`\nConsensus tuning — ${wallets.length} wallets, last ${days} days`);
  console.log(`gates: MAX_BUY_PRICE=${cfg.maxBuyPrice}  MIN_COPY_WINDOW_MS=${minWindowMs}  MARKET_SCOPE=${cfg.marketScope}\n`);

  // ── 1. history ──────────────────────────────────────────────────────────
  const fills: Fill[] = [];

  for (const wallet of wallets) {
    process.stdout.write(`${label(wallet).padEnd(16)} ${shortAddress(wallet)}  `);
    let history: { trades: RawTrade[]; truncated: boolean };
    try {
      history = await fetchHistory(wallet, sinceSec);
    } catch (err) {
      console.log(`❌ ${String(err)}`);
      continue;
    }
    const trades = history.trades;

    const buys = trades.filter((t) => t.side === 'BUY');
    let esports = 0;
    let priced = 0;

    for (const trade of buys) {
      // MAX_BUY_PRICE is checked before the size gate in the copier, so a fill
      // above it must not contribute to the running total either.
      if (trade.price > cfg.maxBuyPrice) continue;
      priced++;
      const info = await classifier.classify(trade);
      if (!inScope(cfg.marketScope, info)) continue;
      esports++;
      fills.push({
        wallet,
        tokenId: trade.asset,
        conditionId: trade.conditionId,
        eventSlug: info.slug || trade.eventSlug,
        outcome: trade.outcome,
        title: info.title || trade.title,
        price: trade.price,
        usd: trade.size * trade.price,
        at: trade.timestamp * 1000,
        isEsports: info.isEsports,
      });
    }

    const oldest = trades[trades.length - 1]?.timestamp;
    const span = oldest ? ((Date.now() / 1000 - oldest) / 86_400).toFixed(0) : '0';
    console.log(
      `${trades.length} trades / ${buys.length} buys / ${priced} under cap / ${esports} esports · ${span}d span` +
        (history.truncated ? '  ⚠️ TRUNCATED at the API offset ceiling — this wallet covers less time than the rest' : ''),
    );
  }

  if (fills.length === 0) {
    console.log('\nNo qualifying fills — nothing to tune against.\n');
    store.close();
    process.exit(1);
  }

  // Chronological: the live copier sees fills in the order they land.
  fills.sort((a, b) => a.at - b.at);

  // ── 2. pairwise overlap ─────────────────────────────────────────────────
  console.log('\nPairwise agreement — distinct tokens both bought (within 1h)\n');
  const byToken = new Map<string, Map<string, number>>();
  for (const fill of fills) {
    let group = byToken.get(fill.tokenId);
    if (!group) byToken.set(fill.tokenId, (group = new Map()));
    const at = group.get(fill.wallet);
    if (at === undefined || fill.at < at) group.set(fill.wallet, fill.at);
  }

  const header = ['', ...wallets.map((w) => label(w).slice(0, 12).padStart(13))].join('');
  console.log(header);
  for (const a of wallets) {
    const row = [label(a).slice(0, 14).padEnd(15)];
    for (const b of wallets) {
      if (a === b) {
        row.push('—'.padStart(13));
        continue;
      }
      let ever = 0;
      let within = 0;
      for (const group of byToken.values()) {
        const ta = group.get(a);
        const tb = group.get(b);
        if (ta === undefined || tb === undefined) continue;
        ever++;
        if (Math.abs(ta - tb) <= 3_600_000) within++;
      }
      row.push(`${ever} (${within})`.padStart(13));
    }
    console.log(row.join(''));
  }

  // ── 3. the grid ─────────────────────────────────────────────────────────
  const minUsdValues = (flag('min-usd') ?? `${cfg.minCopyUsd},0`)
    .split(',')
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isFinite(v));
  const uniqueMinUsd = [...new Set(minUsdValues)];

  interface Row {
    minUsd: number;
    scope: 'token' | 'event';
    count: number;
    windowMin: number;
    entries: Entry[];
  }
  const rows: Row[] = [];

  for (const minUsd of uniqueMinUsd) {
    // Mirror baseline: one wallet is enough, so window and scope are moot.
    rows.push({
      minUsd,
      scope: 'token',
      count: 1,
      windowMin: 0,
      entries: simulate(fills, { minUsd, minWindowMs, scope: 'token', count: 1, windowMs: 0 }),
    });
    for (const scope of ['token', 'event'] as const) {
      for (const count of COUNTS) {
        if (count > wallets.length) continue;
        for (const windowMin of WINDOWS_MIN) {
          rows.push({
            minUsd,
            scope,
            count,
            windowMin,
            entries: simulate(fills, { minUsd, minWindowMs, scope, count, windowMs: windowMin * 60_000 }),
          });
        }
      }
    }
  }

  // ── 4. grade against settlement ─────────────────────────────────────────
  let resolutions = new Map<string, number>();
  if (resolveOutcomes) {
    const tokens = [...new Set(rows.flatMap((r) => r.entries.map((e) => e.tokenId)))];
    process.stdout.write(`\nResolving ${Math.min(tokens.length, MAX_RESOLVE)} of ${tokens.length} entered tokens `);
    resolutions = await resolveAll(tokens);
  }

  // ── 4b. is this actually one operator? ──────────────────────────────────
  //
  // Consensus is only meaningful if the wallets are independent opinions. Two
  // wallets that buy the same token seconds apart, one always first, are one
  // trader splitting an order (or a copy bot) - the "agreement" is a single
  // decision counted twice.
  console.log('\n\nLead–lag on shared tokens — median gap, and how often the row wallet moved first\n');
  console.log(['', ...wallets.map((w) => label(w).slice(0, 12).padStart(15))].join(''));
  for (const a of wallets) {
    const row = [label(a).slice(0, 14).padEnd(15)];
    for (const b of wallets) {
      if (a === b) {
        row.push('—'.padStart(15));
        continue;
      }
      const gaps: number[] = [];
      let aFirst = 0;
      for (const group of byToken.values()) {
        const ta = group.get(a);
        const tb = group.get(b);
        if (ta === undefined || tb === undefined) continue;
        gaps.push(Math.abs(tb - ta) / 1000);
        if (ta < tb) aFirst++;
      }
      if (gaps.length === 0) {
        row.push('—'.padStart(15));
        continue;
      }
      const med = median(gaps);
      const stamp = med < 90 ? `${med.toFixed(0)}s` : `${(med / 60).toFixed(0)}m`;
      row.push(`${stamp} ${pct(aFirst / gaps.length)}`.padStart(15));
    }
    console.log(row.join(''));
  }

  // ── 4c. each wallet on its own ──────────────────────────────────────────
  console.log('\n\nEach wallet alone (mirror, no size gate)\n');
  console.log('wallet            entries  resolved   win%     EV/$1   EV−2c');
  console.log('─'.repeat(64));
  for (const wallet of wallets) {
    const solo = simulate(
      fills.filter((f) => f.wallet === wallet),
      { minUsd: 0, minWindowMs, scope: 'token', count: 1, windowMs: 0 },
    );
    const g = grade(solo, resolutions);
    console.log(
      [
        label(wallet).slice(0, 16).padEnd(18),
        String(g.entries).padStart(7),
        String(g.resolved).padStart(10),
        (g.resolved ? pct(g.wins / g.resolved) : '—').padStart(7),
        (g.resolved ? signedPct(g.ev) : '—').padStart(10),
        (g.resolved ? signedPct(g.evSlipped) : '—').padStart(8),
      ].join(''),
    );
  }

  // ── 4d. leave-one-out on the chosen consensus config ────────────────────
  //
  // The direct answer to "should I drop this target": rerun the consensus bot
  // without it and see what the roster loses.
  const chosen = { minUsd: 0, minWindowMs, scope: 'event' as const, count: 3, windowMs: 3_600_000 };
  console.log(`\n\nLeave-one-out — consensus ${chosen.count}+ / ${chosen.scope} / ${chosen.windowMs / 60_000}m / no size gate\n`);
  console.log('roster                entries  resolved   win%     EV/$1   EV−2c');
  console.log('─'.repeat(68));
  const showRoster = (name: string, roster: string[]): void => {
    if (roster.length < chosen.count) return;
    const g = grade(simulate(fills.filter((f) => roster.includes(f.wallet)), chosen), resolutions);
    console.log(
      [
        name.slice(0, 20).padEnd(22),
        String(g.entries).padStart(7),
        String(g.resolved).padStart(10),
        (g.resolved ? pct(g.wins / g.resolved) : '—').padStart(7),
        (g.resolved ? signedPct(g.ev) : '—').padStart(10),
        (g.resolved ? signedPct(g.evSlipped) : '—').padStart(8),
      ].join(''),
    );
  };
  showRoster('all', wallets);
  for (const drop of wallets) {
    showRoster(`without ${label(drop)}`, wallets.filter((w) => w !== drop));
  }

  // The wallets that demonstrably move together, swept over the window, so the
  // roster we actually ship is measured rather than inferred from the drops.
  const cluster = wallets.filter((w) => !/^(0xc65c|0xa9c4)/.test(w));
  if (cluster.length >= 3) {
    console.log(`\nCluster roster only (${cluster.map(label).join(', ')})\n`);
    console.log('window                entries  resolved   win%     EV/$1   EV−2c');
    console.log('─'.repeat(68));
    for (const windowMin of WINDOWS_MIN) {
      for (const count of [2, 3]) {
        const g = grade(
          simulate(fills.filter((f) => cluster.includes(f.wallet)), { ...chosen, count, windowMs: windowMin * 60_000 }),
          resolutions,
        );
        console.log(
          [
            `${count}+ / ${windowMin}m`.padEnd(22),
            String(g.entries).padStart(7),
            String(g.resolved).padStart(10),
            (g.resolved ? pct(g.wins / g.resolved) : '—').padStart(7),
            (g.resolved ? signedPct(g.ev) : '—').padStart(10),
            (g.resolved ? signedPct(g.evSlipped) : '—').padStart(8),
          ].join(''),
        );
      }
    }
  }

  // ── 4e. is small money toxic? ───────────────────────────────────────────
  //
  // The case for a MIN_COPY_USD floor is that small trades are noise: test
  // orders, dust, or bait laid deliberately for copiers. Bait only pays if the
  // baiter sells into the copiers before settlement, which leaves the copier
  // holding a loser - and every number here is graded AT settlement, so bait
  // would show up as a negative bucket. The question is answerable rather than
  // rhetorical.
  const BUCKETS = [0, 10, 25, 50, 150, 500, 2000, Number.POSITIVE_INFINITY];
  const bucketReport = (name: string, entries: Entry[]): void => {
    console.log(`\n${name}\n`);
    console.log('their commitment   entries  resolved   win%     EV/$1   EV−2c');
    console.log('─'.repeat(64));
    for (let i = 0; i < BUCKETS.length - 1; i++) {
      const lo = BUCKETS[i] ?? 0;
      const hi = BUCKETS[i + 1] ?? Number.POSITIVE_INFINITY;
      const slice = entries.filter((e) => e.committedUsd >= lo && e.committedUsd < hi);
      if (slice.length === 0) continue;
      const g = grade(slice, resolutions);
      const band = hi === Number.POSITIVE_INFINITY ? `$${lo}+` : lo === 0 ? `under $${hi}` : `$${lo}–${hi}`;
      console.log(
        [
          band.padEnd(18),
          String(g.entries).padStart(7),
          String(g.resolved).padStart(10),
          (g.resolved ? pct(g.wins / g.resolved) : '—').padStart(7),
          (g.resolved ? signedPct(g.ev) : '—').padStart(10),
          (g.resolved ? signedPct(g.evSlipped) : '—').padStart(8),
        ].join(''),
      );
    }
  };

  console.log('\n\nDoes their trade size predict the result?');
  const mirrorAll = simulate(fills, { minUsd: 0, minWindowMs, scope: 'token', count: 1, windowMs: 0 });
  bucketReport('Mirror, every wallet', mirrorAll);
  bucketReport(`Consensus ${chosen.count}+ / ${chosen.scope} / 180m, cluster roster`, simulate(
    fills.filter((f) => cluster.includes(f.wallet)),
    { ...chosen, windowMs: 10_800_000 },
  ));

  console.log('\n\nHow much of each wallet is small money (at the moment the gate is tested)\n');
  console.log('wallet             median   <$10   <$25  <$300   EV of the <$25 slice');
  console.log('─'.repeat(72));
  for (const wallet of wallets) {
    const solo = simulate(
      fills.filter((f) => f.wallet === wallet),
      { minUsd: 0, minWindowMs, scope: 'token', count: 1, windowMs: 0 },
    );
    if (solo.length === 0) continue;
    const sizes = solo.map((e) => e.committedUsd);
    const small = solo.filter((e) => e.committedUsd < 25);
    const g = grade(small, resolutions);
    console.log(
      [
        label(wallet).slice(0, 16).padEnd(17),
        `$${median(sizes).toFixed(0)}`.padStart(7),
        pct(sizes.filter((s) => s < 10).length / sizes.length).padStart(7),
        pct(sizes.filter((s) => s < 25).length / sizes.length).padStart(7),
        pct(sizes.filter((s) => s < 300).length / sizes.length).padStart(7),
        (g.resolved ? `  ${signedPct(g.evSlipped)} on ${g.resolved}` : '  —').padStart(12),
      ].join(''),
    );
  }

  // ── 5. report ───────────────────────────────────────────────────────────
  for (const minUsd of uniqueMinUsd) {
    console.log(`\n\nMIN_COPY_USD = $${minUsd}\n`);
    console.log(
      'scope  cnt  window   entries  resolved   win%     EV/$1   EV−2c   med.spread  generic',
    );
    console.log('─'.repeat(88));

    for (const row of rows.filter((r) => r.minUsd === minUsd)) {
      const g = grade(row.entries, resolutions);
      const name = row.count === 1 ? 'mirror' : row.scope;
      const window = row.count === 1 ? '—' : `${row.windowMin}m`;
      console.log(
        [
          name.padEnd(6),
          String(row.count === 1 ? '—' : row.count).padStart(3),
          window.padStart(7),
          String(g.entries).padStart(9),
          String(g.resolved).padStart(9),
          (g.resolved ? pct(g.wins / g.resolved) : '—').padStart(7),
          (g.resolved ? signedPct(g.ev) : '—').padStart(9),
          (g.resolved ? signedPct(g.evSlipped) : '—').padStart(8),
          `${g.medianSpreadMin.toFixed(0)}m`.padStart(12),
          (row.scope === 'event' && row.count > 1 ? pct(g.genericShare) : '—').padStart(9),
        ].join(''),
      );
    }
  }

  console.log(
    '\nEV/$1 is the mean return per dollar at THEIR fill price; EV−2c repeats it after an\n' +
      'optimistic 2c slippage haircut. "generic" is the share of event-scope entries whose\n' +
      'outcome is Yes/No/Over/Under — the copy path does not exclude those, so on a neg-risk\n' +
      'event they can pair up wallets backing opposite teams.\n',
  );

  store.close();
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? `\n❌ configuration error: ${err.message}\n` : err);
  process.exit(1);
});
