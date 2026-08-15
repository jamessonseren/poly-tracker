/**
 * Offline self-test for the parts that are hard to trigger on demand against
 * live data: fill merging, consensus matching, and the banner de-duplication.
 *
 * No network, no Telegram - uses a throwaway sqlite file.
 *
 *   npm run selftest
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FillAggregator, isKnownOutcomeIndex, tradeKey } from '../aggregator.js';
import { CommandListener, type ModuleState } from '../commands.js';
import type { Config } from '../config.js';
import { NO_CONSENSUS, ordinal, renderAlert, renderProvisionalAlert } from '../format.js';
import { findConsensus, isGenericOutcome } from '../overlap.js';
import { Store } from '../store.js';
import { configureTimezone, formatDateTime, isValidTimeZone } from '../time.js';
import { PaperLedger } from '../copy/ledger.js';
import { Copier } from '../copy/copier.js';
import { type CopySignal, toSignal } from '../copy/onchain.js';
import { alertCutoffMs } from '../tracker.js';
import type { EventInfo, PositionEvent, RawTrade, Side, TrackedEntry } from '../types.js';

const WALLET_A = '0xaaaa000000000000000000000000000000000001';
const WALLET_B = '0xbbbb000000000000000000000000000000000002';
const WALLET_C = '0xcccc000000000000000000000000000000000003';
const CONDITION = '0xcond0000000000000000000000000000000000000000000000000000000000ff';

const cfg: Config = {
  telegramBotToken: 'x',
  telegramChatId: 'x',
  targetWallets: [WALLET_A, WALLET_B, WALLET_C],
  walletAliases: new Map([
    [WALLET_A, 'Whale-A'],
    [WALLET_B, 'Whale-B'],
    [WALLET_C, 'Whale-C'],
  ]),
  esportsOnly: true,
  esportsTagSlugs: new Set(['esports']),
  minTradeUsd: 50,
  maxBuyPrice: 0.95,
  consensusScope: 'event',
  trackSells: true,
  fastAlerts: true,
  copyWallets: [WALLET_C],
  copySizeUsd: 1,
  minCopyUsd: 0,
  copyMaxOpenPositions: 5,
  copyDailySpendLimitUsd: 5,
  copyMaxSlippageCents: 5,
  copyPaper: true,
  paperStartBalance: 100,
  logDir: './logs',
  copyExitMode: 'manual',
  copySignatureType: 1,
  polygonRpcUrl: 'https://polygon-bor-rpc.publicnode.com',
  telegramAdminIds: new Set<number>([1]),
  telegramAllowChannelCommands: true,
  pollIntervalMs: 10_000,
  aggregationWindowMs: 45_000,
  overlapWindowMs: 3_600_000,
  backfillOnStart: false,
  maxTradeAgeMs: 21_600_000,
  dbPath: '',
  logLevel: 'error',
  timezone: 'America/Sao_Paulo',
  tradesPageLimit: 100,
  dryRun: true,
};

configureTimezone(cfg.timezone);

let failures = 0;

function check(label: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ✅ ${label}`);
  } else {
    failures++;
    console.log(`  ❌ ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function makeTrade(over: Partial<RawTrade>): RawTrade {
  return {
    proxyWallet: WALLET_A,
    side: 'BUY',
    asset: 'asset-1',
    conditionId: CONDITION,
    size: 100,
    price: 0.4,
    timestamp: Math.floor(Date.now() / 1000),
    title: 'Will Gen.G win?',
    slug: 'will-geng-win',
    icon: '',
    eventSlug: 'lol-geng-t1-2026',
    outcome: 'Gen.G',
    outcomeIndex: 0,
    name: '',
    pseudonym: '',
    transactionHash: '0xtx1',
    ...over,
  };
}

const EVENT_INFO: EventInfo = {
  slug: 'lol-geng-t1-2026',
  title: 'LoL: Gen.G vs T1 - LCK Final',
  isEsports: true,
  disciplines: ['lol'],
};

function makeEvent(wallet: string, over: Partial<PositionEvent> = {}): PositionEvent {
  const size = over.size ?? 1000;
  const avgPrice = over.avgPrice ?? 0.42;
  return {
    key: `${wallet}|${CONDITION}|0|BUY`,
    wallet,
    side: 'BUY' as Side,
    conditionId: CONDITION,
    asset: 'asset-1',
    outcomeIndex: 0,
    outcome: 'Gen.G',
    title: 'Will Gen.G win?',
    eventSlug: 'lol-geng-t1-2026',
    eventTitle: 'LoL: Gen.G vs T1 - LCK Final',
    disciplines: ['lol'],
    size,
    avgPrice,
    usd: size * avgPrice,
    firstFillAt: Date.now(),
    lastFillAt: Date.now(),
    fillCount: 1,
    txHashes: ['0xtx1'],
    tradeKeys: [`k-${wallet}-${Math.round(size)}`],
    ...over,
  };
}

// ── 1. fill merging ─────────────────────────────────────────────────────

console.log('\nFill aggregation');
{
  const agg = new FillAggregator(45_000);
  const now = Math.floor(Date.now() / 1000);

  // One order that filled in three pieces at different prices.
  const fills = [
    makeTrade({ size: 100, price: 0.4, transactionHash: '0xtxA', timestamp: now }),
    makeTrade({ size: 300, price: 0.5, transactionHash: '0xtxB', timestamp: now }),
    makeTrade({ size: 100, price: 0.6, transactionHash: '0xtxB', timestamp: now }),
  ];
  for (const fill of fills) agg.add(fill, tradeKey(fill), EVENT_INFO);

  check('three fills produce one pending group', agg.pendingCount === 1, `got ${agg.pendingCount}`);
  check('nothing flushes before the window elapses', agg.flushReady().length === 0);

  const [merged] = agg.flushReady(Date.now() + 60_000);
  check('group flushes after the quiet window', merged !== undefined);
  if (merged) {
    check('sizes sum', merged.size === 500, `got ${merged.size}`);
    // (100*.4 + 300*.5 + 100*.6) / 500 = 250/500 = 0.5
    check('price is size-weighted, not a plain mean', Math.abs(merged.avgPrice - 0.5) < 1e-9, `got ${merged.avgPrice}`);
    check('notional sums', Math.abs(merged.usd - 250) < 1e-9, `got ${merged.usd}`);
    check('fill count preserved', merged.fillCount === 3, `got ${merged.fillCount}`);
    check('distinct tx hashes deduped', merged.txHashes.length === 2, `got ${merged.txHashes.length}`);
  }

  check('in-flight keys released after flush', !agg.isInFlight(tradeKey(fills[0]!)));

  // A steady drip keeps resetting the quiet timer, so there must be an upper
  // bound or the alert never fires while the wallet keeps buying.
  {
    const drip = new FillAggregator(30_000);
    const t0 = Date.now();
    let clock = t0;
    // A fill every 10s for 2 minutes: never 30s quiet, so only the hard cap
    // (3 x window = 90s) can release it.
    let released = 0;
    for (let i = 0; i < 12; i++) {
      const f = makeTrade({ size: 10, price: 0.5, timestamp: Math.floor(clock / 1000), transactionHash: `0xdrip${i}` });
      drip.add(f, tradeKey(f), EVENT_INFO);
      clock += 10_000;
      released += drip.flushReady(clock).length;
    }
    check('a continuous drip still gets released', released >= 1, `released ${released}`);
    check('and not once per fill', released <= 2, `released ${released}`);
  }

  // A different outcome on the same market must not merge into the same group.
  const other = makeTrade({ outcomeIndex: 1, outcome: 'T1', asset: 'asset-2' });
  const same = makeTrade({ size: 50 });
  agg.add(other, tradeKey(other), EVENT_INFO);
  agg.add(same, tradeKey(same), EVENT_INFO);
  check('different outcomes stay in separate groups', agg.pendingCount === 2, `got ${agg.pendingCount}`);
}

// ── 1a-ii. unresolved outcome index ─────────────────────────────────────
//
// Regression: the data API transiently reports outcomeIndex 999 on rows it has
// not finished resolving. Grouping by that index split one order across two
// alerts - a real Dota 2 buy of 1,124.67 shares went out as 978.16 + 146.51.

console.log('\nUnresolved outcome index (999)');
{
  const agg = new FillAggregator(45_000);
  const now = Math.floor(Date.now() / 1000);
  const ASSET = 'token-yandex-1';

  // Same order, same asset: some fills resolved, some not.
  const fills = [
    makeTrade({ asset: ASSET, outcome: 'Team Yandex', outcomeIndex: 0, size: 669.02, price: 0.4252, timestamp: now }),
    makeTrade({ asset: ASSET, outcome: 'Team Yandex', outcomeIndex: 0, size: 309.14, price: 0.43, timestamp: now }),
    makeTrade({ asset: ASSET, outcome: 'Team Yandex', outcomeIndex: 999, size: 146.51, price: 0.43, timestamp: now }),
  ];
  for (const f of fills) agg.add(f, tradeKey(f), { ...EVENT_INFO, slug: 'dota2-ty-liquid-2026' });

  check('unresolved fills join the same group', agg.pendingCount === 1, `got ${agg.pendingCount} groups`);

  const [merged] = agg.flushReady(Date.now() + 60_000);
  check('all fills merge into one alert', merged !== undefined && merged.fillCount === 3, `got ${merged?.fillCount}`);
  check(
    'full order size reported, not a fraction',
    merged !== undefined && Math.abs(merged.size - 1124.67) < 1e-6,
    `got ${merged?.size}`,
  );
  check('group heals to the real outcome index', merged?.outcomeIndex === 0, `got ${merged?.outcomeIndex}`);

  // A different outcome in the same market is a different token, so it must
  // still split - asset grouping must not over-merge.
  const other = makeTrade({ asset: 'token-liquid-2', outcome: 'Team Liquid', outcomeIndex: 1, size: 1534, price: 0.5 });
  const same = makeTrade({ asset: ASSET, outcome: 'Team Yandex', outcomeIndex: 0, size: 10, price: 0.43 });
  agg.add(other, tradeKey(other), EVENT_INFO);
  agg.add(same, tradeKey(same), EVENT_INFO);
  check('opposing outcome stays a separate group', agg.pendingCount === 2, `got ${agg.pendingCount}`);

  check('999 is not a valid index', !isKnownOutcomeIndex(999));
  check('0 and 1 are valid indices', isKnownOutcomeIndex(0) && isKnownOutcomeIndex(1));

  // An order that arrives entirely unresolved must still be repairable.
  const dir2 = mkdtempSync(join(tmpdir(), 'polybot-asset-'));
  const s2 = new Store(join(dir2, 'a.db'));
  try {
    check('asset mapping starts empty', s2.getAssetOutcome(ASSET) === undefined);
    s2.putAssetOutcome(ASSET, 0);
    check('asset mapping persists for later repair', s2.getAssetOutcome(ASSET) === 0);
  } finally {
    s2.close();
    rmSync(dir2, { recursive: true, force: true });
  }
}

// ── 1a-iii. two-stage alerting ──────────────────────────────────────────
//
// The merge debounce costs ~30s before anything reaches the channel. Stage one
// posts on the first fill; stage two edits that same message once the order
// settles - so the signal is immediate but still only one notification.

console.log('\nTwo-stage alerting');
{
  // Stands in for Telegram: records every call so the message count can be
  // asserted, which is the entire promise of this feature.
  class FakeTelegram {
    sends: string[] = [];
    edits: Array<{ id: number; text: string }> = [];
    private seq = 0;
    send(text: string): Promise<number | null> {
      this.sends.push(text);
      return Promise.resolve(++this.seq);
    }
    edit(id: number, text: string): Promise<boolean> {
      this.edits.push({ id, text });
      return Promise.resolve(true);
    }
  }

  const tg = new FakeTelegram();
  const agg = new FillAggregator(30_000);
  const live = new Map<string, { messageId: number; size: number }>();
  const now = Math.floor(Date.now() / 1000);

  // Mirrors Tracker.announcePending / dispatch without the network.
  const announce = async () => {
    for (const ev of agg.pendingSnapshot()) {
      const seen = live.get(ev.key);
      if (!seen) {
        if (ev.usd < cfg.minTradeUsd) continue;
        const id = await tg.send(renderProvisionalAlert(ev, cfg));
        if (id !== null) live.set(ev.key, { messageId: id, size: ev.size });
      } else if (Math.abs(ev.size - seen.size) > 1e-9) {
        await tg.edit(seen.messageId, renderProvisionalAlert(ev, cfg));
        seen.size = ev.size;
      }
    }
  };

  const f1 = makeTrade({ size: 400, price: 0.5, timestamp: now, transactionHash: '0xs1' });
  agg.add(f1, tradeKey(f1), EVENT_INFO);
  await announce();
  check('first fill posts immediately', tg.sends.length === 1, `sends=${tg.sends.length}`);
  check('the fast alert is marked as still filling', tg.sends[0]?.includes('still filling') === true);
  check('no edits yet', tg.edits.length === 0);

  // More of the same order lands on the next poll.
  const f2 = makeTrade({ size: 600, price: 0.55, timestamp: now + 5, transactionHash: '0xs2' });
  agg.add(f2, tradeKey(f2), EVENT_INFO);
  await announce();
  check('growth edits rather than re-sends', tg.sends.length === 1 && tg.edits.length === 1);
  check('the edit carries the larger size', tg.edits[0]?.text.includes('1,000') === true);

  // Nothing new: must not burn an API call.
  await announce();
  check('an unchanged group triggers no edit', tg.edits.length === 1);

  // Order settles -> final content replaces the provisional message.
  const [flushed] = agg.flushReady(Date.now() + 60_000);
  const posted = live.get(flushed!.key);
  const finalText = renderAlert(flushed!, NO_CONSENSUS, cfg, { holding: null, history: [] });
  if (posted) await tg.edit(posted.messageId, finalText);
  live.delete(flushed!.key);

  check('still exactly one message in the channel', tg.sends.length === 1, `sends=${tg.sends.length}`);
  check('final edit lands on the same message', tg.edits.at(-1)?.id === tg.sends.length);
  check('the filling marker is gone', tg.edits.at(-1)?.text.includes('still filling') === false);
  check('final text has the merged total', tg.edits.at(-1)?.text.includes('1,000') === true);
  check('live map is cleaned up', live.size === 0);

  // A group under MIN_TRADE_USD must stay silent until it grows past it.
  const tiny = new FillAggregator(30_000);
  const small = makeTrade({ size: 2, price: 0.5, timestamp: now, transactionHash: '0xtiny' });
  tiny.add(small, tradeKey(small), EVENT_INFO);
  const before = tg.sends.length;
  for (const ev of tiny.pendingSnapshot()) {
    if (ev.usd < cfg.minTradeUsd) continue;
    await tg.send(renderProvisionalAlert(ev, cfg));
  }
  check('a sub-threshold fill is not announced early', tg.sends.length === before);
}

// ── 1a-iv. on-chain signal decoding ─────────────────────────────────────
//
// Values taken from a real fill decoded off Polygon: 5338.97 shares for
// $907.62 (= $0.17), maker 0xb589…, taker 0x292f…. The side field describes
// the MAKER, so a wallet that was the taker traded the opposite way - get this
// backwards and every copied trade is reversed.

console.log('\nOn-chain signal decoding');
{
  const MAKER = '0xb589734f08a5b12a7b6f30b782a5deeace3f91e3';
  const TAKER = '0x292f242d62653d674ffbb5a0782f035069067fc2';
  const filled = {
    maker: MAKER,
    taker: TAKER,
    side: 0, // maker was BUYing
    tokenId: 238732093376040969487630604582n,
    makerAmountFilled: 907624900n, // USDC out
    takerAmountFilled: 5338970000n, // shares in
  };

  const asMaker = toSignal(filled, MAKER, '0xtx', 1n);
  check('maker side decodes as BUY', asMaker?.side === 'BUY', `got ${asMaker?.side}`);
  check('shares match the real fill', Math.abs((asMaker?.shares ?? 0) - 5338.97) < 1e-6, `got ${asMaker?.shares}`);
  check('usd matches the real fill', Math.abs((asMaker?.usd ?? 0) - 907.6249) < 1e-6, `got ${asMaker?.usd}`);
  check('price is usd/shares', Math.abs((asMaker?.price ?? 0) - 0.17) < 1e-4, `got ${asMaker?.price}`);

  const asTaker = toSignal(filled, TAKER, '0xtx', 1n);
  check('taker side INVERTS to SELL', asTaker?.side === 'SELL', `got ${asTaker?.side}`);
  check('taker sees the same size', Math.abs((asTaker?.shares ?? 0) - 5338.97) < 1e-6);
  check('taker sees the same price', Math.abs((asTaker?.price ?? 0) - 0.17) < 1e-4);

  // Maker selling: amounts swap roles - maker gives shares, receives USDC.
  const sellFill = {
    maker: MAKER,
    taker: TAKER,
    side: 1,
    tokenId: 1n,
    makerAmountFilled: 5338970000n, // shares out
    takerAmountFilled: 907624900n, // USDC in
  };
  const sell = toSignal(sellFill, MAKER, '0xtx', 1n);
  check('maker SELL decodes as SELL', sell?.side === 'SELL');
  check('sell reads amounts by role, not position', Math.abs((sell?.shares ?? 0) - 5338.97) < 1e-6, `got ${sell?.shares}`);
  check('sell price still usd/shares', Math.abs((sell?.price ?? 0) - 0.17) < 1e-4, `got ${sell?.price}`);
  const sellAsTaker = toSignal(sellFill, TAKER, '0xtx', 1n);
  check('taker of a sell is BUYing', sellAsTaker?.side === 'BUY');

  check('an unrelated wallet yields no signal', toSignal(filled, WALLET_A, '0xtx', 1n) === null);
  check('zero-size fills are rejected', toSignal({ ...filled, takerAmountFilled: 0n }, MAKER, '0xtx', 1n) === null);
}

// ── 1a-v. copy gates ────────────────────────────────────────────────────

console.log('\nCopy entry gates');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-copy-'));
  const s = new Store(join(dir, 'c.db'));
  try {
    const TOKEN = 'token-astralis-1';
    check('a fresh outcome has not been entered', !s.hasEnteredBefore(TOKEN));
    check('first claim succeeds', s.claimEntry(TOKEN, '0xcond', 'Astralis'));
    check('second claim is refused', !s.claimEntry(TOKEN, '0xcond', 'Astralis'));
    check('and it now reads as entered', s.hasEnteredBefore(TOKEN));

    // Re-entry is disabled permanently: closing must NOT free the outcome.
    s.recordCopy({
      tokenId: TOKEN, conditionId: '0xcond', outcome: 'Astralis', title: 't', eventSlug: 'e',
      sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.4, fillPrice: 0.42,
      usd: 1, shares: 2.38, paper: true, status: 'filled',
    });
    check('still blocked after the position exists', !s.claimEntry(TOKEN, '0xcond', 'Astralis'));

    // A failed order releases the claim so a later genuine signal can retry.
    const T2 = 'token-faze-2';
    s.claimEntry(T2, '0xcond2', 'FaZe');
    s.releaseEntry(T2);
    check('a released claim can be retaken', s.claimEntry(T2, '0xcond2', 'FaZe'));

    check('spend counts only filled copies', Math.abs(s.spentToday() - 1) < 1e-9, `got ${s.spentToday()}`);
    check('open positions counted', s.openCopyPositions() === 1, `got ${s.openCopyPositions()}`);

    // Module flags survive a restart.
    check('copy defaults to off', !s.isModuleEnabled('copy', false));
    s.setModuleEnabled('copy', true);
    check('copy flag persists', s.isModuleEnabled('copy', false));
    s.setModuleEnabled('alerts', false);
    check('alerts flag persists independently', !s.isModuleEnabled('alerts', true));
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-vi. exit accounting ──────────────────────────────────────────────

console.log('\nExit accounting');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-exit-'));
  const s = new Store(join(dir, 'e.db'));
  try {
    const ledger = new PaperLedger(s, 100, true);
    const TOKEN = 'tok-exit-1';
    check('bankroll seeds from config', ledger.balance === 100, `got ${ledger.balance}`);

    // Enter: 4 shares at 25c for $1.
    s.claimEntry(TOKEN, '0xc', 'Astralis');
    ledger.debit(1);
    s.recordCopy({
      tokenId: TOKEN, conditionId: '0xc', outcome: 'Astralis', title: 't', eventSlug: 'e',
      sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.25, fillPrice: 0.25,
      usd: 1, shares: 4, paper: true, status: 'filled',
    });
    check('buy debits the bankroll', ledger.balance === 99, `got ${ledger.balance}`);
    check('position is findable', s.findOpenPosition(TOKEN, true)?.shares === 4);
    check('counts as one open position', s.openCopyPositions() === 1);
    check('spend today is the entry only', Math.abs(s.spentToday() - 1) < 1e-9, `got ${s.spentToday()}`);

    // Exit at 40c: 4 shares -> $1.60, so +$0.60 realised.
    const proceeds = 4 * 0.4;
    const { balance, realized } = ledger.credit(proceeds, 1);
    s.recordCopy({
      tokenId: TOKEN, conditionId: '', outcome: 'Astralis', title: 't', eventSlug: '',
      sourceWallet: WALLET_C, side: 'SELL', sourcePrice: 0.4, fillPrice: 0.4,
      usd: proceeds, shares: 4, paper: true, status: 'filled',
    });
    check('sale credits the bankroll', Math.abs(balance - 100.6) < 1e-9, `got ${balance}`);
    check('realised P&L booked', Math.abs(realized - 0.6) < 1e-9, `got ${realized}`);
    check('position no longer open', s.findOpenPosition(TOKEN, true) === undefined);
    check('slot freed for a new position', s.openCopyPositions() === 0, `got ${s.openCopyPositions()}`);

    // The daily cap must not see sale proceeds as spending.
    check('sale does not inflate spend today', Math.abs(s.spentToday() - 1) < 1e-9, `got ${s.spentToday()}`);

    // Re-entry stays barred after a completed round trip.
    check('cannot re-enter after exiting', !s.claimEntry(TOKEN, '0xc', 'Astralis'));

    // A loss books negative.
    const T2 = 'tok-exit-2';
    ledger.debit(1);
    s.recordCopy({
      tokenId: T2, conditionId: '0xc', outcome: 'B', title: 't', eventSlug: 'e',
      sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5,
      usd: 1, shares: 2, paper: true, status: 'filled',
    });
    // Exit at 10c: 2 shares -> $0.20 against a $1 cost, so -$0.80 on the trade.
    // `credit` reports the RUNNING total, so +0.60 then -0.80 nets to -0.20.
    const loss = ledger.credit(2 * 0.1, 1);
    check('a losing exit books a negative', Math.abs(loss.realized - -0.2) < 1e-9, `got ${loss.realized}`);
    check('bankroll reflects the loss', Math.abs(loss.balance - 99.8) < 1e-9, `got ${loss.balance}`);

    // Paper and live ledgers never mix.
    s.recordCopy({
      tokenId: 'tok-live', conditionId: '0xc', outcome: 'L', title: 't', eventSlug: 'e',
      sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5,
      usd: 1, shares: 2, paper: false, status: 'filled',
    });
    check('paper view excludes live positions', s.findOpenPosition('tok-live', true) === undefined);
    check('live view finds the live position', s.findOpenPosition('tok-live', false)?.shares === 2);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-vii. telegram command authorisation ──────────────────────────────
//
// Regression: channel posts carry NO `from` field - Telegram attributes them
// to the channel, not a user. The original check read `message.from.id`, so
// every command typed in the channel was rejected as unauthorised.

console.log('\nCommand authorisation');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-cmd-'));
  const s = new Store(join(dir, 'c.db'));
  try {
    const sent: string[] = [];
    const notifier = { send: async (t: string) => { sent.push(t); return 1; } } as never;
    const CHANNEL = { id: -1003911638331, type: 'channel', username: 'rio_alert', title: 'RIO_Alert' };

    const make = (c: Partial<Config>) => {
      const state: ModuleState = { alerts: true, copy: false };
      const cl = new CommandListener({ ...cfg, telegramChatId: '@rio_alert', telegramAdminIds: new Set([8249192497]), ...c }, s, notifier, state, () => undefined);
      const fire = (u: unknown) => (cl as never as { dispatch: (x: unknown) => Promise<void> }).dispatch(u);
      return { state, fire };
    };

    // The exact shape Telegram sends for a channel post: no `from`.
    const channelPost = (text: string, chat = CHANNEL) => ({ update_id: 1, channel_post: { text, chat } });
    const dm = (text: string, id: number) => ({ update_id: 1, message: { text, from: { id }, chat: { id, type: 'private' } } });

    let t = make({ telegramAllowChannelCommands: true });
    await t.fire(channelPost('/copy on'));
    check('channel command now works', t.state.copy, 'channel post was rejected');

    await t.fire(channelPost('/alerts off'));
    check('channel /alerts works', !t.state.alerts);

    // A post from some other channel the bot happens to be in must not count.
    t = make({ telegramAllowChannelCommands: true });
    await t.fire(channelPost('/copy on', { id: -100999, type: 'channel', username: 'someone_else', title: 'Other' }));
    check('a different channel is refused', !t.state.copy);

    // Numeric TELEGRAM_CHAT_ID must match too, not just @username form.
    t = make({ telegramAllowChannelCommands: true, telegramChatId: '-1003911638331' });
    await t.fire(channelPost('/copy on'));
    check('numeric chat id form also matches', t.state.copy);

    // Opt-out restores DM-only control.
    t = make({ telegramAllowChannelCommands: false });
    await t.fire(channelPost('/copy on'));
    check('channel refused when opted out', !t.state.copy);
    await t.fire(dm('/copy on', 8249192497));
    check('admin DM still works when channel is off', t.state.copy);

    // A DM from a stranger is refused regardless.
    t = make({ telegramAllowChannelCommands: true });
    await t.fire(dm('/copy on', 111111));
    check('stranger DM refused', !t.state.copy);

    // Typos get an answer instead of silence.
    sent.length = 0;
    t = make({ telegramAllowChannelCommands: true });
    await t.fire(channelPost('/statis'));
    check('unknown command replies with help', sent.some((m) => m.includes('Unknown command')));
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-viii. resolution settlement ──────────────────────────────────────
//
// A resolved market pays $1.00 a share to the winner and $0.00 to the loser.
// Without booking that, a finished position sits marked at a stale bid forever
// and the paper run never produces a final number.

console.log('\nResolution settlement');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-settle-'));
  const s = new Store(join(dir, 's.db'));
  try {
    const ledger = new PaperLedger(s, 100, true);
    // Both sides of one market at 50c, $1 each: one must win, one must lose.
    const enter = (token: string, outcome: string) => {
      ledger.debit(1);
      s.claimEntry(token, '0xc', outcome);
      s.recordCopy({
        tokenId: token, conditionId: '0xc', outcome, title: 't', eventSlug: 'e',
        sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5,
        usd: 1, shares: 2, paper: true, status: 'filled',
      });
    };
    const settle = (token: string, outcome: string, price: number) => {
      const pos = s.findOpenPosition(token, true)!;
      const proceeds = pos.shares * price;
      const res = ledger.credit(proceeds, pos.cost);
      s.recordCopy({
        tokenId: token, conditionId: '', outcome, title: 't', eventSlug: '',
        sourceWallet: 'resolution', side: 'SELL', sourcePrice: price, fillPrice: price,
        usd: proceeds, shares: pos.shares, paper: true, status: 'filled', detail: 'settled',
      });
      return res;
    };

    enter('tok-yes', 'Yes');
    enter('tok-no', 'No');
    check('two entries debit $2', Math.abs(ledger.balance - 98) < 1e-9, `got ${ledger.balance}`);

    const lost = settle('tok-yes', 'Yes', 0);
    check('a loser pays nothing', Math.abs(lost.balance - 98) < 1e-9, `got ${lost.balance}`);
    check('and books -$1', Math.abs(lost.realized - -1) < 1e-9, `got ${lost.realized}`);

    const won = settle('tok-no', 'No', 1);
    check('a winner pays $1/share', Math.abs(won.balance - 100) < 1e-9, `got ${won.balance}`);
    // Both sides of one market cost $1 total per pair and pay $1 - net zero.
    check('holding both sides nets to zero', Math.abs(won.realized - 0) < 1e-9, `got ${won.realized}`);
    check('no positions left open', s.openCopyPositions() === 0);
    check('settled markets stay barred from re-entry', !s.claimEntry('tok-no', '0xc', 'No'));

    // A 50/50 split resolution returns half.
    enter('tok-split', 'Split');
    const split = settle('tok-split', 'Split', 0.5);
    check('a split pays 50c/share', Math.abs(split.balance - 100) < 1e-9, `got ${split.balance}`);

    // A real win: bought at 25c, settles at 100c => 4x.
    ledger.debit(1);
    s.recordCopy({
      tokenId: 'tok-win', conditionId: '0xc', outcome: 'W', title: 't', eventSlug: 'e',
      sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.25, fillPrice: 0.25,
      usd: 1, shares: 4, paper: true, status: 'filled',
    });
    const big = settle('tok-win', 'W', 1);
    check('a 25c winner returns 4x the stake', Math.abs(big.balance - 103) < 1e-9, `got ${big.balance}`);
    check('booking +$3 on that trade', Math.abs(big.realized - 3) < 1e-9, `got ${big.realized}`);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-ix. MIN_COPY_USD ─────────────────────────────────────────────────
//
// Separate from MIN_TRADE_USD, which gates alerts only. Measured on the
// wallet's running commitment, because one order reaches the watcher as many
// separate fills - a per-fill test would reject the large orders it exists to
// select for.

console.log('\nMIN_COPY_USD size gate');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-mincopy-'));
  const s = new Store(join(dir, 'm.db'));
  try {
    const meta = { conditionId: '0xc', outcome: 'X', title: 't', eventSlug: 'e', isEsports: true };
    const build = (minCopyUsd: number) => {
      const c = { ...cfg, minCopyUsd, copyPaper: true, copyDailySpendLimitUsd: 1000, copyMaxOpenPositions: 50 };
      const ledger = new PaperLedger(s, 1000, true);
      // Book lookups would need the network, so a failure past the size gate
      // shows as "no book" - which still proves the gate itself let it through.
      return new Copier(c, s, ledger, async () => meta, async () => ({ ok: true, detail: 'ok' }));
    };
    const sig = (usd: number, token: string): CopySignal => ({
      wallet: WALLET_C, side: 'BUY', tokenId: token, shares: usd * 2, usd,
      price: 0.5, txHash: '0x', blockNumber: 1n, seenAt: Date.now(),
    });
    const blockedBySize = (r: { reason: string }) => r.reason.includes('MIN_COPY_USD');

    // Disabled: even a $1 trade passes the size gate.
    check('MIN_COPY_USD=0 lets everything through', !blockedBySize(await build(0).handle(sig(1, 't0'))));

    // A single small fill is rejected.
    const small = build(100);
    check('a $20 trade is below a $100 floor', blockedBySize(await small.handle(sig(20, 't1'))));

    // The same wallet building $120 across three fills of one order passes on
    // the fill that crosses the threshold - the case a per-fill test breaks.
    const split = build(100);
    const f1 = await split.handle(sig(50, 't2'));
    const f2 = await split.handle(sig(40, 't2'));
    const f3 = await split.handle(sig(30, 't2'));
    check('split order: $50 alone is blocked', blockedBySize(f1));
    check('split order: $90 cumulative still blocked', blockedBySize(f2));
    check('split order: passes once cumulative hits $120', !blockedBySize(f3), f3.reason);

    // Fills on a DIFFERENT outcome must not count toward the same total.
    const other = build(100);
    await other.handle(sig(60, 't3'));
    check('a different outcome accumulates separately', blockedBySize(await other.handle(sig(60, 't4'))));

    // And a different wallet is tracked separately too.
    const perWallet = build(100);
    await perWallet.handle(sig(60, 't5'));
    const otherWallet = { ...sig(60, 't5'), wallet: WALLET_B };
    check('a different wallet accumulates separately', blockedBySize(await perWallet.handle(otherWallet)));
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1b. staleness cutoff ────────────────────────────────────────────────
//
// Regression cover for the bug where one wallet's failed bootstrap sweep let
// the catch-up pager walk back five pages and alert on 3.5 days of history.

console.log('\nStaleness cutoff');
{
  const NOW = 1_800_000_000_000;
  const HOUR = 3_600_000;
  const startedAt = NOW - 2 * HOUR;

  const cutoff = alertCutoffMs({
    trackingSince: startedAt,
    maxTradeAgeMs: 6 * HOUR,
    backfillOnStart: false,
    now: NOW,
  });
  check('watermark wins while the bot is young', cutoff === startedAt, `got ${cutoff}`);

  const tradeBefore = NOW - 84.5 * HOUR; // the exact age that leaked before
  check('a trade predating the watermark is excluded', tradeBefore < cutoff);
  check('a trade from one minute ago is included', NOW - 60_000 >= cutoff);

  // After a long outage the watermark is ancient, so the age guard takes over
  // and bounds the replay instead of dumping the whole downtime.
  const afterOutage = alertCutoffMs({
    trackingSince: NOW - 30 * 24 * HOUR,
    maxTradeAgeMs: 6 * HOUR,
    backfillOnStart: false,
    now: NOW,
  });
  check('age guard bounds catch-up after downtime', afterOutage === NOW - 6 * HOUR, `got ${afterOutage}`);
  check('3-day-old trade still excluded after an outage', NOW - 72 * HOUR < afterOutage);

  check(
    'MAX_TRADE_AGE_MS=0 disables the age guard, watermark still holds',
    alertCutoffMs({ trackingSince: startedAt, maxTradeAgeMs: 0, backfillOnStart: false, now: NOW }) === startedAt,
  );
  check(
    'backfill mode intentionally disables both guards',
    alertCutoffMs({ trackingSince: startedAt, maxTradeAgeMs: 6 * HOUR, backfillOnStart: true, now: NOW }) === 0,
  );

  // Regression: a wallet added to TARGET_WALLETS after the bot had been
  // running replayed 5.7h of its history as fresh alerts, because the global
  // watermark was old and only the 6h age cap bounded it.
  const longRunning = NOW - 30 * 24 * HOUR;
  const joinedJustNow = NOW - 60_000;

  const newWalletCutoff = alertCutoffMs({
    trackingSince: longRunning,
    walletSince: joinedJustNow,
    maxTradeAgeMs: 6 * HOUR,
    backfillOnStart: false,
    now: NOW,
  });
  check(
    'a newly added wallet is gated by its OWN join time',
    newWalletCutoff === joinedJustNow,
    `got ${newWalletCutoff}`,
  );
  check('its 5.7h-old trade is excluded', NOW - 5.7 * HOUR < newWalletCutoff);
  check('its 1-minute-old trade still alerts', NOW - 30_000 >= newWalletCutoff);

  // A long-tracked wallet must be unaffected by the new gate.
  const oldWalletCutoff = alertCutoffMs({
    trackingSince: longRunning,
    walletSince: longRunning,
    maxTradeAgeMs: 6 * HOUR,
    backfillOnStart: false,
    now: NOW,
  });
  check('an established wallet still uses the age cap', oldWalletCutoff === NOW - 6 * HOUR, `got ${oldWalletCutoff}`);
  check(
    'a wallet with no recorded join time behaves as before',
    alertCutoffMs({ trackingSince: startedAt, maxTradeAgeMs: 6 * HOUR, backfillOnStart: false, now: NOW }) === startedAt,
  );
}

// ── 1b-ii. per-wallet watermark persistence ─────────────────────────────

console.log('\nPer-wallet watermarks');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-wallets-'));
  const s = new Store(join(dir, 'w.db'));
  try {
    check('an unknown wallet has no watermark', s.getWalletSince(WALLET_A) === undefined);

    s.setWalletSince(WALLET_A, 1_700_000_000_000);
    check('watermark persists', s.getWalletSince(WALLET_A) === 1_700_000_000_000);
    check('lookup is case-insensitive', s.getWalletSince(WALLET_A.toUpperCase()) === 1_700_000_000_000);
    check('other wallets stay unknown', s.getWalletSince(WALLET_B) === undefined);

    // This is what identifies "wallets just added to the config".
    const configured = [WALLET_A, WALLET_B, WALLET_C];
    const fresh = configured.filter((w) => s.getWalletSince(w) === undefined);
    check('exactly the two new wallets are detected', fresh.length === 2 && !fresh.includes(WALLET_A));
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1c. timezone rendering ──────────────────────────────────────────────

console.log('\nTimezone');
{
  // 2026-08-11 19:54 UTC is 16:54 in Brazil (UTC-3).
  const ms = Date.parse('2026-08-11T19:54:00Z');

  configureTimezone('America/Sao_Paulo');
  check('Brazil time shifts UTC-3', formatDateTime(ms) === '2026-08-11 16:54 GMT-3', formatDateTime(ms));

  // Brazil abolished DST in 2019, so the offset must not move across seasons.
  const january = Date.parse('2026-01-15T19:54:00Z');
  check('no DST shift in January', formatDateTime(january) === '2026-01-15 16:54 GMT-3', formatDateTime(january));

  // A UTC instant that lands on the previous day in Brazil.
  const rollover = Date.parse('2026-08-12T02:30:00Z');
  check('date rolls back across midnight', formatDateTime(rollover).startsWith('2026-08-11 23:30'), formatDateTime(rollover));

  // Midnight must render 00:xx, not 24:xx.
  const midnight = Date.parse('2026-08-12T03:10:00Z');
  check('midnight renders as 00:10', formatDateTime(midnight).includes(' 00:10 '), formatDateTime(midnight));

  configureTimezone('America/Sao_Paulo', 'BRT');
  check('custom label overrides the offset', formatDateTime(ms) === '2026-08-11 16:54 BRT', formatDateTime(ms));

  configureTimezone('America/Manaus');
  check('other Brazilian zones work', formatDateTime(ms) === '2026-08-11 15:54 GMT-4', formatDateTime(ms));

  check('valid zone accepted', isValidTimeZone('America/Sao_Paulo'));
  check('typo rejected rather than silently defaulting', !isValidTimeZone('America/Sao Paulo'));

  configureTimezone(cfg.timezone);
}

// ── 2. consensus ────────────────────────────────────────────────────────

console.log('\nConsensus detection');
const dir = mkdtempSync(join(tmpdir(), 'polybot-selftest-'));
const store = new Store(join(dir, 'test.db'));

try {
  // A goes first: nobody else is on this outcome yet.
  const a = makeEvent(WALLET_A, { size: 1200, avgPrice: 0.42 });
  store.recordActivity(a);
  const ca = findConsensus(a, store, cfg);
  check('first target alone -> no peers', ca.peers.length === 0, `got ${ca.peers.length}`);

  // B takes the same side of the same outcome.
  const b = makeEvent(WALLET_B, { size: 850, avgPrice: 0.44 });
  store.recordActivity(b);
  const cb = findConsensus(b, store, cfg);
  check('second target sees the first', cb.peers.length === 1, `got ${cb.peers.length}`);
  check('peer is wallet A', cb.peers[0]?.wallet === WALLET_A);
  check('banner fires for a new wallet set', cb.isNew);
  check('combined size sums both', Math.abs(cb.totalSize - 2050) < 1e-9, `got ${cb.totalSize}`);

  // B tops up. Same {A,B} set, so the roster must not be reposted.
  const bAgain = makeEvent(WALLET_B, { size: 200, avgPrice: 0.45, tradeKeys: ['k-b-2'] });
  store.recordActivity(bAgain);
  const cbAgain = findConsensus(bAgain, store, cfg);
  check('top-up still detects the peer', cbAgain.peers.length === 1);
  check('banner suppressed for an already-announced set', !cbAgain.isNew);

  // C joins -> the set changed, so a fresh banner is warranted.
  const c = makeEvent(WALLET_C, { size: 500, avgPrice: 0.46 });
  store.recordActivity(c);
  const cc = findConsensus(c, store, cfg);
  check('third target sees both predecessors', cc.peers.length === 2, `got ${cc.peers.length}`);
  check('banner fires again when the set grows', cc.isNew);

  // B's two orders must appear as ONE peer with blended price, not two rows.
  const bPeer = cc.peers.find((p) => p.wallet === WALLET_B);
  check('a scaling-in peer is folded into one row', bPeer !== undefined && cc.peers.length === 2);
  if (bPeer) {
    const expected = (850 * 0.44 + 200 * 0.45) / 1050;
    check('folded peer price is blended', Math.abs(bPeer.avgPrice - expected) < 1e-9, `got ${bPeer.avgPrice}`);
  }

  // Negative cases.
  const otherOutcome = makeEvent(WALLET_A, {
    outcomeIndex: 1,
    outcome: 'T1',
    key: `${WALLET_A}|${CONDITION}|1|BUY`,
    tradeKeys: ['k-a-t1'],
  });
  store.recordActivity(otherOutcome);
  const cOther = findConsensus(otherOutcome, store, cfg);
  check('opposite outcome on the same event is NOT consensus', cOther.peers.length === 0, `got ${cOther.peers.length}`);

  const sellSide = makeEvent(WALLET_A, { side: 'SELL', key: `${WALLET_A}|${CONDITION}|0|SELL`, tradeKeys: ['k-a-sell'] });
  store.recordActivity(sellSide);
  const cSell = findConsensus(sellSide, store, cfg);
  check('opposite side is NOT consensus', cSell.peers.length === 0, `got ${cSell.peers.length}`);

  const stale = makeEvent(WALLET_C, {
    lastFillAt: Date.now() + cfg.overlapWindowMs + 60_000,
    tradeKeys: ['k-c-late'],
  });
  const cStale = findConsensus(stale, store, cfg);
  check(
    'activity older than the window is excluded',
    cStale.peers.length === 0,
    `got ${cStale.peers.length} peers`,
  );

  // ── 2b. cross-market consensus ────────────────────────────────────────
  //
  // One esports match is listed as ~20 markets, so two targets can back the
  // same team through different markets and never share a conditionId.

  console.log('\nCross-market consensus');
  {
    const OTHER_MARKET = '0xmap1000000000000000000000000000000000000000000000000000000000001';

    // Whale-A backed Astralis on the series market...
    const series = makeEvent(WALLET_A, {
      outcome: 'Astralis',
      title: 'CS: Team Falcons vs Astralis (BO3) - Esports World Cup',
      key: `${WALLET_A}|${CONDITION}|0|BUY`,
      tradeKeys: ['k-a-astralis'],
    });
    store.recordActivity(series);

    // ...Whale-B backed Astralis on Map 1 Winner, a different conditionId.
    const map1 = makeEvent(WALLET_B, {
      conditionId: OTHER_MARKET,
      outcome: 'Astralis',
      title: 'CS: Team Falcons vs Astralis - Map 1 Winner',
      key: `${WALLET_B}|${OTHER_MARKET}|0|BUY`,
      tradeKeys: ['k-b-astralis-map1'],
    });
    store.recordActivity(map1);

    const cross = findConsensus(map1, store, cfg);
    check('no exact-market peer (different conditionId)', cross.peers.length === 0, `got ${cross.peers.length}`);
    check('cross-market backer IS detected', cross.related.length === 1, `got ${cross.related.length}`);
    check('related peer is Whale-A', cross.related[0]?.wallet === WALLET_A);
    check('related peer carries its market name', cross.related[0]?.title.includes('Esports World Cup') === true);

    const rendered = renderAlert(map1, cross, cfg);
    check('headline reports cross-market agreement', rendered.includes('TARGETS BACKING ASTRALIS'));
    check('the other market is named', rendered.includes('Esports World Cup'));

    // Scope=market must switch the second tier off entirely.
    const strict = findConsensus(map1, store, { ...cfg, consensusScope: 'market' });
    check('CONSENSUS_SCOPE=market disables cross-market matching', strict.related.length === 0);

    // The neg-risk trap: on "LCK Season Winner" every contender is its own
    // market with Yes/No outcomes. Matching on "Yes" across markets would
    // report two targets backing OPPOSITE teams as agreement.
    const gengYes = makeEvent(WALLET_A, {
      conditionId: '0xgeng00000000000000000000000000000000000000000000000000000000001',
      outcome: 'Yes',
      title: 'Will Gen.G win the LCK 2026 season playoffs?',
      key: 'a-geng',
      tradeKeys: ['k-a-geng-yes'],
    });
    store.recordActivity(gengYes);
    const t1Yes = makeEvent(WALLET_B, {
      conditionId: '0xt1000000000000000000000000000000000000000000000000000000000002',
      outcome: 'Yes',
      title: 'Will T1 win the LCK 2026 season playoffs?',
      key: 'b-t1',
      tradeKeys: ['k-b-t1-yes'],
    });
    store.recordActivity(t1Yes);

    const negRisk = findConsensus(t1Yes, store, cfg);
    check(
      'opposing neg-risk bets are NOT reported as agreement',
      negRisk.related.length === 0,
      `got ${negRisk.related.length}`,
    );
    check('"Yes" recognised as a generic outcome', isGenericOutcome('Yes') && isGenericOutcome('over'));
    check('a team name is not generic', !isGenericOutcome('Astralis'));
  }

  // ── 2c. price filter ──────────────────────────────────────────────────

  console.log('\nBuy price filter');
  {
    const buyable = (side: Side, avgPrice: number) =>
      !(side === 'BUY' && avgPrice > cfg.maxBuyPrice);

    check('BUY at 42c passes', buyable('BUY', 0.42));
    check('BUY at 94c passes (just under the 95c limit)', buyable('BUY', 0.94));
    check('BUY at 99.9c is filtered out', !buyable('BUY', 0.999));
    check('BUY exactly at the limit passes', buyable('BUY', 0.95));
    check('SELL at 99.9c is NOT filtered - exiting high is the signal', buyable('SELL', 0.999));
  }

  // ── 3. rendering ──────────────────────────────────────────────────────

  console.log('\nRendering');
  const rendered = renderAlert(c, cc, cfg);
  check('banner rendered', rendered.includes('3 TARGETS ON THE SAME SIDE'));
  check('all three wallet labels present', ['Whale-A', 'Whale-B', 'Whale-C'].every((n) => rendered.includes(n)));
  check('peer addresses shown in full', rendered.includes(WALLET_A) && rendered.includes(WALLET_B));
  check('market link built', rendered.includes('polymarket.com/event/lol-geng-t1-2026'));
  check('within Telegram length limit', rendered.length <= 4096, `${rendered.length} chars`);

  const quiet = renderAlert(bAgain, cbAgain, cfg);
  check('suppressed banner degrades to a one-liner', quiet.includes('Same side as') && !quiet.includes('TARGETS ON THE SAME SIDE'));

  const escaped = renderAlert(makeEvent(WALLET_A, { outcome: 'Team <A> & "B"', tradeKeys: ['k-esc'] }), ca, cfg);
  check('html in market data is escaped', escaped.includes('Team &lt;A&gt; &amp; "B"'));

  // ── 3b. scaling in across separate orders ─────────────────────────────
  //
  // The aggregator only merges bursts inside its debounce window, so a target
  // adding an hour later produces a second alert. Each alert must restate the
  // whole position rather than reporting its tranche in isolation.

  console.log('\nRepeat buys (scale-in)');
  {
    const MARKET = '0xscale00000000000000000000000000000000000000000000000000000000001';
    const mk = (size: number, price: number, keySuffix: string) =>
      makeEvent(WALLET_C, {
        conditionId: MARKET,
        outcome: 'Astralis',
        size,
        avgPrice: price,
        usd: size * price,
        key: `${WALLET_C}|${MARKET}|0|BUY`,
        tradeKeys: [`k-scale-${keySuffix}`],
      });

    store.recordActivity(mk(1000, 0.4, '1'));
    check('first buy is a one-entry history', store.tradeHistory(WALLET_C, MARKET, 0, 'BUY').length === 1);

    store.recordActivity(mk(500, 0.5, '2'));
    store.recordActivity(mk(700, 0.6, '3'));
    const hist = store.tradeHistory(WALLET_C, MARKET, 0, 'BUY');
    check('three separate orders recorded', hist.length === 3, `got ${hist.length}`);
    check('history is oldest first', hist[0]?.size === 1000 && hist[2]?.size === 700);
    check(
      'each entry keeps its own price',
      hist[0]?.avgPrice === 0.4 && hist[1]?.avgPrice === 0.5 && hist[2]?.avgPrice === 0.6,
    );

    // Sells must not appear in the buy history.
    store.recordActivity(
      makeEvent(WALLET_C, {
        conditionId: MARKET,
        outcome: 'Astralis',
        side: 'SELL',
        key: `${WALLET_C}|${MARKET}|0|SELL`,
        tradeKeys: ['k-scale-sell'],
      }),
    );
    check('a sell does not enter the buy history', store.tradeHistory(WALLET_C, MARKET, 0, 'BUY').length === 3);

    const third = mk(700, 0.6, '3');
    const none = { peers: [], related: [], isNew: false, totalSize: 0, totalUsd: 0 };
    const rendered = renderAlert(third, none, cfg, { holding: null, history: hist });

    check('headline marks it as an add', rendered.includes('BUY · ADD #3'));
    check('this tranche still shown separately', rendered.includes('Shares:') && rendered.includes('700.00'));
    check('order #1 itemised', rendered.includes('#1:') && rendered.includes('1,000sh * 40.0¢ = $400'));
    check('order #2 itemised', rendered.includes('#2:') && rendered.includes('500.00sh * 50.0¢ = $250'));
    check('order #3 itemised', rendered.includes('#3:') && rendered.includes('700.00sh * 60.0¢ = $420'));
    // 2200 shares, 400+250+420 = 1070 spent -> 48.6c blended
    check('total sums the listed orders', rendered.includes('Total:') && rendered.includes('2,200sh'));
    check('total price is blended, not the last fill', rendered.includes('48.6¢'));
    check('total spend matches the items', rendered.includes('$1,070'));

    const itemSum = hist.reduce((s, e) => s + e.usd, 0);
    check('items really do sum to the total', Math.abs(itemSum - 1070) < 1e-9, `got ${itemSum}`);

    // A first-ever buy must not carry the block at all.
    const first = renderAlert(mk(1000, 0.4, '1'), none, cfg, {
      holding: null,
      history: [{ size: 1000, avgPrice: 0.4, usd: 400, ts: Date.now() }],
    });
    check('first buy shows no history block', !first.includes('Total:') && !first.includes('#1:'));
    check('first buy is not labelled an add', !first.includes('ADD #'));

    // Long histories collapse their oldest entries but keep absolute numbering.
    const many = Array.from({ length: 17 }, (_, i) => ({
      size: 100,
      avgPrice: 0.5,
      usd: 50,
      ts: Date.now() + i,
    }));
    const long = renderAlert(mk(100, 0.5, 'long'), none, cfg, { holding: null, history: many });
    check('long history is truncated', long.includes('earlier orders'));
    check('truncation keeps absolute numbering', long.includes('#17:') && !long.includes('#5:'));
    check('truncated total still covers every order', long.includes('1,700sh') && long.includes('$850'));
    check('long alert stays within Telegram limits', long.length <= 4096, `${long.length} chars`);

    check('ordinal helper handles teens', ordinal(11) === '11th' && ordinal(12) === '12th' && ordinal(13) === '13th');
    check('ordinal helper handles 1/2/3/21', ordinal(1) === '1st' && ordinal(2) === '2nd' && ordinal(3) === '3rd' && ordinal(21) === '21st');
  }

  // ── 4. sell rendering ─────────────────────────────────────────────────

  console.log('\nSell alerts');
  {
    const none = { peers: [], related: [], isNew: false, totalSize: 0, totalUsd: 0 };
    const sold = makeEvent(WALLET_A, { side: 'SELL', size: 700, avgPrice: 0.58, usd: 406, tradeKeys: ['k-sell'] });

    const oneSell: TrackedEntry[] = [{ size: 700, avgPrice: 0.58, usd: 406, ts: Date.now() }];

    const partial = renderAlert(sold, none, cfg, { holding: null, history: oneSell });
    check('sell uses plain SELL headline', partial.includes('SELL') && !partial.includes('PARTIAL') && !partial.includes('CLOSED'));
    check('sell shows this-trade fields', partial.includes('Shares:') && partial.includes('Avg price:') && partial.includes('Notional:'));
    check('sell has no remaining/P&amp;L block', !partial.includes('Remaining:') && !partial.includes('Open P'));
    check('sell has no holders block', !partial.includes('STILL HOLDING'));

    // History listing is for accumulation; a sell already reports the trade
    // itself and would only get longer for no gain.
    const secondSell = renderAlert(sold, none, cfg, {
      holding: null,
      history: [...oneSell, { size: 700, avgPrice: 0.58, usd: 406, ts: Date.now() }],
    });
    check('a second sell gets no history block', !secondSell.includes('Total:') && !secondSell.includes('#1:'));
    check('a sell is never labelled ADD', !secondSell.includes('ADD #'));

    // A failed positions lookup must degrade, not break the alert.
    const degraded = renderAlert(sold, none, cfg, { holding: null, history: oneSell });
    check('alert still renders when positions lookup fails', degraded.includes('SELL') && degraded.includes('Gen.G'));
  }

  console.log(`\n${'─'.repeat(52)}`);
  console.log(rendered.replace(/<[^>]+>/g, ''));
  console.log('─'.repeat(52));
} finally {
  store.close();
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) FAILED.\n`);
process.exit(failures === 0 ? 0 : 1);
