/**
 * Drill into one candidate from analyze-targets.ts.
 *
 * The sweep answers "is this wallet worth copying"; this answers "why, and is
 * the number real". A 69% win rate at 52c is a +32% edge, which is large enough
 * that the first duty is to try to disprove it - by reading the actual
 * positions, the month-by-month record, and what the wallet is really trading.
 *
 *   npx tsx src/scripts/inspect-target.ts 0xc72d… --min-usd=0
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const flag = (n: string): string | undefined => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const WALLET = (argv.find((a) => a.startsWith('0x')) ?? '').toLowerCase();
const MIN_USD = Number(flag('min-usd') ?? 0);
const DAYS = Number(flag('days') ?? 90);
const SLIP = Number(flag('slip') ?? 2) / 100;
const MAX_BUY_PRICE = 0.95;
const MIN_WINDOW_MS = 900_000;
const CACHE = join(process.cwd(), '.analyze-cache');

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
  slug: string;
  settle: Record<string, number>;
  resolved: boolean;
  gameStartMs: number;
  endMs: number;
  sportsMarketType: string;
  volume: number;
}

const read = <T>(key: string): T | null => {
  const f = join(CACHE, `${key}.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as T) : null;
};

const hist = read<{ trades: RawTrade[] }>(`trades-v2-${WALLET}-all-${DAYS}`);
if (!hist) {
  console.error(`no cached history for ${WALLET} — run analyze-targets.ts first`);
  process.exit(1);
}
const takerHist = read<{ trades: RawTrade[] }>(`trades-v2-${WALLET}-taker-${DAYS}`);

const fills = hist.trades
  .map((t) => ({ ...t, at: t.timestamp * 1000, usd: t.size * t.price }))
  .sort((a, b) => a.at - b.at);

// Replay the entry gates exactly as analyze-targets does.
const recent = new Map<string, { usd: number; at: number }>();
const entered = new Set<string>();
const entries: (typeof fills)[number][] = [];
for (const f of fills) {
  if (f.side !== 'BUY' || f.price > MAX_BUY_PRICE) continue;
  const k = `${f.asset}`;
  const prior = recent.get(k);
  const committed = (prior && f.at - prior.at <= MIN_WINDOW_MS ? prior.usd : 0) + f.usd;
  recent.set(k, { usd: committed, at: f.at });
  if (MIN_USD > 0 && committed < MIN_USD) continue;
  if (entered.has(f.asset)) continue;
  entered.add(f.asset);
  entries.push(f);
}

const graded = entries
  .map((e) => {
    const m = read<Market>(`market-${e.conditionId}`);
    const settle = m?.resolved ? m.settle[e.asset] : undefined;
    return settle === undefined ? null : { e, settle, m: m as Market };
  })
  .filter((g): g is NonNullable<typeof g> => g !== null);

const pnl = (g: (typeof graded)[number]): number => g.settle / Math.min(0.995, g.e.price + SLIP) - 1;

console.log(`\n${WALLET}`);
console.log(`${fills.length} fills · ${entries.length} entries (min$${MIN_USD}) · ${graded.length} resolved\n`);

// ── month by month ────────────────────────────────────────────────────────
const months = new Map<string, { n: number; w: number; pnl: number }>();
for (const g of graded) {
  const key = new Date(g.e.at).toISOString().slice(0, 7);
  const row = months.get(key) ?? { n: 0, w: 0, pnl: 0 };
  row.n++;
  if (g.settle > 0.5) row.w++;
  row.pnl += pnl(g);
  months.set(key, row);
}
console.log('month     entries  win%    P&L@$1   ROI');
for (const [k, v] of [...months].sort()) {
  console.log(
    `${k}   ${String(v.n).padStart(6)}  ${((v.w / v.n) * 100).toFixed(0).padStart(3)}%  ` +
      `${(v.pnl >= 0 ? '+' : '-') + '$' + Math.abs(v.pnl).toFixed(2)}`.padStart(9) +
      `  ${v.pnl / v.n >= 0 ? '+' : ''}${((v.pnl / v.n) * 100).toFixed(1)}%`,
  );
}

// ── weekly activity, to catch a wallet that has gone quiet ────────────────
const weeks = new Map<string, number>();
for (const e of entries) {
  const d = new Date(e.at);
  const monday = new Date(d);
  monday.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  weeks.set(monday.toISOString().slice(0, 10), (weeks.get(monday.toISOString().slice(0, 10)) ?? 0) + 1);
}
console.log('\nentries per week:');
for (const [k, v] of [...weeks].sort()) console.log(`  ${k}  ${'█'.repeat(Math.min(60, v))} ${v}`);

// ── what is it actually trading ───────────────────────────────────────────
const kinds = new Map<string, { n: number; pnl: number; w: number }>();
for (const g of graded) {
  const key = `${g.e.eventSlug.split('-').slice(0, 1)[0] || '?'} / ${g.m.sportsMarketType || 'n/a'}`;
  const row = kinds.get(key) ?? { n: 0, pnl: 0, w: 0 };
  row.n++;
  row.pnl += pnl(g);
  if (g.settle > 0.5) row.w++;
  kinds.set(key, row);
}
console.log('\nmarket type            n   win%      ROI');
for (const [k, v] of [...kinds].sort((a, b) => b[1].n - a[1].n).slice(0, 12)) {
  console.log(
    `${k.padEnd(22)}${String(v.n).padStart(3)}  ${((v.w / v.n) * 100).toFixed(0).padStart(3)}%  ` +
      `${v.pnl / v.n >= 0 ? '+' : ''}${((v.pnl / v.n) * 100).toFixed(1)}%`.padStart(8),
  );
}

// ── maker / taker, which decides how hard this is to copy at all ──────────
if (takerHist) {
  const takerKeys = new Set(takerHist.trades.map((t) => `${t.asset}|${t.size}|${t.price}|${t.timestamp}`));
  const takerEntries = entries.filter((e) => takerKeys.has(`${e.asset}|${e.size}|${e.price}|${e.timestamp}`));
  const takerGraded = graded.filter((g) => takerKeys.has(`${g.e.asset}|${g.e.size}|${g.e.price}|${g.e.timestamp}`));
  const makerGraded = graded.filter((g) => !takerKeys.has(`${g.e.asset}|${g.e.size}|${g.e.price}|${g.e.timestamp}`));
  const roi = (gs: typeof graded): string =>
    gs.length ? `${(gs.reduce((s, g) => s + pnl(g), 0) / gs.length) * 100 >= 0 ? '+' : ''}${((gs.reduce((s, g) => s + pnl(g), 0) / gs.length) * 100).toFixed(1)}%` : 'n/a';
  console.log(
    `\ntaker entries ${takerEntries.length}/${entries.length} · ROI as taker ${roi(takerGraded)} (n=${takerGraded.length}) · ` +
      `as maker ${roi(makerGraded)} (n=${makerGraded.length})`,
  );
}

// ── the tape, so the number can be checked by eye ─────────────────────────
console.log('\nmost recent 25 graded entries:');
console.log('date        price  settle  P&L    outcome / market');
for (const g of graded.slice(-25)) {
  console.log(
    `${new Date(g.e.at).toISOString().slice(0, 10)}  ` +
      `${(g.e.price * 100).toFixed(0).padStart(3)}¢   ${g.settle.toFixed(2)}  ` +
      `${(pnl(g) >= 0 ? '+' : '') + pnl(g).toFixed(2)}`.padStart(6) +
      `  ${g.e.outcome.slice(0, 22).padEnd(22)} ${g.m.question.slice(0, 58)}`,
  );
}

const total = graded.reduce((s, g) => s + pnl(g), 0);
console.log(
  `\ntotal at $1 flat, ${SLIP * 100}¢ slip: ${total >= 0 ? '+' : '-'}$${Math.abs(total).toFixed(2)} ` +
    `over ${graded.length} bets · ${((total / graded.length) * 100).toFixed(1)}% ROI`,
);
