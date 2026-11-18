/**
 * Book the paper copies missed between a database backup and the chain feed
 * coming back on the restored host.
 *
 * Paper fills are not on Polymarket. The targets' fills are. This walks those
 * fills through the same gates the copier uses (size window, scope, price cap,
 * one entry per outcome, slippage, bankroll) and inserts the buys it would
 * have taken. The price is the measured copy price: the first taker trade on
 * that outcome at least LATENCY_S seconds later, over a 60s tape. A quiet
 * market with nothing on the tape takes that wallet's median measured slip,
 * and a wallet with no measurement takes the target's own price.
 *
 * Sells are not replayed. Automatic paper bots hold to resolution
 * (EXIT_MODE=manual), so a target's sell never becomes a row.
 *
 *   npx tsx src/scripts/replay-paper-gap.ts                 dry run
 *   npx tsx src/scripts/replay-paper-gap.ts --apply         writes (stop the bot first)
 *
 * Defaults are this restore: backup poly-backup-2026-11-12_0910, feed up
 * 11:36:07 UTC (20:36:07 JST).
 *
 *   --bots=1070,1071,...   replay only these paper bots (default: every active one)
 *   --feed-up              the feed ran through the gap and only those bots were
 *                          off, so a deferred entry is bought when its window
 *                          opened even if kickoff fell inside the gap
 *
 * The frozen twins (module flag 'true' from the 2026-11-12 migration):
 *   --from=2026-11-12T11:36:07Z --until=2026-11-14T23:48:18Z --feed-up --bots=1067,...
 */
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { mapLimit } from '../concurrency.js';
import { autoBotConfig, copyScopeOf, gatesFor, inCopyScope, loadConfig, type CopyBotConfig } from '../config.js';
import { blocksGap, copyAsk, deferFate, nextCommitted, parseBotList, slipRejects, type TapeTrade } from '../copy/gap-replay.js';
import { DEFER_MAX_DROP_CENTS, SLIP_EPSILON_CENTS, feeOn, planEntry, type MarketMeta } from '../copy/copier.js';
import { RESYNC_CURSOR_KEY } from '../dashboard.js';
import { fromV2Trade, v2Walk, type V2Trade } from '../dataapi.js';
import { fetchEventBySlug } from '../polymarket.js';
import type { AutoBotRow } from '../store.js';

const APPLY = process.argv.includes('--apply');
const LATENCY_S = 3;
const SLIP_WINDOW_S = 60;
const GRACE_MS = 10 * 60_000;
const GAP_FROM = Date.parse(flag('from') ?? '2026-11-12T09:10:46.771Z');
const GAP_UNTIL = Date.parse(flag('until') ?? '2026-11-12T11:36:07.000Z');
const DB_PATH = flag('db') ?? './data/poly-bot.db';
const FEED_UP = process.argv.includes('--feed-up');
const ONLY_BOTS = parseBotList(flag('bots'));

function flag(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

interface SrcFill {
  wallet: string;
  tokenId: string;
  conditionId: string;
  side: string;
  price: number;
  shares: number;
  usd: number;
  at: number;
  title: string;
  outcome: string;
  eventSlug: string;
  tx: string;
}

interface Booked {
  bot: CopyBotConfig;
  fill: SrcFill;
  meta: MarketMeta;
  price: number;
  cost: number;
  shares: number;
  fee: number;
  at: number;
  how: string;
  slipCents: number;
  /** A post-start buy of this outcome that the gap fill would have blocked. */
  dropLiveId: number | null;
  dropLiveUsd: number;
}

async function getJson(url: string): Promise<unknown> {
  let last = 'no response';
  for (let i = 0; i < 8; i++) {
    const res = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'poly-bot/1.0' },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) return res.json();
    last = `${res.status}`;
    if (res.status !== 429 && res.status < 500) throw new Error(`${res.status} ${url.split('?')[0]}`);
    const retryAfter = Number(res.headers.get('retry-after'));
    const wait = Math.max(Number.isFinite(retryAfter) ? retryAfter * 1000 : 0, 1000 * 2 ** i);
    await new Promise((r) => setTimeout(r, Math.min(wait, 30_000)));
  }
  throw new Error(`${last} ${url.split('?')[0]}`);
}

async function main(): Promise<void> {
  if (!Number.isFinite(GAP_FROM) || !Number.isFinite(GAP_UNTIL) || GAP_UNTIL <= GAP_FROM) {
    throw new Error('bad --from / --until');
  }
  const cfg = loadConfig();
  const db = new Database(DB_PATH, { readonly: !APPLY, fileMustExist: true });
  const now = Date.now();

  const autos = db
    .prepare(
      `SELECT id, category, wallet, label, min_copy_usd AS minCopyUsd, max_slippage_cents AS maxSlippageCents,
              status, reason, created_at AS createdAt, updated_at AS updatedAt
         FROM auto_bots ORDER BY id`,
    )
    .all() as AutoBotRow[];
  const bots = autos.filter((a) => a.status === 'active').map((a) => autoBotConfig(a));
  const envPaper = cfg.copyBots.filter((b) => b.paper && b.enabled);
  for (const b of envPaper) bots.push(b);
  if (ONLY_BOTS) {
    const missing = [...ONLY_BOTS].filter((id) => !bots.some((b) => b.id === id));
    if (missing.length > 0) throw new Error(`--bots: ${missing.join(', ')} not an active paper bot`);
    bots.splice(0, bots.length, ...bots.filter((b) => ONLY_BOTS.has(b.id)));
  }

  const deferMs = bots[0]?.deferUntilStartMs ?? 0;
  console.log(
    `${APPLY ? 'APPLY' : 'DRY RUN'}  gap ${new Date(GAP_FROM).toISOString()} → ${new Date(GAP_UNTIL).toISOString()}`,
  );
  console.log(
    `paper bots ${bots.length}${ONLY_BOTS ? ' (--bots)' : ' (paused/retired autos left out)'} · defer ${deferMs}ms · latency ${LATENCY_S}s` +
      `${FEED_UP ? ' · feed up through the gap' : ''}`,
  );
  if (bots.length === 0) return;

  const windowMs = Math.max(...bots.map((b) => b.minCopyWindowMs));
  const sinceSec = Math.floor((GAP_FROM - windowMs) / 1000);
  const wallets = [...new Set(bots.flatMap((b) => b.wallets.map((w) => w.toLowerCase())))];
  console.log(`fetching ${wallets.length} wallets from ${new Date(sinceSec * 1000).toISOString()}…`);

  const byWallet = new Map<string, SrcFill[]>();
  let truncated = 0;
  let fetched = 0;
  await mapLimit(wallets, 2, async (wallet) => {
    const walk = await v2Walk<V2Trade, SrcFill>(
      getJson,
      'trades',
      { user: wallet, limit: 1000, taker_only: false, start: sinceSec },
      {
        maxPages: 20,
        stop: (page) => (page[page.length - 1]?.timestamp ?? 0) < sinceSec,
        map: (r) => {
          const t = fromV2Trade(r);
          const at = t.timestamp < 1e12 ? t.timestamp * 1000 : t.timestamp;
          return {
            wallet,
            tokenId: t.asset,
            conditionId: t.conditionId,
            side: t.side,
            price: t.price,
            shares: t.size,
            usd: t.size * t.price,
            at,
            title: t.title,
            outcome: t.outcome,
            eventSlug: t.eventSlug,
            tx: t.transactionHash,
          };
        },
      },
    );
    if (!walk.exhausted) {
      const oldest = walk.rows[walk.rows.length - 1]?.at ?? Number.POSITIVE_INFINITY;
      if (oldest > sinceSec * 1000) truncated++;
    }
    const seen = new Set<string>();
    const rows: SrcFill[] = [];
    for (const row of walk.rows) {
      if (row.at < sinceSec * 1000 || row.at >= GAP_UNTIL) continue;
      const key = `${row.tx}|${row.tokenId}|${row.side}|${row.price}|${row.shares}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
    }
    rows.sort((a, b) => a.at - b.at || a.tx.localeCompare(b.tx));
    byWallet.set(wallet, rows);
    fetched++;
    if (fetched % 20 === 0 || fetched === wallets.length) console.log(`  wallets ${fetched}/${wallets.length}`);
  });
  const gapFills = [...byWallet.values()].reduce((n, rows) => n + rows.filter((r) => r.at >= GAP_FROM).length, 0);
  console.log(`target fills in the gap: ${gapFills}${truncated ? ` · ${truncated} wallet(s) truncated` : ''}`);

  const reasons = new Map<string, number>();
  const bump = (k: string) => reasons.set(k, (reasons.get(k) ?? 0) + 1);
  const priorBuy = db.prepare(
    `SELECT 1 FROM copy_positions
      WHERE bot = ? AND token_id = ? AND paper = 1 AND side = 'BUY' AND status = 'filled'
        AND lower(source_wallet) = ? AND created_at < ?`,
  );
  const gapRow = db.prepare(
    `SELECT 1 FROM copy_positions
      WHERE bot = ? AND token_id = ? AND paper = 1 AND side = 'BUY' AND status = 'filled'
        AND lower(source_wallet) = ? AND detail LIKE 'gap replay%'`,
  );
  const liveBuy = db.prepare(
    `SELECT id, usd FROM copy_positions
      WHERE bot = ? AND token_id = ? AND paper = 1 AND side = 'BUY' AND status = 'filled'
        AND lower(source_wallet) = ? AND created_at >= ? AND detail NOT LIKE 'gap replay%'
      ORDER BY created_at LIMIT 1`,
  );
  const liveSell = db.prepare(
    `SELECT 1 FROM copy_positions
      WHERE bot = ? AND token_id = ? AND paper = 1 AND side = 'SELL' AND status = 'filled'
        AND created_at >= ?`,
  );
  const eventRow = db.prepare(
    `SELECT is_esports, is_sport, is_weather, fetched_at FROM event_cache WHERE slug = ?`,
  );

  const metas = new Map<string, MarketMeta | null>();
  const opposites = new Map<string, string | undefined>();

  async function marketOf(fill: SrcFill): Promise<MarketMeta | null> {
    const hit = metas.get(fill.tokenId);
    if (hit !== undefined) return hit;
    let meta: MarketMeta | null = null;
    try {
      let raw: Record<string, unknown> | undefined;
      for (const closed of [false, true]) {
        const rows = (await getJson(
          `https://gamma-api.polymarket.com/markets?clob_token_ids=${encodeURIComponent(fill.tokenId)}${closed ? '&closed=true' : ''}`,
        )) as Array<Record<string, unknown>>;
        const row = Array.isArray(rows) ? rows[0] : undefined;
        if (row && typeof row.conditionId === 'string' && row.conditionId) {
          raw = row;
          break;
        }
      }
      const market = raw
        ? (() => {
            let outcome = '';
            let other: string | undefined;
            try {
              const ids = JSON.parse(String(raw.clobTokenIds ?? '[]')) as string[];
              const names = JSON.parse(String(raw.outcomes ?? '[]')) as string[];
              const index = ids.indexOf(fill.tokenId);
              if (index >= 0 && names[index]) outcome = names[index];
              other = ids.find((id) => id !== fill.tokenId);
            } catch {
              other = undefined;
            }
            opposites.set(fill.tokenId, other);
            const start = String(raw.gameStartTime ?? '').replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
            const fee = raw.feeSchedule as { rate?: number; exponent?: number } | undefined;
            return {
              conditionId: String(raw.conditionId),
              question: String(raw.question ?? ''),
              outcome,
              eventSlug: (raw.events as Array<{ slug?: string }> | undefined)?.[0]?.slug ?? '',
              gameStartMs: Date.parse(start) || 0,
              endMs: Date.parse(String(raw.endDate ?? '')) || 0,
              takerFeeRate: raw.feesEnabled ? Number(fee?.rate ?? 0) || 0 : 0,
              takerFeeExponent: Number(fee?.exponent ?? 1) || 1,
            };
          })()
        : null;
      if (market) {
        const slug = fill.eventSlug || market.eventSlug;
        const cached = slug
          ? (eventRow.get(slug) as { is_esports: number; is_sport: number; is_weather: number; fetched_at: number } | undefined)
          : undefined;
        const fresh = cached && now - cached.fetched_at < 14 * 86_400_000;
        let isEsports = false;
        let isSport = false;
        let isWeather = false;
        if (fresh && cached) {
          isEsports = cached.is_esports === 1;
          isSport = cached.is_sport === 1;
          isWeather = cached.is_weather === 1;
        } else if (slug) {
          const event = await fetchEventBySlug(slug);
          const tags = (event?.tags ?? []).map((t) => (t.slug ?? '').toLowerCase()).filter(Boolean);
          isEsports = tags.some((t) => cfg.esportsTagSlugs.has(t));
          isSport = !isEsports && tags.some((t) => cfg.sportsTagSlugs.has(t));
          isWeather = !isEsports && !isSport && tags.some((t) => cfg.weatherTagSlugs.has(t));
        }
        meta = {
          conditionId: market.conditionId,
          outcome: market.outcome || fill.outcome,
          title: market.question || fill.title,
          eventSlug: slug,
          isEsports,
          isSport,
          isWeather,
          gameStartMs: market.gameStartMs,
          endMs: market.endMs,
          takerFeeRate: market.takerFeeRate,
          takerFeeExponent: market.takerFeeExponent,
        };
      }
    } catch (err) {
      console.warn(`market ${fill.tokenId.slice(0, 12)}… ${err instanceof Error ? err.message : err}`);
      meta = null;
    }
    metas.set(fill.tokenId, meta);
    return meta;
  }

  interface Candidate {
    bot: CopyBotConfig;
    fill: SrcFill;
    meta: MarketMeta;
    readyAt: number;
    queue: boolean;
  }
  const candidates: Candidate[] = [];
  const queued: Candidate[] = [];

  for (const bot of bots) {
    const recent = new Map<string, { usd: number; at: number }>();
    const queuedKey = new Set<string>();
    const rows = bot.wallets.flatMap((w) => byWallet.get(w.toLowerCase()) ?? []);
    rows.sort((a, b) => a.at - b.at || a.tx.localeCompare(b.tx));
    for (const fill of rows) {
      if (fill.side !== 'BUY' || !(fill.usd > 0) || !(fill.price > 0)) continue;
      const gates = gatesFor(bot, fill.wallet);
      const key = `${fill.wallet}|${fill.tokenId}`;
      const prior = recent.get(key);
      const committed = nextCommitted(prior, fill.at, fill.usd, bot.minCopyWindowMs);
      recent.set(key, { usd: committed, at: fill.at });
      if (fill.at < GAP_FROM) continue;

      if (fill.price > gates.maxBuyPrice) {
        bump('price cap');
        continue;
      }
      if (gates.minCopyUsd > 0 && committed < gates.minCopyUsd) {
        bump('below min size');
        continue;
      }
      if (bot.takerOnly) {
        bump('taker-only bot (not replayed)');
        continue;
      }
      const meta = await marketOf(fill);
      if (!meta) {
        bump('no market');
        continue;
      }
      const scope = bot.scope ?? copyScopeOf(cfg.marketScope);
      if (!inCopyScope(scope, meta)) {
        bump('out of scope');
        continue;
      }
      if (bot.maxDaysToEnd > 0 && !meta.endMs) {
        bump('no end date');
        continue;
      }
      // Counted from when the copy would be bought, as the copier counts it
      // since 2026-11-05: kickoff minus the defer for a deferred entry.
      const buyAt = Math.max(fill.at, meta.gameStartMs > 0 && bot.deferUntilStartMs > 0 ? meta.gameStartMs - bot.deferUntilStartMs : 0);
      if (bot.maxDaysToEnd > 0 && meta.endMs && meta.endMs - buyAt > bot.maxDaysToEnd * 86_400_000) {
        bump('ends too late');
        continue;
      }
      const enteredBefore = priorBuy.get(bot.id, fill.tokenId, fill.wallet, GAP_FROM) !== undefined;
      const replayed = gapRow.get(bot.id, fill.tokenId, fill.wallet) !== undefined;
      if (blocksGap(enteredBefore, replayed)) {
        bump('already entered');
        continue;
      }
      const fate = deferFate({
        at: fill.at,
        gameStartMs: meta.gameStartMs,
        deferMs: bot.deferUntilStartMs,
        downUntil: GAP_UNTIL,
        now,
        graceMs: GRACE_MS,
        feedUp: FEED_UP,
      });
      if (fate.fate === 'drop') {
        bump('deferred, kickoff passed while down');
        continue;
      }
      const row: Candidate = { bot, fill, meta, readyAt: fate.readyAt, queue: fate.fate === 'queue' };
      if (row.queue) {
        if (queuedKey.has(key)) {
          bump('already entered');
          continue;
        }
        queuedKey.add(key);
        queued.push(row);
      } else candidates.push(row);
    }
  }

  console.log(`qualifying ${candidates.length} buy(s), ${queued.length} still deferred · pricing the tape…`);

  const tapes = new Map<string, TapeTrade[]>();
  const need = new Map<string, number>();
  for (const c of candidates) {
    const ts = Math.floor(c.readyAt / 1000);
    const prev = need.get(c.meta.conditionId);
    if (prev === undefined || ts < prev) need.set(c.meta.conditionId, ts);
  }
  await mapLimit([...need.entries()], 2, async ([conditionId, earliest]) => {
    try {
      const walk = await v2Walk<V2Trade, TapeTrade>(
        getJson,
        'trades',
        { condition: conditionId, taker_only: true, limit: 1000 },
        {
          maxPages: 30,
          stop: (page) => (page[page.length - 1]?.timestamp ?? 0) < earliest,
          map: (r) => ({ asset: r.token_id, side: r.side, price: Number(r.price), timestamp: r.timestamp }),
        },
      );
      tapes.set(conditionId, walk.rows);
    } catch (err) {
      console.warn(`tape ${conditionId.slice(0, 10)}… ${err instanceof Error ? err.message : err}`);
      tapes.set(conditionId, []);
    }
  });

  const measuredByWallet = new Map<string, number[]>();
  const asks = new Map<Candidate, number | null>();
  for (const c of candidates) {
    const atSec = Math.floor(c.readyAt / 1000);
    const window = (tapes.get(c.meta.conditionId) ?? []).filter(
      (t) => t.timestamp >= atSec && t.timestamp <= atSec + LATENCY_S + SLIP_WINDOW_S,
    );
    const ask = copyAsk(window, c.fill.tokenId, opposites.get(c.fill.tokenId), atSec, LATENCY_S);
    asks.set(c, ask);
    if (ask !== null) {
      const list = measuredByWallet.get(c.fill.wallet) ?? [];
      list.push((ask - c.fill.price) * 100);
      measuredByWallet.set(c.fill.wallet, list);
    }
  }
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
  };

  const spentAfter = db.prepare(
    `SELECT bot,
            COALESCE(SUM(CASE WHEN side = 'BUY' THEN usd ELSE 0 END), 0) AS bought,
            COALESCE(SUM(CASE WHEN side <> 'BUY' THEN usd ELSE 0 END), 0) AS sold
       FROM copy_positions
      WHERE paper = 1 AND status = 'filled' AND created_at >= ?
      GROUP BY bot`,
  ).all(GAP_FROM) as Array<{ bot: number; bought: number; sold: number }>;
  const flow = new Map(spentAfter.map((r) => [r.bot, r]));
  const balRow = db.prepare(`SELECT v FROM meta WHERE k = ?`);
  const cash = new Map<number, number>();
  for (const bot of bots) {
    const row = balRow.get(`paper_balance_${bot.id}`) as { v: string } | undefined;
    const current = row ? Number(row.v) : bot.paperStartBalance;
    const f = flow.get(bot.id);
    cash.set(bot.id, current + (f?.bought ?? 0) - (f?.sold ?? 0));
  }

  const booked: Booked[] = [];
  const taken = new Set<string>();
  for (const c of candidates) {
    const gates = gatesFor(c.bot, c.fill.wallet);
    const claim = `${c.bot.id}|${c.fill.wallet}|${c.fill.tokenId}`;
    if (taken.has(claim)) {
      bump('already entered');
      continue;
    }
    const ask = asks.get(c) ?? null;
    const med = measuredByWallet.get(c.fill.wallet);
    const how = ask !== null ? 'tape' : med && med.length > 0 ? 'median' : 'at their price';
    const slip = ask !== null ? (ask - c.fill.price) * 100 : med && med.length > 0 ? median(med) : 0;
    const price = Math.min(0.999, Math.max(0.001, ask !== null ? ask : c.fill.price + slip / 100));
    const slipCents = (price - c.fill.price) * 100;
    if (slipRejects(slipCents, gates.maxSlippageCents)) {
      bump('slippage');
      continue;
    }
    if (c.queue === false && c.readyAt !== c.fill.at && -slipCents > DEFER_MAX_DROP_CENTS + SLIP_EPSILON_CENTS) {
      bump('deferred price fell');
      continue;
    }
    if (price > gates.maxBuyPrice) {
      bump('book over max price');
      continue;
    }
    const plan = planEntry(gates.sizeUsd, gates.sizeMode, Math.min(price, gates.maxBuyPrice), null);
    const cost = plan.cost;
    const closed = liveSell.get(c.bot.id, c.fill.tokenId, GAP_FROM) !== undefined;
    if (closed) {
      taken.add(claim);
      bump('kept the live entry (already settled)');
      continue;
    }
    const have = cash.get(c.bot.id) ?? 0;
    if (have + 1e-9 < cost) {
      bump('bankroll');
      continue;
    }
    cash.set(c.bot.id, have - cost);
    taken.add(claim);
    const sharesGross = cost / price;
    const fee = feeOn(c.meta, sharesGross, price);
    const shares = sharesGross - fee / price;
    const live = liveBuy.get(c.bot.id, c.fill.tokenId, c.fill.wallet, GAP_FROM) as { id: number; usd: number } | undefined;
    booked.push({
      bot: c.bot,
      fill: c.fill,
      meta: c.meta,
      price,
      cost,
      shares,
      fee,
      at: c.readyAt + LATENCY_S * 1000,
      how,
      slipCents,
      dropLiveId: live?.id ?? null,
      dropLiveUsd: live?.usd ?? 0,
    });
  }

  const usd = booked.reduce((s, b) => s + b.cost, 0);
  const replaced = booked.filter((b) => b.dropLiveId !== null).length;
  console.log(`\nbook ${booked.length} paper buy(s) · $${usd.toFixed(2)} · ${replaced} replace a live re-entry · ${queued.length} deferred`);
  const byBot = new Map<number, { n: number; usd: number; label: string }>();
  for (const b of booked) {
    const row = byBot.get(b.bot.id) ?? { n: 0, usd: 0, label: b.bot.label };
    row.n++;
    row.usd += b.cost;
    byBot.set(b.bot.id, row);
  }
  for (const [id, row] of [...byBot.entries()].sort((a, b) => a[0] - b[0])) {
    console.log(`  ${String(id).padStart(5)}  ${row.n.toString().padStart(3)}  $${row.usd.toFixed(2).padStart(7)}  ${row.label}`);
  }
  console.log('skipped:');
  for (const [k, n] of [...reasons.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(5)}  ${k}`);
  const hows = new Map<string, number>();
  for (const b of booked) hows.set(b.how, (hows.get(b.how) ?? 0) + 1);
  console.log('prices: ' + [...hows.entries()].map(([k, n]) => `${n} ${k}`).join(' · '));

  if (!APPLY) {
    console.log('\nNothing written. Stop the bot, then re-run with --apply.');
    db.close();
    return;
  }

  const insert = db.prepare(
    `INSERT INTO copy_positions
       (bot, token_id, condition_id, outcome, title, event_slug, source_wallet, side,
        source_price, fill_price, usd, shares, paper, status, order_id, detail, created_at, fee)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'BUY', ?, ?, ?, ?, 1, 'filled', NULL, ?, ?, ?)`,
  );
  const claim = db.prepare(
    `INSERT OR IGNORE INTO copy_entered (bot, token_id, condition_id, outcome, paper, entered_at, source_wallet)
     SELECT ?, ?, ?, ?, 1, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM copy_entered WHERE bot = ? AND token_id = ? AND paper = 1 AND source_wallet = '')`,
  );
  const moveClaim = db.prepare(
    `UPDATE copy_entered SET entered_at = ?
      WHERE bot = ? AND token_id = ? AND paper = 1 AND source_wallet = ? AND entered_at > ?`,
  );
  const dropLive = db.prepare(`DELETE FROM copy_positions WHERE id = ?`);
  const setBal = db.prepare(
    `INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
  );
  const putDeferred = db.prepare(
    `INSERT INTO copy_deferred (bot, defer_key, entry, ready_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(bot, defer_key) DO UPDATE SET entry = excluded.entry, ready_at = excluded.ready_at`,
  );

  const refund = new Map<number, number>();
  db.transaction(() => {
    for (const b of booked) {
      if (b.dropLiveId !== null) {
        dropLive.run(b.dropLiveId);
        refund.set(b.bot.id, (refund.get(b.bot.id) ?? 0) + b.dropLiveUsd);
      }
      const detail =
        `gap replay · paper ${b.bot.sizeMode === 'share' ? 'limit' : 'market'} · ${b.how} ` +
        `· slip ${b.slipCents.toFixed(1)}¢ · fee $${b.fee.toFixed(3)}`;
      insert.run(
        b.bot.id,
        b.fill.tokenId,
        b.meta.conditionId,
        b.meta.outcome,
        b.meta.title,
        b.meta.eventSlug,
        b.fill.wallet,
        b.fill.price,
        b.price,
        b.cost,
        b.shares,
        detail,
        b.at,
        b.fee,
      );
      claim.run(
        b.bot.id,
        b.fill.tokenId,
        b.meta.conditionId,
        b.meta.outcome,
        b.at,
        b.fill.wallet,
        b.bot.id,
        b.fill.tokenId,
      );
      moveClaim.run(b.at, b.bot.id, b.fill.tokenId, b.fill.wallet, b.at);
    }
    for (const q of queued) {
      const signal = {
        wallet: q.fill.wallet,
        side: 'BUY',
        tokenId: q.fill.tokenId,
        shares: q.fill.shares,
        usd: q.fill.usd,
        price: q.fill.price,
        isMaker: false,
        txHash: q.fill.tx,
        blockNumber: '0',
        logIndex: 0,
        seenAt: q.fill.at,
      };
      const key = `${q.fill.wallet}|${q.fill.tokenId}`;
      putDeferred.run(q.bot.id, key, JSON.stringify({ signal, market: q.meta, queuedAt: q.fill.at, readyAt: q.readyAt }), q.readyAt);
    }
    for (const bot of bots) {
      const spent = booked.filter((b) => b.bot.id === bot.id).reduce((s, b) => s + b.cost, 0);
      const back = refund.get(bot.id) ?? 0;
      if (spent === 0 && back === 0) continue;
      const row = balRow.get(`paper_balance_${bot.id}`) as { v: string } | undefined;
      const current = row ? Number(row.v) : bot.paperStartBalance;
      setBal.run(`paper_balance_${bot.id}`, String(current - spent + back));
    }
    db.exec('DELETE FROM copy_book');
    const max = (db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM copy_positions').get() as { m: number }).m;
    setBal.run(RESYNC_CURSOR_KEY, String(max + 1));
  })();
  db.close();
  console.log('\nWritten. The next start rebuilds the position roll-up and re-sends history to the dashboard.');
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
