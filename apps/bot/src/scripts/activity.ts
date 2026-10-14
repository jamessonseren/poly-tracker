/**
 * Daily trade counts per tracked wallet.
 *
 * Answers the question a quiet channel always raises: did the bot break, or did
 * the wallets stop? Those look identical from the Telegram feed and have
 * nothing in common as problems, so this reads the source of truth directly -
 * the venue's own trade history, not our database, not our alerts.
 *
 * A drop shared by every wallet on the same day is a market or platform event.
 * A drop in one wallet is that trader.
 *
 *   npx tsx src/scripts/activity.ts [--days=21]
 */
import { loadConfig } from '../config.js';
import { walletLabel } from '../format.js';
import { formatDay } from '../time.js';

const argv = process.argv.slice(2);
const DAYS = Number(argv.find((a) => a.startsWith('--days='))?.slice(7) ?? 21);

interface Trade {
  timestamp: number;
  side: string;
  size: number;
  price: number;
  title: string;
  eventSlug: string;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function getJson(url: string): Promise<Trade[]> {
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
      if (res.ok) {
        const rows = (await res.json()) as Trade[];
        return Array.isArray(rows) ? rows : [];
      }
    } catch {
      // fall through to the backoff
    }
    await sleep(400 * 2 ** i);
  }
  return [];
}

/** Every trade back to `sinceSec`, paging on the `end` cursor. */
async function history(wallet: string, sinceSec: number): Promise<Trade[]> {
  const out: Trade[] = [];
  let cursor: number | undefined;
  for (let page = 0; page < 60; page++) {
    const q = new URLSearchParams({ user: wallet, limit: '500', takerOnly: 'false' });
    if (cursor !== undefined) q.set('end', String(cursor));
    const rows = await getJson(`https://data-api.polymarket.com/trades?${q}`);
    if (rows.length === 0) break;
    out.push(...rows);
    const oldest = Math.min(...rows.map((r) => r.timestamp));
    if (oldest < sinceSec || rows.length < 500) break;
    cursor = oldest;
  }
  return out.filter((t) => t.timestamp >= sinceSec);
}

/** Log-ish scale: one wallet does 1,000 trades a day and another does 5. */
function block(n: number): string {
  if (n === 0) return '·';
  if (n < 3) return '▁';
  if (n < 10) return '▂';
  if (n < 30) return '▃';
  if (n < 100) return '▄';
  if (n < 300) return '▅';
  if (n < 1000) return '▆';
  return '█';
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const sinceSec = Math.floor(Date.now() / 1000) - DAYS * 86_400;

  // loadConfig() already set Asia/Tokyo — walk JST calendar days, not UTC.
  const days: string[] = [];
  for (let i = DAYS - 1; i >= 0; i--) {
    days.push(formatDay(Date.now() - i * 86_400_000));
  }

  console.log(`\nDaily trades per wallet — last ${DAYS} days (JST)\n`);
  console.log(`${''.padEnd(24)}${days.map((d) => d.slice(8)).join('')}`);

  const totals = new Map<string, number>();
  const rows: Array<{ label: string; perDay: Map<string, number>; last: number }> = [];

  for (const wallet of cfg.targetWallets) {
    const trades = await history(wallet, sinceSec);
    const perDay = new Map<string, number>();
    for (const t of trades) {
      const d = formatDay(t.timestamp * 1000);
      perDay.set(d, (perDay.get(d) ?? 0) + 1);
      totals.set(d, (totals.get(d) ?? 0) + 1);
    }
    const last = trades.length > 0 ? Math.max(...trades.map((t) => t.timestamp)) : 0;
    rows.push({ label: walletLabel(wallet, cfg), perDay, last });

    const spark = days.map((d) => block(perDay.get(d) ?? 0)).join('');
    const quiet = last > 0 ? (Date.now() / 1000 - last) / 3600 : Infinity;
    console.log(
      `${walletLabel(wallet, cfg).slice(0, 23).padEnd(24)}${spark}  ` +
        `${String(trades.length).padStart(6)} total · last ${quiet === Infinity ? 'never' : `${quiet.toFixed(0)}h ago`}`,
    );
  }

  console.log(`\n${'ALL WALLETS'.padEnd(24)}${days.map((d) => block(totals.get(d) ?? 0)).join('')}`);
  console.log(`\n${'day'.padEnd(12)}${'trades'.padStart(8)}   ${'wallets active'.padStart(14)}`);
  for (const d of days) {
    const active = rows.filter((r) => (r.perDay.get(d) ?? 0) > 0).length;
    console.log(`${d.padEnd(12)}${String(totals.get(d) ?? 0).padStart(8)}   ${`${active} of ${rows.length}`.padStart(14)}`);
  }
  console.log('');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
