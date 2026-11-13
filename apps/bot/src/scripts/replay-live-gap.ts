/**
 * Book live fills the account made after a database restore that the bot's
 * ledger never saw.
 *
 * The chain feed does not backfill. The funder's Data API activity is the
 * ground truth for what the live account bought and sold. This script walks
 * that activity from `--from` (default: the 2026-11-12 backup), skips rows
 * already on the book, attributes each fill to the live target that traded
 * the same outcome near that time (or earlier, for a deferred entry), and
 * inserts it with the fee the account actually paid (`usdcSize − size×price`).
 *
 * Slot 100 on the new VPS stays disabled — this only repairs the ledger.
 *
 *   npx tsx src/scripts/replay-live-gap.ts --bot=100                 dry run
 *   npx tsx src/scripts/replay-live-gap.ts --bot=100 --apply         writes (stop the bot first)
 */
import Database from 'better-sqlite3';
import { resolve } from 'node:path';
import { mapLimit } from '../concurrency.js';
import { loadConfig } from '../config.js';
import { RESYNC_CURSOR_KEY } from '../dashboard.js';
import { fromV2Activity, fromV2Trade, v2Walk, type V2Activity, type V2Trade } from '../dataapi.js';
import { fetchMarketByTokenId } from '../polymarket.js';
import { applyLiveOverlay } from '../registry.js';
import { Store } from '../store.js';

const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');
const BOT = Number(argv.find((a) => a.startsWith('--bot='))?.slice(6) ?? 100);
const FROM = Date.parse(argv.find((a) => a.startsWith('--from='))?.slice(7) ?? '2026-11-12T09:10:46.771Z');
/** A target fill this far before the account fill still counts (deferred entries). */
const ATTR_BEFORE_MS = 6 * 3_600_000;
const ATTR_AFTER_MS = 2 * 60_000;

async function getJson(url: string): Promise<unknown> {
  for (let i = 0; i < 8; i++) {
    const res = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'poly-bot/1.0' },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) return res.json();
    if (res.status !== 429 && res.status < 500) throw new Error(`${res.status} ${url.split('?')[0]}`);
    await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** i, 30_000)));
  }
  throw new Error(`429 ${url.split('?')[0]}`);
}

interface AccountFill {
  side: 'BUY' | 'SELL';
  tokenId: string;
  conditionId: string;
  shares: number;
  price: number;
  usdc: number;
  fee: number;
  at: number;
  title: string;
  outcome: string;
  eventSlug: string;
  tx: string;
}

async function main(): Promise<void> {
  if (!Number.isInteger(BOT) || !Number.isFinite(FROM)) {
    throw new Error('Usage: replay-live-gap.ts --bot=100 [--from=ISO] [--apply]');
  }
  const cfg = loadConfig();
  const store = new Store(resolve(cfg.dbPath));
  applyLiveOverlay(cfg, store.listLiveTargets());
  const bot = cfg.copyBots.find((b) => b.id === BOT);
  if (!bot || bot.paper || !bot.funder) throw new Error(`bot ${BOT} is not a live bot with a funder`);
  const targets = bot.wallets.map((w) => w.toLowerCase());
  console.log(
    `${APPLY ? 'APPLY' : 'DRY RUN'}  bot ${BOT} (${bot.label})  from ${new Date(FROM).toISOString()}  funder ${bot.funder.slice(0, 10)}…  ${targets.length} target(s)`,
  );

  const db = new Database(resolve(cfg.dbPath), { readonly: !APPLY, fileMustExist: true });
  const booked = db
    .prepare(
      `SELECT token_id AS tokenId, side, shares, created_at AS at, detail
         FROM copy_positions
        WHERE bot = ? AND paper = 0 AND status = 'filled' AND source_wallet <> 'resolution'`,
    )
    .all(BOT) as Array<{ tokenId: string; side: string; shares: number; at: number; detail: string | null }>;

  const already = (f: AccountFill) =>
    booked.some(
      (b) =>
        b.tokenId === f.tokenId &&
        b.side === f.side &&
        Math.abs(b.shares - f.shares) < 0.05 &&
        Math.abs(b.at - f.at) < 180_000,
    ) ||
    booked.some((b) => (b.detail ?? '').includes(f.tx.slice(0, 12)));

  console.log('fetching account TRADE activity…');
  const walk = await v2Walk<V2Activity, ReturnType<typeof fromV2Activity>>(
    getJson,
    'activity',
    { user: bot.funder, type: 'TRADE', limit: 500 },
    {
      maxPages: 40,
      stop: (page) => (page[page.length - 1]?.timestamp ?? 0) < FROM / 1000 - 600,
      map: fromV2Activity,
    },
  );
  const fills: AccountFill[] = [];
  for (const a of walk.rows) {
    if (a.type !== 'TRADE' || !a.asset || (a.side !== 'BUY' && a.side !== 'SELL')) continue;
    const at = a.timestamp * 1000;
    if (at < FROM) continue;
    const price = a.price;
    const shares = a.size;
    const usdc = a.usdcSize;
    const fee = Math.abs(usdc - shares * price);
    fills.push({
      side: a.side,
      tokenId: a.asset,
      conditionId: a.conditionId,
      shares,
      price,
      usdc,
      fee,
      at,
      title: a.title,
      outcome: a.outcome,
      eventSlug: a.eventSlug,
      tx: a.transactionHash,
    });
  }
  fills.sort((a, b) => a.at - b.at || a.tx.localeCompare(b.tx));
  const missed = fills.filter((f) => !already(f));
  console.log(`account fills in window: ${fills.length} · missing from book: ${missed.length}`);

  // Attribute to the target whose fill of the same outcome is closest before
  // (or just after) the account fill. Deferred entries fire minutes later.
  const attrCache = new Map<string, Array<{ wallet: string; at: number; usd: number }>>();
  async function targetHits(tokenId: string, side: string, at: number): Promise<Array<{ wallet: string; at: number; usd: number }>> {
    const key = `${tokenId}|${side}`;
    let list = attrCache.get(key);
    if (!list) {
      list = [];
      const since = Math.floor((at - ATTR_BEFORE_MS) / 1000);
      await mapLimit(targets, 2, async (wallet) => {
        const tw = await v2Walk<V2Trade, ReturnType<typeof fromV2Trade>>(
          getJson,
          'trades',
          { user: wallet, limit: 200, taker_only: false, start: since },
          {
            maxPages: 5,
            stop: (page) => (page[page.length - 1]?.timestamp ?? 0) < since,
            map: fromV2Trade,
          },
        );
        for (const r of tw.rows) {
          if (r.asset !== tokenId || r.side !== side) continue;
          list!.push({ wallet, at: r.timestamp * 1000, usd: r.size * r.price });
        }
      });
      attrCache.set(key, list);
    }
    return list.filter((h) => h.at >= at - ATTR_BEFORE_MS && h.at <= at + ATTR_AFTER_MS);
  }

  const planned: Array<AccountFill & { sourceWallet: string; metaTitle: string; metaOutcome: string; metaSlug: string; metaCondition: string }> =
    [];
  for (const f of missed) {
    const hits = await targetHits(f.tokenId, f.side, f.at);
    hits.sort((a, b) => Math.abs(a.at - f.at) - Math.abs(b.at - f.at));
    const sourceWallet = hits[0]?.wallet ?? '';
    let metaTitle = f.title;
    let metaOutcome = f.outcome;
    let metaSlug = f.eventSlug;
    let metaCondition = f.conditionId;
    try {
      const m = await fetchMarketByTokenId(f.tokenId);
      if (m) {
        metaTitle = m.question || metaTitle;
        metaOutcome = m.outcome || metaOutcome;
        metaSlug = m.eventSlug || metaSlug;
        metaCondition = m.conditionId || metaCondition;
      }
    } catch {
      /* activity row is enough */
    }
    planned.push({ ...f, sourceWallet, metaTitle, metaOutcome, metaSlug, metaCondition });
    const who = sourceWallet ? sourceWallet.slice(0, 10) : '(no target match)';
    const feeNote = f.fee > 0 ? ` · fee $${f.fee.toFixed(3)}` : '';
    console.log(
      `  ${f.side.padEnd(4)} ${new Date(f.at).toISOString()}  $${f.usdc.toFixed(2).padStart(7)}  ${f.shares.toFixed(2).padStart(7)} sh @ ${(f.price * 100).toFixed(1)}¢${feeNote}  ${who}  ${metaOutcome} · ${metaTitle.slice(0, 48)}`,
    );
  }

  if (!APPLY) {
    console.log('\nNothing written. Stop the bot, back up data/poly-bot.db*, then re-run with --apply.');
    db.close();
    store.close();
    return;
  }

  const insert = db.prepare(
    `INSERT INTO copy_positions
       (bot, token_id, condition_id, outcome, title, event_slug, source_wallet, side,
        source_price, fill_price, usd, shares, paper, status, order_id, detail, created_at, fee)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'filled', NULL, ?, ?, ?)`,
  );
  const claim = db.prepare(
    `INSERT OR IGNORE INTO copy_entered (bot, token_id, condition_id, outcome, paper, entered_at, source_wallet)
     SELECT ?, ?, ?, ?, 0, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM copy_entered WHERE bot = ? AND token_id = ? AND paper = 0 AND source_wallet = '')`,
  );
  const setMeta = db.prepare(`INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`);

  db.transaction(() => {
    for (const f of planned) {
      // Buys: account paid usdc (= notional + fee). Sells: usdc is proceeds after fee.
      const usd = f.side === 'BUY' ? f.usdc : f.usdc;
      const detail =
        `gap replay · account ${f.side.toLowerCase()} · tx ${f.tx.slice(0, 12)}…` +
        (f.fee > 0 ? ` · fee $${f.fee.toFixed(3)}` : '');
      insert.run(
        BOT,
        f.tokenId,
        f.metaCondition,
        f.metaOutcome,
        f.metaTitle,
        f.metaSlug,
        f.sourceWallet,
        f.side,
        f.price,
        f.price,
        usd,
        f.shares,
        detail,
        f.at,
        f.fee,
      );
      if (f.side === 'BUY' && f.sourceWallet) {
        claim.run(BOT, f.tokenId, f.metaCondition, f.metaOutcome, f.at, f.sourceWallet, BOT, f.tokenId);
      } else if (f.side === 'BUY') {
        claim.run(BOT, f.tokenId, f.metaCondition, f.metaOutcome, f.at, '', BOT, f.tokenId);
      }
    }
    db.exec('DELETE FROM copy_book');
    const max = (db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM copy_positions').get() as { m: number }).m;
    setMeta.run(RESYNC_CURSOR_KEY, String(max + 1));
  })();

  db.close();
  store.close();
  console.log(`\nWritten ${planned.length} row(s). Next start rebuilds the position roll-up and re-sends history to the dashboard.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
