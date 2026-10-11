/**
 * Turn a saved future.news leaderboard page into the CSV the screening uses.
 *
 * future.news refuses non-browser requests, so the page is saved by hand: open
 * the leaderboard, scroll to the bottom so every row is rendered, copy the list
 * element's outer HTML into a file. Pasting it into chat does not work - one
 * page is ~650KB and gets truncated after the first few rows.
 *
 *   npx tsx src/scripts/parse-leaderboard.ts ../../docs/leaderboard.txt ../../docs/out.csv
 *
 * Prints the comma-joined addresses last, ready for analyze-targets.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const [input, output] = process.argv.slice(2);
if (!input) {
  console.error('usage: npx tsx src/scripts/parse-leaderboard.ts <saved.html> [out.csv]');
  process.exit(1);
}

const html = readFileSync(input, 'utf8');
const num = (s: string | undefined): number => Number(String(s ?? '').replace(/[$,+%]/g, '')) || 0;

interface Row {
  rank: number;
  name: string;
  address: string;
  pnl30d: number;
  pnl30dPct: number;
  winRatePct: number;
  avgBet: number;
  cash: number;
  volume30d: number;
  txs: number;
  txGreen: number;
  txRed: number;
  /** null where future.news shows no CLV. */
  clv: number | null;
  lastActive: string;
  ageDays: number;
}

const rows: Row[] = [];
const seen = new Set<string>();
for (const chunk of html.split('<a href="/address/').slice(1)) {
  const address = chunk.slice(0, 42).toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address) || seen.has(address)) continue;
  seen.add(address);

  const rank = Number(/alt="(\d+)"/.exec(chunk)?.[1] ?? rows.length + 1);
  // The chunk starts inside the <a> tag's attributes; the row is its body.
  const end = chunk.indexOf('</a>');
  const text = chunk
    .slice(chunk.indexOf('>') + 1, end > 0 ? end : undefined)
    .split(/<[^>]+>/)
    .map((t) => t.trim())
    .filter(Boolean);

  // Layout: name … age ("322d") · short address ("0x6a...4b6e") · then the
  // numeric columns in table order.
  const shortIdx = text.findIndex((t) => /^0x[0-9a-f]{2,6}\.\.\.[0-9a-f]{2,6}$/i.test(t));
  if (shortIdx < 0) continue;
  const head = text.slice(0, shortIdx);
  const ageTok = head.find((t) => /^\d+d$/.test(t));
  const name = head.find((t) => t !== ageTok && !/^\d+$/.test(t)) ?? address;
  const v = text.slice(shortIdx + 1).filter((t) => t !== '(' && t !== ')' && t !== '/');
  // pnl, pnl%, win%, avg bet, cash, volume, txs, green, red, clv, last-active, "Ago"
  rows.push({
    rank,
    name,
    address,
    pnl30d: num(v[0]),
    pnl30dPct: num(v[1]),
    winRatePct: num(v[2]),
    avgBet: num(v[3]),
    cash: num(v[4]),
    volume30d: num(v[5]),
    txs: num(v[6]),
    txGreen: num(v[7]),
    txRed: num(v[8]),
    clv: /\d/.test(v[9] ?? '') ? num(v[9]) : null,
    lastActive: v[10] ?? '',
    ageDays: num(ageTok?.replace('d', '')),
  });
}

const header =
  'rank,name,address,pnl_30d_usd,pnl_30d_pct,win_rate_pct,avg_bet_usd,cash_usd,volume_30d_usd,txs_30d,tx_green,tx_red,clv,last_active,wallet_age_days,profile_url';
const csv = [
  header,
  ...rows.map((r) =>
    [
      r.rank,
      r.name.includes(',') ? `"${r.name}"` : r.name,
      r.address,
      r.pnl30d,
      r.pnl30dPct,
      r.winRatePct,
      r.avgBet,
      r.cash,
      r.volume30d,
      r.txs,
      r.txGreen,
      r.txRed,
      r.clv ?? '',
      r.lastActive,
      r.ageDays,
      `https://future.news/address/${r.address}`,
    ].join(','),
  ),
].join('\n');

if (output) writeFileSync(output, `${csv}\n`);
else console.log(csv);
console.error(`${rows.length} wallets parsed`);
console.log(rows.map((r) => r.address).join(','));
