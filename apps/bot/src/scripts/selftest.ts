/**
 * Offline self-test for the parts that are hard to trigger on demand against
 * live data: fill merging, consensus matching, and the banner de-duplication.
 *
 * No network, no Telegram - uses a throwaway sqlite file.
 *
 *   npm run selftest
 */
import Database from 'better-sqlite3';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renameReplace, writeFileAtomic } from '../fs-atomic.js';
import { FillAggregator, fillKey, isKnownOutcomeIndex, restFillKey, tradeKey } from '../aggregator.js';
import { ApiMeter, apiMeter, installFetchMeter, limitResetOf, parseAlchemySummary } from '../apiusage.js';
import { mapLimit } from '../concurrency.js';
import { apiHealthLine, CommandListener, type ModuleState } from '../commands.js';
import { shouldCopyNotify } from '../copy-notify.js';
import { blocksGap, copyAsk, deferFate, nextCommitted, parseBotList, slipRejects } from '../copy/gap-replay.js';
import {
  autoBotConfig,
  botTiming,
  type Config,
  gatesFor,
  isLiveSlot,
  isTargetPaused,
  livePortfolios,
  parseTargetKey,
  parseTargets,
  parseTargetScope,
  portfolioFor,
  slotCategory,
  slotRange,
  targetKey,
  targetSettings,
  walletExitMode,
} from '../config.js';
import { planTakeProfit, TakeProfit, TAKE_PROFIT_PRICE, type TakeProfitPlacer } from '../copy/exit999.js';
import { botName, NO_CONSENSUS, ordinal, renderAlert, renderProvisionalAlert, resolveTarget, shortAddress, slotEmoji } from '../format.js';
import { findConsensus } from '../overlap.js';
import { PolymarketApiError, fetchPositions, fetchRedeems, fetchResolution, fetchTradesPage, isRateLimited, retryAfterMs, takerFee } from '../polymarket.js';
import { fromV2Position, fromV2Trade, v2Rows, v2Url, v2Walk, type V2Trade } from '../dataapi.js';
import { exitProfit, theirSells, type TheirSell } from '../exit-sim.js';
import { isStaleSnipe } from '../stale-snipe.js';
import { expectedEndMs } from '../market-end.js';
import { formatMarketFilter, inMarketFilter, parseMarketFilter, sameMarketFilter } from '../market-filter.js';
import { formatLeagueFilter, inLeagueFilter, leagueOfSlug, parseLeagueFilter, sameLeagueFilter } from '../league-filter.js';
import {
  addDays as wxAddDays,
  bucketHolds,
  bucketProbability,
  bucketProbabilityGiven,
  isRoutineMetar,
  localDate as wxLocalDate,
  localToUtcMs,
  metarTemperature,
  parseBucket,
  qualifyingValue,
} from '../weather.js';
import {
  HISTORY_KEEP_DAYS,
  TOPUP_OVERLAP_S,
  historyPlan,
  historySpanDays,
  inWindow,
  isFinal,
  mergeHistory,
  topupStart,
} from '../history-cache.js';
import { backupStem, backupTime, expiredBackups } from '../backup.js';
import { Store } from '../store.js';
import {
  configureTimezone,
  formatDateTime,
  formatDay,
  formatMonth,
  formatWeekStart,
  isValidTimeZone,
  startOfDayMs,
} from '../time.js';
import { PaperLedger } from '../copy/ledger.js';
import { checkLivePromotion, formatPromotion, liveTargetScope, paperRecord, PROMOTION_RULE, promotionGaps, promotionVerdict, twinOf } from '../copy/promotion.js';
import { type GradeLookup, type GradePassRecord, gradePassesFromReports, noGradeLookup } from '../grade-pass.js';
import { type DormancyDeps, DormancyWatch, howItWent, isDormant, type WalletFunds } from '../copy/dormancy.js';
import {
  type CapRow as ReviewCapRow, candidateRank, discoverable, discoveryFunnel, disciplineTag, forecastScorecard, gradeFlags, gradeLetter, halvesAt, historyWallets, holdoutAgrees, knownIn, labelFor, lowestFreeSlots, MIN_MATCHES, MIN_RESOLVED, parseCsv, parseGradeForecast, reviewCategoryOfScope, reviewedLiveBots, runPrefix,
  candidateGradePass, type HoldoutEntry, holdoutEntriesAt, paperGradePass, pickDiscoverySnapshot, pickGates, simulateHoldout, predictionScore, predictionSe, proposeCandidate, proposeLive, proposePaper, REVIEW_RULE, reviewProgress, reviewTitle, rowAt, shrinkRoi, STEP_SECONDS, styleAt,
  type WalletGrade as ReviewGrade,
} from '../review.js';
import { Copier, floorToTick, limitNote, planEntry } from '../copy/copier.js';
import { breakerTrips, lossWindow, noteResume, watchChanges } from '../copy/guards.js';
import { OrderPlacer, interpretGeoblock, markFromSides, parseFill, priceForMinSize, readOrderResult } from '../copy/clob.js';
import { type CopySignal, OnChainWatcher, replayRanges, toSignal } from '../copy/onchain.js';
import { decisionTiming, formatDuration, settleFromAccountTrades, settleGroupFromAccountTrades } from '../copy/runner.js';
import { FeedRace, PolynodeWatcher, fromPolynodeFill, type PolynodeSocket } from '../copy/polynode.js';
import { DashboardReporter, portfolioTargets } from '../dashboard.js';
import { CopyRunner as CopyRunnerClass, type CopyRunner } from '../copy/runner.js';
import {
  acceptDashboardCommands,
  applyControl,
  applyLiveOverlay,
  applyPausedTargets,
  APPROVAL_TTL_MS,
  approvalCallback,
  clearReviewLock,
  DASHBOARD_KINDS,
  expireApprovals,
  parseApprovalCallback,
  gatesByName,
  parseTargetGates,
  registrySnapshot,
  holdoutView,
  latestReview,
  readReview,
  reviewCategory,
  reviewFiles,
  reviewKind,
  reviewLock,
  setReviewLock,
  setReviewProgress,
  slotCode,
  takeAbandonedReviewLock,
} from '../registry.js';
import { LAUNCHER, spawnOrphan } from '../orphan.js';
import {
  clampFav,
  FAV_MAX,
  favBig,
  favStars,
  formatFavShort,
  formatMark,
  formatPortfolioTag,
} from '../portfolio-meta.js';
import { fitTelegramHtml, splitTelegramMessage, TelegramNotifier } from '../telegram.js';
import { alertCutoffMs, planAlert, Tracker } from '../tracker.js';
import type { EventInfo, PositionEvent, RawTrade, Side, TrackedEntry } from '../types.js';

const WALLET_A = '0xaaaa000000000000000000000000000000000001';
const WALLET_B = '0xbbbb000000000000000000000000000000000002';
const WALLET_C = '0xcccc000000000000000000000000000000000003';
const CONDITION = '0xcond0000000000000000000000000000000000000000000000000000000000ff';

/** A bot config with test-friendly defaults; override what a case cares about. */
function testBot(over: Partial<import('../config.js').CopyBotConfig> = {}): import('../config.js').CopyBotConfig {
  return {
    id: 1,
    label: 'test',
    mode: 'mirror',
    enabled: true,
    wallets: [],
    sizeUsd: 1,
    sizeMode: 'usd',
    minCopyUsd: 0,
    minCopyWindowMs: 900_000,
    maxOpenPositions: 50,
    dailySpendLimitUsd: 1000,
    maxSlippageCents: 5,
    exitMode: 'manual',
    takerOnly: false,
    deferUntilStartMs: 0,
    deferMaxPending: 8,
    paper: true,
    paperStartBalance: 100,
    consensusCount: 2,
    consensusWindowMs: 1_800_000,
    consensusScope: 'token',
    maxBuyPrice: 0.95,
    minBuyPrice: 0,
    pregameOnly: false,
    inplayOnly: false,
    targets: new Map(),
    maxUsdPerOutcome: 0,
    maxDaysToEnd: 0,
    maxLossUsd: 0,
    lossWindowDays: 7,
    targetWatch: 'alert',
    pausedTargets: new Set(),
    polynode: false,
    signatureType: 3,
    ...over,
  };
}

const cfg: Config = {
  telegramBotToken: 'x',
  telegramChatId: 'x',
  targetWallets: [WALLET_A, WALLET_B, WALLET_C],
  walletAliases: new Map([
    [WALLET_A, 'Whale-A'],
    [WALLET_B, 'Whale-B'],
    [WALLET_C, 'Whale-C'],
  ]),
  alertMutedWallets: [],
  marketScope: 'esports',
  esportsTagSlugs: new Set(['esports']),
  sportsTagSlugs: new Set(['sports']),
  weatherTagSlugs: new Set(['daily-temperature']),
  minTradeUsd: 50,
  maxBuyPrice: 0.95,
  trackSells: true,
  fastAlerts: true,
  chainAlerts: true,
  copyWallets: [WALLET_C],
  copySizeUsd: 1,
  minCopyUsd: 0,
  minCopyWindowMs: 900_000,
  copySettleIntervalMs: 1_800_000,
  copyBots: [],
  copyMaxOpenPositions: 5,
  copyDailySpendLimitUsd: 5,
  copyMaxSlippageCents: 5,
  copyPaper: true,
  paperStartBalance: 100,
  logDir: './logs',
  copyExitMode: 'manual',
  copySignatureType: 1,
  limitFillWaitMs: 5_000,
  polygonRpcUrl: 'https://polygon-bor-rpc.publicnode.com',
  polynodeMode: 'shadow',
  alchemyAccessKeys: {},
  alchemyMonthlyCu: 30_000_000,
  telegramAdminIds: new Set<number>([1]),
  telegramAllowChannelCommands: true,
  pollIntervalMs: 10_000,
  aggregationWindowMs: 45_000,
  overlapWindowMs: 3_600_000,
  backfillOnStart: false,
  maxTradeAgeMs: 21_600_000,
  dashboardIntervalMs: 120_000,
  dashboardCommandPollMs: 0,
  targetPnlSyncMs: 3_600_000,
  dbPath: '',
  logLevel: 'error',
  timezone: 'Asia/Tokyo',
  timezoneLabel: 'JST',
  tradesPageLimit: 100,
  dryRun: true,
};

configureTimezone(cfg.timezone, cfg.timezoneLabel);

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
  isSport: false,
  isWeather: false,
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

// 2026-11-05: 36 min of resubscribes, each listening only from its own start.
console.log('\nOn-chain gap replay');
{
  const span = (r: { ranges: Array<[bigint, bigint]> }) => r.ranges.map(([a, b]) => `${a}-${b}`).join(',');
  const short = replayRanges(1000n, 1100n, 430, 200, 5);
  check('a short gap is replayed from just behind the cursor to the head', span(short) === '996-1100' && short.skipped === 0n, span(short));
  const chunked = replayRanges(1000n, 1420n, 430, 200, 5);
  check('a long gap is read in chunks', span(chunked) === '996-1195,1196-1395,1396-1420', span(chunked));
  const long = replayRanges(1000n, 2000n, 430, 200, 5);
  check('past ~15 min only the newest blocks are replayed, the rest counted as lost',
    long.ranges[0]![0] === 1571n && long.ranges.at(-1)![1] === 2000n && long.skipped === 575n, `${span(long)} skipped ${long.skipped}`);
  check('no cursor yet, or the head not past it, replays nothing',
    replayRanges(0n, 2000n).ranges.length === 0 && replayRanges(2000n, 2000n).ranges.length === 0);
}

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

  check('a resting order hit by a wallet is a maker fill', asMaker?.isMaker === true);
  // The taker's own order has its own log (taker = the exchange). The maker's log
  // above is the counterparty's order: inverting it read a match against the
  // other outcome as "BUY NO" when the target sold YES (2026-10-23, 20 phantom buys).
  check("a counterparty's log is not the taker's signal", toSignal(filled, TAKER, '0xtx', 1n) === null);
  const ownTaker = toSignal({ ...filled, maker: TAKER, taker: '0xe111180000d2663c0091e4f400237545b87b996b' }, TAKER, '0xtx', 1n);
  check("the taker's own log decodes its side and size", ownTaker?.side === 'BUY' && Math.abs((ownTaker?.shares ?? 0) - 5338.97) < 1e-6);
  check("and it is a taker fill (taker = the exchange)", ownTaker?.isMaker === false);
  const negRiskTaker = toSignal({ ...filled, maker: TAKER, taker: '0xe2222d279d744050d28e00520010520000310f59' }, TAKER, '0xtx', 1n);
  check('a neg-risk adapter taker log is a taker fill too', negRiskTaker?.isMaker === false);
  check('a self-match is a taker fill, as polynode reports it', toSignal({ ...filled, maker: TAKER, taker: TAKER }, TAKER, '0xtx', 1n)?.isMaker === false);
  check('the chain signal carries its order hash (the cross-feed dedupe key)', toSignal({ ...filled, orderHash: '0xABC' }, MAKER, '0xtx', 1n)?.orderHash === '0xabc');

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
  check("a counterparty's sell is no BUY signal for the taker", toSignal(sellFill, TAKER, '0xtx', 1n) === null);

  check('an unrelated wallet yields no signal', toSignal(filled, WALLET_A, '0xtx', 1n) === null);
  check('zero-size fills are rejected', toSignal({ ...filled, takerAmountFilled: 0n }, MAKER, '0xtx', 1n) === null);

  // Copy timing: our processing, then the delay since their block.
  const timed = toSignal(filled, MAKER, '0xtx', 1n, 0, 1_000_000)!;
  timed.seenAt = 1_000_400;
  check('timing shows processing and time since block', decisionTiming(timed, 200) === '200ms after detection · 0.6s after block', decisionTiming(timed, 200));
  check('timing without a block time shows processing only', decisionTiming({ ...timed, blockTimeMs: undefined }, 5) === '5ms after detection');
  check('durations read as people do', formatDuration(840) === '840ms' && formatDuration(1_234) === '1.2s' && formatDuration(14 * 60_000) === '14m' && formatDuration(5_665_896) === '1h 34m');
  // A failed buy says why its limit was where it was (2026-10-24, Donstu at 89.98c).
  const capBot = testBot({ maxBuyPrice: 0.9, maxSlippageCents: 5 });
  check('limit note: names the max-buy cap when it set the limit', limitNote(capBot, WALLET_A, 0.9, 0.8998).includes('capped by MAX_BUY_PRICE 90.0¢'), limitNote(capBot, WALLET_A, 0.9, 0.8998));
  check('limit note: otherwise the slippage allowance', limitNote(capBot, WALLET_A, 0.55, 0.5).includes('+5¢ slippage allowance'), limitNote(capBot, WALLET_A, 0.55, 0.5));

  // The maker/taker role has to reach the copier, not be consumed here: it is
  // what TAKER_ONLY gates on, and the two are not the same trade to copy.
  check('a maker fill is flagged isMaker', asMaker?.isMaker === true);
  check('a taker fill is not', ownTaker?.isMaker === false);
  check('a resting sell is a maker fill', sell?.isMaker === true);
}

// ── 1a-v. copy gates ────────────────────────────────────────────────────

console.log('\nCopy entry gates');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-copy-'));
  const s = new Store(join(dir, 'c.db'));
  try {
    const TOKEN = 'token-astralis-1';
    check('a fresh outcome has not been entered', !s.hasEnteredBefore(1, TOKEN, true));
    check('first claim succeeds', s.claimEntry(1, TOKEN, '0xcond', 'Astralis', true));
    check('second claim is refused', !s.claimEntry(1, TOKEN, '0xcond', 'Astralis', true));
    check('and it now reads as entered', s.hasEnteredBefore(1, TOKEN, true));

    // The two books claim separately. One shared lock meant a bot promoted to
    // real money could never enter anything it had already simulated.
    check('the live book is not blocked by a paper claim', !s.hasEnteredBefore(1, TOKEN, false));
    check('and can claim the same outcome', s.claimEntry(1, TOKEN, '0xcond', 'Astralis', false));
    check('the paper claim still stands', s.hasEnteredBefore(1, TOKEN, true));

    // Re-entry is disabled permanently: closing must NOT free the outcome.
    s.recordCopy({
      bot: 1,
      tokenId: TOKEN, conditionId: '0xcond', outcome: 'Astralis', title: 't', eventSlug: 'e',
      sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.4, fillPrice: 0.42,
      usd: 1, shares: 2.38, paper: true, status: 'filled',
    });
    check('still blocked after the position exists', !s.claimEntry(1, TOKEN, '0xcond', 'Astralis', true));

    // A failed order releases the claim so a later genuine signal can retry.
    const T2 = 'token-faze-2';
    s.claimEntry(1, T2, '0xcond2', 'FaZe', true);
    s.releaseEntry(1, T2, true);
    check('a released claim can be retaken', s.claimEntry(1, T2, '0xcond2', 'FaZe', true));

    check('spend counts only filled copies', Math.abs(s.spentToday(1, true) - 1) < 1e-9, `got ${s.spentToday(1, true)}`);
    check('open positions counted', s.openCopyPositions(1, true) === 1, `got ${s.openCopyPositions(1, true)}`);

    // Module flags survive a restart.
    check('copy defaults to off', !s.isModuleEnabled('copy', false));
    s.setModuleEnabled('copy', true);
    check('copy flag persists', s.isModuleEnabled('copy', false));
    s.setModuleEnabled('alerts', false);
    check('alerts flag persists independently', !s.isModuleEnabled('alerts', true));
    s.setModuleEnabled('copyNotify', false);
    check('copy notify flag persists independently', !s.isModuleEnabled('copyNotify', true));
    s.setModuleEnabled('copyNotifyLive', false);
    check('copy notify live flag persists', !s.isModuleEnabled('copyNotifyLive', true));
    s.setModuleEnabled('copyNotifyPaper', false);
    check('copy notify paper flag persists', !s.isModuleEnabled('copyNotifyPaper', true));

    const mods: ModuleState = {
      alerts: true,
      copy: true,
      copyNotify: true,
      copyNotifyLive: true,
      copyNotifyPaper: true,
    };
    s.setModuleEnabled('copyNotify3', true);
    check('notify on when all switches on', shouldCopyNotify(mods, s, 3, false));
    mods.copyNotify = false;
    check('master off silences notify', !shouldCopyNotify(mods, s, 3, false));
    mods.copyNotify = true;
    mods.copyNotifyPaper = false;
    check('paper off silences paper bot', !shouldCopyNotify(mods, s, 3, true));
    check('paper off leaves live on', shouldCopyNotify(mods, s, 3, false));
    mods.copyNotifyPaper = true;
    mods.copyNotifyLive = false;
    check('live off silences live bot', !shouldCopyNotify(mods, s, 3, false));
    mods.copyNotifyLive = true;
    s.setModuleEnabled('copyNotify3', false);
    check('per-bot off silences that bot', !shouldCopyNotify(mods, s, 3, false));
    check('per-bot copy notify flag persists', !s.isModuleEnabled('copyNotify3', true));

    // Per-wallet alert mutes. The fallback argument is what lets
    // ALERT_MUTED_WALLETS set a starting value WITHOUT overriding /unmute: once
    // a row exists it wins, so a wallet unmuted in Telegram must not re-mute
    // itself at the next restart.
    check('an untouched wallet takes the fallback', s.isWalletMuted(WALLET_A, true));
    check('…and is unmuted when the fallback says so', !s.isWalletMuted(WALLET_A, false));

    s.setWalletMuted(WALLET_A, true);
    check('a mute persists', s.isWalletMuted(WALLET_A, false));
    check('mutes are per wallet', !s.isWalletMuted(WALLET_B, false));

    s.setWalletMuted(WALLET_A, false);
    check('an explicit unmute beats the env default', !s.isWalletMuted(WALLET_A, true));

    s.setWalletMuted(WALLET_B, true);
    s.setWalletMuted(WALLET_C, true);
    const muted = s.mutedWallets().sort();
    check('mutedWallets lists exactly the muted ones', muted.length === 2 && muted.includes(WALLET_B) && muted.includes(WALLET_C), muted.join(','));

    // Addresses are compared lowercased everywhere else, so a checksummed
    // paste must not create a second, invisible row.
    s.setWalletMuted(WALLET_C.toUpperCase(), false);
    check('mute lookups are case-insensitive', !s.isWalletMuted(WALLET_C, true));

    // Naming the target. Getting this wrong mutes the wrong wallet silently,
    // so an ambiguous argument must resolve to nothing rather than to a guess.
    const targets = [WALLET_A, WALLET_B, WALLET_C];
    const find = (q: string) => resolveTarget(q, targets, cfg);
    check('resolves a full address', find(WALLET_B) === WALLET_B);
    check('resolves a checksummed paste', find(WALLET_B.toUpperCase()) === WALLET_B);
    check('resolves an alias', find('Whale-C') === WALLET_C);
    check('aliases are case-insensitive', find('whale-c') === WALLET_C);
    check('resolves the 0x1234…5678 form the alerts print', find(shortAddress(WALLET_A)) === WALLET_A);
    check('…and the three-dot form a keyboard produces', find(shortAddress(WALLET_A).replace('…', '...')) === WALLET_A);
    check('resolves a unique fragment', find('cccc') === WALLET_C);
    check('an ambiguous fragment resolves to nothing', find('0x') === undefined);
    check('an unknown target resolves to nothing', find('0xdead') === undefined);
    check('an empty argument resolves to nothing', find('   ') === undefined);

    // Bots are named by slot in Telegram, as keycap emoji.
    check('slot 7 is a single keycap', slotEmoji(7) === '7️⃣');
    check('slot 10 is the ten keycap', slotEmoji(10) === '🔟');
    check('slot 13 is two keycaps', slotEmoji(13) === '1️⃣3️⃣');
    check('a bot name leads with its slot', botName({ id: 4, label: 'x' }) === '4️⃣ x');
    check('slot 59 is two keycaps', slotEmoji(59) === '5️⃣9️⃣');

    // Slot blocks: category and chain feed by slot number.
    check('slot 50 is the esports block on POLYGON_RPC_URL', slotRange(50).category === 'esports' && slotRange(50).rpcKey === 'POLYGON_RPC_URL');
    check('slots 1-50 follow MARKET_SCOPE', slotRange(1).scope === undefined && slotRange(21).scope === undefined);
    check('slot 51 is the weather block on POLYGON_RPC_URL_2', slotRange(51).category === 'weather' && slotRange(51).rpcKey === 'POLYGON_RPC_URL_2');
    check('slot 70 defaults to weather scope', JSON.stringify(slotRange(70).scope) === '["weather"]');
    check('slot 71 is the sports block on POLYGON_RPC_URL_3', slotRange(71).category === 'sports' && slotRange(71).rpcKey === 'POLYGON_RPC_URL_3');
    check('slot 99 defaults to sports scope', JSON.stringify(slotRange(99).scope) === '["sports"]');
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-v-a. module switches written as 'true' / 'false' ─────────────────
// The 2026-11-12 .env migration wrote 'true', which isModuleEnabled reads as
// off: 16 active paper bots copied nothing for two days.

console.log('\nModule switch spelling');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-modflag-'));
  const path = join(dir, 'm.db');
  let s = new Store(path);
  try {
    s.setMeta('module_copy1071', 'true');
    s.setMeta('module_copy4043', 'false');
    s.setMeta('module_copy1000', '1');
    s.setMeta('module_alerts', 'TRUE');
    s.setMeta('modulex_copy9', 'true');
    check("'true' alone reads as off (why the bots froze)", !s.isModuleEnabled('copy1071', true));
    s.close();
    s = new Store(path);
    check("reopening rewrites 'true' as '1'", s.getMeta('module_copy1071') === '1' && s.isModuleEnabled('copy1071', false));
    check("and 'false' as '0'", s.getMeta('module_copy4043') === '0' && !s.isModuleEnabled('copy4043', true));
    check('case is ignored', s.getMeta('module_alerts') === '1');
    check("'1' is left alone", s.getMeta('module_copy1000') === '1');
    check('keys outside module_ are not touched', s.getMeta('modulex_copy9') === 'true');
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-v-b. LIVE P&L: dedicated = on-chain, shared = attributed ─────────
//
// Alone on a funder → real account cash; P&L from its own trades, so deposits are not profit.
// Sharing a funder → PAPER_START_BALANCE + realised − open cost per bot.

console.log('\nlive ledger: dedicated vs shared account');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-live-'));
  const s = new Store(join(dir, 'l.db'));
  try {
    let onChain: number | null = 25;
    const reader = { balance: async () => onChain } as unknown as import('../copy/collateral.js').CollateralReader;

    const paper = new PaperLedger(s, 1, 100, true);
    // Dedicated: collateral, sharedAccount=false
    const dedicated = new PaperLedger(s, 2, 100, false, reader, false);

    // Realised P&L comes from the trade rows now. The running counter it
    // replaced was keyed by bot alone and summed the two books together, so a
    // promoted bot opened its live account already reporting the paper profit
    // that had earned it the promotion.
    const roundTrip = (bot: number, isPaper: boolean, token: string): void => {
      s.recordCopy({
        bot, tokenId: token, conditionId: '0xc', outcome: 'R', title: 't', eventSlug: 'e',
        sourceWallet: WALLET_A, side: 'BUY', sourcePrice: 0.25, fillPrice: 0.25,
        usd: 1, shares: 4, paper: isPaper, status: 'filled',
      });
      s.recordCopy({
        bot, tokenId: token, conditionId: '0xc', outcome: 'R', title: 't', eventSlug: 'e',
        sourceWallet: WALLET_A, side: 'SELL', sourcePrice: 0.75, fillPrice: 0.75,
        usd: 3, shares: 4, paper: isPaper, status: 'filled',
      });
    };
    roundTrip(1, true, 'tok-r1');
    roundTrip(2, false, 'tok-r2');
    check('paper realised P&L is derived from the rows', Math.abs(s.realizedPnl(1, true) - 2) < 1e-9, `got ${s.realizedPnl(1, true)}`);
    check('live realised P&L is derived too', Math.abs(s.realizedPnl(2, false) - 2) < 1e-9, `got ${s.realizedPnl(2, false)}`);
    check('the books do not bleed into each other', s.realizedPnl(1, false) === 0 && s.realizedPnl(2, true) === 0);

    paper.credit(3);
    dedicated.credit(3);
    check('paper credit raises the bankroll', Math.abs(paper.balance - 103) < 1e-9, `got ${paper.balance}`);
    check('live credit does NOT touch the virtual bankroll row', Math.abs(dedicated.balance - 100) < 1e-9, `got ${dedicated.balance}`);

    const snapDed = await dedicated.snapshot();
    check('dedicated live reports on-chain cash', Math.abs(snapDed.balance - 25) < 1e-9, `got ${snapDed.balance}`);
    check('dedicated baseline recorded on first look', s.getMeta('live_start_balance_2') === '25');
    check('dedicated total P&L is its own trades', Math.abs(snapDed.totalPnl - 2) < 1e-9, `got ${snapDed.totalPnl}`);

    // A $15 deposit: cash moves, P&L does not (slot 100 showed +$11 on $5 of buys).
    onChain = 40;
    const grown = await dedicated.snapshot();
    check('a deposit is not P&L', Math.abs(grown.totalPnl - 2) < 1e-9, `got ${grown.totalPnl}`);
    check('the start follows the money put in', Math.abs(grown.startBalance - 38) < 1e-9, `got ${grown.startBalance}`);
    check('dedicated baseline is not rewritten', s.getMeta('live_start_balance_2') === '25');

    onChain = null;
    const blind = await dedicated.snapshot();
    check('dedicated failed read falls back to last value', Math.abs(blind.balance - 40) < 1e-9, `got ${blind.balance}`);

    let zero: number | null = 0;
    const fresh = new PaperLedger(s, 4, 100, false, {
      balance: async () => zero,
    } as unknown as import('../copy/collateral.js').CollateralReader, false);
    await fresh.snapshot();
    check('zero is never recorded as a baseline', s.getMeta('live_start_balance_4') === undefined);
    zero = 12;
    const funded = await fresh.snapshot();
    check('baseline taken once funded', s.getMeta('live_start_balance_4') === '12');
    check('funded dedicated starts at zero P&L', Math.abs(funded.totalPnl - 0) < 1e-9, `got ${funded.totalPnl}`);

    // Shared: no collateral in ledger, sharedAccount=true
    const sharedA = new PaperLedger(s, 5, 100, false, undefined, true);
    const sharedB = new PaperLedger(s, 6, 100, false, undefined, true);
    roundTrip(5, false, 'tok-r5'); // gives shared A a realised +$2 from its own rows
    s.claimEntry(6, 'tok-shared', '0xc', 'Team', false);
    s.recordCopy({
      bot: 6,
      tokenId: 'tok-shared', conditionId: '0xc', outcome: 'Team', title: 't', eventSlug: 'e',
      sourceWallet: WALLET_A, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5,
      usd: 20, shares: 40, paper: false, status: 'filled', detail: 'live',
    });
    const snapA = await sharedA.snapshot();
    const snapB = await sharedB.snapshot();
    check('shared A cash is start + realised', Math.abs(snapA.balance - 102) < 1e-9, `got ${snapA.balance}`);
    check('shared B cash is start − open cost', Math.abs(snapB.balance - 80) < 1e-9, `got ${snapB.balance}`);
    check('shared B open does not change A', Math.abs(snapA.totalPnl - 2) < 1e-9, `got ${snapA.totalPnl}`);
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
    const ledger = new PaperLedger(s, 1, 100, true);
    const TOKEN = 'tok-exit-1';
    check('bankroll seeds from config', ledger.balance === 100, `got ${ledger.balance}`);

    // Enter: 4 shares at 25c for $1.
    s.claimEntry(1, TOKEN, '0xc', 'Astralis', true);
    ledger.debit(1);
    s.recordCopy({
      bot: 1,
      tokenId: TOKEN, conditionId: '0xc', outcome: 'Astralis', title: 't', eventSlug: 'e',
      sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.25, fillPrice: 0.25,
      usd: 1, shares: 4, paper: true, status: 'filled',
    });
    check('buy debits the bankroll', ledger.balance === 99, `got ${ledger.balance}`);
    check('position is findable', s.findOpenPosition(1, TOKEN, true)?.shares === 4);
    check('counts as one open position', s.openCopyPositions(1, true) === 1);
    check('spend today is the entry only', Math.abs(s.spentToday(1, true) - 1) < 1e-9, `got ${s.spentToday(1, true)}`);

    // Exit at 40c: 4 shares -> $1.60, so +$0.60 realised.
    const proceeds = 4 * 0.4;
    const balance = ledger.credit(proceeds);
    s.recordCopy({
      bot: 1,
      tokenId: TOKEN, conditionId: '', outcome: 'Astralis', title: 't', eventSlug: '',
      sourceWallet: WALLET_C, side: 'SELL', sourcePrice: 0.4, fillPrice: 0.4,
      usd: proceeds, shares: 4, paper: true, status: 'filled',
    });
    // Read AFTER the row is written - that row is where the figure comes from.
    const realized = s.realizedPnl(1, true);
    check('sale credits the bankroll', Math.abs(balance - 100.6) < 1e-9, `got ${balance}`);
    check('realised P&L booked', Math.abs(realized - 0.6) < 1e-9, `got ${realized}`);
    check('position no longer open', s.findOpenPosition(1, TOKEN, true) === undefined);
    check('slot freed for a new position', s.openCopyPositions(1, true) === 0, `got ${s.openCopyPositions(1, true)}`);

    // The daily cap must not see sale proceeds as spending.
    check('sale does not inflate spend today', Math.abs(s.spentToday(1, true) - 1) < 1e-9, `got ${s.spentToday(1, true)}`);

    // Re-entry stays barred after a completed round trip.
    check('cannot re-enter after exiting', !s.claimEntry(1, TOKEN, '0xc', 'Astralis', true));

    // A loss books negative.
    const T2 = 'tok-exit-2';
    ledger.debit(1);
    s.recordCopy({
      bot: 1,
      tokenId: T2, conditionId: '0xc', outcome: 'B', title: 't', eventSlug: 'e',
      sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5,
      usd: 1, shares: 2, paper: true, status: 'filled',
    });
    // Exit at 10c: 2 shares -> $0.20 against a $1 cost, so -$0.80 on the trade.
    // `credit` reports the RUNNING total, so +0.60 then -0.80 nets to -0.20.
    const lossBalance = ledger.credit(2 * 0.1);
    s.recordCopy({
      bot: 1,
      tokenId: T2, conditionId: '', outcome: 'B', title: 't', eventSlug: '',
      sourceWallet: WALLET_C, side: 'SELL', sourcePrice: 0.1, fillPrice: 0.1,
      usd: 2 * 0.1, shares: 2, paper: true, status: 'filled',
    });
    check('a losing exit books a negative', Math.abs(s.realizedPnl(1, true) - -0.2) < 1e-9, `got ${s.realizedPnl(1, true)}`);
    check('bankroll reflects the loss', Math.abs(lossBalance - 99.8) < 1e-9, `got ${lossBalance}`);

    // Paper and live ledgers never mix.
    s.recordCopy({
      bot: 1,
      tokenId: 'tok-live', conditionId: '0xc', outcome: 'L', title: 't', eventSlug: 'e',
      sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5,
      usd: 1, shares: 2, paper: false, status: 'filled',
    });
    check('paper view excludes live positions', s.findOpenPosition(1, 'tok-live', true) === undefined);
    check('live view finds the live position', s.findOpenPosition(1, 'tok-live', false)?.shares === 2);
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
      const state: ModuleState = {
        alerts: true,
        copy: false,
        copyNotify: true,
        copyNotifyLive: true,
        copyNotifyPaper: true,
      };
      const cl = new CommandListener({ ...cfg, telegramChatId: '@rio_alert', telegramAdminIds: new Set([8249192497]), ...c }, s, notifier, state, {
        kill: () => undefined,
        start: async () => undefined,
        bots: () => [{ cfg: testBot() }],
        isEnabled: () => true,
        setEnabled: () => undefined,
        isNotifyEnabled: () => true,
        setNotifyEnabled: () => undefined,
        balance: async () => 'balance',
        resetPreview: () => ({ positions: 0, closed: 0, startBalance: 100, realized: 0 }),
        resetPaper: async (_id: number, to: number) => `reset to ${to}`,
        stopLive: (who: string) => {
          calls.push(`stoplive ${who}`);
        },
        decideLive: async (id: number, nonce: string, approve: boolean, who: string) => {
          calls.push(`decide ${id} ${nonce} ${approve} ${who}`);
          return 'ok';
        },
        feedsHealth: () => ({ chain: { up: 1, total: 1 }, polynode: null }),
      });
      const fire = (u: unknown) => (cl as never as { dispatch: (x: unknown) => Promise<void> }).dispatch(u);
      return { state, fire };
    };
    const calls: string[] = [];

    // The exact shape Telegram sends for a channel post: no `from`.
    const channelPost = (text: string, chat = CHANNEL) => ({ update_id: 1, channel_post: { text, chat } });
    const dm = (text: string, id: number) => ({ update_id: 1, message: { text, from: { id }, chat: { id, type: 'private' } } });

    let t = make({ telegramAllowChannelCommands: true });
    await t.fire(channelPost('/copy on'));
    check('channel command now works', t.state.copy, 'channel post was rejected');

    await t.fire(channelPost('/alerts off'));
    check('channel /alerts works', !t.state.alerts);

    await t.fire(channelPost('/copynotify off'));
    check('channel /copynotify works', !t.state.copyNotify);
    check('/copynotify off does not stop copy module', t.state.copy);

    await t.fire(channelPost('/copynotify paper off'));
    check('channel /copynotify paper works', !t.state.copyNotifyPaper);
    check('/copynotify paper off does not stop copy module', t.state.copy);

    await t.fire(channelPost('/copynotify live off'));
    check('channel /copynotify live works', !t.state.copyNotifyLive);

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

    // Off by default now, but stopping still works from the channel.
    t = make({ telegramAllowChannelCommands: false });
    calls.length = 0;
    await t.fire(channelPost('/stoplive'));
    check('/stoplive works from the channel with channel commands off', calls[0]?.startsWith('stoplive channel') === true, calls.join('|'));
    await t.fire(channelPost('/stoplive', { id: -100999, type: 'channel', username: 'someone_else', title: 'Other' }));
    check('but not from another channel', calls.length === 1);

    // The live approval buttons: an admin, in their own DM, with a well-formed callback.
    const press = (data: string, from: number, type = 'private') => ({
      update_id: 1,
      callback_query: { id: 'q', from: { id: from, username: 'boss' }, data, message: { message_id: 5, chat: { id: from, type } } },
    });
    const nonce = 'a'.repeat(16);
    calls.length = 0;
    await t.fire(press(`lv:12:${nonce}:y`, 8249192497));
    check('an admin pressing Confirm in a DM decides the request', calls[0] === `decide 12 ${nonce} true admin @boss`, calls.join('|'));
    await t.fire(press(`lv:12:${nonce}:y`, 111111));
    check('a non-admin pressing it decides nothing', calls.length === 1);
    await t.fire(press(`lv:12:${nonce}:y`, 8249192497, 'group'));
    check('nor does an admin outside a private chat', calls.length === 1);
    await t.fire(press('lv:12:zz:y', 8249192497));
    check('nor a malformed button', calls.length === 1);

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
    const ledger = new PaperLedger(s, 1, 100, true);
    // Both sides of one market at 50c, $1 each: one must win, one must lose.
    const enter = (token: string, outcome: string) => {
      ledger.debit(1);
      s.claimEntry(1, token, '0xc', outcome, true);
      s.recordCopy({
        bot: 1,
        tokenId: token, conditionId: '0xc', outcome, title: 't', eventSlug: 'e',
        sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5,
        usd: 1, shares: 2, paper: true, status: 'filled',
      });
    };
    const settle = (token: string, outcome: string, price: number) => {
      const pos = s.findOpenPosition(1, token, true)!;
      const proceeds = pos.shares * price;
      const balance = ledger.credit(proceeds);
      s.recordCopy({
        bot: 1,
        tokenId: token, conditionId: '', outcome, title: 't', eventSlug: '',
        sourceWallet: 'resolution', side: 'SELL', sourcePrice: price, fillPrice: price,
        usd: proceeds, shares: pos.shares, paper: true, status: 'filled', detail: 'settled',
      });
      // Realised is read back from the rows, so the settlement row has to exist
      // first - the same ordering the runner uses.
      return { balance, realized: s.realizedPnl(1, true) };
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
    check('no positions left open', s.openCopyPositions(1, true) === 0);
    check('settled markets stay barred from re-entry', !s.claimEntry(1, 'tok-no', '0xc', 'No', true));

    // A 50/50 split resolution returns half.
    enter('tok-split', 'Split');
    const split = settle('tok-split', 'Split', 0.5);
    check('a split pays 50c/share', Math.abs(split.balance - 100) < 1e-9, `got ${split.balance}`);

    // A real win: bought at 25c, settles at 100c => 4x.
    ledger.debit(1);
    s.recordCopy({
      bot: 1,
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
    const meta = { conditionId: '0xc', outcome: 'X', title: 't', eventSlug: 'e', isEsports: true, isSport: false, isWeather: false, gameStartMs: 0 };
    const build = (minCopyUsd: number) => {
      const c = { ...cfg, copyPaper: true };
      const b = testBot({ minCopyUsd, dailySpendLimitUsd: 1000, maxOpenPositions: 50 });
      const ledger = new PaperLedger(s, b.id, 1000, true);
      // Book lookups would need the network, so a failure past the size gate
      // shows as "no book" - which still proves the gate itself let it through.
      return new Copier(c, b, s, ledger, async () => meta, async () => ({ ok: true, detail: 'ok' }));
    };
    const sig = (usd: number, token: string): CopySignal => ({
      wallet: WALLET_C, side: 'BUY', tokenId: token, shares: usd * 2, usd,
      price: 0.5, isMaker: false, txHash: '0x', blockNumber: 1n, logIndex: 0, seenAt: Date.now(),
    });
    const blockedBySize = (r: { reason: string }) => r.reason.includes('MIN_COPY_USD');

    // Disabled: even a $1 trade passes the size gate.
    check('MIN_COPY_USD=0 lets everything through', !blockedBySize(await build(0).handle(sig(1, 't0'), 0)));

    // A single small fill is rejected.
    const small = build(100);
    check('a $20 trade is below a $100 floor', blockedBySize(await small.handle(sig(20, 't1'), 0)));

    // The same wallet building $120 across three fills of one order passes on
    // the fill that crosses the threshold - the case a per-fill test breaks.
    const split = build(100);
    const f1 = await split.handle(sig(50, 't2'), 0);
    const f2 = await split.handle(sig(40, 't2'), 0);
    const f3 = await split.handle(sig(30, 't2'), 0);
    check('split order: $50 alone is blocked', blockedBySize(f1));
    check('split order: $90 cumulative still blocked', blockedBySize(f2));
    check('split order: passes once cumulative hits $120', !blockedBySize(f3), f3.reason);

    // Fills on a DIFFERENT outcome must not count toward the same total.
    const other = build(100);
    await other.handle(sig(60, 't3'), 0);
    check('a different outcome accumulates separately', blockedBySize(await other.handle(sig(60, 't4'), 0)));

    // And a different wallet is tracked separately too.
    const perWallet = build(100);
    await perWallet.handle(sig(60, 't5'), 0);
    const otherWallet = { ...sig(60, 't5'), wallet: WALLET_B };
    check('a different wallet accumulates separately', blockedBySize(await perWallet.handle(otherWallet, 0)));
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-ix-b. TAKER_ONLY, DEFER_UNTIL_START and MARKET_SCOPE ──────────────────
//
// Three entry gates that exist because of measured behaviour on the tracked
// wallets: passive fills are unprofitable to copy, in-play prices have already
// moved by the time we arrive, and the roster trades traditional sport rather
// than only esports.

console.log('\nTAKER_ONLY / DEFER_UNTIL_START / MARKET_SCOPE gates');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-gates-'));
  const s = new Store(join(dir, 'g.db'));
  try {
    const meta = (over: Partial<import('../copy/copier.js').MarketMeta> = {}) => ({
      conditionId: '0xc',
      outcome: 'X',
      title: 't',
      eventSlug: 'e',
      isEsports: false,
      isSport: true,
      isWeather: false,
      gameStartMs: 0,
      ...over,
    });
    const build = (
      botOver: Partial<import('../config.js').CopyBotConfig>,
      cfgOver: Partial<Config> = {},
      marketOver: Partial<import('../copy/copier.js').MarketMeta> = {},
    ) => {
      const b = testBot({ minCopyUsd: 0, dailySpendLimitUsd: 1000, maxOpenPositions: 50, ...botOver });
      const ledger = new PaperLedger(s, b.id, 1000, true);
      // A book lookup would need the network, so anything reaching it reports
      // "no book" - which still proves the gate under test let it through.
      return new Copier(
        // The scope defaults to one that admits the fixture market, so a case
        // testing one gate is never silently short-circuited by a different
        // one - the base config is esports-only and the fixture is a sport.
        { ...cfg, marketScope: 'both', ...cfgOver },
        b,
        s,
        ledger,
        async () => meta(marketOver),
        async () => ({ ok: true, detail: 'ok' }),
      );
    };
    const sig = (over: Partial<CopySignal> = {}): CopySignal => ({
      wallet: WALLET_C,
      side: 'BUY',
      tokenId: `tok-${Math.random()}`,
      shares: 200,
      usd: 100,
      price: 0.5,
      isMaker: false,
      txHash: '0x',
      blockNumber: 1n,
      logIndex: 0,
      seenAt: Date.now(),
      ...over,
    });
    const blocked = (r: { reason: string }, needle: string) => r.reason.includes(needle);

    // ── a target paused on its own (live_pause) ─────────────────────────
    const pausedBot = build({ pausedTargets: new Set([WALLET_C]) });
    check('a paused target is not bought', blocked(await pausedBot.handle(sig(), 0), 'paused'));
    check('another target of the same bot still is', !blocked(await pausedBot.handle(sig({ wallet: WALLET_B }), 0), 'paused'));

    // ── TAKER_ONLY ──────────────────────────────────────────────────────
    const off = build({ takerOnly: false });
    check('TAKER_ONLY off: a maker fill is not blocked', !blocked(await off.handle(sig({ isMaker: true }), 0), 'TAKER_ONLY'));

    const on = build({ takerOnly: true });
    check('TAKER_ONLY on: a maker fill is skipped', blocked(await on.handle(sig({ isMaker: true }), 0), 'TAKER_ONLY'));
    check('TAKER_ONLY on: a taker fill passes', !blocked(await on.handle(sig({ isMaker: false }), 0), 'TAKER_ONLY'));

    // The gate sits AFTER the size accumulator on purpose: a position built
    // passively and finished with a cross is still worth copying, on the cross.
    // Two $100 fills against a $150 floor prove it - the second can only clear
    // the floor if the first, a maker fill, was counted.
    const mixed = build({ takerOnly: true, minCopyUsd: 150 });
    const token = 'built-passively';
    const passive = await mixed.handle(sig({ tokenId: token, usd: 100, isMaker: true }), 0);
    const cross = await mixed.handle(sig({ tokenId: token, usd: 100, isMaker: false }), 0);
    check('$100 of a $150 floor is still short', blocked(passive, 'MIN_COPY_USD'), passive.reason);
    check('maker fills count toward MIN_COPY_USD', !blocked(cross, 'MIN_COPY_USD'), cross.reason);
    check('and the taker fill that crosses it is copied', !blocked(cross, 'TAKER_ONLY'), cross.reason);

    // A maker fill that clears the floor on its own is still refused - the
    // gate rejects the fill, it does not merely defer it.
    const bigMaker = build({ takerOnly: true, minCopyUsd: 150 });
    const refused = await bigMaker.handle(sig({ usd: 200, isMaker: true }), 0);
    check('a large maker fill is refused, not admitted', blocked(refused, 'TAKER_ONLY'), refused.reason);

    // An exit is never blocked by it - refusing to sell because their sell was
    // passive leaves you holding what you decided to be out of.
    const exiting = build({ takerOnly: true, exitMode: 'auto' });
    const exit = await exiting.handle(sig({ side: 'SELL', isMaker: true }), 500);
    check('TAKER_ONLY never blocks an exit', !blocked(exit, 'TAKER_ONLY'), exit.reason);

    // ── MIN_BUY_PRICE / PREGAME_ONLY (paper rules B/C and A) ─────────────
    check(
      'MIN_BUY_PRICE skips a fill under the floor',
      blocked(await build({ minBuyPrice: 0.4 }).handle(sig({ price: 0.35, usd: 1 }), 0), 'MIN_BUY_PRICE'),
    );
    check(
      'MIN_BUY_PRICE lets a fill on the floor through',
      !blocked(await build({ minBuyPrice: 0.4 }).handle(sig({ price: 0.4, usd: 1 }), 0), 'MIN_BUY_PRICE'),
    );
    {
      const kick = Date.now() - 60_000;
      const inPlay = await build({ pregameOnly: true }, {}, { gameStartMs: kick }).handle(
        sig({ blockTimeMs: Date.now(), seenAt: Date.now() }),
        0,
      );
      check('PREGAME_ONLY skips an in-play fill', blocked(inPlay, '(timing:pregame)'), inPlay.reason);
      const pre = await build({ pregameOnly: true }, {}, { gameStartMs: Date.now() + 3_600_000 }).handle(
        sig({ blockTimeMs: Date.now(), seenAt: Date.now() }),
        0,
      );
      check('PREGAME_ONLY still copies before kickoff', !blocked(pre, 'PREGAME_ONLY'), pre.reason);
      const noKick = await build({ pregameOnly: true }, {}, { gameStartMs: 0 }).handle(sig(), 0);
      check('PREGAME_ONLY leaves markets with no kickoff alone', !blocked(noKick, 'PREGAME_ONLY'), noKick.reason);
    }

    // ── DEFER_UNTIL_START_MS ─────────────────────────────────────────────
    const hoursOut = Date.now() + 3 * 3_600_000;
    const windowMs = 15 * 60_000;
    const deferBot = build(
      { deferUntilStartMs: windowMs, deferMaxPending: 2 },
      {},
      { gameStartMs: hoursOut },
    );
    const earlySig = sig({ tokenId: 'defer-early' });
    const deferred = await deferBot.handle(earlySig, 0);
    check('far-from-kickoff buy is deferred', deferred.action === 'deferred', deferred.reason);
    check('and sits in the queue', deferBot.deferredCount === 1);

    // Still holding → flush before the window must not buy.
    s.applySourceFill('defer-early', 'BUY', 100);
    const tooSoon = await deferBot.flushDeferred(Date.now());
    check('flush before the window is a no-op', tooSoon.length === 0);
    check('entry still queued', deferBot.deferredCount === 1);

    // Source exits → cancel on sell. applySourceFill returns BEFORE (as the
    // runner does); the book is already flat AFTER.
    const beforeExit = s.applySourceFill('defer-early', 'SELL', 100);
    const sell = await deferBot.handle(
      sig({ side: 'SELL', tokenId: 'defer-early', shares: 100, usd: 50, price: 0.5 }),
      beforeExit,
    );
    check('manual sell is still ignored', blocked(sell, 'sell mode manual'));
    check('but the deferred entry is cancelled', deferBot.deferredCount === 0);

    // Re-queue, then flush inside the window.
    const deferBot2 = build(
      { deferUntilStartMs: windowMs, deferMaxPending: 2 },
      {},
      { gameStartMs: hoursOut, outcome: 'Y', title: 'game-y' },
    );
    s.applySourceFill('defer-ready', 'BUY', 100);
    await deferBot2.handle(sig({ tokenId: 'defer-ready' }), 100);
    check('re-queued for flush test', deferBot2.deferredCount === 1);
    const readyAt = hoursOut - windowMs;
    const flushed = await deferBot2.flushDeferred(readyAt + 1_000);
    check('flush inside the window attempts the buy', flushed.length === 1, `got ${flushed.length}`);
    check(
      'and reaches the book (or fills) rather than staying deferred',
      flushed[0]!.action !== 'deferred',
      flushed[0]!.reason,
    );
    check('queue is empty after flush', deferBot2.deferredCount === 0);

    // Portfolio bot: two targets deferring the same outcome each keep their own
    // entry (keyed by token alone, the second was "already deferred" and lost).
    const portfolio = build(
      { wallets: [WALLET_B, WALLET_C], mode: 'mirror', deferUntilStartMs: windowMs, deferMaxPending: 8 },
      {},
      { gameStartMs: hoursOut },
    );
    const firstTarget = await portfolio.handle(sig({ tokenId: 'defer-shared', wallet: WALLET_C }), 0);
    const secondTarget = await portfolio.handle(sig({ tokenId: 'defer-shared', wallet: WALLET_B }), 0);
    check('a second target on a deferred outcome is queued too', portfolio.deferredCount === 2 && !secondTarget.reason.includes('already deferred'), secondTarget.reason);
    check('the same target again is still "already deferred"', (await portfolio.handle(sig({ tokenId: 'defer-shared', wallet: WALLET_C }), 0)).reason.includes('already deferred') && firstTarget.action === 'deferred');
    s.applySourceFill('defer-shared', 'BUY', 100);
    const both = await portfolio.flushDeferred(readyAt + 1_000);
    check('both targets are bought at the window', both.length === 2 && new Set(both.map((d) => d.signal.wallet)).size === 2, `got ${both.length}`);
    check('a source exit cancels every target on that token', (await (async () => {
      await portfolio.handle(sig({ tokenId: 'defer-exit', wallet: WALLET_C }), 0);
      await portfolio.handle(sig({ tokenId: 'defer-exit', wallet: WALLET_B }), 0);
      return portfolio.cancelDeferred('defer-exit', 'test') && portfolio.deferredCount === 0;
    })()));

    // Markets with no kickoff ignore defer.
    const noKick = build({ deferUntilStartMs: windowMs }, {}, { gameStartMs: 0 });
    check(
      'no-kickoff market is not deferred',
      (await noKick.handle(sig({ tokenId: 'no-kick' }), 0)).action !== 'deferred',
    );

    // Near kickoff already → buy path, not defer.
    const soonKick = Date.now() + 5 * 60_000;
    const near = build(
      { deferUntilStartMs: windowMs },
      {},
      { gameStartMs: soonKick },
    );
    check(
      'already inside the window is not deferred',
      (await near.handle(sig({ tokenId: 'near-kick' }), 0)).action !== 'deferred',
    );

    // ── MARKET_SCOPE ────────────────────────────────────────────────────
    const sportMarket = { isEsports: false, isSport: true };
    const esportMarket = { isEsports: true, isSport: false };
    const neither = { isEsports: false, isSport: false };

    const scoped = (scope: Config['marketScope'], market: Partial<import('../copy/copier.js').MarketMeta>) =>
      build({}, { marketScope: scope }, market);

    check('scope=esports rejects a sport', blocked(await scoped('esports', sportMarket).handle(sig(), 0), 'MARKET_SCOPE'));
    check('scope=esports accepts an esport', !blocked(await scoped('esports', esportMarket).handle(sig(), 0), 'MARKET_SCOPE'));
    check('scope=sports rejects an esport', blocked(await scoped('sports', esportMarket).handle(sig(), 0), 'MARKET_SCOPE'));
    check('scope=sports accepts a sport', !blocked(await scoped('sports', sportMarket).handle(sig(), 0), 'MARKET_SCOPE'));
    check('scope=both accepts a sport', !blocked(await scoped('both', sportMarket).handle(sig(), 0), 'MARKET_SCOPE'));
    check('scope=both accepts an esport', !blocked(await scoped('both', esportMarket).handle(sig(), 0), 'MARKET_SCOPE'));
    check('scope=both still rejects politics', blocked(await scoped('both', neither).handle(sig(), 0), 'MARKET_SCOPE'));
    check('scope=all accepts anything', !blocked(await scoped('all', neither).handle(sig(), 0), 'MARKET_SCOPE'));

    // ── COPY<N>_SCOPE: a bot's own scope overrides MARKET_SCOPE ─────────
    const weatherMarket = { isEsports: false, isSport: false, isWeather: true };
    const own = (scope: import('../config.js').CopyScope, market: Partial<import('../copy/copier.js').MarketMeta>) =>
      build({ scope }, { marketScope: 'both' }, market);

    check('MARKET_SCOPE=both alone rejects weather', blocked(await scoped('both', weatherMarket).handle(sig(), 0), 'MARKET_SCOPE'));
    check('bot SCOPE=weather accepts weather under MARKET_SCOPE=both', !blocked(await own(['weather'], weatherMarket).handle(sig(), 0), 'SCOPE'));
    check('bot SCOPE=weather rejects an esport', blocked(await own(['weather'], esportMarket).handle(sig(), 0), 'SCOPE=weather'));
    check('bot SCOPE=weather rejects politics', blocked(await own(['weather'], neither).handle(sig(), 0), 'SCOPE=weather'));
    check('bot SCOPE=esports,weather accepts both', !blocked(await own(['esports', 'weather'], esportMarket).handle(sig(), 0), 'SCOPE') &&
      !blocked(await own(['esports', 'weather'], weatherMarket).handle(sig(), 0), 'SCOPE'));
    check('bot SCOPE=all accepts politics', !blocked(await own('all', neither).handle(sig(), 0), 'SCOPE'));

    // ── a target's own scope: gate, inside the bot's (8c0b, an esports
    // target, was copied on two NFL games on slot 100 on 2026-11-02) ──
    const targetScoped = (scope: readonly import('../config.js').MarketCategory[], market: Partial<import('../copy/copier.js').MarketMeta>) =>
      build({ wallets: [WALLET_C], targets: new Map([[WALLET_C, { scope }]]) }, { marketScope: 'both' }, market);
    check("a target scoped to esports is not copied on a sport", blocked(await targetScoped(['esports'], sportMarket).handle(sig(), 0), "target's scope:esports"));
    check('it is still copied on an esport', !blocked(await targetScoped(['esports'], esportMarket).handle(sig(), 0), 'scope'));
    check('a target scope cannot widen the bot past its own', blocked(await targetScoped(['weather'], weatherMarket).handle(sig(), 0), 'MARKET_SCOPE'));
    check('a target with no scope: follows the bot', !blocked(await build({ wallets: [WALLET_C] }, { marketScope: 'both' }, sportMarket).handle(sig(), 0), 'scope'));

    // ── COPY<N>_MAX_BUY_PRICE ───────────────────────────────────────────
    check('bot MAX_BUY_PRICE=0.9 rejects a 92c buy', blocked(await build({ maxBuyPrice: 0.9 }).handle(sig({ price: 0.92 }), 0), 'MAX_BUY_PRICE'));
    check('bot MAX_BUY_PRICE=0.95 passes a 92c buy', !blocked(await build({ maxBuyPrice: 0.95 }).handle(sig({ price: 0.92 }), 0), 'MAX_BUY_PRICE'));
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-u. An unreadable delayed order is settled from the account's trades ──
//
// Polymarket holds in-play orders ("delayed") and forgets ones that expire
// unmatched, so getOrder never answers for them. The account's own buys of the
// token in the two minutes after the order decide it instead.

console.log('\nunreadable delayed orders: settled from the account');
{
  const at = 1_800_000_000_000;
  const trade = (over: Partial<{ asset: string; side: 'BUY' | 'SELL'; size: number; price: number; timestamp: number }>) => ({
    asset: 'tokD', side: 'BUY' as const, size: 1, price: 0.5, timestamp: Math.floor(at / 1000) + 3, ...over,
  });
  check('no trade on the account = nothing filled', settleFromAccountTrades({ tokenId: 'tokD', createdAt: at }, []).filled === false);
  const got = settleFromAccountTrades({ tokenId: 'tokD', createdAt: at }, [trade({ size: 1, price: 0.68 }), trade({ size: 0.45, price: 0.7 })]);
  check(
    "the account's buys right after the order are the fill",
    got.filled && Math.abs(got.shares - 1.45) < 1e-9 && Math.abs(got.usd - (0.68 + 0.315)) < 1e-9,
    JSON.stringify(got),
  );
  const unrelated = settleFromAccountTrades({ tokenId: 'tokD', createdAt: at }, [
    trade({ asset: 'other' }),
    trade({ side: 'SELL' }),
    trade({ timestamp: Math.floor(at / 1000) + 600 }),
    trade({ timestamp: Math.floor(at / 1000) - 60 }),
  ]);
  check('other tokens, sells and buys outside the window do not count', unrelated.filled === false);

  const dir = mkdtempSync(join(tmpdir(), 'polybot-recon-'));
  const s = new Store(join(dir, 'r.db'));
  try {
    const row = (status: string, orderId: string) =>
      s.recordCopy({
        bot: 100, tokenId: 'tokD', conditionId: '0xc', outcome: 'X', title: 't', eventSlug: 'e',
        sourceWallet: WALLET_A, side: 'BUY', sourcePrice: 0.68, fillPrice: 0.69,
        usd: 1, shares: 0, paper: false, status, orderId,
      });
    row('unconfirmed', '0xaaa');
    const [only] = s.listUnconfirmed();
    check('a lone unreadable order can be attributed', !!only && !s.hasLiveBuyNear(100, 'tokD', only.createdAt, 120_000, only.id));
    // A pending order counts before it is booked: its dollars and its outcome.
    check('limits: an unconfirmed buy counts toward the daily spend', s.spentToday(100, false) >= 1 - 1e-9, String(s.spentToday(100, false)));
    check('limits: and toward open positions', s.openCopyPositions(100, false) === 1, String(s.openCopyPositions(100, false)));
    check('limits: and toward the per-outcome rail', Math.abs(s.pendingUsd(100, 'tokD', false) - 1) < 1e-9);
    check('limits: findUnconfirmedByOrder finds it', s.findUnconfirmedByOrder('0xaaa')?.tokenId === 'tokD');
    row('filled', '0xbbb');
    check('a second live buy of the token nearby makes it ambiguous', !!only && s.hasLiveBuyNear(100, 'tokD', only.createdAt, 120_000, only.id));

    // Ambiguous groups are settled together instead of being skipped forever.
    const t0 = Date.now() - 600_000;
    const tr = (size: number, price: number, dt = 1_000) => ({ asset: 'tokG', side: 'BUY' as const, size, price, timestamp: (t0 + dt) / 1000 });
    const g = [
      { id: 1, status: 'filled', usd: 1, shares: 2, createdAt: t0 },
      { id: 2, status: 'unconfirmed', usd: 1, shares: 0, createdAt: t0 + 500 },
    ];
    const both = settleGroupFromAccountTrades(g, 'tokG', [tr(2, 0.5), tr(2, 0.5, 1_500)]);
    const got2 = both.get(2);
    check('group: the pending order gets what the filled one did not book', !!got2 && got2.filled && Math.abs(got2.shares - 2) < 1e-9, JSON.stringify(got2));
    check('group: nothing beyond the booked rows = a miss', settleGroupFromAccountTrades(g, 'tokG', [tr(2, 0.5)]).get(2)?.filled === false);
    const two = settleGroupFromAccountTrades(
      [{ id: 3, status: 'unconfirmed', usd: 1, shares: 0, createdAt: t0 }, { id: 4, status: 'unconfirmed', usd: 3, shares: 0, createdAt: t0 }],
      'tokG',
      [tr(8, 0.5)],
    );
    const a = two.get(3);
    const b = two.get(4);
    check('group: two pending orders split it by the dollars each sent', !!a && !!b && a.filled && b.filled && Math.abs(a.shares - 2) < 1e-9 && Math.abs(b.shares - 6) < 1e-9);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-v. Portfolio bots: per-target gates, per-target entries, feed race ──
//
// A live portfolio bot follows several targets with different best settings,
// copies every target's signals (two targets on one outcome = two copies, each
// on its own target's book), and takes each fill from whichever feed - polynode
// or the chain - reports it first, exactly once.

console.log('\nportfolio bots and the feed race');
{
  check('slot 100 is the live block', slotRange(100).category === 'live' && isLiveSlot(100) && isLiveSlot(110));
  check('slot 99 is not live', !isLiveSlot(99) && slotRange(99).category === 'sports');
  check('the live block has its own chain feed', slotRange(100).rpcKey === 'POLYGON_RPC_URL_4' && slotRange(110).rpcKey === 'POLYGON_RPC_URL_4');

  // gatesFor: a target's overrides over the bot's values.
  const pbot = testBot({
    wallets: [WALLET_A, WALLET_B],
    minCopyUsd: 50,
    maxSlippageCents: 5,
    sizeUsd: 1,
    targets: new Map([[WALLET_A, { minCopyUsd: 100, maxSlippageCents: 1, dailySpendLimitUsd: 2 }]]),
  });
  const gA = gatesFor(pbot, WALLET_A);
  const gB = gatesFor(pbot, WALLET_B);
  check('target override wins', gA.minCopyUsd === 100 && gA.maxSlippageCents === 1 && gA.targetDailyLimitUsd === 2);
  check('target without a line uses the bot', gB.minCopyUsd === 50 && gB.maxSlippageCents === 5 && gB.targetDailyLimitUsd === 0);
  check('unset field falls back to the bot', gA.sizeUsd === 1);

  // The dashboard shows each target's gates as the copier applies them, every
  // followed target even before its first copy, and a dropped target's results.
  const rowsShown = portfolioTargets(cfg, pbot, [
    // 1 sh @ 0.2 + 9 sh @ 0.8 → VWAP 7.4/10=0.74, mean (0.2+0.8)/2=0.5.
    // fillNotional is the VWAP numerator (not staked: live usd can include fee).
    { wallet: WALLET_A, category: 'esports', entries: 2, staked: 7.4, shares: 10, fillNotional: 7.4, priceSum: 1.0, closed: 2, wins: 1, realized: 0.4, open: 0 },
    { wallet: WALLET_C, category: 'esports', entries: 5, staked: 5, shares: 10, fillNotional: 5, priceSum: 2.5, closed: 5, wins: 2, realized: -1, open: 0 },
  ]);
  const shownA = rowsShown.find((r) => r.wallet === WALLET_A);
  const shownB = rowsShown.find((r) => r.wallet === WALLET_B);
  const shownC = rowsShown.find((r) => r.wallet === WALLET_C);
  check('a target line shows its own gates', shownA?.gates?.minCopyUsd === 100 && shownA.gates.maxSlippageCents === 1 && shownA.gates.dailyLimitUsd === 2 && shownA.gates.custom === true);
  check("a target's results ride with its gates", shownA?.entries === 2 && shownA.name === 'Whale-A');
  check("a target's VWAP buy is fillNotional ÷ shares", Math.abs((shownA?.avgBuy ?? 0) - 0.74) < 1e-9 && shownC?.avgBuy === 0.5);
  check("and its mean buy is sum(prices) ÷ buys", shownA?.avgBuyMean === 0.5 && shownC?.avgBuyMean === 0.5);
  check('a target not yet traded is still listed, on the bot defaults', shownB?.entries === 0 && shownB.gates?.minCopyUsd === 50 && shownB.gates.custom === false && shownB.avgBuy === 0 && shownB.avgBuyMean === 0);
  check('a former target keeps its results, without gates', shownC?.gates === null && shownC.realized === -1);

  // Store: claims per target, legacy '' claims block every target.
  const dir = mkdtempSync(join(tmpdir(), 'polybot-portfolio-'));
  const s = new Store(join(dir, 'p.db'));
  const realFetch = globalThis.fetch;
  // A 50c book with plenty of depth, so every buy fills at 0 slip.
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('/book?')) {
      return new Response(JSON.stringify({ asks: [{ price: '0.5', size: '10000' }], bids: [{ price: '0.5', size: '10000' }] }));
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  try {
    check('target A claims an outcome', s.claimEntry(40, 'tokX', '0xc', 'X', true, WALLET_A));
    check('target B claims the same outcome too', s.claimEntry(40, 'tokX', '0xc', 'X', true, WALLET_B));
    check('target A cannot claim it twice', !s.claimEntry(40, 'tokX', '0xc', 'X', true, WALLET_A));
    check('entered-before is per target', s.hasEnteredBefore(40, 'tokX', true, WALLET_A) && !s.hasEnteredBefore(40, 'tokY', true, WALLET_A));
    check('a bot-wide claim blocks every target', s.claimEntry(41, 'tokZ', '0xc', 'Z', true, '') && !s.claimEntry(41, 'tokZ', '0xc', 'Z', true, WALLET_A));
    s.releaseEntry(40, 'tokX', true, WALLET_A);
    check('releasing frees only that target', !s.hasEnteredBefore(40, 'tokX', true, WALLET_A) && s.hasEnteredBefore(40, 'tokX', true, WALLET_B));

    const meta = {
      conditionId: '0xc', outcome: 'X', title: 't', eventSlug: 'e',
      isEsports: true, isSport: false, isWeather: false, gameStartMs: 0,
    };
    const sig = (wallet: string, tokenId: string, usd = 200): CopySignal => ({
      wallet, side: 'BUY', tokenId, shares: usd / 0.5, usd, price: 0.5, isMaker: false,
      txHash: `0x${Math.random().toString(16).slice(2)}`, blockNumber: 1n, logIndex: 0, seenAt: Date.now(),
    });
    const mk = (botOver: Partial<import('../config.js').CopyBotConfig>) => {
      const b = testBot({ id: 42, wallets: [WALLET_A, WALLET_B], dailySpendLimitUsd: 1000, ...botOver });
      return new Copier({ ...cfg, marketScope: 'all' }, b, s, new PaperLedger(s, b.id, 1000, true), async () => meta, async () => ({ ok: true, detail: 'ok' }));
    };

    const c = mk({ targets: new Map([[WALLET_A, { minCopyUsd: 500 }]]) });
    const smallA = await c.handle(sig(WALLET_A, 'p1', 200), 0);
    check("target A's own MIN_COPY_USD gates it", smallA.action === 'skipped' && smallA.reason.includes('MIN_COPY_USD (500)'), smallA.reason);
    const smallB = await c.handle(sig(WALLET_B, 'p1', 200), 0);
    check('target B is copied under the bot default', smallB.action === 'filled', smallB.reason);
    const bigA = await c.handle(sig(WALLET_A, 'p1', 600), 0);
    check('target A on the same outcome is its own copy', bigA.action === 'filled', bigA.reason);
    const rows = s.targetBreakdown(42, true);
    check('each copy is booked to its own target', rows.length === 2 && rows.every((r) => r.entries === 1), JSON.stringify(rows));
    check('a position lists every target it was bought from', new Set(s.positionSources(42, true).get('p1')).size === 2, JSON.stringify([...s.positionSources(42, true)]));
    // A manual sale (holdings sync, source 'manual') closes both targets' lots,
    // valued at the position's exit price - it used to leave them 'open'.
    const pos = s.findOpenPosition(42, 'p1', true)!;
    s.recordCopy({ bot: 42, tokenId: 'p1', conditionId: '0xc', outcome: 'X', title: 't', eventSlug: 'e', sourceWallet: 'manual', side: 'SELL', sourcePrice: 0.6, fillPrice: 0.6, usd: pos.shares * 0.6, shares: pos.shares, paper: true, status: 'filled' });
    const sold = s.targetBreakdown(42, true);
    check('a manual sale closes every target lot on it', sold.every((r) => r.open === 0 && r.closed === 1), JSON.stringify(sold));
    // Whole-share live fills leave a few thousandths. The position list hides
    // that (OPEN_DUST_SHARES); the portfolio was still calling it open
    // (slot 100, 2026-11-09: three lots, Open positions empty).
    const dust = { bot: 47, tokenId: 'dust', conditionId: '0xc', outcome: 'T1', title: 't', eventSlug: 'e', sourceWallet: WALLET_A, side: 'BUY', sourcePrice: 0.55, fillPrice: 0.55, usd: 10.23, shares: 18.519, paper: true, status: 'filled' };
    s.recordCopy(dust);
    s.recordCopy({ ...dust, side: 'SELL', sourcePrice: 0.05, fillPrice: 0.05, usd: 0.882, shares: 18.51 });
    const dustRows = s.targetBreakdown(47, true);
    check('a remainder under 0.01 shares is closed, not open', dustRows.length === 1 && dustRows[0]!.open === 0 && dustRows[0]!.closed === 1, JSON.stringify(dustRows));
    const part = { ...dust, bot: 48, tokenId: 'part', shares: 10, usd: 5 };
    s.recordCopy(part);
    s.recordCopy({ ...part, side: 'SELL', shares: 9, usd: 4 });
    const partRows = s.targetBreakdown(48, true);
    check('a 1-share remainder stays open', partRows.length === 1 && partRows[0]!.open === 1 && partRows[0]!.closed === 0, JSON.stringify(partRows));
    check('and books their P&L at the exit price', sold.every((r) => Math.abs(r.realized - (0.6 * (r.staked / pos.entryPrice) * (1 - 0) - r.staked)) < 0.05 || r.realized > 0), JSON.stringify(sold));

    const capped = mk({ id: 43, maxUsdPerOutcome: 1 } as never);
    const first = await capped.handle(sig(WALLET_A, 'p2'), 0);
    const second = await capped.handle(sig(WALLET_B, 'p2'), 0);
    check('MAX_USD_PER_OUTCOME lets the first copy in', first.action === 'filled', first.reason);
    check('and caps the second, saying so', second.action === 'skipped' && second.reason.startsWith('capped:'), second.reason);

    const daily = mk({ id: 44, targets: new Map([[WALLET_A, { dailySpendLimitUsd: 1 }]]) } as never);
    await daily.handle(sig(WALLET_A, 'p3'), 0);
    const over = await daily.handle(sig(WALLET_A, 'p4'), 0);
    const other = await daily.handle(sig(WALLET_B, 'p4'), 0);
    check("a target's daily limit stops that target", over.action === 'skipped' && over.reason.includes("this target's daily limit"), over.reason);
    check('and not the others', other.action === 'filled', other.reason);

    // MAX_DAYS_TO_END: a 38-day outright is skipped, a same-day match is not,
    // and a market with no end date is skipped (those are outrights), though
    // only when the filter is on.
    const dayBot = testBot({ id: 45, wallets: [WALLET_A], dailySpendLimitUsd: 1000, maxDaysToEnd: 3 });
    const withEnd = (endMs: number | undefined) =>
      new Copier({ ...cfg, marketScope: 'all' }, dayBot, s, new PaperLedger(s, 45, 1000, true), async () => ({ ...meta, endMs }), async () => ({ ok: true, detail: 'ok' }));
    const outright = await withEnd(Date.now() + 38.7 * 86_400_000).handle(sig(WALLET_A, 'd1'), 0);
    check('MAX_DAYS_TO_END skips a 38-day outright', outright.action === 'skipped' && outright.reason.includes('MAX_DAYS_TO_END (3)'), outright.reason);
    const match = await withEnd(Date.now() + 0.3 * 86_400_000).handle(sig(WALLET_A, 'd2'), 0);
    check('and copies a same-day match', match.action === 'filled', match.reason);
    const unknown = await withEnd(undefined).handle(sig(WALLET_A, 'd3'), 0);
    check('an unknown end date is skipped, saying why', unknown.action === 'skipped' && unknown.reason.includes('no end date'), unknown.reason);
    const offBot = testBot({ id: 46, wallets: [WALLET_A], dailySpendLimitUsd: 1000, maxDaysToEnd: 0 });
    const off = await new Copier({ ...cfg, marketScope: 'all' }, offBot, s, new PaperLedger(s, 46, 1000, true), async () => ({ ...meta, endMs: undefined }), async () => ({ ok: true, detail: 'ok' })).handle(sig(WALLET_A, 'd4'), 0);
    check('but copied when MAX_DAYS_TO_END is off', off.action === 'filled', off.reason);

    // Counted from when the copy would be bought (2026-11-05): 6918 backed
    // DK vs BLG 3-4 days before the match, and those buys were skipped though
    // the defer would have bought them minutes before kickoff.
    const DAY = 86_400_000;
    const early = testBot({ id: 47, wallets: [WALLET_A], dailySpendLimitUsd: 1000, maxDaysToEnd: 3, deferUntilStartMs: 900_000, deferMaxPending: 100 });
    const at = (gameStartMs: number, endMs: number) =>
      new Copier({ ...cfg, marketScope: 'all' }, early, s, new PaperLedger(s, 47, 1000, true), async () => ({ ...meta, gameStartMs, endMs }), async () => ({ ok: true, detail: 'ok' }));
    const ahead = await at(Date.now() + 3.5 * DAY, Date.now() + 3.7 * DAY).handle(sig(WALLET_A, 'd5'), 0);
    check('a match backed days ahead is deferred, not skipped by MAX_DAYS_TO_END', ahead.action === 'deferred', ahead.reason);
    const outlong = await at(Date.now() + 2 * DAY, Date.now() + 38 * DAY).handle(sig(WALLET_A, 'd6'), 0);
    check('a market ending weeks after its kickoff is still skipped', outlong.action === 'skipped' && outlong.reason.includes('after the copy would be bought'), outlong.reason);
    const noStart = await at(0, Date.now() + 4 * DAY).handle(sig(WALLET_A, 'd7'), 0);
    check('with no kickoff it counts from now', noStart.action === 'skipped' && noStart.reason.includes('MAX_DAYS_TO_END (3)'), noStart.reason);

    // A game market's end is its kickoff plus the match, not Gamma's 7-day
    // placeholder (market-end.ts): tennis in play was skipped until 2026-11-16.
    const game = (sportsMarketType: string, eventTitle: string) => {
      const k = Date.now() - 3_600_000;
      return new Copier({ ...cfg, marketScope: 'all' }, early, s, new PaperLedger(s, 47, 1000, true), async () => ({ ...meta, gameStartMs: k, endMs: k + 7 * DAY, sportsMarketType, eventTitle }), async () => ({ ok: true, detail: 'ok' }));
    };
    const tennisLive = await game('moneyline', 'Helsinki: Luka Mikrut vs Michael Agwi').handle(sig(WALLET_A, 'd8'), 0);
    check('a tennis match in play with a 7-day placeholder end is copied', tennisLive.action === 'filled', tennisLive.reason);
    const testMatch = await game('moneyline', 'Test Match: South Africa vs Bangladesh').handle(sig(WALLET_A, 'd9'), 0);
    check('a five-day Test match is still skipped', testMatch.action === 'skipped' && testMatch.reason.includes('MAX_DAYS_TO_END (3)'), testMatch.reason);
  } finally {
    globalThis.fetch = realFetch;
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }

  // polynode fill → signal.
  const wallets = new Set([WALLET_A]);
  const takerFill = fromPolynodeFill(
    // polynode names the exchange as taker on a wallet's own taker fill (measured 2026-10-21).
    { user: WALLET_A, taker: '0x4bfb41d5b3570defd03c39a9a4d8de6bd8b8982e', side: 'BUY', price: 0.42, shares_normalized: 10, token_id: '123', tx_hash: '0xT', order_hash: '0xO' },
    wallets,
  );
  check('polynode taker fill maps to a BUY signal', !!takerFill && takerFill.side === 'BUY' && !takerFill.isMaker && Math.abs(takerFill.usd - 4.2) < 1e-9 && takerFill.feed === 'polynode');
  const makerFill = fromPolynodeFill(
    { user: WALLET_A, taker: WALLET_B, side: 'SELL', price: 0.6, shares: 5_000_000, token_id: '9', tx_hash: '0xU' },
    wallets,
  );
  check('polynode maker fill keeps its side and raw shares', !!makerFill && makerFill.side === 'SELL' && makerFill.isMaker && makerFill.shares === 5);
  check('a neg-risk taker fill is a taker fill too', fromPolynodeFill({ user: WALLET_A, taker: '0xc5d563a36ae78145c45a50134d48a1215220f80a', side: 'BUY', price: 0.5, shares: 1e6, token_id: '1', tx_hash: '0x2' }, wallets)?.isMaker === false);
  check('a fill by another wallet is not ours', fromPolynodeFill({ user: WALLET_B, side: 'BUY', price: 0.5, shares: 1e6, token_id: '1', tx_hash: '0x1' }, wallets) === null);

  // Feed race: first feed owns the fill; the other feed's reports are dropped.
  const race = new FeedRace();
  const base = (feed: 'chain' | 'polynode', seenAt: number): CopySignal => ({
    wallet: WALLET_A, side: 'BUY', tokenId: '123', shares: 1, usd: 0.5, price: 0.5, isMaker: false,
    txHash: '0xRACE', blockNumber: 1n, logIndex: 0, seenAt, feed,
  });
  check('polynode first owns the fill', race.claim('polynode', base('polynode', 1_000), 1_000));
  check("the chain's later report is dropped", !race.claim('chain', base('chain', 4_000), 4_000));
  check('and so is its next log of the same tx', !race.claim('chain', { ...base('chain', 4_001), logIndex: 1 }, 4_001));
  const drained = race.drain();
  check('the lead is measured (3s)', drained.matched === 1 && drained.medianLeadMs === 3_000 && drained.sideMismatch === 0, JSON.stringify(drained));
  const race2 = new FeedRace();
  check('chain first owns the fill', race2.claim('chain', { ...base('chain', 1_000), txHash: '0xR2' }, 1_000));
  check('more chain logs of it still act', race2.claim('chain', { ...base('chain', 1_001), txHash: '0xR2', logIndex: 3 }, 1_001));
  check("polynode's late report is dropped", !race2.claim('polynode', { ...base('polynode', 2_000), txHash: '0xR2' }, 2_000));

  // Mismatch counter: both feeds report the wallet's own order, so any side or
  // token difference is a real disagreement.
  const race3 = new FeedRace();
  race3.claim('chain', { ...base('chain', 1_000), txHash: '0xC1' }, 1_000);
  race3.claim('polynode', { ...base('polynode', 1_100), txHash: '0xC1' }, 1_100);
  check('the same side and token is no mismatch', race3.drain().sideMismatch === 0);
  race3.claim('chain', { ...base('chain', 2_000), txHash: '0xC2', side: 'SELL' }, 2_000);
  race3.claim('polynode', { ...base('polynode', 2_100), txHash: '0xC2', side: 'BUY' }, 2_100);
  check('opposite sides on the same token are a mismatch', race3.drain().sideMismatch === 1);
  race3.claim('chain', { ...base('chain', 3_000), txHash: '0xC3', tokenId: 'NO' }, 3_000);
  race3.claim('polynode', { ...base('polynode', 3_100), txHash: '0xC3', tokenId: 'YES' }, 3_100);
  check('the same side on the other outcome is a mismatch', race3.drain().sideMismatch === 1);
  race3.claim('chain', { ...base('chain', 4_000), txHash: '0xC4', orderHash: '0xo', price: 0.5, shares: 100 }, 4_000);
  race3.claim('polynode', { ...base('polynode', 4_100), txHash: '0xC4', orderHash: '0xO', price: 0.52, shares: 100 }, 4_100);
  check('the same order at a different price is a price/size mismatch', race3.drain().amountMismatch === 1);
  race3.claim('chain', { ...base('chain', 5_000), txHash: '0xC5', orderHash: '0xp', price: 0.5, shares: 100 }, 5_000);
  race3.claim('polynode', { ...base('polynode', 5_100), txHash: '0xC5', orderHash: '0xq', price: 0.6, shares: 40 }, 5_100);
  check('different orders in one tx are not compared on size', race3.drain().amountMismatch === 0);

  // Watcher: one socket at a time, and a hung attempt is retried (2026-10-22 23:53 JST:
  // a reconnect neither opened nor closed and polynode stayed down until a restart).
  {
    type Listener = (ev: { data?: unknown }) => void;
    class FakeSocket implements PolynodeSocket {
      readyState = 0;
      closed = false;
      sent: string[] = [];
      private readonly on = new Map<string, Listener[]>();
      addEventListener(type: string, l: Listener): void {
        this.on.set(type, [...(this.on.get(type) ?? []), l]);
      }
      send(data: string): void {
        this.sent.push(data);
      }
      close(): void {
        this.closed = true;
        this.readyState = 3;
      }
      fire(type: string, ev: { data?: unknown } = {}): void {
        if (type === 'open') this.readyState = 1;
        for (const l of this.on.get(type) ?? []) l(ev);
      }
    }
    const sockets: FakeSocket[] = [];
    let overlap = 0;
    const pn = new PolynodeWatcher('k', [WALLET_A], () => {}, {
      createSocket: () => {
        if (sockets.some((x) => !x.closed)) overlap++;
        const ws = new FakeSocket();
        sockets.push(ws);
        return ws;
      },
      connectTimeoutMs: 30,
      reconnectMs: [10],
    });
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    pn.start();
    await wait(60);
    check('a socket that never opens is abandoned and retried', sockets.length >= 2 && sockets[0]!.closed, `sockets ${sockets.length}`);
    const current = sockets[sockets.length - 1]!;
    current.fire('open');
    check('the retry connects and subscribes', pn.health().connected && current.sent.some((m) => m.includes('"subscribe"')));
    const before = sockets.length;
    sockets[0]!.fire('close');
    await wait(50);
    check("a stale socket's late close starts no second connection", sockets.length === before && pn.health().connected, `sockets ${before} -> ${sockets.length}`);
    current.fire('close');
    await wait(30);
    check('a dropped connection reconnects', sockets.length === before + 1 && current.closed);
    // A live target approved or removed: the list changes on the SAME watcher.
    // Opened at once: a further wait outlived the 30 ms connect timeout on a
    // busy machine, which swapped in another socket and failed the next checks.
    sockets[sockets.length - 1]!.fire('open');
    const beforeSet = sockets.length;
    check('an unchanged wallet list does not reconnect', !pn.setWallets([WALLET_A]) && sockets.length === beforeSet);
    check('a new wallet list resubscribes', pn.setWallets([WALLET_A, WALLET_B]) && sockets.length === beforeSet + 1 && sockets[beforeSet - 1]!.closed);
    sockets[sockets.length - 1]!.fire('open');
    const sub = sockets[sockets.length - 1]!.sent.find((m) => m.includes('"subscribe"')) ?? '';
    check('and the new subscription carries both wallets', sub.includes(WALLET_A) && sub.includes(WALLET_B), sub);
    pn.stop();
    check('never more than one polynode socket open at once', overlap === 0 && sockets.every((x) => x.closed), `overlaps ${overlap}`);
  }

  // Silence check: an OPEN socket with no frames is unhealthy and reconnects
  // (project review 2026-11-19 §4.4 #5) - still one socket at a time.
  {
    type Listener = (ev: { data?: unknown }) => void;
    class FakeSocket implements PolynodeSocket {
      readyState = 0;
      closed = false;
      sent: string[] = [];
      private readonly on = new Map<string, Listener[]>();
      addEventListener(type: string, l: Listener): void {
        this.on.set(type, [...(this.on.get(type) ?? []), l]);
      }
      send(data: string): void {
        this.sent.push(data);
      }
      close(): void {
        this.closed = true;
        this.readyState = 3;
      }
      fire(type: string, ev: { data?: unknown } = {}): void {
        if (type === 'open') this.readyState = 1;
        for (const l of this.on.get(type) ?? []) l(ev);
      }
    }
    const sockets: FakeSocket[] = [];
    const pn = new PolynodeWatcher('k', [WALLET_A], () => {}, {
      createSocket: () => {
        const ws = new FakeSocket();
        sockets.push(ws);
        return ws;
      },
      connectTimeoutMs: 5_000,
      reconnectMs: [10],
      silentAfterMs: 40,
    });
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    pn.start();
    sockets[0]!.fire('open');
    check('just-opened socket is healthy (open counts as activity)', pn.health().healthy && !pn.health().silent);
    await wait(60);
    check('open socket with no frame past silentAfterMs is silent', pn.health().silent && !pn.health().healthy);
    const before = sockets.length;
    check('nudgeIfSilent reconnects the silent socket', pn.nudgeIfSilent() && sockets.length === before + 1 && sockets[0]!.closed);
    sockets[sockets.length - 1]!.fire('open');
    check('reconnect is healthy again', pn.health().healthy);
    pn.stop();
  }
}

// ── 1a-v2. Live order read-back ─────────────────────────────────────────
//
// The CLOB client RETURNS {error, status} on an HTTP error instead of throwing.
// Read as an order that was "open, 0 matched" - a fill booked as a miss, its
// claim released and the outcome free to be bought again.

console.log('\nlive order read-back');
{
  const placer = new OrderPlacer(`0x${'1'.repeat(64)}`, WALLET_A, 3);
  let reply: unknown = null;
  Object.assign(placer as unknown as Record<string, unknown>, { ready: true, client: { getOrder: async () => reply } });
  reply = { error: 'Too Many Requests', status: 429 };
  const busy = await placer.reconcileOrder('0xord', 0.5, 1);
  check('an HTTP error reply is unreadable, not a miss', !busy.ok && busy.unconfirmed === true, busy.detail);
  reply = { id: '0xord', status: 'DELAYED', size_matched: '0', price: '0.5' };
  const delayed = await placer.reconcileOrder('0xord', 0.5, 1);
  check('a still-delayed order stays unconfirmed', !delayed.ok && delayed.unconfirmed === true, delayed.detail);
  const confirm = (placer as unknown as { confirmPending: (id: string, p: number, usd: number, wait: number) => Promise<{ ok: boolean; unconfirmed?: boolean; detail: string }> }).confirmPending;
  const waited = await confirm.call(placer, '0xord', 0.5, 1, 50);
  check('a delayed order still open at the deadline goes to reconciliation', !waited.ok && waited.unconfirmed === true, waited.detail);
  reply = { id: '0xord', status: 'CANCELED', size_matched: '0' };
  const missed = await placer.reconcileOrder('0xord', 0.5, 1);
  check('a terminal order with nothing matched is a miss', !missed.ok && !missed.unconfirmed, missed.detail);
  reply = { id: '0xord', status: 'MATCHED', size_matched: '2.5', price: '0.5' };
  const got = await placer.reconcileOrder('0xord', 0.5, 1);
  check('a matched order books its shares', got.ok && got.shares === 2.5 && Math.abs((got.price ?? 0) - 0.4) < 1e-9, got.detail);

  // A delayed accept is confirmed in the background, off the serial queue.
  const bg = new OrderPlacer(`0x${'2'.repeat(64)}`, WALLET_A, 3);
  let order: unknown = null;
  let posted: unknown = { success: true, status: 'delayed', orderID: '0xdelayed' };
  Object.assign(bg as unknown as Record<string, unknown>, {
    ready: true,
    client: { createAndPostMarketOrder: async () => posted, getOrder: async () => order },
  });
  const settledWith = new Promise<{ id: string; ok: boolean; shares?: number }>((resolve) => {
    bg.onDelayedSettled = (id, o) => resolve({ id, ok: o.ok, shares: o.shares });
  });
  order = { id: '0xdelayed', status: 'DELAYED', size_matched: '0' };
  const t0 = Date.now();
  const placed = await bg.buy('tok', 1, 0.5);
  check('a delayed buy returns at once as pending', !placed.ok && placed.pending === true && placed.unconfirmed === true && placed.orderId === '0xdelayed' && Date.now() - t0 < 5_000, placed.detail); // not the 30s confirmation (the first call also loads the client, ~1.7s cold)
  order = { id: '0xdelayed', status: 'MATCHED', size_matched: '2', price: '0.5' };
  const settledOutcome = await settledWith;
  check('and its fill arrives through onDelayedSettled', settledOutcome.id === '0xdelayed' && settledOutcome.ok && settledOutcome.shares === 2, JSON.stringify(settledOutcome));
  posted = { error: 'timeout of 15000ms exceeded' };
  const silent = await bg.buy('tok', 1, 0.5);
  check('a POST with no answer is unconfirmed, never a miss', !silent.ok && silent.unconfirmed === true && !silent.pending, silent.detail);
  posted = { error: 'not enough balance / allowance', status: 400 };
  const refused = await bg.buy('tok', 1, 0.5);
  check('a real rejection is still a plain failure', !refused.ok && !refused.unconfirmed, refused.detail);
}

// ── 1a-v3. Dashboard pushes never overlap ───────────────────────────────
//
// The 2-min timer and the post-sweep push met every 10 minutes; two ingests at
// once both rewrote bot_daily and one failed with a 500 (60 on 2026-10-22).

console.log('\ndashboard push serialisation');
{
  const reporter = new DashboardReporter(
    { ...cfg, dashboardUrl: 'https://dash.test', dashboardSecret: 's', dashboardIntervalMs: 120_000 },
    {} as Store,
    {} as CopyRunner,
  );
  Object.assign(reporter, { build: async () => ({ at: Date.now(), timezone: 'UTC', bots: [], trades: [] }) });
  const realFetch = globalThis.fetch;
  let open = 0;
  let peak = 0;
  let sent = 0;
  globalThis.fetch = (async () => {
    open++;
    peak = Math.max(peak, open);
    sent++;
    await new Promise((r) => setTimeout(r, 30));
    open--;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    const first = reporter.push(true);
    const routine = reporter.push();
    const forced = reporter.push(true);
    const forcedAgain = reporter.push(true);
    await Promise.all([first, routine, forced, forcedAgain]);
    check('pushes never overlap', peak === 1, `peak ${peak}`);
    check('a forced push asked for mid-flight still goes out, once', sent === 2, `sent ${sent}`);
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── 1a-v4. Resolution lookups bypass the CDN cache ──────────────────────
//
// 2026-10-23: a market's loser read resolved while the winner's URL still
// served a cached pre-resolution copy, so the win settled a sweep late.

console.log('\nresolution lookup');
{
  const realFetch = globalThis.fetch;
  const seen: string[] = [];
  let uma = 'resolved';
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    seen.push(url);
    return new Response(JSON.stringify([{ closed: true, umaResolutionStatus: uma, question: 'q', outcomes: '["Team Liquid","GamerLegion"]', outcomePrices: '["0","1"]', clobTokenIds: '["T1","T2"]' }]));
  }) as typeof fetch;
  try {
    const won = await fetchResolution('T2');
    check('a resolved winner reads 1', won?.price === 1 && won.outcome === 'GamerLegion', JSON.stringify(won));
    check('the lookup asks for closed markets and busts the cache', /closed=true/.test(seen[0] ?? '') && /[?&]_=\d+/.test(seen[0] ?? ''), seen[0]);
    uma = 'proposed';
    check('closed but not yet resolved by UMA is not settled', (await fetchResolution('T1')) === null);
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── 1a-w. Paper fills pay the market's taker fee ────────────────────────
//
// Polymarket charges takers shares × rate × p × (1 − p) on esports, sports and
// weather alike. A paper book without it reads ~2.5% of stake better than the
// same trades placed live at 50c, which is the size of most copied edges.

console.log('\npaper taker fee');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-fee-'));
  const s = new Store(join(dir, 'f.db'));
  const realFetch = globalThis.fetch;
  // One flat 50c book, so a $1 buy is exactly 2 shares before the fee.
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('/book?')) {
      return new Response(JSON.stringify({ asks: [{ price: '0.5', size: '1000' }], bids: [{ price: '0.5', size: '1000' }] }));
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  try {
    check('takerFee: 2 sh at 50c on a 5% market = 2.5c', Math.abs(takerFee(2, 0.5, 0.05) - 0.025) < 1e-12);
    check('takerFee: no rate, no fee', takerFee(2, 0.5, 0) === 0);
    check('takerFee: a $1 buy at 20c costs 4% of stake', Math.abs(takerFee(1 / 0.2, 0.2, 0.05) - 0.04) < 1e-12);

    const buyOnce = async (id: number, takerFeeRate?: number) => {
      const b = testBot({ id });
      return new Copier(
        { ...cfg, marketScope: 'all' },
        b,
        s,
        new PaperLedger(s, b.id, 100, true),
        async () => ({
          conditionId: '0xc', outcome: 'X', title: 't', eventSlug: 'e',
          isEsports: true, isSport: false, isWeather: false, gameStartMs: 0, takerFeeRate,
        }),
        async () => ({ ok: true, detail: 'ok' }),
      ).handle(
        { wallet: WALLET_C, side: 'BUY', tokenId: `fee-${id}`, shares: 200, usd: 100, price: 0.5, isMaker: false,
          txHash: '0x', blockNumber: 1n, logIndex: 0, seenAt: Date.now() },
        0,
      );
    };
    const free = await buyOnce(31);
    const charged = await buyOnce(32, 0.05);
    check('no fee schedule: $1 at 50c is 2 shares', free.action === 'filled' && Math.abs((free.shares ?? 0) - 2) < 1e-9, `${free.action} ${free.reason}`);
    check('5% market: the fee comes out of the shares (1.95)', charged.action === 'filled' && Math.abs((charged.shares ?? 0) - 1.95) < 1e-9, `${charged.action} ${charged.shares}`);
    check('5% market: the dollars spent are unchanged', Math.abs((charged.usd ?? 0) - 1) < 1e-9);
    check('the fee is reported', charged.reason.includes('fee $0.025'), charged.reason);
    const rows = s.recentCopies(10);
    const feeRow = rows.find((r) => r.bot === 32);
    check('the fee is stored on the trade row', Math.abs((feeRow?.fee ?? 0) - 0.025) < 1e-12, `fee=${feeRow?.fee}`);
    check('a fee-free fill stores 0', rows.find((r) => r.bot === 31)?.fee === 0);

    // Live: the exchange takes the fee in USDC on top of the buy, so the shares
    // are whole and the cost is notional + fee (2026-10-25: slot 100's book
    // left $2.09 of these out).
    const lb = testBot({ id: 33, paper: false });
    const live = await new Copier(
      { ...cfg, marketScope: 'all' },
      lb,
      s,
      new PaperLedger(s, lb.id, 100, true),
      async () => ({
        conditionId: '0xc', outcome: 'X', title: 't', eventSlug: 'e',
        isEsports: true, isSport: false, isWeather: false, gameStartMs: 0, takerFeeRate: 0.05,
      }),
      async () => ({ ok: true, detail: 'ok', price: 0.5, shares: 2, orderId: '0xlive' }),
    ).handle(
      { wallet: WALLET_C, side: 'BUY', tokenId: 'fee-live', shares: 200, usd: 100, price: 0.5, isMaker: false,
        txHash: '0x', blockNumber: 1n, logIndex: 0, seenAt: Date.now() },
      0,
    );
    const liveRow = s.recentCopies(10).find((r) => r.bot === 33);
    check('live 5% buy: shares are whole (2)', live.action === 'filled' && Math.abs((liveRow?.shares ?? 0) - 2) < 1e-9, `${live.action} ${live.reason}`);
    check('live 5% buy: cost is notional + fee ($1.025)', Math.abs((liveRow?.usd ?? 0) - 1.025) < 1e-9, `usd=${liveRow?.usd}`);
    check('live 5% buy: the fee is on the row', Math.abs((liveRow?.fee ?? 0) - 0.025) < 1e-12, `fee=${liveRow?.fee}`);
  } finally {
    globalThis.fetch = realFetch;
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-w2. EXIT_MODE=flip ───────────────────────────────────────────────
//
// d3b0 2026-10-23: bought Team Liquid, sold all of it, bought 1win a minute
// later. Slot 100 (manual) copied both buys and held both sides - a hedge the
// target never had. Under flip the old side is sold when the new one is bought.

console.log('\nEXIT_MODE=flip');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-flip-'));
  const s = new Store(join(dir, 'f.db'));
  const realFetch = globalThis.fetch;
  // What the book offers; a deferral test moves it to a decided game's price.
  let ask = '0.5';
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('/book?')) {
      return new Response(JSON.stringify({ asks: [{ price: ask, size: '100000' }], bids: [{ price: ask, size: '100000' }] }));
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  const outcomes: Record<string, string> = { A: 'Team Liquid', B: '1win' };
  // What each target holds ON CHAIN (wallet|token); absent = unreadable (null).
  const onChain = new Map<string, number>();
  const chainKey = (w: string, t: string) => w.toLowerCase() + '|' + t;
  let kickoff = 0;
  // Gamma's state for the deferral tests: null = unreadable, an Error = the lookup throws.
  let state: import('../polymarket.js').MarketState | null | Error = null;
  const copier = (id: number, over: Partial<import('../config.js').CopyBotConfig> = {}) => {
    const b = testBot({ id, mode: 'mirror', exitMode: 'flip', wallets: [WALLET_B, WALLET_C], minCopyUsd: 0, dailySpendLimitUsd: 1000, maxOpenPositions: 50, ...over });
    return new Copier(
      { ...cfg, marketScope: 'all' },
      b,
      s,
      new PaperLedger(s, b.id, 100, true),
      async (tokenId: string) => ({
        conditionId: `0xflip-${id}`, outcome: outcomes[tokenId.slice(-1)] ?? '?', title: 'Team Liquid vs 1win - Game 2 Winner',
        eventSlug: 'e', isEsports: true, isSport: false, isWeather: false, gameStartMs: kickoff,
      }),
      async () => ({ ok: true, detail: 'ok' }),
      undefined,
      undefined,
      async (w: string, t: string) => onChain.get(chainKey(w, t)) ?? null,
      async () => {
        if (state instanceof Error) throw state;
        return state;
      },
    );
  };
  const fill = (wallet: string, side: 'BUY' | 'SELL', tokenId: string): CopySignal => ({
    wallet, side, tokenId, shares: 200, usd: 100, price: 0.5, isMaker: false, txHash: '0x', blockNumber: 1n, logIndex: 0, seenAt: Date.now(),
  });
  // What the runner does with every fill before the bots see it.
  const seen = (sig: CopySignal) => s.applySourceWalletFill(sig.wallet, sig.tokenId, sig.side, sig.shares);
  try {
    const c = copier(41);
    const tA = '41-A';
    const tB = '41-B';
    seen(fill(WALLET_C, 'BUY', tA));
    check('flip: the first side is bought', (await c.handle(fill(WALLET_C, 'BUY', tA), 0)).action === 'filled');
    seen(fill(WALLET_C, 'SELL', tA));
    onChain.set(chainKey(WALLET_C, tA), 0);
    const sold = await c.handle(fill(WALLET_C, 'SELL', tA), 200);
    check('flip: their sell alone is not mirrored', sold.action === 'skipped' && sold.reason.includes('sell mode flip'), sold.reason);
    seen(fill(WALLET_C, 'BUY', tB));
    const exits = await c.flipExits(fill(WALLET_C, 'BUY', tB));
    check('flip: buying the other side sells the old one', exits.length === 1 && exits[0]!.action === 'filled' && exits[0]!.signal.side === 'SELL' && exits[0]!.signal.tokenId === tA, exits.map((e) => e.reason).join(' | '));
    check('flip: it says so', exits[0]?.reason.includes('FLIP · they left Team Liquid for 1win') === true, exits[0]?.reason);
    check('flip: the old position is closed', s.findOpenPosition(41, tA, true) === undefined);
    check('flip: then the new side is bought', (await c.handle(fill(WALLET_C, 'BUY', tB), 0)).action === 'filled');

    // A target holding both sides on purpose (hedge, weather ladder) is no flip.
    const h = copier(42);
    seen(fill(WALLET_C, 'BUY', '42-A'));
    await h.handle(fill(WALLET_C, 'BUY', '42-A'), 0);
    onChain.set(chainKey(WALLET_C, '42-A'), 200);
    seen(fill(WALLET_C, 'BUY', '42-B'));
    check('flip: a target still holding the first side is a hedge, kept', (await h.flipExits(fill(WALLET_C, 'BUY', '42-B'))).length === 0);

    // A position from before the per-wallet book: their holding is unknown, not 0.
    const u = copier(43);
    await u.handle(fill(WALLET_C, 'BUY', '43-A'), 0);
    check('flip: an unreadable on-chain balance is not read as sold out', (await u.flipExits(fill(WALLET_C, 'BUY', '43-B'))).length === 0);

    // MERGE out: no sell fill ever arrives, so the book still says 200; the chain says 0.
    const mg = copier(46);
    seen(fill(WALLET_C, 'BUY', '46-A'));
    await mg.handle(fill(WALLET_C, 'BUY', '46-A'), 0);
    onChain.set(chainKey(WALLET_C, '46-A'), 0);
    check('flip: a target that merged out (no sell fill) still counts as out', (await mg.flipExits(fill(WALLET_C, 'BUY', '46-B'))).length === 1);

    // The per-wallet book: a sell it never saw coming is unknown, not 0.
    s.applySourceWalletFill(WALLET_B, 'never-bought', 'SELL', 50);
    check('book: a first-seen sell leaves the holding unknown', s.getSourceWalletShares(WALLET_B, 'never-bought') === null);
    s.applySourceWalletFill(WALLET_B, 'topped-up', 'BUY', 10);
    s.applySourceWalletFill(WALLET_B, 'topped-up', 'SELL', 30);
    check('book: selling more than it saw bought is unknown, not 0', s.getSourceWalletShares(WALLET_B, 'topped-up') === null);

    // Portfolio: both targets hold the first side; only the flipper's part is sold.
    const p = copier(44);
    for (const w of [WALLET_B, WALLET_C]) {
      seen(fill(w, 'BUY', '44-A'));
      await p.handle(fill(w, 'BUY', '44-A'), 0);
    }
    const before = s.findOpenPosition(44, '44-A', true)?.shares ?? 0;
    seen(fill(WALLET_C, 'SELL', '44-A'));
    onChain.set(chainKey(WALLET_C, '44-A'), 0);
    onChain.set(chainKey(WALLET_B, '44-A'), 200);
    seen(fill(WALLET_C, 'BUY', '44-B'));
    const pe = await p.flipExits(fill(WALLET_C, 'BUY', '44-B'));
    const after = s.findOpenPosition(44, '44-A', true)?.shares ?? 0;
    check("flip: a portfolio bot sells only the flipping target's part", pe.length === 1 && before > 3 && Math.abs(after - before / 2) < 1e-6, `${before} -> ${after}`);

    // Deferred entries are checked per target, on chain: C is out at kickoff
    // while B (and the shared book) still hold, so only B's entry is bought.
    kickoff = Date.now() + 3 * 3_600_000;
    const df = copier(47, { deferUntilStartMs: 15 * 60_000, deferMaxPending: 8 });
    for (const w of [WALLET_B, WALLET_C]) {
      seen(fill(w, 'BUY', '47-X'));
      s.applySourceFill('47-X', 'BUY', 200);
      await df.handle(fill(w, 'BUY', '47-X'), 0);
    }
    onChain.set(chainKey(WALLET_C, '47-X'), 0);
    onChain.set(chainKey(WALLET_B, '47-X'), 200);
    const atKickoff = await df.flushDeferred(kickoff - 60_000);
    const byWallet = new Map(atKickoff.map((d) => [d.signal.wallet, d]));
    check('defer: a target out on chain at kickoff is not bought', byWallet.get(WALLET_C)?.action === 'skipped' && byWallet.get(WALLET_C)!.reason.includes('no longer holds'), byWallet.get(WALLET_C)?.reason);
    check('defer: while one still holding is', byWallet.get(WALLET_B)?.action === 'filled', byWallet.get(WALLET_B)?.reason);
    check('defer: its buy is marked deferred, so the alert does not call the wait copy delay', byWallet.get(WALLET_B)?.deferredMs !== undefined);
    // A restart keeps the queue: a fresh copier on the same database re-arms it,
    // and drops an entry whose kickoff passed while the bot was down.
    const beforeRestart = copier(48, { deferUntilStartMs: 15 * 60_000, deferMaxPending: 8 });
    seen(fill(WALLET_C, 'BUY', '48-X'));
    await beforeRestart.handle(fill(WALLET_C, 'BUY', '48-X'), 0);
    const afterRestart = copier(48, { deferUntilStartMs: 15 * 60_000, deferMaxPending: 8 });
    const back = afterRestart.restoreDeferred();
    check('defer: a queued entry survives a restart', beforeRestart.deferredCount === 1 && back.restored === 1 && afterRestart.deferredCount === 1, JSON.stringify(back));
    check('defer: and keeps its target and price', afterRestart.listDeferred()[0]?.sourceWallet === WALLET_C && afterRestart.listDeferred()[0]?.sourcePrice === 0.5);
    const tooLate = copier(48, { deferUntilStartMs: 15 * 60_000, deferMaxPending: 8 }).restoreDeferred(kickoff + 3_600_000);
    check('defer: one whose kickoff passed while down is dropped, not bought in-play', tooLate.expired === 1 && tooLate.restored === 0, JSON.stringify(tooLate));

    // The kickoff is read again when the entry comes due (`state` stands in for
    // a fresh Gamma lookup). HLE-BLG 10-31: Gamma moved the start an hour
    // earlier after it was cached, and the flush bought Game 1 at 0.1c, 45
    // minutes in, already lost.
    const queuedFor = Date.now() + 3 * 3_600_000;
    const due = queuedFor - 15 * 60_000;
    const gamma = (gameStartMs: number, over: Partial<import('../polymarket.js').MarketState> = {}) => {
      kickoff = gameStartMs;
      state = { closed: false, acceptingOrders: true, gameStartMs, ...over };
    };
    const flushAt = async (id: number, token: string) => {
      gamma(queuedFor);
      const c = copier(id, { deferUntilStartMs: 15 * 60_000, deferMaxPending: 8 });
      seen(fill(WALLET_C, 'BUY', token));
      s.applySourceFill(token, 'BUY', 200);
      onChain.set(chainKey(WALLET_C, token), 200);
      await c.handle(fill(WALLET_C, 'BUY', token), 0);
      return c;
    };
    const earlier = await flushAt(49, '49-X');
    gamma(due - 45 * 60_000);
    const started = (await earlier.flushDeferred(due))[0];
    check('defer: a kickoff moved earlier and already passed is not bought in-play', started?.action === 'skipped' && started.reason.includes('game has started') && started.reason.includes('earlier'), started?.reason);
    const later = await flushAt(50, '50-X');
    gamma(queuedFor + 3_600_000);
    const moved = (await later.flushDeferred(due))[0];
    check('defer: a kickoff moved later waits for its new window', moved?.action === 'deferred' && later.deferredCount === 1 && later.listDeferred()[0]?.gameStartMs === kickoff, moved?.reason);
    check('defer: and buys there', (await later.flushDeferred(kickoff - 15 * 60_000 + 1_000))[0]?.action === 'filled');
    // A decided game's book: their 50c outcome now offered at 0.1c.
    const crashed = await flushAt(51, '51-X');
    ask = '0.001';
    const dead = (await crashed.flushDeferred(due))[0];
    check('defer: a book far below their price at the window is not bought', dead?.action === 'skipped' && dead.reason.includes('fell'), dead?.reason);
    ask = '0.42';
    const drift = (await (await flushAt(52, '52-X')).flushDeferred(due))[0];
    check('defer: a drop within the limit still is', drift?.action === 'filled', drift?.reason);
    ask = '0.001';
    const realTime = await copier(53).handle(fill(WALLET_C, 'BUY', '53-X'), 0);
    check('a live (undeferred) signal keeps its negative slippage', realTime.action === 'filled', realTime.reason);
    ask = '0.5';

    // The 5-minute sweep: every queued entry's market is read again, so a
    // change is acted on before the entry comes due, not only then.
    const swept = await flushAt(54, '54-X');
    gamma(queuedFor - 40 * 60_000);
    const sweepEarlier = await swept.recheckDeferred();
    check('sweep: a kickoff brought forward re-arms the entry for the new window', sweepEarlier.length === 0 && swept.deferredCount === 1 && swept.listDeferred()[0]?.gameStartMs === kickoff && swept.listDeferred()[0]?.readyAt === kickoff - 15 * 60_000);
    check('sweep: and it is still bought before that kickoff', (await swept.flushDeferred(kickoff - 15 * 60_000 + 1_000))[0]?.action === 'filled');
    const called = await flushAt(55, '55-X');
    gamma(queuedFor, { closed: true });
    const closedOff = await called.recheckDeferred();
    check('sweep: a market closed while waiting (match called off) is dropped', closedOff.length === 1 && closedOff[0]!.reason.includes('closed') && called.deferredCount === 0, closedOff[0]?.reason);
    const shut = await flushAt(56, '56-X');
    gamma(queuedFor, { acceptingOrders: false });
    check('sweep: so is one that stopped taking orders', (await shut.recheckDeferred())[0]?.reason.includes('no longer takes orders') === true && shut.deferredCount === 0);
    const blind = await flushAt(57, '57-X');
    state = new Error('gamma down');
    check('sweep: an unreadable market keeps its entry as saved', (await blind.recheckDeferred()).length === 0 && blind.deferredCount === 1 && blind.listDeferred()[0]?.gameStartMs === queuedFor);
    state = null;
    kickoff = 0;

    // Manual bots never sell.
    const m = copier(45, { exitMode: 'manual' });
    seen(fill(WALLET_C, 'BUY', '45-A'));
    await m.handle(fill(WALLET_C, 'BUY', '45-A'), 0);
    seen(fill(WALLET_C, 'SELL', '45-A'));
    check('flip: off under EXIT_MODE=manual', (await m.flipExits(fill(WALLET_C, 'BUY', '45-B'))).length === 0);
  } finally {
    globalThis.fetch = realFetch;
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-x. Exits are scaled to what they actually sold ───────────────────
//
// The regression this exists for: the tracked wallet sold 1.3 shares of a
// 2,394-share position - 0.06%, a rounding remainder - and a close-in-full
// rule read it as an exit and shut the copy of a position they still held in
// full. Re-entry is disabled, so that position could never be rebuilt.

console.log('\nproportional exits');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-exit-'));
  const s = new Store(join(dir, 'e.db'));
  try {
    const meta = { conditionId: '0xc', outcome: 'X', title: 't', eventSlug: 'e', isEsports: true, isSport: false, isWeather: false, gameStartMs: 0 };
    const copier = () => {
      const c = { ...cfg, copyPaper: true };
      const b = testBot({ exitMode: 'auto' });
      return new Copier(c, b, s, new PaperLedger(s, b.id, 1000, true), async () => meta, async () => ({ ok: true, detail: 'ok' }));
    };
    const hold = (token: string, shares: number, usd: number) =>
      s.recordCopy({
        bot: 1,
        tokenId: token, conditionId: '0xc', outcome: 'X', title: 't', eventSlug: 'e',
        sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5,
        usd, shares, paper: true, status: 'filled',
      });
    const sell = (token: string, shares: number): CopySignal => ({
      wallet: WALLET_C, side: 'SELL', tokenId: token, shares, usd: shares * 0.5,
      price: 0.5, isMaker: false, txHash: '0x', blockNumber: 1n, logIndex: 0, seenAt: Date.now(),
    });
    const isNoise = (r: { reason: string }) => r.reason.includes('exit threshold');

    // The exact shape of the bug: a dust sell against a large holding.
    hold('tok-dust', 2, 1);
    s.applySourceFill('tok-dust', 'BUY', 2394);
    check('a 0.06% sell is ignored', isNoise(await copier().handle(sell('tok-dust', 1.3), s.getSourceShares('tok-dust'))));

    // A real reduction gets through the noise gate. It then needs the book,
    // which the test has no network for - reaching that proves the gate passed.
    hold('tok-part', 2, 1);
    s.applySourceFill('tok-part', 'BUY', 2270);
    check('a 64% sell is not ignored', !isNoise(await copier().handle(sell('tok-part', 1454), s.getSourceShares('tok-part'))));

    // Positions entered before the source book existed have no denominator;
    // those must still close in full rather than be silently skipped.
    hold('tok-blind', 2, 1);
    check('an unknown holding still exits', !isNoise(await copier().handle(sell('tok-blind', 1), s.getSourceShares('tok-blind'))));

    // The source book has to follow their sells too, or the denominator only
    // ever grows and later exits look smaller than they are.
    s.applySourceFill('tok-book', 'BUY', 1000);
    s.applySourceFill('tok-book', 'SELL', 400);
    check('their book nets out sells', Math.abs(s.getSourceShares('tok-book') - 600) < 1e-9, `got ${s.getSourceShares('tok-book')}`);
    s.applySourceFill('tok-book', 'SELL', 9999);
    check('and never goes negative', s.getSourceShares('tok-book') === 0);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-xi. A partial exit leaves a position still open ──────────────────
//
// Open positions used to be "a BUY with no SELL row", which silently erased
// the remainder of any partly-closed position: never marked, never settled,
// gone from equity. Net shares are what count.

console.log('\npartial exits keep the remainder');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-net-'));
  const s = new Store(join(dir, 'n.db'));
  try {
    const row = (side: 'BUY' | 'SELL', shares: number, usd: number) =>
      s.recordCopy({
        bot: 1,
        tokenId: 'tok', conditionId: '0xc', outcome: 'X', title: 't', eventSlug: 'ev',
        sourceWallet: WALLET_C, side, sourcePrice: 0.5, fillPrice: usd / shares,
        usd, shares, paper: true, status: 'filled',
      });

    row('BUY', 100, 50);
    check('a fresh position is open', s.openCopyPositions(1, true) === 1);

    row('SELL', 40, 22);
    const open = s.openPositions(1, true);
    check('still open after a partial exit', open.length === 1, `got ${open.length}`);
    const held = open[0] ?? { shares: 0, cost: 0, entryPrice: 0, eventSlug: '' };
    check('60 shares remain', Math.abs(held.shares - 60) < 1e-9, `got ${held.shares}`);
    // Basis follows the shares: 60% of $50 stays with the 60% still held.
    check('cost basis is apportioned', Math.abs(held.cost - 30) < 1e-9, `got ${held.cost}`);
    check('entry price survives', Math.abs(held.entryPrice - 0.5) < 1e-9, `got ${held.entryPrice}`);
    check('the market link survives', held.eventSlug === 'ev', `got ${held.eventSlug}`);
    check('findOpenPosition agrees', Math.abs((s.findOpenPosition(1, 'tok', true)?.shares ?? 0) - 60) < 1e-9);

    check('an open position is not yet a closed trade', s.closedTrades(1, true).length === 0);

    row('SELL', 60, 33);
    check('closing the rest ends the position', s.openCopyPositions(1, true) === 0, `got ${s.openCopyPositions(1, true)}`);
    check('and findOpenPosition returns nothing', s.findOpenPosition(1, 'tok', true) === undefined);

    // $50 in, $22 + $33 out across two partial exits.
    const done = s.closedTrades(1, true);
    check('the round trip is one closed trade', done.length === 1, `got ${done.length}`);
    check('P&L spans both exits', Math.abs((done[0]?.pnl ?? 0) - 5) < 1e-9, `got ${done[0]?.pnl}`);
    check('cost counts buys only', Math.abs((done[0]?.cost ?? 0) - 50) < 1e-9, `got ${done[0]?.cost}`);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\nlive entry price is the fill, not cost÷shares');
{
  // Live usd = price×shares + fee. entryPrice must stay on the exchange fill
  // (59¢), not inflate to ~60.2¢ the way cost÷shares did on 103's POR/NYK copy.
  const dir = mkdtempSync(join(tmpdir(), 'polybot-live-entry-'));
  const s = new Store(join(dir, 'n.db'));
  try {
    const shares = 16.95;
    const fillPrice = 0.59;
    const fee = 0.205;
    const usd = fillPrice * shares + fee;
    s.recordCopy({
      bot: 103,
      tokenId: 'tok-live', conditionId: '0xc', outcome: 'Under', title: 'O/U 217.5', eventSlug: 'nba-por-nyk',
      sourceWallet: WALLET_A, side: 'BUY', sourcePrice: 0.58, fillPrice,
      usd, shares, paper: false, status: 'filled', fee,
    });
    const open = s.openPositions(103, false);
    const held = open[0];
    check('one live position', open.length === 1);
    check('entry is the fill price', Math.abs((held?.entryPrice ?? 0) - fillPrice) < 1e-9, `got ${held?.entryPrice}`);
    check('cost still includes the fee', Math.abs((held?.cost ?? 0) - usd) < 1e-9, `got ${held?.cost}`);
    check('book and row definitions agree', Math.abs((s.openPositionsFromRows(103, false)[0]?.entryPrice ?? 0) - fillPrice) < 1e-9);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-xii. Closed-trade record ─────────────────────────────────────────
//
// What /balance reports on. A settled loser is a SELL for $0, so redeemed
// positions have to land in the record next to traded ones.

console.log('\nclosed-trade record');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-rec-'));
  const s = new Store(join(dir, 'r.db'));
  try {
    const trade = (token: string, buyUsd: number, sellUsd: number, shares: number) => {
      s.recordCopy({
        bot: 1,
        tokenId: token, conditionId: '0xc', outcome: token, title: 't', eventSlug: 'e',
        sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5,
        usd: buyUsd, shares, paper: true, status: 'filled',
      });
      s.recordCopy({
        bot: 1,
        tokenId: token, conditionId: '0xc', outcome: token, title: 't', eventSlug: 'e',
        sourceWallet: 'resolution', side: 'SELL', sourcePrice: 1, fillPrice: 1,
        usd: sellUsd, shares, paper: true, status: 'filled',
      });
    };

    trade('winner', 1, 4, 4);   // 25c -> $1, +$3
    trade('loser', 1, 0, 2);    // settled at zero, -$1
    trade('scratch', 1, 1, 2);  // flat

    const rec = s.closedTrades(1, true);
    check('all three round trips recorded', rec.length === 3, `got ${rec.length}`);
    check('a redeemed loser books -$1', Math.abs((rec.find((t) => t.tokenId === 'loser')?.pnl ?? 0) + 1) < 1e-9);
    check('a 4x winner books +$3', Math.abs((rec.find((t) => t.tokenId === 'winner')?.pnl ?? 0) - 3) < 1e-9);
    check('wins and losses partition', rec.filter((t) => t.pnl > 0).length === 1 && rec.filter((t) => t.pnl < 0).length === 1);
    // Edge on turnover: +$2 returned on $3 staked.
    const staked = rec.reduce((a, t) => a + t.cost, 0);
    const pnl = rec.reduce((a, t) => a + t.pnl, 0);
    check('edge is measured on turnover', Math.abs(pnl / staked - 2 / 3) < 1e-9, `got ${pnl}/${staked}`);

    // A live run's positions must not leak into the paper record.
    s.recordCopy({
      bot: 1,
      tokenId: 'live', conditionId: '0xc', outcome: 'L', title: 't', eventSlug: 'e',
      sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5,
      usd: 1, shares: 2, paper: false, status: 'filled',
    });
    check('paper and live records stay separate', s.closedTrades(1, true).length === 3);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-xii-b. Resetting a paper run ─────────────────────────────────────
//
// Resetting the bankroll alone leaves the positions it bought still open, so
// equity counts holdings that were paid for with refunded money and the closed
// -trade record still describes the run that was just discarded.

console.log('\npaper run reset');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-reset-'));
  const s = new Store(join(dir, 'x.db'));
  try {
    const ledger = new PaperLedger(s, 1, 100, true);
    const buy = (token: string, usd: number, shares: number, paper = true) => {
      s.claimEntry(1, token, '0xc', token, paper);
      s.recordCopy({
        bot: 1,
        tokenId: token, conditionId: '0xc', outcome: token, title: 't', eventSlug: 'e',
        sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.5, fillPrice: usd / shares,
        usd, shares, paper, status: 'filled',
      });
    };

    buy('open-a', 1, 2);
    buy('open-b', 1, 2);
    ledger.debit(2);
    s.recordCopy({
      bot: 1,
      tokenId: 'closed', conditionId: '0xc', outcome: 'closed', title: 't', eventSlug: 'e',
      sourceWallet: 'resolution', side: 'SELL', sourcePrice: 1, fillPrice: 1,
      usd: 3, shares: 4, paper: true, status: 'filled',
    });
    buy('closed', 1, 4);
    ledger.credit(3);
    buy('live-position', 5, 10, false); // a live row that must survive

    check('the run has positions before reset', s.openCopyPositions(1, true) === 2, `got ${s.openCopyPositions(1, true)}`);
    check('and a realised result', Math.abs(s.realizedPnl(1, true) - 2) < 1e-9, `got ${s.realizedPnl(1, true)}`);

    const cleared = ledger.reset(250);

    check('bankroll is the new figure', Math.abs(ledger.balance - 250) < 1e-9, `got ${ledger.balance}`);
    check('start balance moves with it', Math.abs(s.getPaperStart(1, 100) - 250) < 1e-9);
    check('realised P&L goes with the rows', s.realizedPnl(1, true) === 0);
    // The bug this exists for: money reset, positions left behind.
    check('open positions are gone', s.openCopyPositions(1, true) === 0, `got ${s.openCopyPositions(1, true)}`);
    check('closed trades are gone', s.closedTrades(1, true).length === 0);
    check('rows were actually deleted', cleared.positions === 4, `got ${cleared.positions}`);
    check('outcomes are re-enterable', s.claimEntry(1, 'open-a', '0xc', 'open-a', true));

    // A live position and its entry lock must be untouched by a paper reset.
    check('live positions survive', s.openCopyPositions(1, false) === 1, `got ${s.openCopyPositions(1, false)}`);
    check('live entry stays barred', !s.claimEntry(1, 'live-position', '0xc', 'live-position', false));
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-xii-c. Consensus mode ────────────────────────────────────────────
//
// A consensus bot is not following anyone in particular; it enters only once
// several of its wallets have independently backed the same outcome.

console.log('\nconsensus mode');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-cons-'));
  const s = new Store(join(dir, 'c2.db'));
  try {
    const meta = { conditionId: '0xc', outcome: 'Astralis', title: 'CS2: A vs B', eventSlug: 'cs-a-b', isEsports: true, isSport: false, isWeather: false, gameStartMs: 0 };
    const build = (over = {}) => {
      const b = testBot({ mode: 'consensus', consensusCount: 2, wallets: [WALLET_A, WALLET_B, WALLET_C], ...over });
      return new Copier(
        { ...cfg, copyPaper: true },
        b,
        s,
        new PaperLedger(s, b.id, 1000, true),
        async () => meta,
        async () => ({ ok: true, detail: 'ok' }),
      );
    };
    const buy = (wallet: string, token: string): CopySignal => ({
      wallet, side: 'BUY', tokenId: token, shares: 100, usd: 50,
      price: 0.5, isMaker: false, txHash: '0x', blockNumber: 1n, logIndex: 0, seenAt: Date.now(),
    });
    const waiting = (r: { reason: string }) => r.reason.includes('waiting for agreement');

    const c = build();
    check('one wallet alone does not trigger', waiting(await c.handle(buy(WALLET_A, 't1'), 0)));
    // The same wallet filling again is one opinion, not two.
    check('the same wallet twice is still one', waiting(await c.handle(buy(WALLET_A, 't1'), 0)));
    check('a second wallet triggers', !waiting(await c.handle(buy(WALLET_B, 't1'), 0)));

    // Agreement is per outcome: a different token starts its own count.
    const c2 = build();
    await c2.handle(buy(WALLET_A, 't2'), 0);
    check('a different outcome counts separately', waiting(await c2.handle(buy(WALLET_B, 't3'), 0)));

    // Three-wallet agreement needs three.
    const c3 = build({ consensusCount: 3 });
    await c3.handle(buy(WALLET_A, 't4'), 0);
    check('two of three is not enough', waiting(await c3.handle(buy(WALLET_B, 't4'), 0)));
    check('three of three triggers', !waiting(await c3.handle(buy(WALLET_C, 't4'), 0)));

    // A mirror bot ignores all of this and acts on the first fill.
    const m = new Copier(
      { ...cfg, copyPaper: true },
      testBot({ mode: 'mirror' }),
      s,
      new PaperLedger(s, 9, 1000, true),
      async () => meta,
      async () => ({ ok: true, detail: 'ok' }),
    );
    check('mirror mode needs no agreement', !waiting(await m.handle(buy(WALLET_A, 't5'), 0)));
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-xii-d. Bots are independent ──────────────────────────────────────
//
// Separate bankrolls and separate books are the whole point: if one bot's
// spending or entries touched another's, their results would stop being
// comparable and the reason for running several would be gone.

console.log('\nbots are independent');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-multi-'));
  const s = new Store(join(dir, 'm2.db'));
  try {
    const buy = (bot: number, token: string, usd: number) => {
      s.claimEntry(bot, token, '0xc', token, true);
      s.recordCopy({
        bot, tokenId: token, conditionId: '0xc', outcome: token, title: 't', eventSlug: 'e',
        sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5,
        usd, shares: usd * 2, paper: true, status: 'filled',
      });
    };

    // Both bots want the same outcome, and both get it.
    check('bot 1 claims the outcome', s.claimEntry(1, 'shared', '0xc', 'X', true));
    check('bot 2 claims it too', s.claimEntry(2, 'shared', '0xc', 'X', true));
    check('but neither can claim twice', !s.claimEntry(1, 'shared', '0xc', 'X', true));

    buy(1, 'tok-a', 5);
    buy(2, 'tok-b', 3);
    check('bot 1 sees only its own position', s.openCopyPositions(1, true) === 1);
    check('bot 2 sees only its own', s.openCopyPositions(2, true) === 1);
    check("bot 1's spend excludes bot 2's", Math.abs(s.spentToday(1, true) - 5) < 1e-9, `got ${s.spentToday(1, true)}`);
    check("bot 2's spend excludes bot 1's", Math.abs(s.spentToday(2, true) - 3) < 1e-9, `got ${s.spentToday(2, true)}`);

    // Separate bankrolls.
    const l1 = new PaperLedger(s, 1, 100, true);
    const l2 = new PaperLedger(s, 2, 500, true);
    l1.debit(10);
    check('bot 1 bankroll moved', Math.abs(l1.balance - 90) < 1e-9, `got ${l1.balance}`);
    check('bot 2 bankroll untouched', Math.abs(l2.balance - 500) < 1e-9, `got ${l2.balance}`);
    // A closed round trip for bot 2 alone: $5 in, $20 out = +$15 realised.
    // Left as rows rather than a counter, which is where the figure now comes
    // from - and bot 1 must see none of it.
    buy(2, 'tok-c', 5);
    s.recordCopy({
      bot: 2, tokenId: 'tok-c', conditionId: '0xc', outcome: 'tok-c', title: 't', eventSlug: 'e',
      sourceWallet: WALLET_C, side: 'SELL', sourcePrice: 2, fillPrice: 2,
      usd: 20, shares: 10, paper: true, status: 'filled',
    });
    l2.credit(20);
    check('realised P&L is per bot', Math.abs(s.realizedPnl(2, true) - 15) < 1e-9 && s.realizedPnl(1, true) === 0,
      `got ${s.realizedPnl(2, true)} / ${s.realizedPnl(1, true)}`);

    // Resetting one leaves the other alone.
    l1.reset(100);
    check('reset cleared bot 1', s.openCopyPositions(1, true) === 0);
    check('reset left bot 2 holding', s.openCopyPositions(2, true) === 1, `got ${s.openCopyPositions(2, true)}`);
    check('and left its bankroll', Math.abs(l2.balance - 520) < 1e-9, `got ${l2.balance}`);
    check('bot 1 can re-enter what it released', s.claimEntry(1, 'tok-a', '0xc', 'tok-a', true));
    check("bot 2's claim survived", !s.claimEntry(2, 'tok-b', '0xc', 'tok-b', true));

    // Bot 3 runs LIVE alongside them. Its book must not mix with the paper ones
    // in either direction, or a virtual result could be read as a real one.
    s.recordCopy({
      bot: 3, tokenId: 'tok-live', conditionId: '0xc', outcome: 'L', title: 't', eventSlug: 'e',
      sourceWallet: WALLET_C, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5,
      usd: 7, shares: 14, paper: false, status: 'filled',
    });
    check('the live bot holds its position', s.openCopyPositions(3, false) === 1);
    check('and nothing shows on its paper books', s.openCopyPositions(3, true) === 0);
    check('paper bots are unaffected', s.openCopyPositions(2, true) === 1);
    // A paper reset of the live bot must not touch its real rows.
    new PaperLedger(s, 3, 100, true).reset(100);
    check('a paper reset leaves live rows alone', s.openCopyPositions(3, false) === 1);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-xii-e. The chain endpoint is verified before it is trusted ───────
//
// The exchange contract exists only on Polygon, so an endpoint for any other
// chain subscribes cleanly and returns nothing forever, with no error. The
// liveness probe cannot catch it - the RPC IS responding. An eth-mainnet URL
// ran for 35 minutes looking healthy while it could never have seen a fill.

console.log('\nchain verification');
{
  const watcher = (url: string) => new OnChainWatcher(url, [WALLET_A], () => undefined);

  // A wrong chain must refuse. Probed against a real endpoint, so this asserts
  // the check works rather than that a mock returns what it was told to.
  const eth = await watcher('https://ethereum-rpc.publicnode.com').verifyChain();
  check('ethereum is refused', !eth.ok, eth.detail);
  check('and the wrong chain id is named', eth.chainId === 1, `got ${eth.chainId}`);
  check('with an explanation, not just a code', eth.detail.includes('Polygon'), eth.detail);

  const poly = await watcher('https://polygon-bor-rpc.publicnode.com').verifyChain();
  check('polygon is accepted', poly.ok, poly.detail);
  check('and reported as 137', poly.chainId === 137, `got ${poly.chainId}`);

  // Unreachable is NOT a wrong chain: that is transient, the watchdog handles
  // it, and refusing to boot over a blip would be worse than starting.
  const dead = await watcher('https://127.0.0.1:9/nope').verifyChain();
  check('an unreachable rpc does not block startup', dead.ok, dead.detail);
  check('but says the check was skipped', dead.detail.includes('skipped'), dead.detail);

  check('wss is reported as websocket', watcher('wss://x/y').transport === 'websocket');
  check('https is reported as polling', watcher('https://x/y').transport === 'http polling');
}

// ── 1a-xiii. Live fills are read from the order response ────────────────
//
// Without this every live trade is recorded at the price we quoted before
// sending, never the one we got - so realised P&L would restate our own
// estimate. Paper mode never places an order, so this only bites the moment
// COPY_PAPER goes false.

console.log('\nlive fill parsing');
{
  // On a BUY we make USDC and take shares; on a SELL the reverse.
  const buy = parseFill({ makingAmount: '510000', takingAmount: '1000000' }, 'BUY');
  check('BUY derives shares from takingAmount', Math.abs((buy.shares ?? 0) - 1) < 1e-9, `got ${buy.shares}`);
  check('BUY derives 51c from the ratio', Math.abs((buy.price ?? 0) - 0.51) < 1e-9, `got ${buy.price}`);

  const sell = parseFill({ makingAmount: '2000000', takingAmount: '1040000' }, 'SELL');
  check('SELL derives shares from makingAmount', Math.abs((sell.shares ?? 0) - 2) < 1e-9, `got ${sell.shares}`);
  check('SELL derives 52c from the ratio', Math.abs((sell.price ?? 0) - 0.52) < 1e-9, `got ${sell.price}`);

  check('snake_case is accepted too', Math.abs((parseFill({ making_amount: '510000', taking_amount: '1000000' }, 'BUY').price ?? 0) - 0.51) < 1e-9);
  // Decimal responses must not be scaled down as if they were 6dp integers.
  const dec = parseFill({ makingAmount: '0.51', takingAmount: '1.0' }, 'BUY');
  check('decimal amounts are taken as-is', Math.abs((dec.shares ?? 0) - 1) < 1e-9, `got ${dec.shares}`);
  // Small integers are ambiguous: report the price, refuse to guess the count.
  const amb = parseFill({ makingAmount: '51', takingAmount: '100' }, 'BUY');
  check('an ambiguous scale still gives a price', Math.abs((amb.price ?? 0) - 0.51) < 1e-9);
  check('but no share count is invented', amb.shares === undefined);
  check('a bare price is used when sizes are absent', Math.abs((parseFill({ price: '0.63' }, 'BUY').price ?? 0) - 0.63) < 1e-9);
  // The important negative: invent nothing, so the caller falls back to the quote.
  check('an unrecognised response yields nothing', parseFill({ status: 'matched' }, 'BUY').price === undefined);
  check('zero amounts are not a fill', parseFill({ makingAmount: '0', takingAmount: '0' }, 'BUY').price === undefined);
}

// ── 1a-xiii-b. A rejection is never reported as a fill ───────────────────
//
// Regression for a live $1 buy that Telegram announced as COPIED while the
// account made no trade at all. The CLOB answered `{ error, status }` and the
// old test - `res.success !== false && !res.errorMsg` - passed it twice over:
// `undefined !== false`, and the error was under `error`, not `errorMsg`. The
// ledger then tracked a position that did not exist, so every later mark, exit
// and P&L figure derived from it was fiction.
//
// The rule these lock in: only a response positively known to have matched is
// a fill. Everything else is a miss.

console.log('\nrejections are not fills');
{
  const rejected = readOrderResult({ error: 'not enough balance / allowance', status: 'error' });
  check('an `error` field is a rejection', !rejected.ok);
  check('and its text is what gets reported', rejected.detail.includes('balance'), rejected.detail);

  check('`errorMsg` still works', !readOrderResult({ errorMsg: 'invalid order' }).ok);
  check('so does snake_case `error_msg`', !readOrderResult({ error_msg: 'invalid order' }).ok);
  check('so does a bare `message`', !readOrderResult({ message: 'order too small' }).ok);
  check('success:false is a rejection with no error text', !readOrderResult({ success: false }).ok);

  // FAK cancels whatever it cannot match. Acceptance is not a fill.
  check('an unmatched FAK is not a fill', !readOrderResult({ success: true, status: 'unmatched' }).ok);
  check('nor is a cancelled one', !readOrderResult({ success: true, status: 'canceled' }).ok);
  check('a miss reads as not-filled, not as an error', readOrderResult({ status: 'unmatched' }).detail.includes('not filled'));

  // The one trace the phantom position left on disk was an empty order id.
  check('an accepted order without an id is refused', !readOrderResult({ success: true, status: 'matched' }).ok);

  // The positive cases still have to pass, or the bot never trades again.
  const filled = readOrderResult({ success: true, status: 'matched', orderID: '0xabc' });
  check('a matched order with an id is a fill', filled.ok);
  check('and the id is carried out', filled.orderId === '0xabc', String(filled.orderId));
  check('so is a delayed match', readOrderResult({ success: true, status: 'delayed', orderID: '0xabc' }).ok);
  check('an empty error string is not an error', readOrderResult({ success: true, error: '', status: 'matched', orderID: '0xabc' }).ok);
}

// ── 1a-xiii-c. Pricing an order to a 5-share LIMIT minimum ───────────────
//
// `minimum_order_size` (5 shares) governs LIMIT orders, not the market orders
// this bot places - a market order takes the $1 dollar minimum instead. The
// helper stays because COPY_SIZE_MODE=share sizes entries so they would ALSO
// be legal as a limit order, and because getting the tick rounding wrong is a
// silent rejection either way.

console.log('\npricing to a 5-share limit-order minimum');
{
  const lim = { minOrderSize: 5, tickSize: 0.001 };
  const p = priceForMinSize(1, lim);
  // 1/5/0.001 is 199.99999999999997 in binary; without the epsilon this is 0.199.
  check('$1 against a 5-share minimum prices at 20c', p === 0.2, `got ${p}`);
  check('and 20c declares exactly the minimum', Math.abs(1 / p - 5) < 1e-9);
  check('the price sits on the tick', Number.isInteger(Math.round(p / lim.tickSize)) && p.toFixed(3) === '0.200');

  // Rounding must go DOWN, so the declared count can only exceed the minimum.
  const odd = priceForMinSize(1, { minOrderSize: 3, tickSize: 0.01 });
  check('an inexact quotient rounds down', odd === 0.33, `got ${odd}`);
  check('so the share count stays above the minimum', 1 / odd > 3);

  // A cent-tick market, and a size that clears the minimum outright.
  check('a 1c tick is respected', priceForMinSize(1, { minOrderSize: 5, tickSize: 0.01 }) === 0.2);
  check('a larger budget prices higher', priceForMinSize(5, { minOrderSize: 5, tickSize: 0.01 }) === 1);

  // Too small to price at all: floor gives zero ticks, and the caller must skip.
  check('an impossible size prices at zero', priceForMinSize(0.01, { minOrderSize: 5, tickSize: 0.01 }) === 0);
}

// ── 1a-xiii-c2. website geoblock ≠ CLOB geoblock ──────────────────────────
//
// polymarket.com/api/geoblock returns blocked:true for IE/JP/NL/KR/MT even
// though those are frontend-only. Treating that as "every live order fails"
// paged a false LIVE TRADING BLOCKED on the Dublin VPS (2026-11-12).

console.log('\ngeoblock: frontend-only vs API-blocked');
{
  check('unblocked is allowed', interpretGeoblock({ blocked: false, country: 'IE' }).status === 'allowed');
  check(
    'Ireland is frontend-only (API ok)',
    interpretGeoblock({ blocked: true, country: 'IE', region: 'L' }).status === 'frontend_only',
  );
  check(
    'Netherlands is frontend-only',
    interpretGeoblock({ blocked: true, country: 'nl' }).status === 'frontend_only',
  );
  check(
    'US is API-blocked',
    interpretGeoblock({ blocked: true, country: 'US', region: 'NY' }).status === 'api_blocked',
  );
  check(
    'OFAC Iran is API-blocked',
    interpretGeoblock({ blocked: true, country: 'IR' }).status === 'api_blocked',
  );
  check(
    'unknown blocked country stays API-blocked',
    interpretGeoblock({ blocked: true, country: 'XX' }).status === 'api_blocked',
  );
}

// ── 1a-xiii-d. COPY_SIZE_MODE picks the ORDER TYPE ────────────────────────
//
// The two instruments take their size in different units and enforce different
// minimums, and conflating them cost two phantom positions:
//
//   market (FAK) — dollars, $1 minimum
//   limit  (GTC) — shares,  minimum_order_size (5)
//
// Neither dominates. They cross at 20c: below it a 5-share limit order is the
// smaller trade (5 shares of a nickel outcome is 25c, which no market order can
// express); above it the $1 market order is. An earlier build applied the
// LIMIT rule to a MARKET order and would have refused ~90% of copies for a
// constraint that does not govern them - measured against 1,000 recent taker
// trades, 20% of taker buys are 1-5 shares and cluster at exactly $1.00 from
// 59c to 98c.

console.log('\nCOPY_SIZE_MODE picks the order type');
{
  const lim = { minOrderSize: 5, tickSize: 0.01 };

  // usd -> FAK market order, priced in dollars.
  const mkt = planEntry(1, 'usd', 0.55, lim);
  check('usd mode sends a market order', mkt.kind === 'market');
  check('sized in dollars, not shares', mkt.usd === 1 && mkt.shares === undefined);
  check('and the 5-share rule does not touch it', planEntry(1, 'usd', 0.95, lim).usd === 1);
  check('a sub-$1 size is lifted to the $1 market minimum', planEntry(0.5, 'usd', 0.3, lim).usd === 1);
  check('which holds with no market data at all', planEntry(0.25, 'usd', 0.3, null).usd === 1);

  // share -> GTC limit order, priced in shares.
  const lmt = planEntry(1, 'share', 0.55, lim);
  check('share mode sends a limit order', lmt.kind === 'limit');
  check('sized in shares, not dollars', lmt.shares === 5 && lmt.usd === undefined);
  check('priced at the slippage cap so it crosses', lmt.limitPrice === 0.55);
  check('costing 5 x 55c = $2.75', lmt.cost === 2.75, `got ${lmt.cost}`);

  // A $1 size still spends $1 - at a nickel that is 20 shares, not the floor.
  const dollarAtNickel = planEntry(1, 'share', 0.05, lim);
  check('$1 at 5c buys 20 shares, not the 5-share floor', dollarAtNickel.shares === 20);
  check('and still costs $1', dollarAtNickel.cost === 1);

  // The capability only a limit order has: an entry under a dollar. A market
  // order cannot express it at any price, because its floor is the dollar
  // itself; a limit order's floor is five shares, which at 5c is a quarter.
  const cheap = planEntry(0.25, 'share', 0.05, lim);
  check('a 25c size at 5c is exactly the 5-share floor', cheap.shares === 5);
  check('and costs 25c', cheap.cost === 0.25, `got ${cheap.cost}`);
  check('the same size as a market order is forced up to $1', planEntry(0.25, 'usd', 0.05, lim).usd === 1);

  // A configured size above the minimum buys more shares, not the floor.
  const big = planEntry(10, 'share', 0.5, lim);
  check('a larger size buys proportionally more shares', big.shares === 20, `got ${big.shares}`);
  check('and never fewer than the minimum', planEntry(0.1, 'share', 0.5, lim).shares === 5);

  // Unreadable market data cannot produce a limit order - there is no minimum
  // or tick to price against, so it falls back to the market instrument.
  const blind = planEntry(1, 'share', 0.55, null);
  check('unknown limits fall back to a market order', blind.kind === 'market' && blind.usd === 1);

  // The limit price must land on the tick, DOWN so it never exceeds the cap.
  check('a price already on the tick is unchanged', floorToTick(0.55, 0.01) === 0.55);
  check('an off-tick price rounds down', floorToTick(0.557, 0.01) === 0.55);
  check('never up, so the slippage cap holds', floorToTick(0.559, 0.01) <= 0.559);
  // 0.2/0.001 is 199.99999999999997 in binary; without the epsilon this is 0.199.
  check('binary error does not cost a tick', floorToTick(0.2, 0.001) === 0.2);
  check('and the result is not a float smear', floorToTick(0.2, 0.001).toFixed(3) === '0.200');
  const fine = planEntry(1, 'share', 0.333, { minOrderSize: 5, tickSize: 0.001 });
  check('a fine tick is respected', fine.limitPrice === 0.333);
  check('and the cost rounds up to the cent', fine.cost === 1.67, `got ${fine.cost}`);
}

// ── 1a-xiv. Chain logs are handled exactly once ─────────────────────────
//
// A reorg re-emits logs and a resubscribe replays a block. Every delivery
// folds into the copied wallet's book, so a duplicate inflates the denominator
// an exit is measured against - and a real exit then looks like noise.

console.log('\nfill de-duplication');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-fills-'));
  const s = new Store(join(dir, 'f.db'));
  try {
    check('a fresh log is claimed', s.claimFill('0xaa', 3));
    check('the same log is refused', !s.claimFill('0xaa', 3));
    check('a different log index is a different fill', s.claimFill('0xaa', 4));
    check('the same index in another tx is a different fill', s.claimFill('0xbb', 3));

    // The failure this prevents, end to end.
    s.applySourceFill('tok', 'BUY', 1000);
    const replay = s.claimFill('0xaa', 3);
    if (replay) s.applySourceFill('tok', 'BUY', 1000);
    check('a replayed fill does not double the source book', Math.abs(s.getSourceShares('tok') - 1000) < 1e-9);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1a-xv. Provisional alerts survive a restart ─────────────────────────
//
// The fills behind a "still filling" message are not marked seen until it
// completes, so a restart re-reads them and rebuilds the same group. Holding
// the message id in memory alone meant the flush posted a SECOND alert and
// left the first stuck on "still filling" forever.

console.log('\nprovisional alerts across a restart');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-live-'));
  const s = new Store(join(dir, 'l.db'));
  try {
    s.rememberLiveAlert('w|asset|BUY', 4321, 100);
    const back = s.liveAlerts(3_600_000);
    check('the message id survives', back[0]?.messageId === 4321, `got ${back[0]?.messageId}`);
    check('so does the size already announced', back[0]?.size === 100);

    s.updateLiveAlertSize('w|asset|BUY', 250);
    check('size updates as the order fills', s.liveAlerts(3_600_000)[0]?.size === 250);

    s.forgetLiveAlert('w|asset|BUY');
    check('completing the alert clears it', s.liveAlerts(3_600_000).length === 0);

    // One that will never complete must not be carried forever.
    s.rememberLiveAlert('stale|asset|BUY', 9, 1, Date.now() - 7_200_000);
    check('a stale provisional is dropped', s.liveAlerts(3_600_000).length === 0);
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

// ── 1b-i-b. what a flushed event costs ──────────────────────────────────
//
// 'suppress' is the assertion that matters: it is the only outcome that skips
// the positions lookup, and the muted set is deliberately the busiest wallets
// being watched. A regression here is invisible - alerts still look correct -
// and shows up only as API load.

console.log('\nAlert planning');
{
  const plan = (alertsOn: boolean, muted: boolean, hasProvisional: boolean) =>
    planAlert({ alertsOn, muted, hasProvisional });

  check('a normal event is announced', plan(true, false, false) === 'announce');
  check('a normal event with a provisional is still announced', plan(true, false, true) === 'announce');

  check('a muted wallet costs nothing', plan(true, true, false) === 'suppress');
  check('alerts off costs nothing', plan(false, false, false) === 'suppress');
  check('both off costs nothing', plan(false, true, false) === 'suppress');

  // Muting mid-order must not strand "still filling" in the channel forever.
  // The edit is silent, so finishing it costs no notification.
  check('a muted wallet still finishes its provisional', plan(true, true, true) === 'complete');
  check('alerts off still finishes a provisional', plan(false, false, true) === 'complete');
  check('both off still finishes a provisional', plan(false, true, true) === 'complete');
}

// ── 1b-i-c. the shared worker pool ──────────────────────────────────────
//
// Two call sites depend on it: polling wallets and marking a book. The ceiling
// is the point - it keeps concurrent book marks from reading as a burst - so
// it is asserted rather than assumed.

console.log('\nBounded concurrency');
{
  const order = await mapLimit([5, 1, 4, 2, 3], 2, async (ms) => {
    await new Promise((r) => setTimeout(r, ms));
    return ms;
  });
  check('results keep input order, not completion order', order.join(',') === '5,1,4,2,3');

  let inFlight = 0;
  let peak = 0;
  await mapLimit(Array.from({ length: 20 }, (_, i) => i), 4, async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
  });
  check('never exceeds the limit in flight', peak === 4, `peak was ${peak}`);

  const few = await mapLimit([1, 2], 10, async (n) => n * 2);
  check('a limit wider than the list is fine', few.join(',') === '2,4');
  check('an empty list does nothing', (await mapLimit([], 4, async () => 1)).length === 0);
}

// ── 1b-i-d. the position roll-up ────────────────────────────────────────
//
// copy_book is a cache of copy_positions, and the whole point of a cache is
// that nobody checks it. So this checks it: every shape the copier can produce
// is played through recordCopy, and the incremental answer must equal the
// answer derived from the rows - which is still in the code as
// openPositionsFromRows / realizedPnlFromRows precisely so it can be compared.

console.log('\nPosition roll-up');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-book-'));
  const s = new Store(join(dir, 'book.db'));

  const fill = (
    bot: number,
    token: string,
    side: 'BUY' | 'SELL',
    shares: number,
    usd: number,
    over: { paper?: boolean; status?: string; outcome?: string } = {},
  ) =>
    s.recordCopy({
      bot,
      tokenId: token,
      conditionId: `cond-${token}`,
      outcome: over.outcome ?? `Team ${token}`,
      title: `Match ${token}`,
      eventSlug: `slug-${token}`,
      sourceWallet: WALLET_A,
      side,
      sourcePrice: usd / shares,
      fillPrice: usd / shares,
      usd,
      shares,
      paper: over.paper ?? true,
      status: over.status ?? 'filled',
    });

  // Every shape that matters, in one book.
  fill(1, 'open', 'BUY', 10, 4); //                     held in full
  fill(1, 'partial', 'BUY', 10, 4);
  fill(1, 'partial', 'SELL', 4, 2); //                  partially exited
  fill(1, 'closed', 'BUY', 10, 4);
  fill(1, 'closed', 'SELL', 10, 6); //                  round trip, +$2
  fill(1, 'loser', 'BUY', 10, 5);
  fill(1, 'loser', 'SELL', 10, 0); //                   settled worthless
  fill(1, 'scaled', 'BUY', 5, 2); //                    two entries, one outcome
  fill(1, 'scaled', 'BUY', 5, 3);
  fill(1, 'dust', 'BUY', 10, 4);
  fill(1, 'dust', 'SELL', 9.9999, 4); //                remainder below the dust floor
  fill(1, 'skipped', 'BUY', 10, 4, { status: 'skipped' }); // must not count
  fill(1, 'failed', 'BUY', 10, 4, { status: 'failed' }); //  must not count
  fill(1, 'liveonly', 'BUY', 10, 4, { paper: false }); //    the other book
  fill(2, 'open', 'BUY', 10, 4); //                     a different bot

  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  const shape = (rows: Array<{ tokenId: string; shares: number; cost: number }>) =>
    rows
      .map((r) => `${r.tokenId}:${r.shares.toFixed(4)}:${r.cost.toFixed(4)}`)
      .sort()
      .join('|');

  for (const [bot, paper] of [[1, true], [1, false], [2, true], [3, true]] as const) {
    const label = `bot ${bot} ${paper ? 'paper' : 'live'}`;
    check(
      `${label}: open positions match the rows`,
      shape(s.openPositions(bot, paper)) === shape(s.openPositionsFromRows(bot, paper)),
      `${shape(s.openPositions(bot, paper))} vs ${shape(s.openPositionsFromRows(bot, paper))}`,
    );
    check(
      `${label}: realised P&L matches the rows`,
      near(s.realizedPnl(bot, paper), s.realizedPnlFromRows(bot, paper)),
      `${s.realizedPnl(bot, paper)} vs ${s.realizedPnlFromRows(bot, paper)}`,
    );
  }

  // The figures themselves, not just that two queries agree.
  check('open count skips closed and dust', s.openCopyPositions(1, true) === 3, `got ${s.openCopyPositions(1, true)}`);
  // Every partial exit books its share too, not just the round trips:
  //   closed  +2.00   ($6 out, $4 in)
  //   loser   -5.00   (settled worthless)
  //   partial +0.40   ($2 out against 4/10 of a $4 cost)
  //   dust    +0.00004 (the 9.9999-share sale)
  check('realised P&L books partial exits too', near(s.realizedPnl(1, true), -2.59996), `got ${s.realizedPnl(1, true)}`);
  check('the live book is separate', s.openCopyPositions(1, false) === 1);
  check('a partial exit keeps the remainder', near(s.findOpenPosition(1, 'partial', true)?.shares ?? 0, 6));
  check(
    'cost basis is scaled to what is left',
    near(s.findOpenPosition(1, 'partial', true)?.cost ?? 0, 2.4),
    `got ${s.findOpenPosition(1, 'partial', true)?.cost}`,
  );
  check('scaling in merges into one position', near(s.findOpenPosition(1, 'scaled', true)?.shares ?? 0, 10));

  // Incremental and rebuilt must be indistinguishable - that is what makes
  // "delete the table and restart" a safe repair.
  const beforeOpen = shape(s.openPositions(1, true));
  const beforePnl = s.realizedPnl(1, true);
  s.rebuildBook();
  check('a rebuild reproduces the incremental book', shape(s.openPositions(1, true)) === beforeOpen);
  check('a rebuild reproduces realised P&L', near(s.realizedPnl(1, true), beforePnl));

  // A paper reset must not leave the roll-up describing deleted rows.
  s.resetPaperRun(1);
  check('resetting the paper run empties its book', s.openCopyPositions(1, true) === 0);
  check('resetting the paper run zeroes realised P&L', near(s.realizedPnl(1, true), 0));
  check('resetting the paper run leaves the live book alone', s.openCopyPositions(1, false) === 1);
  check('resetting one bot leaves the others alone', s.openCopyPositions(2, true) === 1);

  s.close();
  rmSync(dir, { recursive: true, force: true });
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
  // 2026-08-11 19:54 UTC is 04:54 next calendar day in Japan (UTC+9).
  const ms = Date.parse('2026-08-11T19:54:00Z');

  configureTimezone('Asia/Tokyo');
  check('Japan time shifts UTC+9', formatDateTime(ms) === '2026-08-12 04:54 GMT+9', formatDateTime(ms));
  check('calendar day uses the zone, not UTC', formatDay(ms) === '2026-08-12', formatDay(ms));
  check('calendar month uses the zone', formatMonth(ms) === '2026-08', formatMonth(ms));
  // 2026-08-12 is a Wednesday → Monday of that week is 2026-08-10.
  check('week start is the JST Monday', formatWeekStart(ms) === '2026-08-10', formatWeekStart(ms));
  // East of Greenwich, local midnight is still the previous UTC day — ISO
  // slicing would put every evening on the wrong chart day.
  check(
    'day key is not the UTC date of local midnight',
    formatDay(startOfDayMs(ms)) === '2026-08-12' &&
      new Date(startOfDayMs(ms)).toISOString().slice(0, 10) === '2026-08-11',
    `day=${formatDay(startOfDayMs(ms))} iso=${new Date(startOfDayMs(ms)).toISOString()}`,
  );

  // Japan has no DST, so the offset must not move across seasons.
  const january = Date.parse('2026-01-15T19:54:00Z');
  check('no DST shift in January', formatDateTime(january) === '2026-01-16 04:54 GMT+9', formatDateTime(january));

  // A UTC instant that has already rolled into the next day in Japan.
  const rollover = Date.parse('2026-08-11T16:30:00Z');
  check('date rolls forward across midnight', formatDateTime(rollover).startsWith('2026-08-12 01:30'), formatDateTime(rollover));

  // Midnight must render 00:xx, not 24:xx. Tokyo midnight = 15:00 previous UTC day.
  const midnight = Date.parse('2026-08-11T15:10:00Z');
  check('midnight renders as 00:10', formatDateTime(midnight).includes(' 00:10 '), formatDateTime(midnight));

  configureTimezone('Asia/Tokyo', 'JST');
  check('custom label overrides the offset', formatDateTime(ms) === '2026-08-12 04:54 JST', formatDateTime(ms));

  configureTimezone('Asia/Seoul');
  check('other zones work', formatDateTime(ms) === '2026-08-12 04:54 GMT+9', formatDateTime(ms));

  check('valid zone accepted', isValidTimeZone('Asia/Tokyo'));
  check('typo rejected rather than silently defaulting', !isValidTimeZone('Asia/Tokio'));

  configureTimezone(cfg.timezone, cfg.timezoneLabel);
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
  // Scope is the market, so the opposing outcome IS a peer now - reported as
  // a split rather than as agreement.
  check('opposite outcome in the market is a peer', cOther.peers.length > 0, `got ${cOther.peers.length}`);
  check('and is not called agreement', !cOther.agree);

  const sellSide = makeEvent(WALLET_A, { side: 'SELL', key: `${WALLET_A}|${CONDITION}|0|SELL`, tradeKeys: ['k-a-sell'] });
  store.recordActivity(sellSide);
  const cSell = findConsensus(sellSide, store, cfg);
  check('the opposite side is a peer too', cSell.peers.length > 0, `got ${cSell.peers.length}`);
  check('a sell against a buy is a split', !cSell.agree);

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
  // ── 2b. market-scoped consensus ───────────────────────────────────────
  //
  // Scope is ONE market. A fixture is ~20 markets, and a wallet backing a team
  // on Game 2 has bought a different contract from one backing it on Game 1 -
  // reporting those together read as agreement when the positions were
  // unrelated. Opposite outcomes inside one market DO count, and are reported
  // as a split rather than as agreement.

  console.log('\nMarket-scoped consensus');
  {
    const GAME1 = '0xgame1000000000000000000000000000000000000000000000000000000001';
    const GAME2 = '0xgame2000000000000000000000000000000000000000000000000000000002';

    // X buys team A on Game 1 winner.
    const xOnA = makeEvent(WALLET_A, {
      conditionId: GAME1, outcome: 'A team', outcomeIndex: 0,
      title: 'LoL: A vs B - Game 1 Winner', key: 'x-a-g1', tradeKeys: ['k-x-a-g1'],
    });
    store.recordActivity(xOnA);

    // Y buys team B on the SAME market - the opposite side of one contract.
    const yOnB = makeEvent(WALLET_B, {
      conditionId: GAME1, outcome: 'B team', outcomeIndex: 1,
      title: 'LoL: A vs B - Game 1 Winner', key: 'y-b-g1', tradeKeys: ['k-y-b-g1'],
    });
    store.recordActivity(yOnB);

    const split = findConsensus(yOnB, store, cfg);
    check('opposite side in the SAME market is a peer', split.peers.length === 1, `got ${split.peers.length}`);
    check('peer carries its own outcome', split.peers[0]?.outcome === 'A team');
    check('and is flagged as a split, not agreement', !split.agree);

    const splitText = renderAlert(yOnB, split, cfg);
    check('split headline says SPLIT', splitText.includes('SPLIT'));
    check('split headline avoids "AGREE"', !splitText.includes('TARGETS AGREE'));
    check('both outcomes are named in the rows', splitText.includes('A team') && splitText.includes('B team'));
    check('no combined total on a split', !splitText.includes('Combined:'));

    // Z buys team A on Game 2 winner - same team, DIFFERENT market. Ignored.
    const zOnAGame2 = makeEvent(WALLET_C, {
      conditionId: GAME2, outcome: 'A team', outcomeIndex: 0,
      title: 'LoL: A vs B - Game 2 Winner', key: 'z-a-g2', tradeKeys: ['k-z-a-g2'],
    });
    store.recordActivity(zOnAGame2);
    const g2 = findConsensus(zOnAGame2, store, cfg);
    check('same team in another market is NOT a peer', g2.peers.length === 0, `got ${g2.peers.length}`);

    // A third wallet joining Game 1 on team A agrees with X.
    const wOnA = makeEvent(WALLET_C, {
      conditionId: GAME1, outcome: 'A team', outcomeIndex: 0,
      title: 'LoL: A vs B - Game 1 Winner', key: 'w-a-g1', tradeKeys: ['k-w-a-g1'],
    });
    store.recordActivity(wOnA);
    const three = findConsensus(wOnA, store, cfg);
    check('all wallets in the market are peers', three.peers.length === 2, `got ${three.peers.length}`);
    check('a mixed market is still a split', !three.agree);

    // Agreement: two wallets, same market, same outcome, same side.
    const AGREED = '0xagree000000000000000000000000000000000000000000000000000000003';
    const p1 = makeEvent(WALLET_A, {
      conditionId: AGREED, outcome: 'Astralis', outcomeIndex: 0,
      title: 'CS: Falcons vs Astralis - Map 1', key: 'p1', tradeKeys: ['k-p1'],
    });
    store.recordActivity(p1);
    const p2 = makeEvent(WALLET_B, {
      conditionId: AGREED, outcome: 'Astralis', outcomeIndex: 0,
      title: 'CS: Falcons vs Astralis - Map 1', key: 'p2', tradeKeys: ['k-p2'],
    });
    store.recordActivity(p2);
    const agreed = findConsensus(p2, store, cfg);
    check('same outcome + side is agreement', agreed.agree && agreed.peers.length === 1);
    const agreeText = renderAlert(p2, agreed, cfg);
    check('agreement headline says AGREE', agreeText.includes('TARGETS AGREE'));
    check('agreement shows a combined total', agreeText.includes('Combined:'));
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
  check('banner rendered', /TARGETS (AGREE|IN THIS MARKET)/.test(rendered));
  check('all three wallet labels present', ['Whale-A', 'Whale-B', 'Whale-C'].every((n) => rendered.includes(n)));
  check('peer addresses shown in full', rendered.includes(WALLET_A) && rendered.includes(WALLET_B));
  check('market link built', rendered.includes('polymarket.com/event/lol-geng-t1-2026'));
  check('within Telegram length limit', rendered.length <= 4096, `${rendered.length} chars`);

  const quiet = renderAlert(bAgain, cbAgain, cfg);
  check('suppressed banner degrades to a one-liner', quiet.includes('Also here:') && !/TARGETS (AGREE|IN THIS MARKET)/.test(quiet));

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
    check('first buy is a one-entry history', store.tradeHistory(WALLET_C, MARKET, 0).length === 1);

    store.recordActivity(mk(500, 0.5, '2'));
    store.recordActivity(mk(700, 0.6, '3'));
    const hist = store.tradeHistory(WALLET_C, MARKET, 0);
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
    // Sells belong in the history now: a total built from buys alone reported
    // a wallet as holding what it had already sold.
    check('a sell DOES enter the history', store.tradeHistory(WALLET_C, MARKET, 0).length === 4);
    const netAfterSell = store
      .tradeHistory(WALLET_C, MARKET, 0)
      .reduce((sum, e) => sum + (e.side === 'SELL' ? -e.size : e.size), 0);
    check('and is netted out of the position', netAfterSell === 1200, `got ${netAfterSell}`);

    const third = mk(700, 0.6, '3');
    const none = { peers: [], agree: true, isNew: false, totalSize: 0, totalUsd: 0 };
    const rendered = renderAlert(third, none, cfg, { holding: null, history: hist });

    check('headline marks it as an add', rendered.includes('BUY · ADD #3'));
    check('this tranche still shown separately', rendered.includes('Shares:') && rendered.includes('700.00'));
    check('order #1 itemised', rendered.includes('#1') && rendered.includes('1,000sh * 40.0¢ = $400'));
    check('order #2 itemised', rendered.includes('#2') && rendered.includes('500.00sh * 50.0¢ = $250'));
    check('order #3 itemised', rendered.includes('#3') && rendered.includes('700.00sh * 60.0¢ = $420'));
    // 2200 shares, 400+250+420 = 1070 spent -> 48.6c blended
    check('total sums the listed orders', rendered.includes('Position:') && rendered.includes('2,200sh'));
    check('total price is blended, not the last fill', rendered.includes('48.6¢'));
    check('total spend matches the items', rendered.includes('$1,070'));

    const itemSum = hist.reduce((s, e) => s + e.usd, 0);
    check('items really do sum to the total', Math.abs(itemSum - 1070) < 1e-9, `got ${itemSum}`);

    // A first-ever buy must not carry the block at all.
    const first = renderAlert(mk(1000, 0.4, '1'), none, cfg, {
      holding: null,
      history: [{ side: 'BUY' as const, size: 1000, avgPrice: 0.4, usd: 400, ts: Date.now() }],
    });
    check('first buy shows no history block', !first.includes('Total:') && !first.includes('#1:'));
    check('first buy is not labelled an add', !first.includes('ADD #'));

    // Long histories collapse their oldest entries but keep absolute numbering.
    const many = Array.from({ length: 17 }, (_, i) => ({
      side: 'BUY' as const,
      size: 100,
      avgPrice: 0.5,
      usd: 50,
      ts: Date.now() + i,
    }));
    const long = renderAlert(mk(100, 0.5, 'long'), none, cfg, { holding: null, history: many });
    check('long history is truncated', long.includes('earlier orders'));
    check('truncation keeps absolute numbering', long.includes('#17') && !long.includes('#5 '));
    check('truncated total still covers every order', long.includes('1,700sh') && long.includes('$850'));
    check('long alert stays within Telegram limits', long.length <= 4096, `${long.length} chars`);

    // Long multi-paragraph HTML (balance reports, help) must still split cleanly.
    const longHtml = Array.from({ length: 20 }, (_, i) =>
      `<b>section-${i}</b> <i>note</i>\n<code>detail</code>\nValue $100.00 <i>(from $100.00)</i>`,
    ).join('\n\n');
    const chunks = splitTelegramMessage(`<b>poly-bot</b>\n\n${longHtml}`, 800);
    check('long HTML splits into several posts', chunks.length > 1);
    check(
      'every HTML chunk fits',
      chunks.every((c) => c.length <= 4000),
      chunks.map((c) => c.length).join(', '),
    );
    check(
      'HTML chunks keep balanced italics',
      chunks.every((c) => (c.match(/<i>/g) ?? []).length === (c.match(/<\/i>/g) ?? []).length),
    );

    // deliver() fits every outgoing message to the 4096 hard limit. The closing
    // tags and the "(truncated)" marker are appended AFTER the cut, so they
    // have to be charged to the same budget - a message that comes back over
    // the limit is a 400 no retry can fix, and the message is simply lost.
    const overlong: Array<[string, string]> = [
      ['plain', 'x'.repeat(6000)],
      ['one open tag', `<b>${'x'.repeat(6000)}`],
      ['nested open tags', `<b><i><code>${'x'.repeat(6000)}`],
      ['tags landing on the cut', `${'y'.repeat(4080)}<b><i><code><pre>${'z'.repeat(2000)}`],
      ['tag soup', '<b>ab</b><i>cd'.repeat(600)],
    ];
    for (const [name, text] of overlong) {
      const fitted = fitTelegramHtml(text, 4096);
      check(`truncated ${name} fits the hard limit`, fitted.length <= 4096, `${fitted.length} chars`);
      check(
        `truncated ${name} keeps balanced bold`,
        (fitted.match(/<b>/g) ?? []).length === (fitted.match(/<\/b>/g) ?? []).length,
      );
    }
    check('a message at the limit is left alone', fitTelegramHtml('x'.repeat(4096), 4096).length === 4096);

    check('ordinal helper handles teens', ordinal(11) === '11th' && ordinal(12) === '12th' && ordinal(13) === '13th');
    check('ordinal helper handles 1/2/3/21', ordinal(1) === '1st' && ordinal(2) === '2nd' && ordinal(3) === '3rd' && ordinal(21) === '21st');
  }

  // ── 4. sell rendering ─────────────────────────────────────────────────

  console.log('\nSell alerts');
  {
    const none = { peers: [], agree: true, isNew: false, totalSize: 0, totalUsd: 0 };
    const sold = makeEvent(WALLET_A, { side: 'SELL', size: 700, avgPrice: 0.58, usd: 406, tradeKeys: ['k-sell'] });

    const oneSell: TrackedEntry[] = [{ side: 'BUY' as const, size: 700, avgPrice: 0.58, usd: 406, ts: Date.now() }];

    const partial = renderAlert(sold, none, cfg, { holding: null, history: oneSell });
    check('sell uses plain SELL headline', partial.includes('SELL') && !partial.includes('PARTIAL') && !partial.includes('CLOSED'));
    check('sell shows this-trade fields', partial.includes('Shares:') && partial.includes('Avg price:') && partial.includes('Notional:'));
    check('sell has no remaining/P&amp;L block', !partial.includes('Remaining:') && !partial.includes('Open P'));
    check('sell has no holders block', !partial.includes('STILL HOLDING'));

    // History listing is for accumulation; a sell already reports the trade
    // itself and would only get longer for no gain.
    const secondSell = renderAlert(sold, none, cfg, {
      holding: null,
      history: [...oneSell, { side: 'BUY' as const, size: 700, avgPrice: 0.58, usd: 406, ts: Date.now() }],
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

// ── cross-feed dedup ────────────────────────────────────────────────────
//
// Alerts now arrive from the chain AND the REST poller behind it. The same
// fill reaches both, so if their keys differ it is counted twice and the alert
// reports double the size.

console.log('\nCross-feed dedup');
{
  const TX = '0x2F1BD40B8678A43B5FD687C236B28CA31934DB0FF93EAF14072930C9CA626689';
  const TOKEN = '238732093376040969487630604582';
  const W = '0xb589734f08a5b12a7b6f30b782a5deeace3f91e3';

  // Exactly what each feed carries for one real fill: 5338.97 shares @ $0.17.
  const fromRest = restFillKey({
    ...makeTrade({}),
    transactionHash: TX,
    proxyWallet: W,
    asset: TOKEN,
    side: 'BUY',
    size: 5338.97,
    price: 0.17,
    timestamp: 1786279861,
  });
  const fromChain = fillKey(TX, W, TOKEN, 'BUY', 5338.97);
  check('the same fill keys identically from both feeds', fromRest === fromChain);

  // Case must not matter: chain hashes are checksummed, REST returns lowercase.
  check(
    'transaction hash case is normalised',
    fillKey(TX.toLowerCase(), W, TOKEN, 'BUY', 5338.97) === fromChain,
  );
  check('wallet case is normalised', fillKey(TX, W.toUpperCase(), TOKEN, 'BUY', 5338.97) === fromChain);

  // Float noise must not split a key: 5338.97 * 1e6 is not exact in binary.
  check(
    'share counts round to micro-units',
    fillKey(TX, W, TOKEN, 'BUY', 5338.9700000001) === fromChain,
  );

  // Genuinely different fills must stay distinct.
  check('a different size is a different fill', fillKey(TX, W, TOKEN, 'BUY', 5338.98) !== fromChain);
  check('the other side is a different fill', fillKey(TX, W, TOKEN, 'SELL', 5338.97) !== fromChain);
  check('another token is a different fill', fillKey(TX, W, `${TOKEN}9`, 'BUY', 5338.97) !== fromChain);
  check('another wallet is a different fill', fillKey(TX, WALLET_A, TOKEN, 'BUY', 5338.97) !== fromChain);
}

// ── Screening: market class by slug ──────────────────────────────────────
console.log('\nscreening market class');
{
  const { MarketClassifier, isEsportsSlug } = await import('./market-class.js');
  // As loadClassifier builds it from Gamma's /sports, which lists esports titles too.
  const c = new MarketClassifier(new Set(['nba', 'nfl', 'epl', 'atp', 'rlnrl']));
  check('league-prefixed fixture is sports', c.classify('nba-lal-bos-2026-10-22') === 'sports');
  check('event slug classifies when the market slug does not', c.classify('will-x-win', 'epl-ars-che-2026-10-25') === 'sports');
  check('esports wins over sports', c.classify('cs2-navi-faze-2026-10-22', 'nba-x') === 'esports');
  check('rugby league is not rocket league', c.classify('rlnrl-storm-broncos-2026-10-22') === 'sports');
  check('rocket league is esports', isEsportsSlug('rl-g2-faze-2026-10-22'));
  check('a futures slug without a league prefix is other', c.classify('2026-nba-champion') === 'other');
  check('politics is other', c.classify('who-will-be-trumps-next-attorney-general') === 'other');
  check('a daily temperature ladder is weather', c.classify('highest-temperature-in-ankara-on-october-21-2026-24c') === 'weather');
  check('the low ladder too, by its event slug', c.classify('will-it-be-9c', 'lowest-temperature-in-seoul-on-november-5-2026') === 'weather');
  check('crypto is other', c.classify('bitcoin-above-100k-on-november-5') === 'other');
  const { copyCategories } = await import('../config.js');
  check('MARKET_SCOPE=both copies esports and sports', copyCategories({ scope: undefined }, 'both').join('+') === 'esports+sports');
  check('MARKET_SCOPE=all reads as the three named categories, never "other"', copyCategories({ scope: undefined }, 'all').join('+') === 'esports+sports+weather');
  check("a bot's own SCOPE wins over MARKET_SCOPE", copyCategories({ scope: ['weather'] }, 'both').join('+') === 'weather');
}

// ── Market filter (markets:, market-filter.ts) ───────────────────────────
console.log('\nmarket filter');
{
  const f = parseMarketFilter('spreads+totals.under');
  const ok = typeof f !== 'string';
  check('spreads+totals.under parses', ok, String(f));
  if (ok) {
    check('a spread is copied, either side', inMarketFilter(f, { sportsMarketType: 'spreads', outcome: 'Bucks' }) && inMarketFilter(f, { sportsMarketType: 'spreads', outcome: 'Trail Blazers' }));
    check('a total is copied on its Under only', inMarketFilter(f, { sportsMarketType: 'totals', outcome: 'Under' }) && !inMarketFilter(f, { sportsMarketType: 'totals', outcome: 'Over' }));
    check('a moneyline is not', !inMarketFilter(f, { sportsMarketType: 'moneyline', outcome: 'Bucks' }));
    // Outrights carry no sportsMarketType (market-end.ts): a filtered target never copies one.
    check('nor a market with no market type (an outright)', !inMarketFilter(f, { sportsMarketType: '', outcome: 'Yes' }) && !inMarketFilter(f, {}));
    check('Gamma\'s case does not matter', inMarketFilter(f, { sportsMarketType: 'TOTALS', outcome: ' under ' }));
  }
  check('two spellings of one filter are the same filter', sameMarketFilter(parseMarketFilter('totals.under+spreads') as never, parseMarketFilter('SPREADS + totals.under') as never));
  check('a whole type covers its sides', formatMarketFilter(parseMarketFilter('totals+totals.over') as never) === 'totals');
  check('no filter equals only no filter', sameMarketFilter(undefined, undefined) && !sameMarketFilter(undefined, parseMarketFilter('spreads') as never));
  check(
    'an empty filter, a side other than under / over, or a bad name is refused',
    typeof parseMarketFilter('') === 'string' && typeof parseMarketFilter('totals.yes') === 'string' && typeof parseMarketFilter('a.b.c') === 'string' && typeof parseMarketFilter('9ers') === 'string',
  );
}

// ── League filter (leagues:, league-filter.ts) ───────────────────────────
console.log('\nleague filter');
{
  const f = parseLeagueFilter('itf');
  const ok = typeof f !== 'string';
  check('itf parses', ok, String(f));
  if (ok) {
    check('an ITF match is in it', inLeagueFilter(f, 'itf-gorgodze-pigossi-2026-11-21'));
    check('an ATP or WTA one is not', !inLeagueFilter(f, 'atp-sinner-alcaraz-2026-11-21') && !inLeagueFilter(f, 'wta-gorgodz-pigossi-2026-09-21'));
    check('nor an event with no slug', !inLeagueFilter(f, ''));
    check("the slug's case does not matter", inLeagueFilter(f, 'ITF-x-y-2026-11-21'));
  }
  check('the league is the slug\'s first part', leagueOfSlug('dota2-pckcp-z10-2026-11-13') === 'dota2' && leagueOfSlug('') === '');
  check('two spellings of one filter are the same filter', sameLeagueFilter(parseLeagueFilter('wta+itf') as never, parseLeagueFilter(' ITF + wta + itf') as never));
  check('it formats sorted', formatLeagueFilter(parseLeagueFilter('wta+itf') as never) === 'itf+wta');
  check('no filter equals only no filter', sameLeagueFilter(undefined, undefined) && !sameLeagueFilter(undefined, parseLeagueFilter('itf') as never));
  check(
    'an empty filter or a bad name is refused',
    typeof parseLeagueFilter('') === 'string' && typeof parseLeagueFilter('itf.25k') === 'string' && typeof parseLeagueFilter('9ers') === 'string',
  );
}

// ── Entry timing (timing:, entry-timing.ts) ─────────────────────────────
console.log('\nentry timing');
{
  const { parseEntryTiming, entryTimingSkip } = await import('../entry-timing.js');
  const { botTiming } = await import('../config.js');
  const kick = 1_000_000_000;
  check('timing names parse, in either spelling', parseEntryTiming('inplay') === 'inplay' && parseEntryTiming('In-Play') === 'inplay' && parseEntryTiming('pre') === 'pregame' && parseEntryTiming('ANY') === 'any');
  check('an unknown timing is refused', parseEntryTiming('halftime') === null && parseEntryTiming('') === null);
  // 101's NBA portfolios (2026-11-20): pre-tip-off fills lost 32%, in-play made 12%.
  check('in-play only skips a fill before kickoff, saying how early', (entryTimingSkip('inplay', kick - 3 * 3_600_000, kick) ?? '').includes('3.0h before kickoff'));
  check('and copies one at or after kickoff', entryTimingSkip('inplay', kick, kick) === null && entryTimingSkip('inplay', kick + 60_000, kick) === null);
  check('and skips a market with no kickoff (never in play)', (entryTimingSkip('inplay', kick, 0) ?? '').startsWith('no kickoff'));
  check('pre-game only is the old PREGAME_ONLY: skips after kickoff, copies before and with no kickoff', !!entryTimingSkip('pregame', kick, kick) && entryTimingSkip('pregame', kick - 1, kick) === null && entryTimingSkip('pregame', kick, 0) === null);
  check('any copies everything', entryTimingSkip('any', kick - 1, kick) === null && entryTimingSkip('any', kick, 0) === null);
  check("a bot's flags read as its timing", botTiming({ pregameOnly: false, inplayOnly: true }) === 'inplay' && botTiming({ pregameOnly: true, inplayOnly: false }) === 'pregame' && botTiming({ pregameOnly: false, inplayOnly: false }) === 'any');
}

// ── Copy decisions for the dashboard's target cards ──────────────────────
console.log('\ncopy decisions');
{
  const { decisionKind } = await import('../copy/decisions.js');
  const skip = (reason: string) => decisionKind({ action: 'skipped', reason, signal: { side: 'BUY' } });
  // The copier's own wording, as the trade logs show it on 2026-11-06.
  check('under the floor reads as floor', skip('they committed $27.04 in 15m, below its MIN_COPY_USD (250)') === 'floor');
  check('a book that moved reads as slippage', skip('book moved 3.0¢ past their 42.0¢ (limit 1¢)') === 'slippage');
  check(
    'so does one that fell while a deferred entry waited',
    skip('book fell 11.0¢ below their 44.0¢ while it waited (limit 10¢) — the game may have moved') === 'slippage',
  );
  check('an ignored sell reads as sell-ignored', skip('sell ignored (COPY_EXIT_MODE=manual)') === 'sell-ignored');
  check("a target's scope reads as scope", skip("outside this target's scope:esports") === 'scope');
  check('a market type outside its filter reads as scope', skip('totals Over is outside markets:spreads+totals.under') === 'scope');
  check('a league outside its filter reads as scope', skip('atp is outside leagues:itf') === 'scope');
  check('a buy outside its timing reads as scope', skip('pre-game - their fill was 3.0h before kickoff (timing:inplay)') === 'scope' && skip('in-play - kickoff has passed (timing:pregame)') === 'scope');
  check(
    'a far market end reads as days-to-end',
    skip('market ends 4.0 days after the copy would be bought, beyond its MAX_DAYS_TO_END (3)') === 'days-to-end',
  );
  check('a cancelled deferral reads as cancelled', skip('deferred entry cancelled — the game has started') === 'cancelled');
  check('joining a waiting entry is still deferred', skip('already deferred until ~12m before kickoff') === 'deferred');
  check('a re-entry reads as held', skip('already entered this outcome once (re-entry disabled)') === 'held');
  check('a reason nothing matches is a plain skip', skip('something new') === 'skip');
  check('a filled buy is copied, a filled sell sold', decisionKind({ action: 'filled', reason: '', signal: { side: 'BUY' } }) === 'copied' && decisionKind({ action: 'filled', reason: '', signal: { side: 'SELL' } }) === 'sold');

  const dir = mkdtempSync(join(tmpdir(), 'polybot-decisions-'));
  const s = new Store(join(dir, 'd.db'));
  try {
    const row = (action: string, kind: string, at: number, seenAt = at) => ({
      bot: 13, paper: true, fillKey: '0xabc:7:tok', sourceWallet: '0xC49F', at, seenAt, decidedAt: at, side: 'BUY', tokenId: 'tok',
      outcome: 'NAVI', title: 'CS2', eventSlug: 'cs2-x', sourcePrice: 0.42, sourceUsd: 300, action, kind, reason: '',
      price: action === 'filled' ? 0.43 : null, usd: action === 'filled' ? 1 : null,
    });
    s.recordDecision(row('deferred', 'deferred', 1));
    const first = s.decisionsAfter(0, 10);
    s.recordDecision(row('filled', 'copied', 2, 1_500));
    const after = s.decisionsAfter(first[0]!.id, 10);
    check(
      "a deferred entry's buy replaces its row under a new id, so the next push sends it",
      first.length === 1 && after.length === 1 && after[0]!.id > first[0]!.id && after[0]!.kind === 'copied' && s.decisionsAfter(0, 10).length === 1,
      JSON.stringify(after),
    );
    check('the wallet is stored lower-case, as the dashboard matches it', after[0]!.sourceWallet === '0xc49f' && after[0]!.paper === true);
    check('seenAt is stored apart from at (latency clock)', after[0]!.seenAt === 1_500 && after[0]!.at === 2, JSON.stringify(after[0]));
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── Logs: RPC keys never printed ─────────────────────────────────────────
console.log('\nlog redaction');
{
  const { redactSecrets } = await import('../logger.js');
  const { inspect } = await import('node:util');
  const KEY = 'AbC123xyz_-KEY';
  // As viem prints a timed-out read (pm2-error.log, 2026-11-05).
  const err = Object.assign(new Error(`The request took too long to respond.\n\nURL: wss://polygon-mainnet.g.alchemy.com/v2/${KEY}`), {
    url: `https://polygon-mainnet.g.alchemy.com/v2/${KEY}`,
  });
  const out = redactSecrets(inspect(err));
  check("an error's transport URL loses its key, message and fields alike", !out.includes(KEY) && out.includes('alchemy.com/v2/…'), out.slice(0, 120));
  check('a key in the query string too', !redactSecrets(`wss://api.example.com/ws?apikey=${KEY}&x=1`).includes(KEY));
  check('an ordinary line is left alone', redactSecrets('bought 3 @ 42c on lol-dk-blg-2026-11-03') === 'bought 3 @ 42c on lol-dk-blg-2026-11-03');
}

// ── Manual-exit holdings allocation ──────────────────────────────────────
console.log('\nmanual-exit holdings sync');
{
  const { allocateMissingShares, redeemedConditions } = await import('../copy/holdings.js');

  // A position that left the account by redemption settled - it was not sold.
  const redeemed = redeemedConditions([
    { type: 'REDEEM', conditionId: '0xABC' },
    { type: 'TRADE', conditionId: '0xdef' },
  ]);
  check('a redeemed market is recognised (any case)', redeemed.has('0xabc'));
  check('a traded market is not taken for a redemption', !redeemed.has('0xdef'));


  check('no cut when funder still holds the book', allocateMissingShares([{ botId: 1, shares: 5 }], 5).length === 0);
  check('no cut when funder holds slightly more', allocateMissingShares([{ botId: 1, shares: 5 }], 5.01).length === 0);

  const full = allocateMissingShares([{ botId: 1, shares: 5 }], 0);
  check('full close when funder holds nothing', full.length === 1 && Math.abs(full[0]!.sellShares - 5) < 1e-9);

  const half = allocateMissingShares([{ botId: 1, shares: 10 }], 4);
  check('partial close matches the missing size', half.length === 1 && Math.abs(half[0]!.sellShares - 6) < 1e-9);

  const shared = allocateMissingShares(
    [
      { botId: 1, shares: 6 },
      { botId: 2, shares: 4 },
    ],
    3,
  );
  const a = shared.find((c) => c.botId === 1);
  const b = shared.find((c) => c.botId === 2);
  check('shared funder splits missing 7 across bots', shared.length === 2);
  check('bot 1 closes ~4.2 of 6', !!a && Math.abs(a.sellShares - 4.2) < 1e-9, `got ${a?.sellShares}`);
  check('bot 2 closes ~2.8 of 4', !!b && Math.abs(b.sellShares - 2.8) < 1e-9, `got ${b?.sellShares}`);

  const dust = allocateMissingShares([{ botId: 1, shares: 5 }], 4.995);
  check('dust remainder is ignored', dust.length === 0);

  // 2026-11-04: 5.13 sh bought 07:16:34, booked as a manual exit 5 s later -
  // the positions list had not caught up; the account never sold.
  const { unbookedSales, MANUAL_EXIT_GRACE_MS } = await import('../copy/holdings.js');
  const buyAt = Date.UTC(2026, 10, 3, 22, 16, 34);
  const tr = (side: 'BUY' | 'SELL', size: number, atMs: number, asset = 'tokTES') => ({ asset, side, size, price: 0.39, timestamp: Math.floor(atMs / 1000) }) as RawTrade;
  check('a shortfall with only buys in the history is no sale', unbookedSales([tr('BUY', 5.13, buyAt + 3000)], 'tokTES', buyAt, 0) === 0);
  check("a sale of the account's own after the buy is one", Math.abs(unbookedSales([tr('SELL', 5.13, buyAt + 600_000)], 'tokTES', buyAt, 0) - 5.13) < 1e-9);
  check('a sale the bot booked itself (a flip) is not counted again', unbookedSales([tr('SELL', 1.13, buyAt + 60_000)], 'tokTES', buyAt, 1.13) === 0);
  check('a sale of another outcome, or from before the buy, is not counted', unbookedSales([tr('SELL', 2, buyAt + 60_000, 'tokIG'), tr('SELL', 2, buyAt - 3_600_000)], 'tokTES', buyAt, 0) === 0);
  check('the grace after a buy is a minute', MANUAL_EXIT_GRACE_MS === 60_000);

  const dir = mkdtempSync(join(tmpdir(), 'polybot-manual-'));
  const s = new Store(join(dir, 'm.db'));
  try {
    const row = { tokenId: 'tokTES', conditionId: '0xc', outcome: 'TES', title: 't', eventSlug: 'e', sourceWallet: '0xw', sourcePrice: 0.4, fillPrice: 0.4, usd: 1, shares: 2.5, paper: false, status: 'filled' as const, detail: '', fee: 0 };
    s.recordCopy({ ...row, bot: 100, side: 'BUY' });
    const first = s.lastLiveBuy([100], 'tokTES');
    s.recordCopy({ ...row, bot: 100, side: 'SELL', shares: 1 });
    s.recordCopy({ ...row, bot: 100, side: 'SELL', shares: 1.5, sourceWallet: 'resolution' });
    s.recordCopy({ ...row, bot: 100, side: 'BUY', paper: true });
    const after = s.lastLiveBuy([100], 'tokTES');
    check('the last live buy is found', first.at > 0 && first.soldSince === 0);
    check("the bot's own sells since count, settlements and paper rows do not", after.at === first.at && Math.abs(after.soldSince - 1) < 1e-9, JSON.stringify(after));
    check('no live buy is time 0', s.lastLiveBuy([100], 'other').at === 0 && s.lastLiveBuy([], 'tokTES').at === 0);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── dormancy: a followed wallet with no money left (user, 2026-11-20) ───

console.log('\ndormancy: wallets with no money left');
await (async () => {
  const D = 86_400_000;
  const now = Date.parse('2026-11-20T12:00:00Z');
  check('$5 left and 4 days idle is dormant', isDormant({ cash: 3, positions: 2, lastTradeAt: now - 4 * D, weekPnl: -100 }, now));
  check('$5 left but traded yesterday is not (between sessions)', !isDormant({ cash: 5, positions: 0, lastTradeAt: now - D, weekPnl: 0 }, now));
  check('no cash but $800 in positions is not', !isDormant({ cash: 0, positions: 800, lastTradeAt: now - 10 * D, weekPnl: 0 }, now));
  check('a wallet that never traded and holds nothing is', isDormant({ cash: 0, positions: 0, lastTradeAt: null, weekPnl: null }, now));
  check('a week that lost reads as a bust', howItWent(-250).includes('broke') && howItWent(80).includes('withdrawn'));

  const A = '0xaaaa00000000000000000000000000000000dddd';
  const B = '0xbbbb00000000000000000000000000000000eeee';
  const R1 = '0xcccc00000000000000000000000000000000ffff';
  const meta = new Map<string, string>();
  const store = { getMeta: (k: string) => meta.get(k), setMeta: (k: string, v: string) => void meta.set(k, v) };
  const sent: string[] = [];
  const paused: string[] = [];
  let clock = now;
  const funds = new Map<string, WalletFunds | null>([
    [A, { cash: 1, positions: 0, lastTradeAt: now - 5 * D, weekPnl: -300 }],
    [B, { cash: 400, positions: 50, lastTradeAt: now - 3_600_000, weekPnl: 12 }],
    [R1, { cash: 0, positions: 0, lastTradeAt: now - 40 * D, weekPnl: 0 }],
  ]);
  const live = testBot({ id: 101, paper: false, wallets: [A, B] });
  const paperA = testBot({ id: 1020, label: 'twin-a', wallets: [A] });
  let aPaused = false;
  const w = new DormancyWatch({
    store,
    send: async (html) => void sent.push(html),
    followed: () => [
      { wallet: A, live: [{ bot: live, key: `${A}:esports`, category: 'esports', paused: aPaused }], paper: [paperA] },
      { wallet: B, live: [{ bot: live, key: `${B}:esports`, category: 'esports', paused: false }], paper: [] },
    ],
    retired: () => [{ wallet: R1, bot: { id: 1010, label: 'old-good' }, closed: 60, pnl: 9 }],
    pause: (bot, wallet, category) => {
      paused.push(`${bot.id}:${wallet}:${category}`);
      aPaused = true;
      return { ok: true, result: 'paused' };
    },
    read: async (wallet) => funds.get(wallet.toLowerCase()) ?? null,
    alias: (x) => x.slice(0, 6),
    now: () => clock,
  });
  await w.tick();
  check('a dormant wallet is marked, an active one is not', w.isDormant(A) && !w.isDormant(B), w.dormantWallets().join());
  check("its live portfolio is paused, nothing of the active wallet's", paused.length === 1 && paused[0] === `101:${A}:esports`, paused.join());
  check('the alert says dormant, how, and that paper keeps running', sent.some((m) => m.includes('Wallet dormant') && m.includes('broke') && m.includes('Paper keeps running')));
  check('a retired wallet is first recorded silently', !sent.some((m) => m.includes('Retired wallet')));
  const n1 = sent.length;
  await w.tick();
  check('the check runs once a day', sent.length === n1);
  clock += D + 1;
  await w.tick();
  check('a wallet already dormant is not announced again', sent.length === n1 && paused.length === 1);

  // Funded again before trading: one notice, then the first fill.
  funds.set(A, { cash: 120, positions: 0, lastTradeAt: now - 6 * D, weekPnl: 0 });
  clock += D + 1;
  await w.tick();
  check('a refill is reported once, still dormant until it trades', sent.filter((m) => m.includes('funded again')).length === 1 && w.isDormant(A));
  clock += D + 1;
  await w.tick();
  check('and not again the next day', sent.filter((m) => m.includes('funded again')).length === 1);
  w.onFill(B, { side: 'BUY', usd: 50, price: 0.5 });
  const n2 = sent.length;
  w.onFill(A.toUpperCase().replace('0X', '0x'), { side: 'BUY', usd: 25, price: 0.42 });
  await new Promise((r) => setTimeout(r, 0));
  check("an active wallet's fill says nothing", n2 === sent.length - 1);
  check('the first fill of a dormant wallet is reported at once', sent.at(-1)!.includes('traded again') && !w.isDormant(A));
  check('and live stays paused until resumed', sent.at(-1)!.includes('Live stays paused'));
  check('a second fill says nothing more', (w.onFill(A, { side: 'BUY', usd: 1, price: 0.5 }), sent.length === n2 + 1));

  // A read that fails never marks a wallet.
  funds.set(B, null);
  clock += D + 1;
  await w.tick();
  check('a failed read marks nothing', !w.isDormant(B));

  // The retired wallet comes back: a newer trade and money.
  funds.set(R1, { cash: 300, positions: 0, lastTradeAt: clock - 3_600_000, weekPnl: 0 });
  clock += D + 1;
  await w.tick();
  check('a retired good wallet trading again is reported', sent.some((m) => m.includes('Retired wallet is trading again') && m.includes('60 closed')));
  const n3 = sent.length;
  clock += D + 1;
  await w.tick();
  check('once, not every day', sent.length === n3);
  check('the state survives a restart', new DormancyWatch({ ...({} as DormancyDeps), store, followed: () => [], retired: () => [], send: async () => undefined, pause: () => ({ ok: true, result: '' }), read: async () => null, alias: (x) => x }).dormantWallets().length === w.dormantWallets().length);
})();

// ── promotion: a live target's paper twin must clear the bar ────────────
//
// 8d9f went live one day after its paper slot opened (2026-10-22) and lost.

console.log('\npromotion: live targets vs their paper twins');
{
  const now = Date.now();
  const rec = { bot: 3, label: 't', startedAt: now - 10 * 86_400_000, closed: 40, staked: 40, pnl: 5, recentClosed: 12, recentPnl: 1 };
  check('a 10-day, 40-closed, profitable twin clears the bar', promotionGaps(rec, now).length === 0, promotionGaps(rec, now).join('; '));
  const young = promotionGaps({ ...rec, startedAt: now - 86_400_000, closed: 5 }, now);
  check('one day and 5 closed fails on both', young.length === 2 && young[0]!.includes('days on paper') && young[1]!.includes('5 closed'), young.join('; '));
  check('a losing whole run fails', promotionGaps({ ...rec, pnl: -1 }, now).some((g) => g.startsWith('whole run')));
  check('a losing last week fails though the run is up', promotionGaps({ ...rec, recentPnl: -0.5 }, now).some((g) => g.startsWith('last 7 days')));
  check('a twin that closed nothing this week fails', promotionGaps({ ...rec, recentClosed: 0, recentPnl: 0 }, now).some((g) => g.includes('nothing closed')));
  check('a twin that never filled fails', promotionGaps({ ...rec, startedAt: undefined, closed: 0, pnl: 0, recentClosed: 0, recentPnl: 0 }, now).length >= 2);

  // promotionVerdict: a grade pass replaces the WAIT, never a paper record that has its sample.
  {
    const gp: GradePassRecord = { ok: true, reason: 'r', runId: 'run1', at: now };
    const fresh = { ...rec, startedAt: now, closed: 0, pnl: 0, recentClosed: 0, recentPnl: 0 };
    const v = promotionVerdict(fresh, now, PROMOTION_RULE, gp);
    check('a brand-new twin with a grade pass clears', v.gaps.length === 0 && v.clearedBy === 'review run1: r', JSON.stringify(v));
    check('without a pass the new twin is below', promotionVerdict(fresh, now).gaps.length > 0);
    check('a failed pass changes nothing', promotionVerdict(fresh, now, PROMOTION_RULE, { ...gp, ok: false }).gaps.length > 0);
    const seasonedLoser = { ...rec, pnl: -3, recentPnl: -1 };
    check('a twin with its paper sample is judged on paper, pass or not', promotionVerdict(seasonedLoser, now, PROMOTION_RULE, gp).gaps.length === 2);
    check('a passing seasoned twin clears on paper (no clearedBy)', promotionVerdict(rec, now, PROMOTION_RULE, gp).clearedBy === undefined);
    const youngLoser = { ...rec, startedAt: now - 3 * 86_400_000, closed: 8, pnl: -2, recentClosed: 8, recentPnl: -2 };
    check('a young losing twin still clears on its pass (8 closed is noise)', promotionVerdict(youngLoser, now, PROMOTION_RULE, gp).gaps.length === 0);
  }

  // grade-pass.ts: the newest verdict per wallet and category, from recent reports.
  {
    const W = '0xAAAA000000000000000000000000000000000001';
    const iso = (d: number) => new Date(now - d * 86_400_000).toISOString();
    const rep = (id: string, daysAgo: number, category: string, gradePass: unknown) => ({
      id,
      json: { run: { id, category, startedAt: iso(daysAgo) }, subjects: [{ wallet: W, gradePass: gradePass as { ok: boolean; reason: string } | null }] },
    });
    const m = gradePassesFromReports(
      [
        rep('old-pass', 6, 'esports', { ok: true, reason: 'add' }),
        rep('new-none', 1, 'esports', null),
        rep('mid-fail', 3, 'sports', { ok: false, reason: 'holdout against' }),
        rep('ancient', 30, 'sports', { ok: true, reason: 'too old' }),
      ],
      now,
    );
    const k = `${W.toLowerCase()}:esports`;
    check('a run with no verdict leaves the older pass standing', m.get(k)?.ok === true && m.get(k)?.runId === 'old-pass', JSON.stringify([...m]));
    check('categories are kept apart, and a fail is a verdict', m.get(`${W.toLowerCase()}:sports`)?.ok === false);
    const m2 = gradePassesFromReports([rep('ancient', 30, 'esports', { ok: true, reason: 'x' })], now);
    check(`a verdict older than ${REVIEW_RULE.gradePassMaxAgeDays} days is ignored`, m2.size === 0);
    const m3 = gradePassesFromReports([rep('a', 6, 'esports', { ok: true, reason: 'x' }), rep('b', 2, 'esports', { ok: false, reason: 'y' })], now);
    check('the newest verdict wins', m3.get(k)?.runId === 'b' && m3.get(k)?.ok === false);
  }

  const dir = mkdtempSync(join(tmpdir(), 'polybot-promo-'));
  const s = new Store(join(dir, 'p.db'));
  try {
    const WALLET_C = '0xcccc000000000000000000000000000000000003';
    s.putEvent({ slug: 'e', title: 'cs2', isEsports: true, isSport: false, isWeather: false, disciplines: ['cs2'] });
    s.putEvent({ slug: 'nba', title: 'nba', isEsports: false, isSport: true, isWeather: false, disciplines: [] });
    const trips = (bot: number, n: number, win: boolean, eventSlug = 'e', from = 0): void => {
      for (let i = from; i < from + n; i++) {
        const row = { bot, tokenId: `p${bot}-${i}`, conditionId: '0xc', outcome: 'Y', title: 't', eventSlug, sourceWallet: WALLET_A, paper: true, status: 'filled' };
        s.recordCopy({ ...row, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5, usd: 1, shares: 2 });
        s.recordCopy({ ...row, side: 'SELL', sourcePrice: win ? 1 : 0, fillPrice: win ? 1 : 0, usd: win ? 2 : 0, shares: 2 });
      }
    };
    trips(3, 35, true); // seasoned twin of A
    s.setRunStartedAt(3, true, now - 10 * 86_400_000);
    trips(8, 4, true); // fresh twin of B
    const live = testBot({ id: 100, paper: false, wallets: [WALLET_A, WALLET_B, WALLET_C] });
    const bots = [live, testBot({ id: 3, label: 'twin-a', wallets: [WALLET_A] }), testBot({ id: 8, label: 'twin-b', wallets: [WALLET_B] })];
    const checks = checkLivePromotion({ ...cfg, copyBots: bots }, s, now);
    const by = (w: string) => checks.find((c) => c.wallet === w)!;
    check('target A clears the bar on its seasoned twin', by(WALLET_A).gaps.length === 0 && by(WALLET_A).twin?.bot === 3, by(WALLET_A).gaps.join('; '));
    check('target B is flagged on its 4-trade twin', by(WALLET_B).gaps.length > 0 && by(WALLET_B).twin?.bot === 8);
    check('target C has no twin and says so', by(WALLET_C).twin === undefined && by(WALLET_C).gaps[0] === 'no paper twin mirrors this wallet');
    check('paper bots are never judged themselves', checks.every((c) => c.liveBot.id === 100) && checks.length === 3);
    check('the warning names the twin and the gap', formatPromotion(by(WALLET_B)).includes('paper 8 twin-b') && formatPromotion(by(WALLET_B)).includes('4 closed'), formatPromotion(by(WALLET_B)));

    // c49f, 2026-11-07: an esports-only live target whose twin also copied NBA.
    trips(9, 25, true, 'e');
    trips(9, 10, true, 'nba', 25);
    trips(9, 2, true, 'never-cached', 35);
    s.setRunStartedAt(9, true, now - 10 * 86_400_000);
    const twin = testBot({ id: 9, label: 'twin-c', wallets: [WALLET_C] });
    const esLive = testBot({ id: 100, paper: false, wallets: [WALLET_C], targets: new Map([[WALLET_C, { scope: ['esports'] }]]) });
    check("a target's own scope is what it is read on", liveTargetScope(esLive, WALLET_C, 'both').join() === 'esports');
    check('a target without one reads the bot scope', liveTargetScope(testBot({ id: 100, paper: false }), WALLET_C, 'both').join() === 'esports,sports');
    check('unscoped, the twin counts every closed trade', paperRecord(s, twin, now).closed === 37);
    const scoped = paperRecord(s, twin, now, undefined, ['esports']);
    check('on esports only, the NBA and uncategorised trades are left out', scoped.closed === 25 && Math.abs(scoped.pnl - 25) < 1e-9, JSON.stringify(scoped));
    const c = checkLivePromotion({ ...cfg, copyBots: [esLive, twin] }, s, now)[0]!;
    check('the bar reads the twin on the live scope (25 closed < 30)', c.twin?.closed === 25 && c.gaps.some((g) => g.includes('25 closed')), c.gaps.join('; '));

    // 2026-11-19: the review's held-out week stands in for the paper wait.
    const pass: GradePassRecord = { ok: true, reason: 'grade A; holdout ok', runId: '2026-11-19', at: now };
    const passB: GradeLookup = (w, cat) => (w === WALLET_B && cat === 'esports' ? pass : undefined);
    const gb = checkLivePromotion({ ...cfg, copyBots: bots }, s, now, passB).find((x) => x.wallet === WALLET_B)!;
    check('a young twin with a grade pass clears the bar, saying how', gb.gaps.length === 0 && !!gb.clearedBy?.includes('2026-11-19'), JSON.stringify(gb.gaps));
    check('the warning line says it cleared on the grade', formatPromotion(gb).includes("review's grade"), formatPromotion(gb));
    const failB: GradeLookup = (w) => (w === WALLET_B ? { ...pass, ok: false } : undefined);
    check('a failed grade leaves the paper gaps', checkLivePromotion({ ...cfg, copyBots: bots }, s, now, failB).find((x) => x.wallet === WALLET_B)!.gaps.length > 0);
    const passSports: GradeLookup = (w, cat) => (w === WALLET_B && cat === 'sports' ? pass : undefined);
    check("a pass in the other category does not clear an E- twin", twinOf(bots, s, WALLET_B, now, undefined, passSports).gaps.length > 0);
    check('without a lookup hit nothing changes', twinOf(bots, s, WALLET_B, now, undefined, noGradeLookup).clearedBy === undefined);

    // Rule-test cohorts share the wallet; the real twin is the promotion one
    // (sports review 2026-11-19: live REGATE was labelled rule-c-… on the dashboard).
    trips(4067, 50, true); // more closed than twin-a, but a rule- label
    s.setRunStartedAt(4067, true, now - 10 * 86_400_000);
    const ruleTwin = testBot({ id: 4067, label: 'rule-c-nba-luckycat8888-0b5e', wallets: [WALLET_A] });
    const withRule = twinOf([live, testBot({ id: 3, label: 'twin-a', wallets: [WALLET_A] }), ruleTwin], s, WALLET_A, now);
    check('a rule- cohort does not become the paper twin when a real twin exists', withRule.twin?.bot === 3, JSON.stringify(withRule.twin));
    const onlyRule = twinOf([live, ruleTwin], s, WALLET_A, now);
    check('a rule- bot is the twin only when nothing else mirrors the wallet', onlyRule.twin?.bot === 4067);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}


// ── weekly review: grade letters, the 90% gate rule, proposals ──────────

console.log('\nweekly review rules');
{
  // review-v2: usable needs ≥200 resolved across ≥60 matches (was 20 resolved).
  const row = (cap: number, roi: number, lo: number, hi: number, perMonth: number, monthlyProfit: number, matches = 80): ReviewCapRow => ({
    cap, filled: Math.max(perMonth, MIN_RESOLVED), perMonth, resolved: Math.max(Math.round(perMonth), MIN_RESOLVED), matches, roi, ci: [lo, hi], monthlyProfit, winRate: 0.6,
  });
  // A week of 35 copies spans about ±25 points.
  const holdOk: ReviewCapRow = { cap: 1, filled: 40, perMonth: 40, resolved: 35, matches: 20, roi: 0.05, ci: [-0.2, 0.3], monthlyProfit: 2, winRate: 0.55 };
  // Clearly worse than the train window: its 95% upper end is below zero.
  const holdBad: ReviewCapRow = { ...holdOk, roi: -0.15, ci: [-0.3, -0.02], monthlyProfit: -3 };
  // 1e52 on 2026-10-28: +24.4% (+8..+42) at 100/1¢, but the month's halves +18% then −2%.
  const g: ReviewGrade = {
    sweeps: {
      '0': [row(1, 0.1, -0.05, 0.25, 200, 20), row(5, 0.05, -0.05, 0.15, 300, 15)],
      '100': [row(1, 0.244, 0.08, 0.42, 220, 33.5), row(2, 0.142, 0.0, 0.3, 220, 26.8), row(5, 0.107, -0.03, 0.24, 225, 24)],
      '1000': [row(1, 0.3, 0.05, 0.5, 10, 3)],
    },
    holdoutSweeps: {
      '100': [holdOk, { ...holdOk, cap: 2 }, { ...holdOk, cap: 5 }],
    },
    rows: [
      { minUsd: 0, firstHalfRoi: 0.1, secondHalfRoi: 0.05, tStat: 2.1, takerShare: 0.8, inPlayShare: 0.3, resolved: 220 },
      { minUsd: 100, firstHalfRoi: 0.183, secondHalfRoi: -0.023, tStat: 1.4, takerShare: 0.7, inPlayShare: 0.4, resolved: 220 },
    ],
    leagueMix: 'cs2 78% · other 20% · lol 2% · dota2 0%',
    lastFillAt: Date.now(),
  };
  check('rowAt reads the exact cell', rowAt(g, { minUsd: 100, cap: 2 })?.monthlyProfit === 26.8);
  check('rowAt reads off-grid gates at the grid point below', rowAt(g, { minUsd: 300, cap: 3 })?.cap === 2);
  check('rowAt reads the holdout sweep when asked', rowAt(g, { minUsd: 100, cap: 1 }, 'holdout')?.roi === 0.05);
  const pick = pickGates(g);
  check('the 90% rule keeps the smallest cap within 90% of the best', pick?.minUsd === 100 && pick.cap === 1, JSON.stringify(pick));
  check('a 10-a-month cell is never picked, however good', pickGates({ ...g, sweeps: { '1000': g.sweeps['1000']! } }) === null);
  check('a cell under 60 matches is never usable', pickGates({ ...g, sweeps: { '100': [row(1, 0.5, 0.2, 0.8, 220, 110, 40)] } }) === null);
  check('grade A needs both halves up - 1e52 is a B', gradeLetter(pick!.row, pick!.row, halvesAt(g, 100)) === 'B');
  check('with both halves up it is an A', gradeLetter(pick!.row, pick!.row, { first: 0.1, second: 0.1 }) === 'A');
  check('losing at 6 s is a REJECT', gradeLetter(pick!.row, row(1, -0.01, -0.2, 0.1, 220, -2)) === 'REJECT');
  check('too few trades is WATCH, not REJECT', gradeLetter(row(1, 0.5, 0.1, 0.9, 10, 5), undefined) === 'WATCH');

  const base = {
    gates: { minUsd: 100, cap: 1 }, r3: pick!.row, r6: pick!.row, letter: 'A' as const,
    suggested: pick, suggestedLetter: 'A' as const, gaps: [] as string[], daysSinceFill: 1,
    paper: { closed: 40, staked: 40, pnl: 6, recentClosed: 10, recentPnl: 1, days: 10 },
  };
  check('a clean A that clears the bar is proposed for live', proposePaper({ ...base, isLiveTarget: false }).action === 'PROMOTE');
  check('but not when it is already live', proposePaper({ ...base, isLiveTarget: true }).action === 'KEEP');
  check('a wallet silent for 14 days is retired', proposePaper({ ...base, isLiveTarget: false, daysSinceFill: 15 }).action === 'RETIRE');
  // 6918 on 10-28: a −$3.72 week on 20 trades, inside its range. Noise, not a signal.
  check('a losing week alone proposes nothing', proposePaper({ ...base, isLiveTarget: true, paper: { ...base.paper, recentPnl: -3.72 } }).action === 'KEEP');
  const below = { ...base.paper, closed: 55, staked: 55, pnl: -0.88 };
  check('paper below the range is only watched under 50 closed', proposePaper({ ...base, isLiveTarget: false, paper: { ...below, closed: 45, staked: 45 } }).action === 'KEEP');
  check('and retired from 50 closed when it is losing', proposePaper({ ...base, isLiveTarget: false, paper: below }).action === 'RETIRE');
  const regate = proposePaper({ ...base, isLiveTarget: true, gates: { minUsd: 100, cap: 5 }, r3: g.sweeps['100']![2] });
  check('gates earning under 80% of the 90%-rule gates are re-gated', regate.action === 'REGATE' && regate.gates?.cap === 1, JSON.stringify(regate));
  const near = proposePaper({ ...base, isLiveTarget: true, gates: { minUsd: 100, cap: 2 }, r3: g.sweeps['100']![1] });
  check('gates within 80% are left alone', near.action === 'KEEP', JSON.stringify(near));
  // Live c49f, review 2026-11-06: the current cell was two entries short of usable
  // and read as $0, so a worse gate was proposed.
  const thin = proposeLive({
    ...base, hasTwin: true, letter: 'WATCH', gates: { minUsd: 1000, cap: 2 },
    r3: { ...row(2, 0.133, -0.188, 0.441, 28.2, 3.75), resolved: 27, matches: 20 },
    suggested: { minUsd: 0, cap: 3, row: row(3, 0.097, -0.23, 0.408, 220, 3.06) }, suggestedLetter: 'B',
  });
  check('gates just short of usable are judged on what they earned, not $0', thin.action === 'KEEP', JSON.stringify(thin));
  const young = proposePaper({ ...base, isLiveTarget: true, gates: { minUsd: 100, cap: 5 }, r3: g.sweeps['100']![2], paper: { ...base.paper, days: 3 } });
  check('a bot under 7 days on paper is not re-gated yet', young.action === 'KEEP', JSON.stringify(young));
  check('no edge anywhere retires the bot', proposePaper({ ...base, isLiveTarget: false, letter: 'REJECT', suggested: null, suggestedLetter: null }).action === 'RETIRE');

  check('a live target below its range is dropped', proposeLive({ ...base, hasTwin: true, paper: below }).action === 'DROP');
  check('a live target with no paper twin is dropped', proposeLive({ ...base, hasTwin: false }).action === 'DROP');
  check('a live target is dropped after 7 silent days', proposeLive({ ...base, hasTwin: true, daysSinceFill: 8 }).action === 'DROP');
  check('a live target short of the bar is kept, with the gap named', (() => {
    const p = proposeLive({ ...base, hasTwin: true, gaps: ['20 closed (< 30)'] });
    return p.action === 'KEEP' && p.reasons.some((r) => r.includes('20 closed'));
  })());

  check('an A candidate with a profitable holdout is proposed for paper', proposeCandidate('A', pick, 28.8, REVIEW_RULE, holdOk).action === 'ADD');
  check('an A without a holdout week is only watched', proposeCandidate('A', pick, 28.8).action === 'WATCH');
  check('an A whose holdout lost is only watched', proposeCandidate('A', pick, 28.8, REVIEW_RULE, holdBad).action === 'WATCH');
  check('a B candidate is only watched', proposeCandidate('B', pick, 28.8, REVIEW_RULE, holdOk).action === 'WATCH');
  check('an A on 7.6 days of history is only watched', proposeCandidate('A', pick, 7.6, REVIEW_RULE, holdOk).action === 'WATCH');
  check('an A on 28 days of history is added', proposeCandidate('A', pick, 28.8, REVIEW_RULE, holdOk).action === 'ADD');
  {
    const shrunk = shrinkRoi(0.3, 60);
    check('a raw +30% on 60 entries shrinks near −0.5%', Math.abs(shrunk - -0.005) < 0.01, String(shrunk));
    check('holdoutAgrees rejects a missing week', !holdoutAgrees(undefined).ok);
    check('holdoutAgrees accepts a profitable week', holdoutAgrees(holdOk).ok);
    // The holdout is a veto (2026-11-19): a noisy losing week is not evidence against a 90-day grade.
    const noisyLoss: ReviewCapRow = { ...holdOk, roi: -0.08, ci: [-0.3, 0.25] };
    check('a noisy losing week does not veto a +10% grade', holdoutAgrees(noisyLoss, { ...holdOk, roi: 0.1 }).ok);
    check('a week whose upper end is below the train ROI vetoes it', !holdoutAgrees({ ...holdOk, roi: 0.0, ci: [-0.2, 0.08] }, { ...holdOk, roi: 0.1 }).ok);
    const thinWeek = holdoutAgrees({ ...holdOk, resolved: REVIEW_RULE.holdoutMinResolved - 1 }, holdOk);
    check('a week with too few resolved copies vetoes (the wallet barely traded)', !thinWeek.ok && thinWeek.reason.includes('too little trading'), thinWeek.reason);
    check('an A with a noisy losing week is still added', proposeCandidate('A', pick, 28.8, REVIEW_RULE, { ...noisyLoss, ci: [-0.3, 0.9] }).action === 'ADD');

    // Grade passes: what the live bar reads (src/grade-pass.ts).
    const addP = proposeCandidate('A', pick, 28.8, REVIEW_RULE, holdOk);
    check('an ADD from a clean discovery is a grade pass', candidateGradePass(addP, false).ok);
    check('an ADD whose discovery saw the holdout is not', !candidateGradePass(addP, true).ok);
    check('a WATCH is no pass', !candidateGradePass(proposeCandidate('B', pick, 28.8, REVIEW_RULE, holdOk), false).ok);
    check('a paper bot younger than the holdout gets no verdict', paperGradePass('A', holdOk, holdOk, 3) === null);
    check('a seasoned A paper bot with an agreeing holdout passes', paperGradePass('A', holdOk, holdOk, 10)?.ok === true);
    check('a B paper bot fails', paperGradePass('B', holdOk, holdOk, 10)?.ok === false);
    check('an A paper bot with a contradicting holdout fails', paperGradePass('A', holdOk, holdBad, 10)?.ok === false);

    // Discovery reads a leaderboard that ends where the holdout starts.
    const D = 86_400_000;
    const t0 = Date.parse('2026-11-19T00:10:00Z');
    const snaps = [
      { file: 'a', at: t0 - 2 * D },
      { file: 'b', at: t0 - 7 * D + 20 * 60_000 }, // last Monday's, read 20 min later than today's
      { file: 'c', at: t0 - 8 * D },
      { file: 'd', at: t0 - 20 * D },
    ];
    check('discovery takes the newest snapshot about a week old', pickDiscoverySnapshot(snaps, t0)?.file === 'b');
    check('a 2-day-old snapshot is never used (it covers the holdout)', pickDiscoverySnapshot([snaps[0]!], t0) === null);
    check('a 20-day-old snapshot is too stale', pickDiscoverySnapshot([snaps[3]!], t0) === null);

    // The simulated held-out week the dashboard draws beside real paper (marked SIM).
    const he = (over: Partial<HoldoutEntry>): HoldoutEntry => ({
      at: t0, title: 'A vs B', outcome: 'A', slug: 'a-vs-b', tokenId: 't', theirPrice: 0.5, slip: 1, measured: true,
      cost: 0.51, priceOk: true, settle: 1, fee: 0.05, closedAt: t0 + 3_600_000, inPlay: false, ...over,
    });
    const simT = simulateHoldout([he({}), he({ at: t0 - 1, slip: 4, cost: 0.54 }), he({ at: t0 + 1, settle: null, closedAt: null }), he({ at: t0 + 2, priceOk: false })], { minUsd: 0, cap: 2 });
    const won = simT.find((t) => t.at === t0)!;
    const want = (1 / 0.51) * (1 - 0.05 * (1 - 0.51)) - 1;
    check('a filled sim copy books the fee out of its shares, as paper does', won.status === 'filled' && Math.abs(won.pnl! - want) < 1e-3, JSON.stringify(won));
    check('a copy over the cap is a skip, with the reason', simT.find((t) => t.at === t0 - 1)?.skipReason?.includes('> cap 2') === true);
    check('an open market has no P&L yet', simT.find((t) => t.at === t0 + 1)?.pnl === null);
    check('a price outside the range is skipped at any cap', simT.find((t) => t.at === t0 + 2)?.status === 'skipped');
    check('sim trades come oldest first', simT[0]!.at === t0 - 1);
    const gh: ReviewGrade = { ...g, holdoutEntries: { '0': [he({})], '100': [he({}), he({ at: t0 + 5 })] } };
    check('holdoutEntriesAt reads the row at the bot min, as rowAt', holdoutEntriesAt(gh, { minUsd: 150, cap: 2 })?.length === 2 && holdoutEntriesAt(gh, { minUsd: 50, cap: 2 })?.length === 1);
    check('every grade dumps the held-out week', gradeFlags(['esports']).includes('--dump-holdout'));
    const view = holdoutView({ from: 1, to: 2, gates: { minUsd: 0, cap: 2 }, trades: [...simT, { junk: true }] });
    check('the report reader keeps good sim trades and drops junk', view?.trades.length === simT.length);
    check('a malformed sim is dropped, not drawn', holdoutView({ from: 'x' }) === null && holdoutView(undefined) === null);
    const add = proposeCandidate('A', pick, 28.8, REVIEW_RULE, holdOk);
    check('ADD reasons name the shrunk ROI', add.reasons.some((r) => r.includes('shrunk')), add.reasons.join('; '));
    const parsed = parseGradeForecast(add.reasons[0]!);
    check('the ADD reason still parses for the scorecard', !!parsed && Math.abs(parsed!.predictedRoi - pick!.row.roi) < 1e-9, JSON.stringify(parsed));
    const sc = forecastScorecard([
      { runId: 't', label: 'x', wallet: '0x', predictedRoi: 0.3, predictedLo: 0.1, predictedHi: 0.5, predictedPerMonth: 50, predictedUsdMonth: 15, closed: 40, staked: 40, pnl: -2, realisedRoi: -0.05 },
      { runId: 't', label: 'y', wallet: '0y', predictedRoi: 0.1, predictedLo: -0.05, predictedHi: 0.25, predictedPerMonth: 40, predictedUsdMonth: 4, closed: 40, staked: 40, pnl: 2, realisedRoi: 0.05 },
    ]);
    check('the scorecard counts bots below their 95% low', sc.belowRange === 1 && sc.profitable === 1 && sc.judged === 2, JSON.stringify(sc));
    check('styleAt reads pre-kick and taker share', styleAt(g, 100)?.preKickShare === 0.6 && styleAt(g, 100)?.takerShare === 0.7);
    check('candidateRank prefers a higher t-stat', candidateRank(styleAt(g, 0), g.sweeps['0']![0]) > candidateRank(styleAt(g, 100), pick!.row));
  }
  {
    const now = Date.parse('2026-10-28T06:00:00Z');
    const row = { held_to_resolution: '40', prediction_score: '3.5', prediction_se: '2.0', last_active: '2026-10-27T10:00:00Z', esports_share: '0.2' };
    check('discovery has no esports-share floor (the grade is esports-only)', discoverable(row, now));
    // 7 days since 2026-11-17 (was 4): a weekend-only wallet is still active at a Monday run.
    check('discovery skips a wallet idle for 7+ days', !discoverable({ ...row, last_active: '2026-10-20T10:00:00Z' }, now));
    check('a wallet idle 4.8 days is still discovered', discoverable({ ...row, last_active: '2026-10-23T10:00:00Z' }, now));
    {
      const rows = [
        { ...row, address: '0xAA', prediction_score: '5.0' },
        { ...row, address: '0xbb', prediction_score: '9.0' },
        { ...row, address: '0xcc', prediction_score: '4.0' },
        { ...row, address: '0xdd' }, // already covered
        { ...row, address: '0xee', held_to_resolution: '10', last_active: '' }, // fails held first: counted once
        { ...row, address: '0xff', prediction_se: '9.0' },
        { ...row, address: '0x11', last_active: '2026-10-01T00:00:00Z' },
      ];
      const { funnel: f, picked } = discoveryFunnel(rows, now, new Set(['0xdd']), 2);
      check(
        'the funnel counts each row once, under the first filter it fails',
        f.leaderboard === 7 && f.filtered.fewHeld === 1 && f.filtered.lowScore === 1 && f.filtered.idle === 1 && f.known === 1,
        JSON.stringify(f),
      );
      check('the funnel keeps the best scores up to --candidates and counts the rest', f.candidates === 2 && f.capped === 1 && picked.map((r) => r.address).join(',') === '0xbb,0xAA');
      check('the funnel says the rule it ran with', f.rule.activeWithinDays === 7 && f.rule.minHeld === 30);
    }
    check('discovery needs 30 held to resolution', !discoverable({ ...row, held_to_resolution: '29' }, now));
    check('discovery skips a row with no activity date', !discoverable({ ...row, last_active: '' }, now));
    // The score must be 1 SE above 0, not a flat 3c (DISCOVERY_RULE.minPredictionSe).
    check('a score of 3.5 inside its own noise (SE 4) is not graded', !discoverable({ ...row, prediction_se: '4.0' }, now));
    check('a well-measured 2.5 (SE 1) is graded, where the flat 3 dropped it', discoverable({ ...row, prediction_score: '2.5', prediction_se: '1.0' }, now));
    check('a negative score never is', !discoverable({ ...row, prediction_score: '-0.5', prediction_se: '0.1' }, now));
    check('nor a row with no score', !discoverable({ ...row, prediction_score: '' }, now));
    const old = { held_to_resolution: '200', resolution_win_rate: '0.500', last_active: row.last_active };
    check(
      'a CSV from before prediction_se estimates it from the win rate (~3.5c at 200 held)',
      Math.abs(predictionSe(old) - 3.53) < 0.01 && !discoverable({ ...old, prediction_score: '3.0' }, now) && discoverable({ ...old, prediction_score: '4.0' }, now),
      String(predictionSe(old)),
    );
    // (60 − 70) / 2 = −5c; SE under no edge = √(0.4·0.6 + 0.7·0.3) / 2 = 33.5c.
    const ps = predictionScore([{ avg: 0.4, cur: 1 }, { avg: 0.7, cur: 0 }])!;
    check('the score is cents of settlement over entry, with its no-edge standard error', Math.abs(ps.score + 5) < 1e-9 && Math.abs(ps.se - 33.54) < 0.01, JSON.stringify(ps));
    const fav = predictionScore(Array.from({ length: 100 }, (_, i) => ({ avg: 0.8, cur: i < 84 ? 1 : 0 })))!;
    const flip = predictionScore(Array.from({ length: 100 }, (_, i) => ({ avg: 0.5, cur: i < 54 ? 1 : 0 })))!;
    check(
      "a favourite-buyer's +4c is measured tighter than a coin-flipper's (40c vs 50c a share)",
      Math.abs(fav.score - 4) < 1e-9 && Math.abs(flip.score - 4) < 1e-9 && fav.se < flip.se && Math.abs(fav.se - 4) < 1e-9 && Math.abs(flip.se - 5) < 1e-9,
      JSON.stringify({ fav, flip }),
    );
    const same = predictionScore(Array.from({ length: 30 }, () => ({ avg: 0.95, cur: 1 })))!;
    check('thirty winners bought at 95c are still tested against zero, not their own scatter', same.se > 3 && same.score / same.se < 2, JSON.stringify(same));
  }

  check('discipline tag keeps games at 15%+', disciplineTag('lol 79% · dota2 18% · other 3%') === 'loldota' && disciplineTag(g.leagueMix) === 'cs2');
  check('a sports-only live target is graded by the sports run', reviewCategoryOfScope(['sports']) === 'sports');
  check('an esports live target stays on the esports run', reviewCategoryOfScope(['esports']) === 'esports');
  check('both / empty scope stay on the esports run', reviewCategoryOfScope(['esports', 'sports']) === 'esports' && reviewCategoryOfScope([]) === 'esports');
  {
    const reviewed = reviewedLiveBots([
      { id: 100, paper: false, enabled: false },
      { id: 101, paper: false, enabled: true },
      { id: 4050, paper: true, enabled: true },
    ]).map((b) => b.id);
    check('the review skips a disabled live slot (and paper bots)', reviewed.length === 1 && reviewed[0] === 101);
  }
  check('a first manual run is m01, a first scheduled one a01', runPrefix('manual', ['13th-cs2-x-ab12']) === 'm01' && runPrefix('scheduled', []) === 'a01');
  check(
    'manual and scheduled runs count apart, retired labels included',
    runPrefix('manual', ['m01-cs2-x-ab12', 'm02-dota-ab13', 'a07-lol-y-ab14']) === 'm03' &&
      runPrefix('scheduled', ['m01-cs2-x-ab12', 'a07-lol-y-ab14', '13th-cs2-z-ab15']) === 'a08',
  );
  check('the run number widens past 99', runPrefix('scheduled', ['a99-cs2-ab12']) === 'a100');
  check('labels follow the naming rule', labelFor('m01', g.leagueMix, 'Web3Boss!', '0x149a9ec31ae097faa33b2f2ae8df659889c149d0') === 'm01-cs2-web3boss-149a');
  check(
    'an unnamed wallet has no name part',
    labelFor('a03', g.leagueMix, '0xbFAB152aFA43741b41BE0f355F862be2630cf067-1779364275266', '0x149a9ec31ae097faa33b2f2ae8df659889c149d0') === 'a03-cs2-149a' &&
      labelFor('a03', g.leagueMix, '', '0x149a9ec31ae097faa33b2f2ae8df659889c149d0') === 'a03-cs2-149a',
  );
  check('free slots skip taken and historied ones', lowestFreeSlots(1, 6, new Set([1, 2, 4]), 2).join(',') === '3,5');
  const csv = parseCsv('rank,name,address\n1,"Comma, ""Quoted""",0xabc\n');
  check('the CSV reader handles quoted commas', csv[0]?.name === 'Comma, "Quoted"' && csv[0]?.address === '0xabc', JSON.stringify(csv));
}

// ── orphan launch: the manual review outlives a bot restart ──────────────

console.log('\norphan launch');
{
  const dir = mkdtempSync(join(tmpdir(), 'polybot-orphan-'));
  const out = join(dir, 'pid.json');
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const until = async (ok: () => boolean, ms: number): Promise<boolean> => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (ok()) return true;
    return ok();
  };
  const readPids = (): { pid: number; ppid: number } | null => {
    try {
      return JSON.parse(readFileSync(out, 'utf8')) as { pid: number; ppid: number };
    } catch {
      return null;
    }
  };
  // A stand-in for the review: records its parent, then idles.
  const sleeper = `require('node:fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ pid: process.pid, ppid: process.ppid })); setTimeout(() => {}, 20000);`;
  let child = 0;
  try {
    const launcher = spawnOrphan(process.execPath, ['-e', sleeper], { cwd: tmpdir(), stdout: 'ignore' });
    const exited = new Promise<number | null>((r) => launcher.once('exit', (code) => r(code)));
    const code = await Promise.race([exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 10_000))]);
    const got = (await until(() => readPids() !== null, 10_000)) ? readPids() : null;
    child = got?.pid ?? 0;
    check('the launcher exits at once, cleanly', code === 0, String(code));
    check("the process it started is the launcher's child", got !== null && got.ppid === launcher.pid, JSON.stringify(got));
    check('and is still running after the launcher is gone', child > 0 && alive(child));
    if (process.platform === 'win32') {
      // pm2's stop on Windows is taskkill /T on the app's pid. A stand-in bot
      // starts a sleeper through the launcher and stays up; the tree kill
      // must take the bot and leave the sleeper.
      rmSync(out, { force: true });
      const cmd = JSON.stringify([process.execPath, '-e', sleeper]);
      const bot = spawn(
        process.execPath,
        ['-e', `require('node:child_process').spawn(process.execPath, ['-e', process.env.L], { detached: true, windowsHide: true, stdio: 'ignore', env: { ...process.env, POLY_ORPHAN_CMD: process.env.C } }).unref(); setTimeout(() => {}, 20000);`],
        { stdio: 'ignore', windowsHide: true, env: { ...process.env, L: LAUNCHER, C: cmd } },
      );
      const started = (await until(() => readPids() !== null, 10_000)) ? readPids() : null;
      spawnSync('taskkill', ['/T', '/F', '/PID', String(bot.pid)], { stdio: 'ignore' });
      const botGone = await until(() => !alive(bot.pid!), 5_000);
      check("a tree kill of the bot's process does not reach it", started !== null && botGone && alive(started.pid), JSON.stringify(started));
      if (started && alive(started.pid)) process.kill(started.pid);
    }
  } finally {
    if (child > 0 && alive(child)) process.kill(child);
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── Data API 429s: the alert poll stands down, together ─────────────────

console.log('\nalert poll: alerts off, and 429s');
{
  const now = Date.UTC(2026, 10, 3, 9, 0);
  check('Retry-After in seconds is read', retryAfterMs('30', now) === 30_000);
  check('Retry-After as an HTTP date is read', retryAfterMs(new Date(now + 5_000).toUTCString(), now) === 5_000);
  check('a missing or unreadable Retry-After is none', retryAfterMs(null) === undefined && retryAfterMs('soon') === undefined && retryAfterMs(' ') === undefined);

  const realFetch = globalThis.fetch;
  let calls = 0;
  let answer: 'ok' | '429' = '429';
  globalThis.fetch = (async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 5));
    return answer === '429'
      ? new Response('slow down', { status: 429, headers: { 'retry-after': '30' } })
      : new Response(JSON.stringify({ data: [], pagination: { next_cursor: null } }));
  }) as typeof fetch;
  const dir = mkdtempSync(join(tmpdir(), 'polybot-poll-'));
  const s = new Store(join(dir, 'poll.db'));
  try {
    let err: unknown;
    try {
      await fetchTradesPage(WALLET_A, 100, undefined, { retry429: false });
    } catch (e) {
      err = e;
    }
    check('a read that backs off as a whole fails a 429 at once', calls === 1 && isRateLimited(err) && err.retryAfterMs === 30_000, `${calls} call(s)`);

    const wallets = Array.from({ length: 12 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}`);
    const modules = { alerts: false };
    const tracker = new Tracker({ ...cfg, targetWallets: wallets }, s, new TelegramNotifier('x', 'x', true));
    tracker.setModules(modules);
    const t = tracker as unknown as { pollWallets(): Promise<void>; resumedAt: number; rateLimitedUntil: number };
    calls = 0;
    await t.pollWallets();
    check('with alerts off the wallet poll reads nothing', calls === 0, `${calls} read(s)`);

    modules.alerts = true;
    answer = 'ok';
    const before = Date.now();
    await t.pollWallets();
    check('alerts on: every wallet is read again', calls === wallets.length, `${calls} read(s)`);
    check('and nothing traded before that moment is alerted', t.resumedAt >= before);

    answer = '429';
    calls = 0;
    await t.pollWallets();
    check('a 429 stands the round down: only the reads already in flight go out', calls > 0 && calls <= 4, `${calls} of ${wallets.length}`);
    check("the pause is the server's Retry-After when longer", t.rateLimitedUntil - Date.now() > 25_000);
    calls = 0;
    await t.pollWallets();
    check('and the next round waits it out', calls === 0, `${calls} read(s)`);
  } finally {
    globalThis.fetch = realFetch;
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── registry: automatic paper bots, applied by the running bot ──────────

console.log('\nregistry: automatic paper bots');
{
  check('automatic blocks are E/S/W from 1000/4000/6000', slotCode(1000) === 'E-1000' && slotCode(4000) === 'S-4000' && slotCode(6999) === 'W-6999' && slotCode(5) === '5');
  const spec = { id: 1000, category: 'esports', wallet: WALLET_C.toUpperCase().replace('0X', '0x'), label: '12th-cs2-anon-cccc', minCopyUsd: 100, maxSlippageCents: 2, status: 'active' };
  const auto = autoBotConfig(spec);
  check('an automatic bot is paper, off polynode, scoped to its block', auto.paper && !auto.polynode && JSON.stringify(auto.scope) === '["esports"]');
  check('its paper limits never bind and outrights are skipped', auto.maxOpenPositions === 1000 && auto.dailySpendLimitUsd >= 1_000_000 && auto.maxDaysToEnd === 3);
  check('its wallet is lowercased and its gates are its own', auto.wallets[0] === WALLET_C && auto.minCopyUsd === 100 && auto.maxSlippageCents === 2);
  check('a weather bot is never deferred', autoBotConfig({ ...spec, id: 6000, category: 'weather' }).deferUntilStartMs === 0);
  let threw = false;
  try {
    autoBotConfig({ ...spec, id: 4000 });
  } catch {
    threw = true;
  }
  check('a bot outside its category block is refused', threw);

  const w = new OnChainWatcher('wss://example.invalid', [WALLET_A], () => undefined);
  check('a feed takes a new wallet list before it starts', w.setWallets([WALLET_A, WALLET_B]) && w.watching.length === 2);
  check('and ignores an unchanged one', !w.setWallets([WALLET_B.toUpperCase().replace('0X', '0x'), WALLET_A]));
  // Empty = every bot on that URL paused (weather feed + off bilberry, 2026-11-12).
  // That must not page as COPY FEED DOWN / "RPC blind for 0m".
  const idleFeed = new OnChainWatcher('wss://example.invalid', [], () => undefined);
  check('a feed with no wallets is healthy (idle, not blind)', idleFeed.health().healthy);
  check('clearing the last wallet leaves it healthy without starting', w.setWallets([]) && w.health().healthy && !w.isRunning);

  const dir = mkdtempSync(join(tmpdir(), 'polybot-registry-'));
  const s = new Store(join(dir, 'r.db'));
  try {
    const envPaper = testBot({ id: 7, label: 'env-paper', wallets: [WALLET_A] });
    const envLive = testBot({ id: 100, label: 'live', wallets: [WALLET_B], paper: false });
    const runCfg: Config = { ...cfg, copyBots: [envPaper, envLive], copyWallets: [WALLET_A, WALLET_B], walletAliases: new Map(cfg.walletAliases) };
    const modules: ModuleState = { alerts: false, copy: false, copyNotify: false, copyNotifyLive: false, copyNotifyPaper: false };
    const runner = new CopyRunnerClass(runCfg, s, new TelegramNotifier('x', 'x', true), modules);
    const feedWallets = (): string[] =>
      ((runner as unknown as { feeds: { watcher: OnChainWatcher }[] }).feeds).flatMap((f) => f.watcher.watching);

    s.enqueueControl('selftest', 'add_paper', { category: 'esports', wallet: WALLET_C, label: '12th-cs2-anon-cccc', minCopyUsd: 100, maxSlippageCents: 2, reason: 'grade A' });
    s.enqueueControl('selftest', 'add_paper', { category: 'esports', wallet: WALLET_C, label: '12th-cs2-dupe-cccc', minCopyUsd: 0, maxSlippageCents: 1 });
    s.enqueueControl('selftest', 'add_paper', { category: 'esports', wallet: WALLET_A, label: 'dupe-of-env', minCopyUsd: 0, maxSlippageCents: 1 });
    s.enqueueControl('selftest', 'set_status', { bot: 100, status: 'paused' });
    runner.syncRegistry();
    const done = s.recentControls().reverse();
    check('a queued paper bot is created as E-1000', done[0]?.status === 'applied' && runner.find(1000)?.cfg.label === '12th-cs2-anon-cccc', done[0]?.result);
    check('a second bot on the same wallet is refused', done[1]?.status === 'rejected' && done[1].result.includes('E-1000'), done[1]?.result);
    check('a wallet an .env paper bot copies is refused', done[2]?.status === 'rejected' && done[2].result.includes('bot 7'), done[2]?.result);
    check('a live bot is never changed through the queue', done[3]?.status === 'rejected' && done[3].result.includes('approval'), done[3]?.result);
    check("the new bot's wallet joins the chain feed", feedWallets().includes(WALLET_C));
    check('and the event log says who added it', s.registryEvents()[0]?.action === 'added' && s.registryEvents()[0]?.actor === 'selftest');

    s.enqueueControl('selftest', 'regate', { bot: 1000, minCopyUsd: 250, maxSlippageCents: 1, reason: '90% rule' });
    s.enqueueControl('selftest', 'set_status', { bot: 1000, status: 'paused', reason: 'below its range' });
    s.enqueueControl('selftest', 'set_status', { bot: 7, status: 'retired', reason: 'no edge' });
    runner.syncRegistry();
    const bot1000 = runner.find(1000)!;
    check('a re-gate reaches the running copier without a restart', bot1000.cfg.minCopyUsd === 250 && bot1000.cfg.maxSlippageCents === 1);
    check('a paused automatic bot stops being watched', !feedWallets().includes(WALLET_C));
    check('and stays in the roster, so its book stays on the dashboard', runner.roster.some((b) => b.cfg.id === 1000));
    check('an .env paper bot is switched off, not deleted', !s.isModuleEnabled('copy7', true) && runner.find(7) !== undefined);

    s.enqueueControl('selftest', 'set_status', { bot: 1000, status: 'retired' });
    s.enqueueControl('selftest', 'set_status', { bot: 1000, status: 'active' });
    s.enqueueControl('selftest', 'add_paper', { category: 'esports', wallet: WALLET_C, label: '13th-cs2-again-cccc', minCopyUsd: 0, maxSlippageCents: 2 });
    runner.syncRegistry();
    const last = s.recentControls(3).reverse();
    check('a retired bot is not reinstated by the queue', last[1]?.status === 'rejected' && last[1].result.includes('retired'), last[1]?.result);
    check('a retired number is never reused: the next bot is E-1001', last[2]?.status === 'applied' && runner.find(1001) !== undefined, last[2]?.result);
    // Dashboard commands ride the ingest reply and are re-sent until the bot's
    // registry shows them, so a ref must apply once however often it arrives.
    const cmds = [
      { ref: 7, kind: 'set_status', payload: { bot: 1001, status: 'paused' }, username: 'rio' },
      { ref: 8, kind: 'add_paper', payload: { category: 'esports' }, username: 'rio' },
      { ref: 9, kind: 'set_status', payload: { bot: 100, status: 'paused' }, username: 'rio' },
    ];
    check('dashboard commands are queued once per ref', acceptDashboardCommands(s, cmds) === 2 && acceptDashboardCommands(s, cmds) === 0);
    check('only the kinds the dashboard may send are accepted', !s.recentControls(5).some((c) => c.payload.ref === 'dash-8'));
    check('a non-array reply is ignored', acceptDashboardCommands(s, { commands: 'nope' }) === 0);
    runner.syncRegistry();
    const byRef = (ref: string) => s.recentControls(20).find((c) => c.payload.ref === ref);
    check('a dashboard pause is applied and filed under the user', byRef('dash-7')?.status === 'applied' && byRef('dash-7')?.actor === 'dashboard:rio', byRef('dash-7')?.result);
    check('a dashboard command on a live bot is still refused by the bot', byRef('dash-9')?.status === 'rejected');

    // The review lock: one run at a time, and a dead process's lock is ignored.
    setReviewLock(s, 'test', process.pid);
    const busy = applyControl(s, { bots: () => [], setEnabled: () => undefined, runReview: () => ({ status: 'applied', result: 'started' }) }, { id: 0, at: 0, actor: 't', kind: 'run_review', payload: {}, status: 'pending', result: '', doneAt: null });
    check('a second review is refused while one runs', busy.status === 'rejected' && busy.result.includes('already running'), busy.result);
    setReviewLock(s, 'test', 2_147_483_000);
    check("a dead process's lock does not block", reviewLock(s) === null);
    clearReviewLock(s, 2_147_483_000);

    // The bar: progress rides on the run's own lock, and only its owner writes it.
    setReviewLock(s, 'test', process.pid, Date.UTC(2026, 10, 4), 'sports');
    const prog = { step: 2, steps: 5, label: 'grading', done: 3, total: 10, share: 0.4, etaMs: 60_000, updatedAt: 1 };
    setReviewProgress(s, prog);
    check('a run records its progress on its lock', reviewLock(s)?.progress?.share === 0.4 && reviewLock(s)?.category === 'sports');
    setReviewProgress(s, { ...prog, share: 0.9 }, 2_147_483_000);
    check("another process cannot write a run's progress", reviewLock(s)?.progress?.share === 0.4);
    clearReviewLock(s);
    check('the progress goes with the lock', s.getMeta('review_running') === undefined);

    // A review killed with the bot (2026-11-03) left its lock and told no one.
    setReviewLock(s, 'test', process.pid);
    check("a running review's lock is not taken for abandoned", takeAbandonedReviewLock(s) === null && reviewLock(s)?.pid === process.pid);
    setReviewLock(s, 'review 2026-11-03 (dashboard:rio)', 2_147_483_000, Date.UTC(2026, 10, 3, 8, 46));
    const sent: string[] = [];
    const reporter = new CopyRunnerClass(runCfg, s, { send: async (t: string) => { sent.push(t); return 1; } } as never, modules);
    reporter.reportInterruptedReview();
    check('a dead review is reported at boot, naming who started it', sent.length === 1 && sent[0]!.includes('interrupted') && sent[0]!.includes('dashboard:rio'), sent[0]);
    check('its lock is dropped, so it is reported once', s.getMeta('review_running') === undefined);
    reporter.reportInterruptedReview();
    check('and a boot with no lock says nothing', sent.length === 1);
    s.setMeta('review_running', '{not json');
    check('an unreadable lock is cleared without a report', takeAbandonedReviewLock(s) === null && s.getMeta('review_running') === undefined);
    const noHost = applyControl(s, { bots: () => [], setEnabled: () => undefined }, { id: 0, at: 0, actor: 't', kind: 'run_review', payload: {}, status: 'pending', result: '', doneAt: null });
    check('a process that cannot start the review says so', noHost.status === 'rejected');

    check('a malformed request is rejected, not applied', applyControl(s, { bots: () => [], setEnabled: () => undefined }, { id: 0, at: 0, actor: 't', kind: 'add_paper', payload: { category: 'esports', wallet: 'nope' }, status: 'pending', result: '', doneAt: null }).status === 'rejected');

    // add_candidate: the dashboard names a review run and a wallet; gates and
    // label come from the report on disk, never from the request.
    const reviews = join(dir, 'reviews');
    mkdirSync(reviews);
    const W_D = '0xdddd000000000000000000000000000000000004';
    const W_E = '0xeeee000000000000000000000000000000000005';
    const W_F = '0xffff000000000000000000000000000000000006';
    const W_G = '0xabcd000000000000000000000000000000000007';
    const cand = (wallet: string, label: string, leagueMix: string, suggested: { minUsd: number; cap: number } | null) => ({
      kind: 'candidate', wallet, label, letter: 'B', leagueMix, suggested, queued: null, proposal: { action: 'WATCH', reasons: ['grade B'] },
    });
    writeFileSync(join(reviews, '2026-11-03_1200.json'), JSON.stringify({ run: { kind: 'manual' }, subjects: [
      cand(W_D, 'Bravo!', 'cs2 80% · lol 20%', { minUsd: 50, cap: 2 }),
      cand(W_E, W_E.slice(0, 10), 'cs2 100%', null),
      cand(W_F, W_F.slice(0, 10), 'dota2 100%', { minUsd: 0, cap: 3 }),
    ] }));
    writeFileSync(join(reviews, '2026-11-04_1200.json'), JSON.stringify({ run: { kind: 'manual' }, subjects: [cand(W_G, 'golf', 'lol 100%', { minUsd: 10, cap: 1 })] }));
    const host = { bots: () => [envPaper], setEnabled: () => undefined, reviewsDir: reviews };
    const addC = (review: string, wallet: string) =>
      applyControl(s, host, { id: 0, at: 0, actor: 'dashboard:rio', kind: 'add_candidate', payload: { review, wallet, reason: 'from the dashboard by rio' }, status: 'pending', result: '', doneAt: null });
    const autoBy = (w: string) => s.listAutoBots().find((b) => b.wallet === w);
    const d = addC('2026-11-03_1200', W_D);
    check("a review's candidate is added with the report's gates", d.status === 'applied' && autoBy(W_D)?.minCopyUsd === 50 && autoBy(W_D)?.maxSlippageCents === 2, d.result);
    check('and named like a run that added it: m01, discipline, name, address', autoBy(W_D)?.label === 'm01-cs2lol-bravo-dddd', autoBy(W_D)?.label);
    addC('2026-11-03_1200', W_F);
    check('a second add from the same run keeps its prefix, and an unnamed wallet gets no name part', autoBy(W_F)?.label === 'm01-dota-ffff', autoBy(W_F)?.label);
    addC('2026-11-04_1200', W_G);
    check('an add from another run gets the next prefix', autoBy(W_G)?.label === 'm02-lol-golf-abcd', autoBy(W_G)?.label);
    check('a candidate the review found no gates for is refused', addC('2026-11-03_1200', W_E).status === 'rejected' && !autoBy(W_E));
    check('a wallet the report does not grade is refused', addC('2026-11-04_1200', W_D.replace('dddd', 'dddf')).status === 'rejected');
    check('an unknown or malformed review is refused', addC('2026-11-05_1200', W_D).status === 'rejected' && addC('../../x', W_D).status === 'rejected');
    check('a candidate already copied is refused', addC('2026-11-03_1200', W_D).result.includes('already copied'));
    check('the dashboard may send add_candidate', acceptDashboardCommands(s, [{ ref: 20, kind: 'add_candidate', payload: { review: '2026-11-03_1200', wallet: W_D }, username: 'rio' }]) === 1);

    // A sports run's candidate becomes an S- bot, on the shared run count.
    const W_H = '0x1234000000000000000000000000000000000008';
    writeFileSync(join(reviews, '2026-11-04_1300_sports.json'), JSON.stringify({ run: { kind: 'manual', category: 'sports' }, subjects: [cand(W_H, 'Hoops', 'nba 70% · nfl 30%', { minUsd: 20, cap: 2 })] }));
    const h = addC('2026-11-04_1300_sports', W_H);
    check('a sports report is a review run', h.status === 'applied', h.result);
    check('its candidate goes in the sports block', (autoBy(W_H)?.id ?? 0) >= 4000 && autoBy(W_H)?.category === 'sports', String(autoBy(W_H)?.id));
    check('named on the one run count, with its leagues', autoBy(W_H)?.label === 'm03-nbanfl-hoops-1234', autoBy(W_H)?.label);

    // run_review names its category; the bot starts that one only.
    const started: string[] = [];
    const reviewHost = { bots: () => [], setEnabled: () => undefined, runReview: (_a: string, c: string) => (started.push(c), { status: 'applied' as const, result: c }) };
    const rr = (payload: Record<string, unknown>) =>
      applyControl(s, reviewHost, { id: 0, at: 0, actor: 't', kind: 'run_review', payload, status: 'pending', result: '', doneAt: null });
    rr({ category: 'sports' });
    rr({});
    check('a sports request starts the sports run; one naming none, esports', started.join(',') === 'sports,esports', started.join(','));
    check('any other category is refused', rr({ category: 'weather' }).status === 'rejected' && started.length === 2);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── live approval: dashboard request + an admin's Telegram DM confirmation ──

console.log('\nlive approval');
{
  const cb = approvalCallback(42, '0123456789abcdef', true);
  check('a button carries request, nonce and answer', JSON.stringify(parseApprovalCallback(cb)) === '{"controlId":42,"nonce":"0123456789abcdef","approve":true}' && cb.length <= 64);
  check('a malformed button parses to nothing', parseApprovalCallback('lv:42:xyz:y') === null && parseApprovalCallback('lv:42:0123456789abcdef:maybe') === null);
  check('target gates need the graded pair', typeof parseTargetGates({ min: 100 }) === 'string' && typeof parseTargetGates({ min: 100, slip: 2, bogus: 1 }) === 'string');
  check('and are checked against the .env ranges', typeof parseTargetGates({ min: 100, slip: 101 }) === 'string');
  const scoped = parseTargetGates({ min: 100, slip: 2, scope: 'sports+esports' });
  check(
    'a scope: gate is read as categories, in a fixed order',
    typeof scoped !== 'string' && scoped.scope?.join(',') === 'esports,sports' && gatesByName(scoped).scope === 'esports+sports',
  );
  check('an unknown category in scope: is refused', typeof parseTargetGates({ min: 100, slip: 2, scope: 'politics' }) === 'string');
  check('scope: survives the round trip through the registry', JSON.stringify(parseTargetGates(gatesByName(scoped as never))) === JSON.stringify(scoped));
  // A portfolio's own order type (slot 102, 2026-11-18).
  const moded = parseTargetGates({ min: 100, slip: 2, scope: 'esports', mode: 'share' });
  check('a mode: gate is read as the portfolio\'s order type', typeof moded !== 'string' && moded.sizeMode === 'share' && gatesByName(moded).mode === 'share');
  check('mode: survives the round trip through the registry', JSON.stringify(parseTargetGates(gatesByName(moded as never))) === JSON.stringify(moded));
  check('a mode other than usd / share is refused', typeof parseTargetGates({ min: 100, slip: 2, mode: 'shares' }) === 'string');
  // A portfolio's own sell mode (2026-11-18): sell999 rests a 99.9c sell.
  const exited = parseTargetGates({ min: 100, slip: 2, scope: 'esports', exit: 'sell999' });
  check('an exit: gate is read as the portfolio\'s sell mode', typeof exited !== 'string' && exited.exitMode === 'sell999' && gatesByName(exited).exit === 'sell999');
  check('exit: survives the round trip through the registry', JSON.stringify(parseTargetGates(gatesByName(exited as never))) === JSON.stringify(exited));
  check('an unknown sell mode is refused', typeof parseTargetGates({ min: 100, slip: 2, exit: 'sell99' }) === 'string');
  // A portfolio's market filter (2026-11-19, market-filter.ts): luckycat8888's
  // NBA spreads + Unders, without its Overs and moneylines.
  const filtered = parseTargetGates({ min: 0, slip: 1, scope: 'sports', markets: 'totals.under+spreads' });
  check(
    'a markets: gate is read as the portfolio\'s market filter, in one spelling',
    typeof filtered !== 'string' && formatMarketFilter(filtered.markets ?? []) === 'spreads+totals.under' && gatesByName(filtered).markets === 'spreads+totals.under',
    JSON.stringify(filtered),
  );
  check('markets: survives the round trip through the registry', JSON.stringify(parseTargetGates(gatesByName(filtered as never))) === JSON.stringify(filtered));
  check(
    'an empty markets: is every market, so the dashboard can clear one',
    (() => {
      const g = parseTargetGates({ min: 0, slip: 1, markets: '' });
      return typeof g !== 'string' && g.markets === undefined;
    })(),
  );
  check('a bad markets: is refused', typeof parseTargetGates({ min: 0, slip: 1, markets: 'totals.middle' }) === 'string' && typeof parseTargetGates({ min: 0, slip: 1, markets: 'Spreads!' }) === 'string');
  check('an empty scope: is refused, not read as every category', typeof parseTargetScope('esports') !== 'string' && typeof parseTargetScope('') === 'string');

  const dir = mkdtempSync(join(tmpdir(), 'polybot-live-'));
  const s = new Store(join(dir, 'l.db'));
  try {
    const live = testBot({ id: 100, label: 'live', wallets: [WALLET_A, WALLET_B], paper: false });
    const twin = testBot({ id: 7, label: 'twin', wallets: [WALLET_C] });
    const runCfg: Config = {
      ...cfg,
      copyBots: [live, twin],
      copyWallets: [WALLET_A, WALLET_B, WALLET_C],
      walletAliases: new Map(cfg.walletAliases),
      telegramAdminIds: new Set([1]),
    };
    const modules: ModuleState = { alerts: false, copy: false, copyNotify: false, copyNotifyLive: false, copyNotifyPaper: false };
    const runner = new CopyRunnerClass(runCfg, s, new TelegramNotifier('x', 'x', true), modules);
    const feedWallets = (): string[] => ((runner as unknown as { feeds: { watcher: OnChainWatcher }[] }).feeds).flatMap((f) => f.watcher.watching);
    const ctl = (ref: number) => s.recentControls(50).find((c) => c.payload.ref === `dash-${ref}`)!;
    const send = (ref: number, kind: string, payload: Record<string, unknown>) => {
      acceptDashboardCommands(s, [{ ref, kind, payload, username: 'rio' }]);
      runner.syncRegistry();
      return ctl(ref);
    };

    const add = send(1, 'live_set', { bot: 100, wallet: WALLET_C, label: '13th-cs2-twin-cccc', gates: { min: 100, slip: 2 } });
    check('a live request waits for a Telegram confirmation', add.status === 'awaiting', `${add.status}: ${add.result}`);
    check('nothing live changes before the confirmation', !live.wallets.includes(WALLET_C));
    const nonce = s.getApproval(add.id)!.nonce;
    let line = await runner.decideLive(add.id, 'f'.repeat(16), true, 'admin x');
    check('a button with the wrong nonce decides nothing', line.includes('does not belong') && ctl(1).status === 'awaiting', line);
    line = await runner.decideLive(add.id, nonce, true, 'admin @boss');
    check('Confirm adds the target to the running live bot', ctl(1).status === 'applied' && live.wallets.includes(WALLET_C) && runner.find(100)!.wallets.has(WALLET_C), line);
    check("with exactly the confirmed gates, as its bot's one category's portfolio", JSON.stringify(live.targets.get(`${WALLET_C}:esports`)) === '{"minCopyUsd":100,"maxSlippageCents":2,"scope":["esports"]}', JSON.stringify([...live.targets]));
    check('it is persisted for the next start, naming both people', s.listLiveTargets()[0]?.status === 'active' && s.listLiveTargets()[0]!.actor === 'dashboard:rio, confirmed by admin @boss');
    check(
      "Confirm syncs the paper twin's min/slip (size stays on paper)",
      twin.minCopyUsd === 100 && twin.maxSlippageCents === 2 && ctl(1).result.includes('paper 7'),
      `${twin.minCopyUsd}/${twin.maxSlippageCents} · ${ctl(1).result}`,
    );
    line = await runner.decideLive(add.id, nonce, true, 'admin @boss');
    check(
      'a second press is a quiet "already confirmed" (no scary channel ⛔)',
      line.startsWith('Already confirmed') && !line.includes('⛔'),
      line,
    );

    check('gates without min and slip are refused at once', send(2, 'live_set', { bot: 100, wallet: WALLET_C, gates: { size: 1 } }).status === 'rejected');
    check('the same gates again are refused', send(3, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 100, slip: 2 } }).result.includes('already copies'));
    check('a paper bot is no live target', send(4, 'live_set', { bot: 7, wallet: WALLET_C, gates: { min: 1, slip: 1 } }).result.includes('not a live bot'));

    const regate = send(5, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 500, slip: 1 } });
    await runner.decideLive(regate.id, s.getApproval(regate.id)!.nonce, false, 'admin @boss');
    check('Reject leaves the target as it was', ctl(5).status === 'rejected' && targetSettings(live, WALLET_C)?.minCopyUsd === 100, ctl(5).result);
    check('and leaves the paper twin alone', twin.minCopyUsd === 100 && twin.maxSlippageCents === 2);

    const late = send(6, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 500, slip: 1 } });
    expireApprovals(s, Date.now() + APPROVAL_TTL_MS + 1);
    line = await runner.decideLive(late.id, s.getApproval(late.id)!.nonce, true, 'admin @boss');
    check('an unconfirmed request expires and cannot be confirmed after', ctl(6).status === 'expired' && targetSettings(live, WALLET_C)?.minCopyUsd === 100, line);

    // One open confirmation per target (6918's scope change was sent twice on 2026-11-04).
    const first = send(30, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 300, slip: 2, scope: 'esports' } });
    const again = send(31, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 300, slip: 2, scope: 'esports' } });
    check('a second request for a target still waiting on its Confirm is refused', first.status === 'awaiting' && again.status === 'rejected' && again.result.includes(`#${first.id}`), again.result);
    await runner.decideLive(first.id, s.getApproval(first.id)!.nonce, false, 'admin @boss');
    check('once the first is decided, the target can be asked about again', send(32, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 300, slip: 2, scope: 'esports' } }).status === 'awaiting');
    await runner.decideLive(ctl(32).id, s.getApproval(ctl(32).id)!.nonce, false, 'admin @boss');
    // MARKET_SCOPE=esports here: a weather scope would be confirmed and never copied.
    const wx = send(33, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 300, slip: 2, scope: 'weather' } });
    check("a target scope outside the bot's is refused at once", wx.status === 'rejected' && wx.result.includes('outside its scope'), wx.result);

    const syncChange = send(34, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 250, slip: 3, scope: 'esports' } });
    await runner.decideLive(syncChange.id, s.getApproval(syncChange.id)!.nonce, true, 'admin @boss');
    check(
      'a confirmed gate change updates the paper twin too',
      ctl(34).status === 'applied' && twin.minCopyUsd === 250 && twin.maxSlippageCents === 3 && targetSettings(live, WALLET_C)?.minCopyUsd === 250,
      ctl(34).result,
    );

    // A market filter rides in live_set and lands on the twin (2026-11-19):
    // paper measures what live copies.
    const kinds = send(35, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 250, slip: 3, scope: 'esports', markets: 'spreads+totals.under' } });
    check('a markets change is a change (not "already copies")', kinds.status === 'awaiting', kinds.result);
    line = await runner.decideLive(kinds.id, s.getApproval(kinds.id)!.nonce, true, 'admin @boss');
    check(
      'Confirm gives the live portfolio its filter',
      ctl(35).status === 'applied' && formatMarketFilter(targetSettings(live, WALLET_C)?.markets ?? []) === 'spreads+totals.under',
      ctl(35).result,
    );
    const storedRow = s.listLiveTargets().find((r) => r.bot === 100 && r.wallet === WALLET_C && r.status === 'active');
    const reread = storedRow ? parseTargetGates(gatesByName(storedRow.gates as never)) : 'missing';
    check(
      'it is stored, and reads back the same at the next start',
      typeof reread !== 'string' && formatMarketFilter(reread.markets ?? []) === 'spreads+totals.under',
      JSON.stringify(storedRow?.gates),
    );
    check(
      'and the paper twin takes the same filter',
      formatMarketFilter(twin.markets ?? []) === 'spreads+totals.under' && ctl(35).result.includes('markets all → markets spreads+totals.under'),
      ctl(35).result,
    );
    const cleared = send(36, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 250, slip: 3, scope: 'esports' } });
    await runner.decideLive(cleared.id, s.getApproval(cleared.id)!.nonce, true, 'admin @boss');
    check(
      'a live_set without markets clears it, on live and on the twin',
      ctl(36).status === 'applied' && targetSettings(live, WALLET_C)?.markets === undefined && twin.markets === undefined,
      ctl(36).result,
    );

    // A league filter rides the same way (2026-11-21): eFMBS copied on ITF only.
    const itf = send(37, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 250, slip: 3, scope: 'esports', leagues: 'itf' } });
    check('a leagues change is a change (not "already copies")', itf.status === 'awaiting', itf.result);
    await runner.decideLive(itf.id, s.getApproval(itf.id)!.nonce, true, 'admin @boss');
    const itfRow = s.listLiveTargets().find((r) => r.bot === 100 && r.wallet === WALLET_C && r.status === 'active');
    const itfBack = itfRow ? parseTargetGates(gatesByName(itfRow.gates as never)) : 'missing';
    check(
      'Confirm gives the live portfolio its leagues, stored to read back at the next start',
      ctl(37).status === 'applied' && targetSettings(live, WALLET_C)?.leagues?.join('+') === 'itf' && typeof itfBack !== 'string' && itfBack.leagues?.join('+') === 'itf',
      `${ctl(37).result} · ${JSON.stringify(itfRow?.gates)}`,
    );
    check('and the paper twin takes them', twin.leagues?.join('+') === 'itf' && ctl(37).result.includes('leagues all → leagues itf'), ctl(37).result);
    send(38, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 250, slip: 3, scope: 'esports' } });
    await runner.decideLive(ctl(38).id, s.getApproval(ctl(38).id)!.nonce, true, 'admin @boss');
    check(
      'a live_set without leagues clears them, on live and on the twin',
      ctl(38).status === 'applied' && targetSettings(live, WALLET_C)?.leagues === undefined && twin.leagues === undefined,
      ctl(38).result,
    );

    check('removing a target applies at once', send(7, 'live_remove', { bot: 100, wallet: WALLET_A }).status === 'applied' && !live.wallets.includes(WALLET_A) && !runner.find(100)!.wallets.has(WALLET_A));
    send(8, 'live_remove', { bot: 100, wallet: WALLET_B });
    check("a bot's last-but-one target can go", !live.wallets.includes(WALLET_B));
    check('its last target cannot - that is a stop', send(9, 'live_remove', { bot: 100, wallet: WALLET_C }).result.includes('last target'));

    // One target paused: at once, gates kept; back only through a confirmation.
    const gatesBefore = JSON.stringify(targetSettings(live, WALLET_C));
    check('pausing a target applies at once', send(20, 'live_pause', { bot: 100, wallet: WALLET_C }).status === 'applied' && isTargetPaused(live, WALLET_C));
    check('it stays a target, with its gates', live.wallets.includes(WALLET_C) && JSON.stringify(targetSettings(live, WALLET_C)) === gatesBefore);
    check('and is stored for the next start', s.listPausedTargets().some((r) => r.bot === 100 && r.wallet === WALLET_C));
    check('pausing it twice is refused', send(21, 'live_pause', { bot: 100, wallet: WALLET_C }).result.includes('already paused'));
    check('a wallet that is no target cannot be paused', send(22, 'live_pause', { bot: 100, wallet: WALLET_A }).status === 'rejected');
    const unpause = send(23, 'live_resume', { bot: 100, wallet: WALLET_C });
    check('resuming a target waits for a confirmation', unpause.status === 'awaiting' && isTargetPaused(live, WALLET_C), unpause.result);
    await runner.decideLive(unpause.id, s.getApproval(unpause.id)!.nonce, true, 'admin @boss');
    check('and buys again once confirmed', ctl(23).status === 'applied' && !isTargetPaused(live, WALLET_C) && s.listPausedTargets().length === 0, ctl(23).result);
    check('resuming a target that is not paused is refused', send(24, 'live_resume', { bot: 100, wallet: WALLET_C }).result.includes('not paused'));
    {
      const pcfg: Config = { ...cfg, copyBots: [testBot({ id: 100, wallets: [WALLET_C], paper: false }), testBot({ id: 7, wallets: [WALLET_C] })] };
      const notes = applyPausedTargets(pcfg, [
        { bot: 100, wallet: WALLET_C, actor: 'x' },
        { bot: 100, wallet: WALLET_A, actor: 'x' },
        { bot: 7, wallet: WALLET_C, actor: 'x' },
      ]);
      check('a restart re-pauses its targets, and only live targets it still follows', pcfg.copyBots[0]!.pausedTargets.has(WALLET_C) && !pcfg.copyBots[1]!.pausedTargets.has(WALLET_C) && notes.filter((n) => n.startsWith('skipped')).length === 2, notes.join(' | '));
    }

    check('stop live applies at once', send(10, 'live_stop', {}).status === 'applied' && !s.isModuleEnabled('copy100', true));
    check('the paper bots keep running', s.isModuleEnabled('copy7', true));
    const resume = send(11, 'live_resume', { bot: 100 });
    check('resuming live waits for a confirmation', resume.status === 'awaiting' && !s.isModuleEnabled('copy100', true));
    await runner.decideLive(resume.id, s.getApproval(resume.id)!.nonce, true, 'admin @boss');
    check('and buys again once confirmed', s.isModuleEnabled('copy100', false), ctl(11).result);

    // Boot: the approved rows laid over a fresh .env config give the same bot.
    const fresh = testBot({ id: 100, label: 'live', wallets: [WALLET_A, WALLET_B], paper: false });
    const freshCfg: Config = { ...cfg, copyBots: [fresh, testBot({ id: 7, wallets: [WALLET_C] })], copyWallets: [WALLET_A, WALLET_B], walletAliases: new Map() };
    const notes = applyLiveOverlay(freshCfg, s.listLiveTargets());
    check('a restart keeps the approved targets and drops the removed', JSON.stringify(fresh.wallets) === JSON.stringify([WALLET_C]), `${fresh.wallets.join(',')} · ${notes.join(' | ')}`);
    check(
      'with their gates and label',
      targetSettings(fresh, WALLET_C)?.minCopyUsd === 250 &&
        targetSettings(fresh, WALLET_C)?.maxSlippageCents === 3 &&
        freshCfg.walletAliases.get(WALLET_C) === '13th-cs2-twin-cccc',
      JSON.stringify(targetSettings(fresh, WALLET_C)),
    );

    // DB-only live portfolio: .env WALLETS empty, every target from live_targets (slot 101).
    // Gates are whatever was last confirmed (250/3 above), not the original add.
    const empty = testBot({ id: 100, label: 'live-db', wallets: [], paper: false });
    const emptyCfg: Config = { ...cfg, copyBots: [empty], copyWallets: [], walletAliases: new Map() };
    applyLiveOverlay(emptyCfg, s.listLiveTargets());
    check(
      'an empty .env WALLETS still receives approved live targets',
      empty.wallets.includes(WALLET_C) && targetSettings(empty, WALLET_C)?.minCopyUsd === 250,
      `${empty.wallets.join(',')} · min ${targetSettings(empty, WALLET_C)?.minCopyUsd}`,
    );

    const snap = registrySnapshot(s, { bots: () => runCfg.copyBots, isEnabled: () => true });
    check('the dashboard sees the live bot and where each target came from', snap.live[0]?.targets[0]?.source === 'approved');

    const noAdmin = new CopyRunnerClass({ ...runCfg, telegramAdminIds: new Set() }, s, new TelegramNotifier('x', 'x', true), modules);
    acceptDashboardCommands(s, [{ ref: 12, kind: 'live_resume', payload: { bot: 100 }, username: 'rio' }]);
    s.setModuleEnabled('copy100', false);
    noAdmin.syncRegistry();
    check('with no admin to ask, a live request is refused', ctl(12).status === 'rejected' && ctl(12).result.includes('TELEGRAM_ADMIN_IDS'), ctl(12).result);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── live portfolio mark + fav (display/sort only) ───────────────────────

console.log('\nlive portfolio mark + fav');
{
  check('marks pad to three digits', formatMark(1) === '001' && formatMark(42) === '042' && formatMark(1000) === '1000');
  check('fav clamps to 0..13', clampFav(0) === 0 && clampFav(13) === 13 && clampFav(14) === null && clampFav(1.5) === null);
  check('half-star steps map 0..10 → 0..5★', favStars(0) === 0 && favStars(1) === 0.5 && favStars(10) === 5);
  check('big★ tiers are 11..13', favBig(10) === 0 && favBig(11) === 1 && favBig(13) === 3 && FAV_MAX === 13);
  check('telegram omits fav 0', formatFavShort(0) === '' && formatPortfolioTag(3, 0) === '003');
  check('telegram shows ★ then ✦ only', formatFavShort(7) === '★3.5' && formatFavShort(12) === '✦✦');

  const dir = mkdtempSync(join(tmpdir(), 'polybot-port-'));
  const s = new Store(join(dir, 't.db'));
  try {
    const a = s.ensureLivePortfolio(100, WALLET_A);
    const b = s.ensureLivePortfolio(100, WALLET_B);
    const again = s.ensureLivePortfolio(100, WALLET_A);
    check('first wallets get 001 and 002', a.mark === 1 && b.mark === 2 && a.fav === 0);
    check('ensure is idempotent', again.mark === 1 && again.fav === 0);
    // Simulate remove: portfolio row stays so the next wallet climbs past it.
    const c = s.ensureLivePortfolio(100, WALLET_C);
    check('a third wallet is 003 even if 001 were retired', c.mark === 3);
    check('marks are unique per bot', s.ensureLivePortfolio(101, WALLET_A).mark === 1);

    check('fav upgrades in place', s.setLiveFav(100, WALLET_A, '', 11) && s.getLivePortfolio(100, WALLET_A)?.fav === 11);
    check('fav on an unknown wallet is refused', !s.setLiveFav(100, '0xdead000000000000000000000000000000000001', '', 1));

    const live = testBot({ id: 100, label: 'live', wallets: [WALLET_A, WALLET_B], paper: false, targets: new Map() });
    const host = {
      bots: () => [live],
      setEnabled: () => undefined,
      setLiveTarget: () => undefined,
    };
    const up = applyControl(
      s,
      host,
      { id: 1, at: 0, actor: 'dashboard:rio', kind: 'live_fav', payload: { bot: 100, wallet: WALLET_B, fav: 5 }, status: 'pending', result: '', doneAt: null },
    );
    check('live_fav applies at once', up.status === 'applied' && s.getLivePortfolio(100, WALLET_B)?.fav === 5, up.result);
    const same = applyControl(
      s,
      host,
      { id: 2, at: 0, actor: 'dashboard:rio', kind: 'live_fav', payload: { bot: 100, wallet: WALLET_B, fav: 5 }, status: 'pending', result: '', doneAt: null },
    );
    check('the same fav again is refused', same.status === 'rejected' && same.result.includes('already fav'), same.result);
    const bad = applyControl(
      s,
      host,
      { id: 3, at: 0, actor: 'dashboard:rio', kind: 'live_fav', payload: { bot: 100, wallet: WALLET_B, fav: 99 }, status: 'pending', result: '', doneAt: null },
    );
    check('fav outside 0..13 is refused', bad.status === 'rejected', bad.result);

    const snap = registrySnapshot(s, { bots: () => [live], isEnabled: () => true });
    const tA = snap.live[0]?.targets.find((t) => t.wallet === WALLET_A);
    const tB = snap.live[0]?.targets.find((t) => t.wallet === WALLET_B);
    check('snapshot carries mark and fav', tA?.mark === 1 && tA?.fav === 11 && tB?.mark === 2 && tB?.fav === 5);
    check('snapshot sorts by mark', snap.live[0]!.targets[0]!.wallet === WALLET_A && snap.live[0]!.targets[1]!.wallet === WALLET_B && snap.live[0]!.targets[0]!.mark === 1);
    check('portfolios lists every mark row', snap.live[0]!.portfolios.length >= 3 && snap.live[0]!.portfolios.some((p) => p.wallet === WALLET_C && p.mark === 3));
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── one wallet, two categories: discovery, paper bots and live portfolios ──
// (user, 2026-11-16: a wallet strong at esports AND sports is reviewed in both
// runs, gets an E- and an S- bot, and is two independent live portfolios.)

console.log('\nper-category portfolios');
{
  // Discovery skips only what is covered in its own run's category.
  const known = [
    { wallet: WALLET_A, category: 'esports' },
    { wallet: WALLET_B, category: 'sports' },
    { wallet: WALLET_C, category: 'any' },
  ];
  check('the sports run still grades a wallet that only has an E- bot', !knownIn('sports', known).has(WALLET_A) && knownIn('esports', known).has(WALLET_A));
  check('a wallet watched with no bot stays out of both runs', knownIn('sports', known).has(WALLET_C) && knownIn('esports', known).has(WALLET_C));
  const hist = historyWallets(
    [
      `| 10th-nfl-kchtemp-9243 | \`${WALLET_A}\` | COPY74 · retired 2026-11-04 |`,
      `| 6 | 7th-dota-rvibe-c9f4 | paper | \`${WALLET_B}\` | ... |`,
      `Wallet \`${WALLET_C}\` was also removed from TARGET_WALLETS.`,
    ].join('\n'),
    slotCategory,
  );
  check(
    'a retired wallet blocks only the category its slot says',
    knownIn('sports', hist).has(WALLET_A) && !knownIn('esports', hist).has(WALLET_A) && knownIn('esports', hist).has(WALLET_B) && !knownIn('sports', hist).has(WALLET_B),
    JSON.stringify(hist),
  );
  check('a line naming no slot blocks both, as before', knownIn('esports', hist).has(WALLET_C) && knownIn('sports', hist).has(WALLET_C));
  check('automatic slots read their own category', slotCategory(4002) === 'sports' && slotCategory(1000) === 'esports' && slotCategory(6000) === 'weather' && slotCategory(76) === 'sports');

  // Keys and lookup.
  check('a portfolio key round-trips', targetKey(WALLET_A.toUpperCase(), 'sports') === `${WALLET_A}:sports` && parseTargetKey(`${WALLET_A}:sports`).category === 'sports' && targetKey(WALLET_A) === WALLET_A);
  const two = testBot({
    wallets: [WALLET_A, WALLET_B],
    targets: new Map([
      [`${WALLET_A}:esports`, { minCopyUsd: 0, maxSlippageCents: 1, scope: ['esports'] as const }],
      [`${WALLET_A}:sports`, { minCopyUsd: 500, maxSlippageCents: 3, scope: ['sports'] as const }],
    ]),
  });
  check('a fill goes to the portfolio of its market category', portfolioFor(two, WALLET_A, 'sports') === `${WALLET_A}:sports` && portfolioFor(two, WALLET_A, 'esports') === `${WALLET_A}:esports`);
  check('a category neither portfolio covers has none', portfolioFor(two, WALLET_A, 'weather') === undefined && portfolioFor(two, WALLET_A, null) === undefined);
  check('each portfolio has its own gates', gatesFor(two, `${WALLET_A}:sports`).minCopyUsd === 500 && gatesFor(two, `${WALLET_A}:esports`).maxSlippageCents === 1);
  check('a wallet without lines is one portfolio on the bot defaults', portfolioFor(two, WALLET_B, 'sports') === WALLET_B && gatesFor(two, WALLET_B).minCopyUsd === two.minCopyUsd);
  check('a live bot lists one portfolio per wallet and category', livePortfolios(two, 'both').filter((p) => p.wallet === WALLET_A).map((p) => p.category).join() === 'esports,sports');
  const one = testBot({ wallets: [WALLET_A], targets: new Map([[`${WALLET_A}:esports`, { minCopyUsd: 7, scope: ['esports'] as const }]]) });
  check('one portfolio keeps the old order: its scope gate skips the other category later', portfolioFor(one, WALLET_A, 'sports') === `${WALLET_A}:esports`);
  check('a bare wallet finds its one portfolio', targetSettings(one, WALLET_A)?.minCopyUsd === 7 && gatesFor(one, WALLET_A).scope?.join() === 'esports');

  // .env: a second portfolio is its own line; a live line is one category.
  // Slot 110: the self-test runs with the real .env loaded, and slot 100 has lines of its own.
  const envKeys = [`COPY110_TARGET_${WALLET_A}`, `COPY110_TARGET_${WALLET_A}_SPORTS`, `COPY110_TARGET_${WALLET_B}`];
  try {
    process.env[envKeys[0]!] = 'min:100,slip:2,scope:esports';
    process.env[envKeys[1]!] = 'min:250,slip:3';
    const lines = parseTargets(110, [WALLET_A]);
    check(
      'COPY<N>_TARGET_<wallet>_SPORTS is the wallet\'s sports portfolio, beside its esports one',
      lines.get(`${WALLET_A}:sports`)?.minCopyUsd === 250 && lines.get(`${WALLET_A}:esports`)?.minCopyUsd === 100 && lines.get(`${WALLET_A}:sports`)?.scope?.join() === 'sports',
      JSON.stringify([...lines]),
    );
    process.env[envKeys[2]!] = 'min:1,slip:1,scope:esports+sports';
    let refused = '';
    try {
      parseTargets(110, [WALLET_A, WALLET_B]);
    } catch (err) {
      refused = String(err);
    }
    check('a live line of two categories is refused - two portfolios are two lines', refused.includes('one category'), refused);
    // Each portfolio its own order type: one wallet, share on esports, usd on sports.
    delete process.env[envKeys[2]!];
    process.env[envKeys[0]!] = 'min:100,slip:2,scope:esports,mode:share';
    process.env[envKeys[1]!] = 'min:250,slip:3,mode:usd';
    const moded = parseTargets(110, [WALLET_A]);
    check(
      'mode: on a target line sets that portfolio\'s order type',
      moded.get(`${WALLET_A}:esports`)?.sizeMode === 'share' && moded.get(`${WALLET_A}:sports`)?.sizeMode === 'usd',
      JSON.stringify([...moded]),
    );
    const modedBot = testBot({ wallets: [WALLET_A, WALLET_B], sizeMode: 'usd', targets: moded });
    check(
      'gatesFor gives each portfolio its own mode, and a wallet without one the bot\'s',
      gatesFor(modedBot, `${WALLET_A}:esports`).sizeMode === 'share' && gatesFor(modedBot, `${WALLET_A}:sports`).sizeMode === 'usd' && gatesFor(modedBot, WALLET_B).sizeMode === 'usd',
    );
    process.env[envKeys[0]!] = 'min:100,slip:2,mode:shares';
    let badMode = '';
    try {
      parseTargets(110, [WALLET_A]);
    } catch (err) {
      badMode = String(err);
    }
    check('a mode other than usd / share is refused at startup', badMode.includes('mode must be usd or share'), badMode);
    // Each portfolio its own sell mode: 99.9c on esports, the bot's on sports.
    process.env[envKeys[0]!] = 'min:100,slip:2,scope:esports,exit:sell999';
    process.env[envKeys[1]!] = 'min:250,slip:3';
    const exits = parseTargets(110, [WALLET_A]);
    const exitBot = testBot({ wallets: [WALLET_A, WALLET_B], exitMode: 'manual', targets: exits });
    check(
      'exit: on a target line sets that portfolio\'s sell mode, others keep the bot\'s',
      gatesFor(exitBot, `${WALLET_A}:esports`).exitMode === 'sell999' && gatesFor(exitBot, `${WALLET_A}:sports`).exitMode === 'manual' && gatesFor(exitBot, WALLET_B).exitMode === 'manual',
    );
    check('a wallet whose portfolios differ needs the market to know its sell mode', walletExitMode(exitBot, WALLET_A) === undefined && walletExitMode(exitBot, WALLET_B) === 'manual');
    process.env[envKeys[0]!] = 'min:100,slip:2,exit:hold';
    let badExit = '';
    try {
      parseTargets(110, [WALLET_A]);
    } catch (err) {
      badExit = String(err);
    }
    check('an unknown exit: is refused at startup', badExit.includes('exit must be'), badExit);
    // Each portfolio its own market filter; a wallet without one takes the bot's.
    process.env[envKeys[0]!] = 'min:0,slip:1,scope:esports';
    process.env[envKeys[1]!] = 'min:0,slip:1,markets:spreads+totals.under';
    const kinds = parseTargets(110, [WALLET_A]);
    const kindBot = testBot({ wallets: [WALLET_A, WALLET_B], targets: kinds, markets: parseMarketFilter('moneyline') as never });
    check(
      'markets: on a target line sets that portfolio\'s filter, others keep the bot\'s',
      formatMarketFilter(gatesFor(kindBot, `${WALLET_A}:sports`).markets ?? []) === 'spreads+totals.under' &&
        formatMarketFilter(gatesFor(kindBot, `${WALLET_A}:esports`).markets ?? []) === 'moneyline' &&
        formatMarketFilter(gatesFor(kindBot, WALLET_B).markets ?? []) === 'moneyline',
    );
    check('a bot with no filter copies every market', gatesFor(testBot({ wallets: [WALLET_B] }), WALLET_B).markets === undefined);
    process.env[envKeys[1]!] = 'min:0,slip:1,markets:totals.both';
    let badMarkets = '';
    try {
      parseTargets(110, [WALLET_A]);
    } catch (err) {
      badMarkets = String(err);
    }
    check('a bad markets: is refused at startup', badMarkets.includes('a side must be'), badMarkets);
    // Each portfolio its own entry timing; one without takes the bot's.
    process.env[envKeys[0]!] = 'min:0,slip:1,scope:esports';
    process.env[envKeys[1]!] = 'min:0,slip:1,timing:inplay';
    const timed = parseTargets(110, [WALLET_A]);
    const timedBot = testBot({ wallets: [WALLET_A, WALLET_B], targets: timed, pregameOnly: true });
    check(
      "timing: on a target line sets that portfolio's timing, others keep the bot's",
      gatesFor(timedBot, `${WALLET_A}:sports`).timing === 'inplay' && gatesFor(timedBot, `${WALLET_A}:esports`).timing === 'pregame' && gatesFor(timedBot, WALLET_B).timing === 'pregame',
    );
    check('a bot with neither flag copies any time', gatesFor(testBot({ wallets: [WALLET_B] }), WALLET_B).timing === 'any');
    process.env[envKeys[1]!] = 'min:0,slip:1,timing:halftime';
    let badTiming = '';
    try {
      parseTargets(110, [WALLET_A]);
    } catch (err) {
      badTiming = String(err);
    }
    check('a bad timing: is refused at startup', badTiming.includes('timing must be'), badTiming);
    // Each portfolio its own leagues; one without takes the bot's.
    process.env[envKeys[1]!] = 'min:0,slip:1,leagues:itf';
    const leagued = parseTargets(110, [WALLET_A]);
    const leaguedBot = testBot({ wallets: [WALLET_A, WALLET_B], targets: leagued, leagues: ['nba'] });
    check(
      "leagues: on a target line sets that portfolio's leagues, others keep the bot's",
      gatesFor(leaguedBot, `${WALLET_A}:sports`).leagues?.join('+') === 'itf' && gatesFor(leaguedBot, WALLET_B).leagues?.join('+') === 'nba',
    );
    check('a bot with no league filter copies every league', gatesFor(testBot({ wallets: [WALLET_B] }), WALLET_B).leagues === undefined);
    process.env[envKeys[1]!] = 'min:0,slip:1,leagues:itf 25k';
    let badLeagues = '';
    try {
      parseTargets(110, [WALLET_A]);
    } catch (err) {
      badLeagues = String(err);
    }
    check('a bad leagues: is refused at startup', badLeagues.includes('is not a league'), badLeagues);
  } finally {
    for (const k of envKeys) delete process.env[k];
  }

  const dir = mkdtempSync(join(tmpdir(), 'polybot-xcat-'));
  const s = new Store(join(dir, 'x.db'));
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('/book?')) return new Response(JSON.stringify({ asks: [{ price: '0.5', size: '10000' }], bids: [{ price: '0.5', size: '10000' }] }));
    // Market limits for the order-type check only ("md" tokens); others stay unknown.
    if (url.includes('/markets/0x') && url.includes('md')) return new Response(JSON.stringify({ minimum_order_size: 5, minimum_tick_size: 0.01 }));
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  try {
    // The copier: one wallet, an esports and a sports portfolio, each its own gates.
    s.putEvent({ slug: 'e', title: 'cs2', isEsports: true, isSport: false, isWeather: false, disciplines: ['cs2'] });
    s.putEvent({ slug: 'nba', title: 'nba', isEsports: false, isSport: true, isWeather: false, disciplines: [] });
    s.putEvent({ slug: 'wx', title: 'wx', isEsports: false, isSport: false, isWeather: true, disciplines: [] });
    const metaOf = async (tokenId: string) => {
      const kind = tokenId.slice(0, 2);
      return {
        conditionId: `0x${tokenId}`, outcome: 'X', title: 't', gameStartMs: 0,
        eventSlug: kind === 'sp' ? 'nba' : kind === 'wx' ? 'wx' : 'e',
        isEsports: kind === 'es', isSport: kind === 'sp', isWeather: kind === 'wx',
      };
    };
    const sig = (tokenId: string, usd: number): CopySignal => ({
      wallet: WALLET_A, side: 'BUY', tokenId, shares: usd / 0.5, usd, price: 0.5, isMaker: false,
      txHash: `0x${Math.random().toString(16).slice(2)}`, blockNumber: 1n, logIndex: 0, seenAt: Date.now(),
    });
    const bot = testBot({
      id: 60, wallets: [WALLET_A], dailySpendLimitUsd: 1000,
      targets: new Map([
        [`${WALLET_A}:esports`, { minCopyUsd: 0, maxSlippageCents: 1, dailySpendLimitUsd: 1, scope: ['esports'] as const }],
        [`${WALLET_A}:sports`, { minCopyUsd: 500, maxSlippageCents: 3, scope: ['sports'] as const }],
      ]),
    });
    const c = new Copier({ ...cfg, marketScope: 'all' }, bot, s, new PaperLedger(s, bot.id, 1000, true), metaOf, async () => ({ ok: true, detail: 'ok' }));
    const spSmall = await c.handle(sig('sp1', 200), 0);
    check("a sports fill is held to the sports portfolio's MIN_COPY_USD", spSmall.action === 'skipped' && spSmall.reason.includes('MIN_COPY_USD (500)'), spSmall.reason);
    const es = await c.handle(sig('es1', 200), 0);
    check("an esports fill of the same wallet goes on its esports gates", es.action === 'filled', es.reason);
    const sp = await c.handle(sig('sp2', 600), 0);
    check('a big enough sports fill is copied too', sp.action === 'filled', sp.reason);
    const es2 = await c.handle(sig('es2', 200), 0);
    const sp3 = await c.handle(sig('sp3', 600), 0);
    check("one portfolio's daily limit stops only that portfolio", es2.action === 'skipped' && es2.reason.includes("this target's daily limit") && sp3.action === 'filled', `${es2.reason} | ${sp3.reason}`);
    const wx = await c.handle(sig('wx1', 600), 0);
    check('a category neither portfolio covers is skipped, saying which it covers', wx.action === 'skipped' && wx.reason.includes('esports + sports only'), wx.reason);
    bot.pausedTargets.add(`${WALLET_A}:sports`);
    const spPaused = await c.handle(sig('sp4', 600), 0);
    check('pausing the sports portfolio stops sports buys only', spPaused.action === 'skipped' && spPaused.reason.includes('paused'), spPaused.reason);
    bot.pausedTargets.clear();
    const rows = s.targetBreakdown(60, true);
    check(
      'results split by portfolio',
      rows.find((r) => r.category === 'esports')?.entries === 1 && rows.find((r) => r.category === 'sports')?.entries === 2,
      JSON.stringify(rows),
    );
    const shown = portfolioTargets(cfg, bot, rows);
    check(
      'the dashboard gets one row per portfolio, each with its own results',
      shown.length === 2 && shown.find((t) => t.key === `${WALLET_A}:sports`)?.entries === 2 && shown.find((t) => t.category === 'esports')?.entries === 1,
      JSON.stringify(shown.map((t) => [t.key, t.entries])),
    );
    check('and each trade reaches it with its category', s.recentCopies(10).some((t) => t.category === 'sports') && s.recentCopies(10).some((t) => t.category === 'esports'));

    // Each portfolio its own order type (slot 102, 2026-11-18): the same
    // wallet's esports buys go as share-sized limit orders, its sports buys as
    // dollar market orders, on one bot.
    const mixed = testBot({
      id: 61, wallets: [WALLET_A], dailySpendLimitUsd: 1000, sizeMode: 'usd',
      targets: new Map([
        [`${WALLET_A}:esports`, { minCopyUsd: 0, maxSlippageCents: 2, scope: ['esports'] as const, sizeMode: 'share' as const }],
        [`${WALLET_A}:sports`, { minCopyUsd: 0, maxSlippageCents: 2, scope: ['sports'] as const }],
      ]),
    });
    const cm = new Copier({ ...cfg, marketScope: 'all' }, mixed, s, new PaperLedger(s, mixed.id, 1000, true), metaOf, async () => ({ ok: true, detail: 'ok' }));
    const shareBuy = await cm.handle(sig('esmd1', 200), 0);
    const usdBuy = await cm.handle(sig('spmd1', 200), 0);
    check('a share portfolio posts a limit order for shares', shareBuy.action === 'filled' && shareBuy.reason.includes('would bid'), shareBuy.reason);
    check('while the same wallet\'s usd portfolio buys dollars at market', usdBuy.action === 'filled' && usdBuy.reason.includes('would buy'), usdBuy.reason);

    // A target's sell follows its portfolio's sell mode: mirrored where it is
    // auto, ignored where the same wallet's other portfolio holds.
    const sells = testBot({
      id: 62, wallets: [WALLET_A], dailySpendLimitUsd: 1000, exitMode: 'manual',
      targets: new Map([
        [`${WALLET_A}:esports`, { minCopyUsd: 0, maxSlippageCents: 2, scope: ['esports'] as const, exitMode: 'auto' as const }],
        [`${WALLET_A}:sports`, { minCopyUsd: 0, maxSlippageCents: 2, scope: ['sports'] as const }],
      ]),
    });
    const cs = new Copier({ ...cfg, marketScope: 'all' }, sells, s, new PaperLedger(s, sells.id, 1000, true), metaOf, async () => ({ ok: true, detail: 'ok' }));
    await cs.handle(sig('esx1', 200), 0);
    await cs.handle(sig('spx1', 200), 0);
    const sellOf = (tokenId: string): CopySignal => ({ ...sig(tokenId, 200), side: 'SELL' });
    const autoSell = await cs.handle(sellOf('esx1'), 400);
    const heldSell = await cs.handle(sellOf('spx1'), 400);
    check('an auto portfolio mirrors its target\'s sell', autoSell.action === 'filled' && autoSell.reason.includes('EXIT'), autoSell.reason);
    check('the same wallet\'s manual portfolio ignores it', heldSell.action === 'skipped' && heldSell.reason.includes('sell mode manual'), heldSell.reason);

    // A portfolio's market filter (luckycat8888 on 101, 2026-11-19): its NBA
    // spreads and Unders are copied, its Overs and moneylines are not.
    const kindOf: Record<string, [string, string]> = {
      spk1: ['spreads', 'Bucks'],
      spk2: ['totals', 'Under'],
      spk3: ['totals', 'Over'],
      spk4: ['moneyline', 'Bucks'],
      spk5: ['', 'Yes'],
    };
    const metaKind = async (tokenId: string) => ({
      ...(await metaOf(tokenId)),
      sportsMarketType: kindOf[tokenId]?.[0] ?? '',
      outcome: kindOf[tokenId]?.[1] ?? 'X',
    });
    const picky = testBot({
      id: 63, wallets: [WALLET_A], dailySpendLimitUsd: 1000,
      targets: new Map([[`${WALLET_A}:sports`, { minCopyUsd: 0, maxSlippageCents: 2, scope: ['sports'] as const, markets: parseMarketFilter('spreads+totals.under') as never }]]),
    });
    const ck = new Copier({ ...cfg, marketScope: 'all' }, picky, s, new PaperLedger(s, picky.id, 1000, true), metaKind, async () => ({ ok: true, detail: 'ok' }));
    const spread = await ck.handle(sig('spk1', 200), 0);
    const under = await ck.handle(sig('spk2', 200), 0);
    const over = await ck.handle(sig('spk3', 200), 0);
    const ml = await ck.handle(sig('spk4', 200), 0);
    const outright = await ck.handle(sig('spk5', 200), 0);
    check('a filtered portfolio copies a spread', spread.action === 'filled', spread.reason);
    check('and the Under of a total', under.action === 'filled', under.reason);
    check('but skips the Over, saying why', over.action === 'skipped' && over.reason === 'totals Over is outside markets:spreads+totals.under', over.reason);
    check('and a moneyline', ml.action === 'skipped' && ml.reason.includes('outside markets:'), ml.reason);
    check('and a market with no market type', outright.action === 'skipped' && outright.reason.startsWith('no market type is outside markets:'), outright.reason);
    // Sells are not filtered: a held position still follows its target out (here: manual, so held).
    const overSell = await ck.handle({ ...sig('spk1', 200), side: 'SELL' }, 400);
    check('a sell is not judged by the filter', !overSell.reason.includes('outside markets:'), overSell.reason);

    // A portfolio's entry timing (2026-11-20): an in-play-only NBA portfolio
    // skips a fill made before tip-off and copies one made after it.
    const kickOf: Record<string, number> = {
      spt1: Date.now() + 3 * 3_600_000, // their fill 3h before kickoff
      spt2: Date.now() - 20 * 60_000, // their fill 20m into the game
      spt3: 0, // no kickoff (an outright)
    };
    const metaTimed = async (tokenId: string) => ({ ...(await metaOf(tokenId)), gameStartMs: kickOf[tokenId] ?? 0 });
    const inplay = testBot({
      id: 64, wallets: [WALLET_A], dailySpendLimitUsd: 1000,
      targets: new Map([[`${WALLET_A}:sports`, { minCopyUsd: 0, maxSlippageCents: 2, scope: ['sports'] as const, timing: 'inplay' as const }]]),
    });
    const ct = new Copier({ ...cfg, marketScope: 'all' }, inplay, s, new PaperLedger(s, inplay.id, 1000, true), metaTimed, async () => ({ ok: true, detail: 'ok' }));
    const pre = await ct.handle(sig('spt1', 200), 0);
    const live = await ct.handle(sig('spt2', 200), 0);
    const noKick = await ct.handle(sig('spt3', 200), 0);
    check('an in-play-only portfolio skips a pre-game fill, saying why', pre.action === 'skipped' && pre.reason.includes('before kickoff (timing:inplay)'), pre.reason);
    check('copies an in-play one', live.action === 'filled', live.reason);
    check('and skips a market with no kickoff', noKick.action === 'skipped' && noKick.reason.startsWith('no kickoff'), noKick.reason);
    // The bot page shows it (2026-11-21): the push carries each portfolio's timing.
    const timedRow = portfolioTargets(cfg, inplay, s.targetBreakdown(64, true)).find((t) => t.key === `${WALLET_A}:sports`);
    check("the dashboard push carries the portfolio's timing", timedRow?.gates?.timing === 'inplay', JSON.stringify(timedRow?.gates));

    // A portfolio's leagues (2026-11-21): eFMBS's ITF buys copied, its ATP ones not.
    const slugOf: Record<string, string> = { spl1: 'itf-smith-jones-2026-11-21', spl2: 'atp-sinner-alcaraz-2026-11-21', spl3: 'will-sinner-win-2026' };
    const metaLeague = async (tokenId: string) => ({ ...(await metaOf(tokenId)), eventSlug: slugOf[tokenId] ?? '' });
    const itfOnly = testBot({
      id: 65, wallets: [WALLET_A], dailySpendLimitUsd: 1000,
      targets: new Map([[`${WALLET_A}:sports`, { minCopyUsd: 0, maxSlippageCents: 2, scope: ['sports'] as const, leagues: ['itf'] }]]),
    });
    const cl = new Copier({ ...cfg, marketScope: 'all' }, itfOnly, s, new PaperLedger(s, itfOnly.id, 1000, true), metaLeague, async () => ({ ok: true, detail: 'ok' }));
    const itfBuy = await cl.handle(sig('spl1', 200), 0);
    const atpBuy = await cl.handle(sig('spl2', 200), 0);
    const outrightBuy = await cl.handle(sig('spl3', 200), 0);
    check('a leagues:itf portfolio copies an ITF match', itfBuy.action === 'filled', itfBuy.reason);
    check('skips an ATP one, saying why', atpBuy.action === 'skipped' && atpBuy.reason === 'atp is outside leagues:itf', atpBuy.reason);
    check('and an event whose slug names another league', outrightBuy.action === 'skipped' && outrightBuy.reason.includes('outside leagues:itf'), outrightBuy.reason);
    const leagueRow = portfolioTargets(cfg, itfOnly, s.targetBreakdown(65, true)).find((t) => t.key === `${WALLET_A}:sports`);
    check("the dashboard push carries the portfolio's leagues", leagueRow?.gates?.leagues === 'itf', JSON.stringify(leagueRow?.gates));

    // Paper: an E- bot does not stop an S- bot on the same wallet; a second S- one does.
    const host = { bots: () => [] as import('../config.js').CopyBotConfig[], setEnabled: () => undefined };
    const addP = (id: number, category: string) =>
      applyControl(s, host, {
        id, at: 0, actor: 'review', kind: 'add_paper', status: 'pending', result: '', doneAt: null,
        payload: { category, wallet: WALLET_B, label: `m01-x-${category}-bbbb`, minCopyUsd: 0, maxSlippageCents: 1 },
      });
    check('a wallet with an E- bot can get an S- bot', addP(1, 'esports').status === 'applied' && addP(2, 'sports').status === 'applied');
    check('but not a second bot in the same category', addP(3, 'sports').status === 'rejected');

    // An automatic bot's own max buy price (set_max_price), for E-1026 to run
    // the 49c cap of its live portfolio (d37d's 49c buys on markets settling
    // 50/50 were copied at 50-51c and each lost the fee).
    const eBot = s.listAutoBots().find((b) => b.category === 'esports')!;
    const setMax = (n: number, bot: number, maxBuyPrice: unknown) =>
      applyControl(s, host, { id: n, at: 0, actor: 'dashboard:t', kind: 'set_max_price', status: 'pending', result: '', doneAt: null, payload: { bot, maxBuyPrice } });
    // The shared value as config.ts reads it (dotenv loads .env, so not the test cfg's).
    const shared = Number(process.env.COPY_MAX_BUY_PRICE ?? process.env.MAX_BUY_PRICE ?? 0.95);
    check('an automatic bot starts on the shared max price', eBot.maxBuyPrice === null && autoBotConfig(eBot).maxBuyPrice === shared, `${eBot.maxBuyPrice} / ${autoBotConfig(eBot).maxBuyPrice} vs ${shared}`);
    check('set_max_price gives it its own', setMax(10, eBot.id, 0.49).status === 'applied' && s.listAutoBots().find((b) => b.id === eBot.id)?.maxBuyPrice === 0.49);
    check('which its config runs', autoBotConfig(s.listAutoBots().find((b) => b.id === eBot.id)!).maxBuyPrice === 0.49);
    check('the same price again is refused', setMax(11, eBot.id, 0.49).status === 'rejected');
    check('a price outside 1-100c is refused', setMax(12, eBot.id, 1.5).status === 'rejected' && setMax(13, eBot.id, 0).status === 'rejected');
    check('a live slot is refused (its cap is live_set)', setMax(14, 101, 0.49).status === 'rejected');
    check('null returns it to the shared price', setMax(15, eBot.id, null).status === 'applied' && s.listAutoBots().find((b) => b.id === eBot.id)?.maxBuyPrice === null);
    check('the dashboard may send it', (DASHBOARD_KINDS as readonly string[]).includes('set_max_price'));

    // An automatic bot's own market filter (set_markets, 2026-11-19), so a live
    // portfolio's filter is measured on its paper twin too.
    const { renderNotice: renderNoticeText } = await import('../notice.js');
    const setMk = (n: number, bot: number, markets: unknown) =>
      applyControl(s, host, { id: n, at: 0, actor: 'dashboard:t', kind: 'set_markets', status: 'pending', result: '', doneAt: null, payload: { bot, markets } });
    check('an automatic bot starts on every market', eBot.markets === null && autoBotConfig(eBot).markets === undefined);
    const mk = setMk(16, eBot.id, 'totals.under+spreads');
    check('set_markets gives it its own, in one spelling', mk.status === 'applied' && s.listAutoBots().find((b) => b.id === eBot.id)?.markets === 'spreads+totals.under', mk.result);
    check('which its config runs', formatMarketFilter(autoBotConfig(s.listAutoBots().find((b) => b.id === eBot.id)!).markets ?? []) === 'spreads+totals.under');
    check('and its Telegram message shows before → after', !!mk.notice && renderNoticeText(mk.notice).includes('all → <b>spreads+totals.under</b>'), mk.notice ? renderNoticeText(mk.notice) : '');
    check('the same filter again is refused', setMk(17, eBot.id, 'spreads+totals.under').status === 'rejected');
    check('a bad filter is refused', setMk(18, eBot.id, 'totals.middle').status === 'rejected');
    check('a live slot is refused (its filter is live_set)', setMk(19, 101, 'spreads').status === 'rejected');
    check('null returns it to every market', setMk(23, eBot.id, null).status === 'applied' && s.listAutoBots().find((b) => b.id === eBot.id)?.markets === null);
    check('the dashboard may send set_markets', (DASHBOARD_KINDS as readonly string[]).includes('set_markets'));

    // An automatic bot's own entry timing (a twin synced from a live
    // timing:inplay portfolio): stored as its two flags, run by its config.
    check('an automatic bot starts on the shared timing', eBot.inplayOnly === null && autoBotConfig(eBot).inplayOnly === false);
    s.setAutoBotTiming(eBot.id, 'inplay');
    const inplayRow = s.listAutoBots().find((b) => b.id === eBot.id)!;
    check('setAutoBotTiming(inplay) makes it in-play only', inplayRow.inplayOnly === 1 && inplayRow.pregameOnly === 0 && botTiming(autoBotConfig(inplayRow)) === 'inplay');
    s.setAutoBotTiming(eBot.id, 'pregame');
    check('and pregame flips both flags', botTiming(autoBotConfig(s.listAutoBots().find((b) => b.id === eBot.id)!)) === 'pregame');
    s.setAutoBotTiming(eBot.id, null);
    check('null returns it to the shared timing', s.listAutoBots().find((b) => b.id === eBot.id)?.inplayOnly === null);
    // live_set carries it: parsed, and round-tripped through live_targets (gatesByName → parseTargetGates).
    const timedGates = parseTargetGates({ min: 0, slip: 1, timing: 'inplay', markets: 'spreads' });
    check('live_set gates take a timing', typeof timedGates !== 'string' && timedGates.timing === 'inplay', String(timedGates));
    if (typeof timedGates !== 'string') {
      const back = parseTargetGates(gatesByName(timedGates));
      check('and it survives the round trip through live_targets', typeof back !== 'string' && back.timing === 'inplay' && gatesByName(timedGates).timing === 'inplay');
    }
    check('a bad timing in live_set is refused', typeof parseTargetGates({ min: 0, slip: 1, timing: 'later' }) === 'string');
    check('an empty timing leaves it to the bot', (() => { const g = parseTargetGates({ min: 0, slip: 1, timing: '' }); return typeof g !== 'string' && g.timing === undefined; })());

    // An automatic bot's own league filter (a twin synced from a live leagues: portfolio).
    check('an automatic bot starts on every league', eBot.leagues === null && autoBotConfig(eBot).leagues === undefined);
    s.setAutoBotLeagues(eBot.id, 'itf');
    check('setAutoBotLeagues gives it its own, which its config runs', autoBotConfig(s.listAutoBots().find((b) => b.id === eBot.id)!).leagues?.join('+') === 'itf');
    s.setAutoBotLeagues(eBot.id, null);
    check('null returns it to every league', s.listAutoBots().find((b) => b.id === eBot.id)?.leagues === null);
    check('live_set gates take leagues, in one spelling', (() => { const g = parseTargetGates({ min: 0, slip: 1, leagues: 'WTA+itf' }); return typeof g !== 'string' && gatesByName(g).leagues === 'itf+wta'; })());
    check('a bad league in live_set is refused', typeof parseTargetGates({ min: 0, slip: 1, leagues: 'itf-25k' }) === 'string');
    check('empty leagues leave every league', (() => { const g = parseTargetGates({ min: 0, slip: 1, leagues: '' }); return typeof g !== 'string' && g.leagues === undefined; })());

    // Telegram messages (notice.ts): the bot, before → after, who asked. Until
    // 2026-11-17 the channel got the raw log line of each registry change.
    const { renderNotice, actorName, botRef } = await import('../notice.js');
    const paused = applyControl(s, host, { id: 20, at: 0, actor: 'dashboard:rio', kind: 'set_status', status: 'pending', result: '', doneAt: null, payload: { bot: eBot.id, status: 'paused', reason: 'from the dashboard by rio' } });
    const msg = paused.notice ? renderNotice(paused.notice) : '';
    check('a registry change carries its own Telegram message', paused.status === 'applied' && !!paused.notice, paused.result);
    check('it names the bot by its code and label', msg.includes(`E-${eBot.id} · ${eBot.label}`), msg);
    check('and the change as before → after', msg.includes('<b>Status:</b> Active → <b>Paused</b>'), msg);
    check('and who asked, with the request', msg.includes('<i>Dashboard (rio) · request #20</i>'), msg);
    check("the dashboard's own reason is not repeated", !msg.includes('from the dashboard by'), msg);
    check('the plain result line is unchanged for the dashboard', paused.result === `E-${eBot.id} ${eBot.label}: active → paused`, paused.result);
    const priced = setMax(21, eBot.id, 0.49);
    const priceMsg = priced.notice ? renderNotice(priced.notice) : '';
    // This host runs no bots, so the shared price has no number here; the bot's host does.
    check('a max price change shows the shared price it leaves', /shared\)? → <b>49¢<\/b>/.test(priceMsg), priceMsg);
    check('an unchanged field reads "(unchanged)"', renderNotice({ icon: '🔧', title: 't', changes: [{ label: 'Slip', from: '2¢', to: '2¢' }] }).includes('2¢ <i>(unchanged)</i>'));
    check('every value is escaped', renderNotice({ icon: '!', title: '<b>', fields: [{ label: 'a&b', value: '<x>' }] }).includes('<b>&lt;b&gt;</b>') && renderNotice({ icon: '!', title: 't', fields: [{ label: 'a&b', value: '<x>' }] }).includes('a&amp;b:</b> &lt;x&gt;'));
    check('actors read as names', actorName('dashboard:rio') === 'Dashboard (rio)' && actorName('loss-breaker') === 'Loss breaker' && actorName('telegram:@x') === 'Telegram (@x)');
    check('a review actor keeps its date', actorName('review 2026-11-12 (cursor)') === 'Review 2026-11-12 (cursor)');
    check('a confirmation names both', actorName('dashboard:rio, confirmed by admin @boss') === 'Dashboard (rio), confirmed by admin @boss');
    check('bots read as E-/S-/W-, Live and Paper', botRef({ id: 1026, label: 'x' }) === 'E-1026 · x' && botRef({ id: 101, label: 'm' }) === 'Live 101 · m' && botRef({ id: 7, label: 'p', paper: true }) === 'Paper 7 · p');
  } finally {
    globalThis.fetch = realFetch;
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }

  // Live: two portfolios of one wallet, each approved, paused and removed on its own.
  const dir2 = mkdtempSync(join(tmpdir(), 'polybot-xlive-'));
  const s2 = new Store(join(dir2, 'l.db'));
  try {
    const live = testBot({ id: 100, label: 'live', wallets: [WALLET_A], paper: false, targets: new Map([[`${WALLET_A}:esports`, { minCopyUsd: 0, maxSlippageCents: 1, scope: ['esports'] as const }]]) });
    const eTwin = testBot({ id: 1001, label: 'm01-cs2-c', wallets: [WALLET_C], scope: ['esports'] });
    const sTwin = testBot({ id: 4001, label: 'm01-nba-c', wallets: [WALLET_C], scope: ['sports'] });
    const runCfg: Config = {
      ...cfg,
      marketScope: 'both',
      copyBots: [live, eTwin, sTwin],
      copyWallets: [WALLET_A, WALLET_C],
      walletAliases: new Map(cfg.walletAliases),
      telegramAdminIds: new Set([1]),
    };
    const modules: ModuleState = { alerts: false, copy: false, copyNotify: false, copyNotifyLive: false, copyNotifyPaper: false };
    const runner = new CopyRunnerClass(runCfg, s2, new TelegramNotifier('x', 'x', true), modules);
    const ctl = (ref: number) => s2.recentControls(50).find((c) => c.payload.ref === `dash-${ref}`)!;
    const send = (ref: number, kind: string, payload: Record<string, unknown>) => {
      acceptDashboardCommands(s2, [{ ref, kind, payload, username: 'rio' }]);
      runner.syncRegistry();
      return ctl(ref);
    };
    const confirm = async (ref: number) => runner.decideLive(ctl(ref).id, s2.getApproval(ctl(ref).id)!.nonce, true, 'admin @boss');

    const before = registrySnapshot(s2, { bots: () => runCfg.copyBots, isEnabled: () => true, marketScope: 'both' });
    check(
      "a wallet's E- and S- twins are two candidates",
      before.candidates.filter((x) => x.wallet === WALLET_C).map((x) => x.category).sort().join() === 'esports,sports',
      JSON.stringify(before.candidates.map((x) => [x.wallet.slice(0, 6), x.category])),
    );
    check('a request naming no category on a two-category bot is refused', send(1, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 1, slip: 1 } }).result.includes('name the category'));
    check('a live portfolio of two categories is refused', send(2, 'live_set', { bot: 100, wallet: WALLET_C, gates: { min: 1, slip: 1, scope: 'esports+sports' } }).result.includes('one category'));
    const addE = send(3, 'live_set', { bot: 100, wallet: WALLET_C, category: 'esports', gates: { min: 100, slip: 2 } });
    const addS = send(4, 'live_set', { bot: 100, wallet: WALLET_C, category: 'sports', gates: { min: 250, slip: 3 } });
    check("the wallet's esports and sports requests wait side by side", addE.status === 'awaiting' && addS.status === 'awaiting', `${addE.result} | ${addS.result}`);
    check('the DM names the portfolio and its own twin', s2.getApproval(addS.id) !== null);
    await confirm(3);
    await confirm(4);
    check(
      'both portfolios run, each with its own gates',
      live.targets.get(`${WALLET_C}:esports`)?.minCopyUsd === 100 && live.targets.get(`${WALLET_C}:sports`)?.minCopyUsd === 250 && live.wallets.filter((w) => w === WALLET_C).length === 1,
      JSON.stringify([...live.targets]),
    );
    check("each confirm syncs its own category's twin", eTwin.minCopyUsd === 100 && eTwin.maxSlippageCents === 2 && sTwin.minCopyUsd === 250 && sTwin.maxSlippageCents === 3);
    check('each portfolio gets its own mark', s2.getLivePortfolio(100, WALLET_C, 'esports')!.mark !== s2.getLivePortfolio(100, WALLET_C, 'sports')!.mark);
    const snap = registrySnapshot(s2, { bots: () => runCfg.copyBots, isEnabled: () => true, marketScope: 'both' });
    const cs = snap.live[0]!.targets.filter((t) => t.wallet === WALLET_C);
    check(
      'the dashboard lists both, each judged on its own twin',
      cs.length === 2 && cs.find((t) => t.category === 'esports')?.twin?.bot === 1001 && cs.find((t) => t.category === 'sports')?.twin?.bot === 4001,
      JSON.stringify(cs.map((t) => [t.key, t.twin?.bot])),
    );
    check('and the wallet is no candidate in either category any more', !snap.candidates.some((x) => x.wallet === WALLET_C));
    check('a pause naming no category is refused for a two-portfolio wallet', send(5, 'live_pause', { bot: 100, wallet: WALLET_C }).result.includes('name the category'));
    check(
      'pausing the sports portfolio leaves the esports one buying',
      send(6, 'live_pause', { bot: 100, wallet: WALLET_C, category: 'sports' }).status === 'applied' &&
        isTargetPaused(live, `${WALLET_C}:sports`) &&
        !isTargetPaused(live, `${WALLET_C}:esports`),
    );
    check('removing the esports portfolio applies at once', send(7, 'live_remove', { bot: 100, wallet: WALLET_C, category: 'esports' }).status === 'applied');
    check('and the wallet stays on the bot for its sports portfolio', live.wallets.includes(WALLET_C) && !live.targets.has(`${WALLET_C}:esports`) && live.targets.has(`${WALLET_C}:sports`));

    // Boot: the stored rows give the same portfolios, pause included.
    const fresh = testBot({ id: 100, label: 'live', wallets: [WALLET_A], paper: false });
    const freshCfg: Config = { ...cfg, copyBots: [fresh], copyWallets: [WALLET_A], walletAliases: new Map() };
    applyLiveOverlay(freshCfg, s2.listLiveTargets());
    applyPausedTargets(freshCfg, s2.listPausedTargets());
    check(
      'a restart restores each portfolio and its pause',
      fresh.targets.has(`${WALLET_C}:sports`) && !fresh.targets.has(`${WALLET_C}:esports`) && isTargetPaused(fresh, `${WALLET_C}:sports`),
      JSON.stringify([...fresh.targets.keys()]),
    );
  } finally {
    s2.close();
    rmSync(dir2, { recursive: true, force: true });
  }

  // The upgrade: targets, pauses and marks stored before portfolios take their target's category.
  const dir3 = mkdtempSync(join(tmpdir(), 'polybot-xmig-'));
  try {
    const path = join(dir3, 'm.db');
    // A full database, then its three live tables put back as they were.
    const made = new Store(path);
    for (let i = 0; i < 2; i++) {
      made.recordCopy({ bot: 100, tokenId: `t${i}`, conditionId: '0xc', outcome: 'X', title: 't', eventSlug: 'e', sourceWallet: WALLET_A, side: 'BUY', sourcePrice: 0.5, fillPrice: 0.5, usd: 1, shares: 2, paper: false, status: 'filled' });
    }
    made.close();
    const old = new Database(path);
    old.exec(`
      DROP INDEX IF EXISTS live_portfolio_bot_mark;
      DROP TABLE live_targets; DROP TABLE live_paused; DROP TABLE live_portfolio;
      CREATE TABLE live_targets (bot INTEGER NOT NULL, wallet TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', gates TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL, actor TEXT NOT NULL, control_id INTEGER, updated_at INTEGER NOT NULL, PRIMARY KEY (bot, wallet));
      CREATE TABLE live_paused (bot INTEGER NOT NULL, wallet TEXT NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, PRIMARY KEY (bot, wallet));
      CREATE TABLE live_portfolio (bot INTEGER NOT NULL, wallet TEXT NOT NULL, mark INTEGER NOT NULL, fav INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (bot, wallet));
    `);
    old.prepare('INSERT INTO live_targets VALUES (100, ?, ?, ?, ?, ?, NULL, 1)').run(WALLET_A, 'a', '{"minCopyUsd":1,"scope":["sports"]}', 'active', 'x');
    old.prepare('INSERT INTO live_targets VALUES (100, ?, ?, ?, ?, ?, NULL, 1)').run(WALLET_B, 'b', '{"minCopyUsd":1}', 'active', 'x');
    old.prepare('INSERT INTO live_paused VALUES (100, ?, ?, ?, 1)').run(WALLET_A, 'x', 'r');
    old.prepare('INSERT INTO live_portfolio VALUES (100, ?, 4, 7, 1)').run(WALLET_A);
    old.close();
    const m = new Store(path);
    try {
      const t = m.listLiveTargets();
      check(
        'a stored target becomes the portfolio of its one-category scope; one without keeps none',
        t.find((r) => r.wallet === WALLET_A)?.category === 'sports' && t.find((r) => r.wallet === WALLET_B)?.category === '',
        JSON.stringify(t),
      );
      check('its pause and its mark follow it', m.listPausedTargets()[0]?.category === 'sports' && m.getLivePortfolio(100, WALLET_A, 'sports')?.fav === 7);
      check('and the dashboard is sent the history again, now with categories', m.getMeta('dashboard_resync_before') === '3');
    } finally {
      m.close();
    }
  } finally {
    rmSync(dir3, { recursive: true, force: true });
  }
}

// ── live guards: the loss breaker and the target watch (copy/guards.ts) ──

console.log('\nlive guards');
{
  const DAY = 86_400_000;
  const now = Date.parse('2026-10-28T12:00:00Z');
  const book = [
    { pnl: -8, closedAt: now - 8 * DAY },
    { pnl: -6, closedAt: now - 2 * DAY },
    { pnl: -5, closedAt: now - 1 * DAY },
    { pnl: 2, closedAt: now - 3_600_000 },
  ];
  const w = lossWindow(book, now, 7);
  check('the loss window counts only its own days', w.closed === 3 && Math.abs(w.pnl + 9) < 1e-9, JSON.stringify(w));
  check('a resume restarts the window', lossWindow(book, now, 7, now - 1.5 * DAY).pnl === -3);
  check('the breaker trips at the limit, not before', breakerTrips(-9, 9) && !breakerTrips(-8.99, 9));
  check('0 is off', !breakerTrips(-1000, 0));
  check('a resume is stamped once, only after a trip', noteResume({ trippedAt: 5 }, true, 9).resetAt === 9 && noteResume({ trippedAt: 5, resetAt: 9 }, true, 20).resetAt === 9 && noteResume({ trippedAt: 5 }, false, 9).resetAt === undefined && noteResume({}, true, 9).resetAt === undefined);
  const ch = watchChanges({ a: true, b: false, c: true }, { a: false, b: true, c: true, d: false });
  check('the watch reports transitions only', JSON.stringify(ch) === '[{"wallet":"a","became":"below"},{"wallet":"b","became":"back"}]', JSON.stringify(ch));

  const dir = mkdtempSync(join(tmpdir(), 'polybot-guard-'));
  const s = new Store(join(dir, 'g.db'));
  try {
    const live = testBot({ id: 100, label: 'live', wallets: [WALLET_A, WALLET_B], paper: false, maxLossUsd: 5, targetWatch: 'remove' });
    const runCfg: Config = { ...cfg, copyBots: [live, testBot({ id: 7, wallets: [WALLET_A] })], copyWallets: [WALLET_A, WALLET_B], walletAliases: new Map() };
    const modules: ModuleState = { alerts: false, copy: true, copyNotify: false, copyNotifyLive: false, copyNotifyPaper: false };
    const runner = new CopyRunnerClass(runCfg, s, new TelegramNotifier('x', 'x', true), modules);
    const guard = () => (runner as unknown as { guardLive(): Promise<void> }).guardLive();
    const lose = (token: string, usd: number) => {
      const row = { bot: 100, tokenId: token, conditionId: CONDITION, outcome: 'Yes', title: 't', eventSlug: 'e', sourcePrice: 0.5, fillPrice: 0.5, shares: 10, paper: false, status: 'filled' as const, detail: '' };
      s.recordCopy({ ...row, sourceWallet: WALLET_A, side: 'BUY', usd: 5 });
      s.recordCopy({ ...row, sourceWallet: 'resolution', side: 'SELL', usd: 5 - usd, fillPrice: 0 });
    };
    lose('t1', 3);
    await guard();
    check('a loss inside the limit keeps live buying', s.isModuleEnabled('copy100', true));
    lose('t2', 2.5);
    await guard();
    check('the loss breaker stops live buying at the limit', !s.isModuleEnabled('copy100', true));
    check('through the queue, logged as the breaker', s.recentControls(10).some((c) => c.actor === 'loss-breaker' && c.kind === 'live_stop' && c.status === 'applied'));
    s.setModuleEnabled('copy100', true); // a confirmed resume
    await guard();
    check('after a resume the same losses do not stop it again', s.isModuleEnabled('copy100', true));

    // The watch: first check silent (stored), then a target that cleared the bar falls.
    s.setMeta('target_watch_100', '');
    await guard();
    check('the first watch records every target', Object.keys(JSON.parse(s.getMeta('target_watch_100') ?? '{}')).length === 2);
    s.setMeta('target_watch_100', JSON.stringify({ [WALLET_A]: true, [WALLET_B]: false }));
    await guard();
    check('a target falling below the bar is removed when the watch says remove', !live.wallets.includes(WALLET_A) && live.wallets.includes(WALLET_B));
    check('and the remove is in the queue as the watch', s.recentControls(10).some((c) => c.actor === 'target-watch' && c.kind === 'live_remove' && c.status === 'applied'));
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── review history: every run kept and labelled (registry.ts) ──

console.log('\nreview history');
{
  check('a Monday report without a label was the schedule', reviewKind('2026-11-02') === 'scheduled');
  check('a weekday one was a manual run', reviewKind('2026-10-28') === 'manual');
  check('a timed name is always manual', reviewKind('2026-11-02_1435') === 'manual');
  check("a report's own word wins", reviewKind('2026-10-28', { kind: 'scheduled' }) === 'scheduled');
  // Only the schedule is weekly: a hand run titled "Weekly review" read as a second scheduled one.
  check('a manual run is not titled weekly', !/weekly/i.test(reviewTitle('manual')) && reviewTitle('manual') === 'Manual review');
  check('the scheduled run says it is the weekly one', reviewTitle('scheduled') === 'Scheduled weekly review');
  check('reports before the sports run were esports', reviewCategory('2026-11-02') === 'esports' && reviewCategory('2026-11-02_1435') === 'esports');
  check('a _sports name is a sports run', reviewCategory('2026-11-09_sports') === 'sports' && reviewCategory('2026-11-09_1400_sports') === 'sports');
  check("and the report's own word wins", reviewCategory('2026-11-09', { category: 'sports' }) === 'sports');
  check('a scheduled sports report is still the schedule', reviewKind('2026-11-09_sports', { kind: 'scheduled' }) === 'scheduled');

  // The bar's arithmetic (review.ts): steps weighted by their expected time.
  const steps = [
    { label: 'leaderboard', units: 1000, secPerUnit: STEP_SECONDS.leaderboard },
    { label: 'bots at 3 s', units: 40, secPerUnit: STEP_SECONDS.bot },
    { label: 'candidates at 3 s', units: 200, secPerUnit: STEP_SECONDS.candidate },
    { label: 'candidates at 6 s', units: 200, secPerUnit: STEP_SECONDS.candidate },
  ];
  const at0 = reviewProgress(steps, 0, 500, 1000, 5 * 60_000, 1);
  check('half the leaderboard is a small share of the run', at0.share > 0.05 && at0.share < 0.12 && at0.step === 1 && at0.steps === 4, String(at0.share));
  const mid = reviewProgress(steps, 2, 100, 200, 60 * 60_000, 1);
  // 700 s of leaderboard + 20 s of bots + half of 2,000 s, of 4,720 s: the candidates carry most of a run.
  check('halfway through the first candidate step is about a third of the run', mid.share > 0.33 && mid.share < 0.4 && mid.label === 'candidates at 3 s', String(mid.share));
  check('time left scales the time so far by what remains', mid.etaMs !== null && Math.abs(mid.etaMs - (60 * 60_000 * (1 - mid.share)) / mid.share) < 1);
  check('no estimate at the very start', reviewProgress(steps, 0, 1, 1000, 1000, 1).etaMs === null);
  check('the last step done is the whole run', reviewProgress(steps, 3, 200, 200, 1, 1).share === 1 && reviewProgress(steps, 3, 200, 200, 1, 1).etaMs === 0);
  check('a step past the plan is held at the last', reviewProgress(steps, 9, 0, 0, 1, 1).step === 4);
  check('a sports wallet in no main league is multi', disciplineTag('epl 10% · laliga 9% · other 81%', 'sports') === 'multi' && disciplineTag('other 100%') === 'esports');

  const dir = mkdtempSync(join(tmpdir(), 'polybot-reviews-'));
  try {
    const subject = (action: string, queued: number | null) => ({
      kind: 'candidate', wallet: WALLET_A, slot: null, label: 'anon', newLabel: '13th-cs2-anon-aaaa', letter: 'A', leagueMix: 'cs2 90%',
      gates: null, r3: { cap: 2, roi: 0.2, ci: [0.05, 0.35], perMonth: 40, monthlyProfit: 8, winRate: 0.6, filled: 40, resolved: 40 },
      r6: null, suggested: { minUsd: 100, cap: 2, row: { roi: 0.2, monthlyProfit: 8 } }, paper: null, gaps: [], daysSinceFill: 1,
      proposal: { action, reasons: ['grade A'] }, queued,
    });
    writeFileSync(join(dir, '2026-11-02.json'), JSON.stringify({ generatedAt: 'a', days: 30, subjects: [subject('ADD', 7)] }));
    writeFileSync(
      join(dir, '2026-11-02_0030.json'),
      JSON.stringify({
        generatedAt: 'b', days: 30, run: { id: '2026-11-02_0030', kind: 'manual', actor: 'dashboard:rio', startedAt: 'x' },
        discovery: { leaderboard: 1000, filtered: { fewHeld: 600, lowScore: 200, idle: 70 }, known: 40, capped: 0, candidates: 90, rule: { minHeld: 30, minPredictionSe: 1, activeWithinDays: 7 } },
        subjects: [subject('WATCH', null)],
      }),
    );
    writeFileSync(join(dir, 'notes.json'), '{}');
    // The 00:30 manual run was written before the 01:00 scheduled one.
    utimesSync(join(dir, '2026-11-02_0030.json'), new Date('2026-11-02T05:00:00Z'), new Date('2026-11-02T05:00:00Z'));
    utimesSync(join(dir, '2026-11-02.json'), new Date('2026-11-02T08:00:00Z'), new Date('2026-11-02T08:00:00Z'));
    const files = reviewFiles(dir);
    check('reports are listed by when they were written, not by name', files.map((f) => f.id).join(',') === '2026-11-02_0030,2026-11-02', files.map((f) => f.id).join(','));
    check('other files in the folder are ignored', files.length === 2);
    const run = readReview('2026-11-02_0030', dir);
    check('a run says what it was and who started it', run?.kind === 'manual' && run.actor === 'dashboard:rio');
    check('a run carries its discovery funnel to the dashboard', run?.discovery?.leaderboard === 1000 && run.discovery.filtered.idle === 70 && run.discovery.candidates === 90);
    check('a report from before the funnel has none', readReview('2026-11-02', dir)?.discovery === null);
    check('a subject keeps its grade, suggested gates and decision', run?.subjects[0]?.label === '13th-cs2-anon-aaaa' && run.subjects[0].suggested?.cap === 2 && run.subjects[0].r3?.ci[0] === 0.05 && run.subjects[0].action === 'WATCH');
    check('a name outside the pattern is not read', readReview('../secrets', dir) === null);
    const latest = latestReview(dir);
    check('the latest is the last written', latest?.id === '2026-11-02' && latest.kind === 'scheduled' && latest.proposals[0]?.queued === 7);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── API usage meters (apiusage.ts, the dashboard's APIs page) ──

console.log('\nAPI usage meters');
{
  const KEY = 'alchemySecretKey0123456789';
  const TOKEN = '123456789:AAHsecretTelegramToken';
  let clock = Date.parse('2026-11-02T10:00:00Z');
  const meter = new ApiMeter(() => clock);
  const cfg = {
    polygonRpcUrl: `wss://polygon-mainnet.g.alchemy.com/v2/${KEY}`,
    dashboardUrl: 'http://10.0.0.5:3500',
    polynodeApiKey: 'pn_live_x',
    polynodePlan: 'starter',
    alchemyAccessKey: undefined,
  } as unknown as Config;
  meter.configure(cfg, { POLYGON_RPC_URL_3: `https://polygon-mainnet.g.alchemy.com/v2/${KEY}3` });

  const tg = meter.tagUrl(`https://api.telegram.org/bot${TOKEN}/sendMessage`, 'POST');
  check('a Telegram call is filed by its method, not its path', tg?.id === 'telegram' && tg.endpoints[0] === 'sendMessage', JSON.stringify(tg));
  const gamma = meter.tagUrl('https://gamma-api.polymarket.com/markets/123456?closed=true', 'GET');
  check('a REST call is filed by service and endpoint, ids folded', gamma?.id === 'gamma' && gamma.endpoints[0] === 'GET /markets', JSON.stringify(gamma));
  const rpc = meter.tagUrl(`https://polygon-mainnet.g.alchemy.com/v2/${KEY}3`, 'POST', JSON.stringify([{ method: 'eth_getFilterChanges' }, { method: 'eth_blockNumber' }]));
  check('an http RPC call is filed under its feed, one count per batched method', rpc?.id === 'rpc3' && rpc.endpoints.join() === 'eth_getFilterChanges,eth_blockNumber', JSON.stringify(rpc));
  check('a websocket feed is named by its block', meter.rpcId(cfg.polygonRpcUrl) === 'rpc1');
  const auth = meter.tagUrl('https://clob.polymarket.com/auth/api-key', 'POST')!;
  meter.finish(auth, 50, 400);
  const clobRow = meter.snapshot().services.find((s) => s.id === 'clob');
  check("the CLOB client's create-then-derive 400 is its normal sign-in, not an error", auth.endpoints[0] === 'POST /auth/api-key' && clobRow?.daily.at(-1)?.errors === 0, JSON.stringify(clobRow?.daily));
  check('the Alchemy usage call keeps its path', meter.tagUrl('https://admin-api.alchemy.com/v1/usage/summary', 'GET')?.endpoints[0] === 'GET /v1/usage/summary');
  check(
    'Data API v2 routes stay apart, not all "GET /v2"',
    meter.tagUrl('https://data-api.polymarket.com/v2/trades?user=0xw', 'GET')?.endpoints[0] === 'GET /v2/trades' &&
      meter.tagUrl('https://data-api.polymarket.com/v2/positions?user=0xw', 'GET')?.endpoints[0] === 'GET /v2/positions',
  );

  meter.finish(tg!, 120, 200);
  meter.finish(gamma!, 80, 429);
  meter.finish(gamma!, 40, 0, Object.assign(new Error(`connect failed https://x/${KEY}`), { cause: { code: 'ECONNRESET' } }));
  meter.event('polynode', 2, 1500, 'messages');
  let snap = meter.snapshot();
  const svc = (id: string) => snap.services.find((s) => s.id === id);
  const g = svc('gamma')?.daily.at(-1);
  check('errors and 429s are counted apart', g?.calls === 2 && g.errors === 2 && g.limited === 1 && g.ms === 120, JSON.stringify(g));
  check('the last error names the endpoint and a short reason', svc('gamma')?.live.lastError === 'GET /markets · ECONNRESET', svc('gamma')?.live.lastError);
  check('stream bytes are counted (polynode bills on them)', svc('polynode')?.daily.at(-1)?.bytes === 1500 && svc('polynode')?.daily.at(-1)?.events === 2);
  check('configured feeds are listed before their first call', Boolean(svc('rpc1')) && Boolean(svc('rpc3')) && Boolean(svc('dashboard')));
  check("a plan's allowance comes along", snap.accounts.polynode.allowanceBytes === 250e9);
  check('an Alchemy feed without an access key is listed as unlinked', snap.accounts.alchemy.unlinked.join() === 'POLYGON_RPC_URL,POLYGON_RPC_URL_3');
  // Four feeds, two access keys only (the live .env shape): keyed feeds show CU, the rest stay unlinked.
  const partial = new ApiMeter(() => clock);
  partial.configure(
    { ...cfg, alchemyAccessKeys: { POLYGON_RPC_URL: 'acctA', POLYGON_RPC_URL_4: 'acctD' } } as unknown as Config,
    {
      POLYGON_RPC_URL_2: `wss://polygon-mainnet.g.alchemy.com/v2/${KEY}2`,
      POLYGON_RPC_URL_3: `wss://polygon-mainnet.g.alchemy.com/v2/${KEY}3`,
      POLYGON_RPC_URL_4: `wss://polygon-mainnet.g.alchemy.com/v2/${KEY}4`,
    },
  );
  const partialAccts = partial.snapshot().accounts.alchemy;
  check(
    'only feeds with their own access key are linked; empty slots stay unlinked',
    partialAccts.accounts.map((a) => a.feeds.join('+')).join(' | ') === 'POLYGON_RPC_URL | POLYGON_RPC_URL_4' &&
      partialAccts.unlinked.join() === 'POLYGON_RPC_URL_2,POLYGON_RPC_URL_3',
    JSON.stringify(partialAccts),
  );
  // Four keys on two accounts: feeds 1 and 3 share one, feed 2 has its own (same key set twice on purpose).
  const multi = new ApiMeter(() => clock);
  multi.configure(
    { ...cfg, alchemyAccessKeys: { POLYGON_RPC_URL: 'acctA', POLYGON_RPC_URL_2: 'acctB', POLYGON_RPC_URL_3: 'acctA' } } as unknown as Config,
    { POLYGON_RPC_URL_2: `wss://polygon-mainnet.g.alchemy.com/v2/${KEY}2`, POLYGON_RPC_URL_3: `wss://polygon-mainnet.g.alchemy.com/v2/${KEY}3` },
  );
  const accts = multi.snapshot().accounts.alchemy;
  check(
    'each Alchemy account is read once and says which feeds it holds',
    accts.accounts.map((a) => a.feeds.join('+')).join(' | ') === 'POLYGON_RPC_URL+POLYGON_RPC_URL_3 | POLYGON_RPC_URL_2' && accts.unlinked.length === 0,
    JSON.stringify(accts),
  );
  check('and no access key leaves the meter', !JSON.stringify(accts).includes('acct'));
  check('the free tier is the default allowance', accts.allowanceCu === 30_000_000);

  // The free plan's API has no daily series: the bot keeps each day's last month-to-date read.
  {
    const summary = (cu: number) => new Response(JSON.stringify({ data: { billingPeriod: {}, totals: { monthToDate: { amount: String(cu) } }, freshness: {} } }), { status: 200 });
    const reads = [1000, 1500, 4000];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => summary(reads.shift() ?? 0)) as typeof fetch;
    let t = Date.parse('2026-11-02T23:00:00Z');
    const hist = new ApiMeter(() => t);
    hist.configure({ ...cfg, alchemyAccessKeys: { POLYGON_RPC_URL: 'acctA' } } as unknown as Config, {});
    const read = () => (hist as unknown as { readAlchemy(k: string): Promise<void> }).readAlchemy('acctA');
    await read();
    t += 30 * 60_000; // same UTC day: the later read wins
    await read();
    t += 2 * 3600_000; // next UTC day
    await read();
    globalThis.fetch = realFetch;
    const h = hist.snapshot().accounts.alchemy.accounts[0]?.history ?? [];
    check('each UTC day keeps its last month-to-date read', JSON.stringify(h) === JSON.stringify([{ day: '2026-11-02', cu: 1500 }, { day: '2026-11-03', cu: 4000 }]), JSON.stringify(h));
    const histMeta = new Map<string, string>();
    hist.attach({ getMeta: (k: string) => histMeta.get(k), setMeta: (k: string, v: string) => void histMeta.set(k, v) } as unknown as Store);
    hist.stop();
    const reloaded = new ApiMeter(() => t);
    reloaded.configure({ ...cfg, alchemyAccessKeys: { POLYGON_RPC_URL: 'acctA' } } as unknown as Config, {});
    reloaded.attach({ getMeta: (k: string) => histMeta.get(k), setMeta: () => {} } as unknown as Store);
    reloaded.stop();
    check('and the history survives a restart', reloaded.snapshot().accounts.alchemy.accounts[0]?.history.length === 2);
    const kept = reloaded.snapshot().accounts.alchemy.accounts[0]?.summary;
    check('so does the last summary, until the first read after boot', kept?.ok === true && kept.monthToDate?.cu === 4000, JSON.stringify(kept));
    // A refusal is not carried over: the next boot reads the key again before saying anything.
    globalThis.fetch = (async () => new Response('{}', { status: 401 })) as typeof fetch;
    await (reloaded as unknown as { readAlchemy(k: string): Promise<void> }).readAlchemy('acctA');
    globalThis.fetch = realFetch;
    const refusedMeta = new Map<string, string>();
    reloaded.attach({ getMeta: () => undefined, setMeta: (k: string, v: string) => void refusedMeta.set(k, v) } as unknown as Store);
    reloaded.stop();
    check('a refused read replaces the kept summary and is not saved', JSON.stringify(JSON.parse(refusedMeta.get('api_usage') ?? '{}').alchemyLast) === '{}', refusedMeta.get('api_usage')?.slice(-80));
    check('no access key is saved with it', ![...histMeta.values()].some((v) => v.includes('acctA')));
  }
  // The usage API allows 500 reads a month per account: at 15-min reads every account
  // spent them by 2026-11-08 and each 429 blanked its card. Now: 2 h, and a 429 waits.
  {
    let t = Date.parse('2026-11-11T07:00:00Z');
    const acctCfg = { ...cfg, alchemyAccessKeys: { POLYGON_RPC_URL: 'acctA' } } as unknown as Config;
    const ok = () => new Response(JSON.stringify({ data: { billingPeriod: {}, totals: { monthToDate: { amount: '3000' } }, freshness: {} } }), { status: 200 });
    const spent = () =>
      new Response(JSON.stringify({ error: { message: 'Monthly API request limit reached.', context: { resetAt: '2026-12-01T00:00:00.000Z' } } }), {
        status: 429,
        headers: { 'ratelimit-reset': '1700565' },
      });
    let answer = ok;
    let reads = 0;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      reads++;
      return answer();
    }) as typeof fetch;
    const settle = () => new Promise((r) => setTimeout(r, 20));
    const poll = async (m: ApiMeter) => {
      (m as unknown as { pollAlchemy(): void }).pollAlchemy();
      await settle();
    };
    const lim = new ApiMeter(() => t);
    lim.configure(acctCfg, {});
    await poll(lim);
    t += 30 * 60_000;
    await poll(lim);
    check('the usage API is read once per 2 h, not on every tick', reads === 1, String(reads));
    answer = spent;
    t += 2 * 3600_000;
    await poll(lim);
    const acct = () => lim.snapshot().accounts.alchemy.accounts[0];
    check('a spent monthly limit keeps the last figures', acct()?.summary?.ok === true && acct()?.summary?.monthToDate?.cu === 3000, JSON.stringify(acct()?.summary));
    check(
      'and waits for the reset Alchemy names',
      acct()?.limited?.until === Date.parse('2026-12-01T00:00:00Z') && /Monthly API request limit/.test(acct()?.limited?.error ?? ''),
      JSON.stringify(acct()?.limited),
    );
    t += 6 * 3600_000;
    await poll(lim);
    check('no read is spent before the reset', reads === 2, String(reads));
    const limMeta = new Map<string, string>();
    const limStore = { getMeta: (k: string) => limMeta.get(k), setMeta: (k: string, v: string) => void limMeta.set(k, v) } as unknown as Store;
    lim.attach(limStore);
    lim.stop();
    const boot = new ApiMeter(() => t);
    boot.configure(acctCfg, {});
    boot.attach(limStore);
    boot.startAlchemy();
    await settle();
    boot.stop();
    const bootAcct = boot.snapshot().accounts.alchemy.accounts[0];
    check(
      'a restart neither reads nor forgets the limit or the figures',
      reads === 2 && bootAcct?.limited?.until === Date.parse('2026-12-01T00:00:00Z') && bootAcct.summary?.monthToDate?.cu === 3000,
      `${reads} ${JSON.stringify(bootAcct)}`,
    );
    answer = ok;
    t = Date.parse('2026-12-01T00:05:00Z');
    await poll(boot);
    check('the first read after the reset clears it', reads === 3 && boot.snapshot().accounts.alchemy.accounts[0]?.limited === null, String(reads));
    globalThis.fetch = realFetch;
    const now = Date.parse('2026-11-11T07:00:00Z');
    check('without a resetAt the ratelimit-reset header (seconds) is used', limitResetOf(undefined, '3600', now) === now + 3_600_000);
    check('a reset date past next month is capped', limitResetOf('2027-06-01T00:00:00Z', null, now) === now + 32 * 86_400_000);
  }
  const wire = JSON.stringify(snap);
  check('no RPC key, bot token or URL ever leaves the meter', !wire.includes(KEY) && !wire.includes('AAHsecret') && !wire.includes('/v2/'), wire.slice(0, 200));

  clock += 86_400_000;
  meter.finish(tg!, 100, 200);
  snap = meter.snapshot();
  check('a new day starts a new bucket', svc('telegram')?.daily.length === 2 && svc('telegram')?.daily.at(-1)?.calls === 1);

  const meta = new Map<string, string>();
  const fakeStore = { getMeta: (k: string) => meta.get(k), setMeta: (k: string, v: string) => void meta.set(k, v) } as unknown as Store;
  meter.attach(fakeStore);
  meter.stop();
  const again = new ApiMeter(() => clock);
  again.configure(cfg, {});
  again.finish(again.tagUrl('https://gamma-api.polymarket.com/events', 'GET')!, 10, 200);
  again.attach(fakeStore);
  again.stop();
  const g2 = again.snapshot().services.find((s) => s.id === 'gamma');
  check('a restart keeps the counts and adds what came before it', g2?.daily.reduce((a, d) => a + d.calls, 0) === 3, JSON.stringify(g2?.daily));

  const alchemy = parseAlchemySummary(
    {
      data: {
        billingPeriod: { startTime: '2026-11-01T00:00:00Z', endTime: '2026-12-01T00:00:00Z' },
        totals: {
          last30Days: { amount: '9000000', unit: 'ALCHEMY_COMPUTE_UNIT' },
          last7Days: { amount: '2000000', unit: 'ALCHEMY_COMPUTE_UNIT' },
          monthToDate: { amount: '600000', unit: 'ALCHEMY_COMPUTE_UNIT', usd: '0.27' },
        },
        usageLimit: { unit: 'CU', limit: '30000000', used: '600000', remaining: '29400000', percentUsed: 2 },
        freshness: { dataThrough: '2026-11-02T09:59:00Z', containsPartialToday: true, updateCadence: 'minute' },
      },
    },
    clock,
  );
  check("Alchemy's summary is read: month to date, limit", alchemy.ok && alchemy.monthToDate?.cu === 600000 && alchemy.monthToDate.usd === 0.27 && alchemy.limit?.percentUsed === 2);
  check('an unexpected Alchemy reply is an error, not zeros', !parseAlchemySummary({ nope: 1 }, clock).ok);

  // The fetch wrapper: counted, and the response handed back untouched.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{"ok":true}', { status: 200 })) as typeof fetch;
  const viaFetch = new ApiMeter(() => clock);
  installFetchMeter(viaFetch);
  const res = await fetch('https://clob.polymarket.com/book?token_id=1');
  check('a metered fetch returns the same response', res.status === 200 && ((await res.json()) as { ok?: boolean }).ok === true);
  check('and counts it', viaFetch.snapshot().services.find((s) => s.id === 'clob')?.daily.at(-1)?.calls === 1);
  globalThis.fetch = realFetch;

  // polynode: the watcher reports its own connection and payload bytes.
  apiMeter.configure(cfg, {});
  const before = apiMeter.snapshot().services.find((s) => s.id === 'polynode')?.daily.at(-1)?.bytes ?? 0;
  const listeners = new Map<string, Array<(ev: { data?: unknown }) => void>>();
  const socket: PolynodeSocket = {
    readyState: 0,
    addEventListener: (type: string, l: (ev: { data?: unknown }) => void) => void listeners.set(type, [...(listeners.get(type) ?? []), l]),
    send: () => {},
    close: () => {},
  } as unknown as PolynodeSocket;
  const pnw = new PolynodeWatcher('k', [WALLET_A], () => {}, { createSocket: () => socket, connectTimeoutMs: 60_000 });
  pnw.start();
  (socket as { readyState: number }).readyState = 1;
  for (const l of listeners.get('open') ?? []) l({});
  for (const l of listeners.get('message') ?? []) l({ data: '{"type":"subscribed","note":"é"}' });
  const pnRow = apiMeter.snapshot().services.find((s) => s.id === 'polynode');
  check("polynode's payload is metered in UTF-8 bytes", (pnRow?.daily.at(-1)?.bytes ?? 0) - before === Buffer.byteLength('{"type":"subscribed","note":"é"}'), JSON.stringify(pnRow?.daily.at(-1)));
  check('and its socket shows as connected', pnRow?.live.connected === true && pnRow.live.wallets === 1);
  pnw.stop();
  check('stopping it shows it down', apiMeter.snapshot().services.find((s) => s.id === 'polynode')?.live.connected === false);

  // /status API line: short, problems only, never a wall of per-service figures.
  const statusMeter = new ApiMeter(() => clock);
  check('status with no meters yet', apiHealthLine(clock, statusMeter.snapshot()) === 'no meters yet');
  statusMeter.call('gamma', '/events', { ok: true });
  statusMeter.call('data', '/trades', { ok: true });
  statusMeter.call('clob', '/book', { ok: true });
  statusMeter.call('telegram', '/sendMessage', { ok: true });
  check('status all ok when every service is fine', apiHealthLine(clock, statusMeter.snapshot()) === 'all ok');
  statusMeter.call('data', '/trades', { ok: false, status: 500 });
  check(
    'status names only the failing service',
    apiHealthLine(clock, statusMeter.snapshot()) === 'Data ⚠️ · 3 ok',
  );
  statusMeter.configure({ ...cfg, dashboardUrl: 'http://127.0.0.1:3500' } as Config, {});
  statusMeter.setConnected('dashboard', false);
  check(
    'status marks a disconnected dashboard',
    apiHealthLine(clock, statusMeter.snapshot()).includes('Dashboard ❌'),
  );
}

// ── Data API v2 (dataapi.ts): v1 retired 2026-11-02 with 410 Gone ──

console.log('\nData API v2');
{
  const v2Trade: V2Trade = {
    proxy_wallet: '0xabc0000000000000000000000000000000000001',
    side: 'BUY',
    token_id: '777',
    condition_id: '0xcond',
    size: 32.654162,
    price: 0.4469999873,
    timestamp: 1793678451,
    title: 'LoL: A vs B',
    slug: 'lol-a-b',
    event_slug: 'lol-a-b-2026-11-03',
    outcome: 'A',
    outcome_index: 0,
    name: 'n',
    pseudonym: 'p',
    transaction_hash: '0xTX',
  };
  const t = fromV2Trade(v2Trade);
  check(
    'a v2 trade maps onto the v1 RawTrade fields',
    t.asset === '777' && t.conditionId === '0xcond' && t.eventSlug === 'lol-a-b-2026-11-03' && t.outcomeIndex === 0 && t.transactionHash === '0xTX' && t.proxyWallet === v2Trade.proxy_wallet,
    JSON.stringify(t),
  );
  check(
    "and keeps the chain feed's fill key, so a fill both feeds saw is alerted once",
    restFillKey(t) === fillKey('0xtx', v2Trade.proxy_wallet.toUpperCase(), '777', 'BUY', 32.654162),
  );
  check('an unlabelled outcome reads 999, as v1 sent it', fromV2Trade({ ...v2Trade, outcome_index: undefined }).outcomeIndex === 999);

  const p = fromV2Position({
    proxy_wallet: '0xw', token_id: '9', condition_id: '0xc', current_size: 10, total_size: 25, avg_price: 0.4,
    current_price: 0, current_value: 0, entry_cost_usdc: 4, unrealized_pnl: -4, realized_pnl: 1.5, percent_pnl: -100,
    percent_realized_pnl: -100, redeemable: true, status: 'REDEEMABLE', end_date: '2026-10-30', last_event_at: 1793325427,
  });
  check(
    "a v2 position's current_size is the holding and total_size what was ever bought",
    p.size === 10 && p.totalBought === 25 && p.initialValue === 4 && p.cashPnl === -4 && p.realizedPnl === 1.5 && p.redeemable && p.asset === '9',
    JSON.stringify(p),
  );
  check('and carries its end date and last event', p.endDate === '2026-10-30' && p.lastEventAt === 1793325427);

  const throws = (body: unknown): boolean => {
    try {
      v2Rows(body, 'x');
      return false;
    } catch {
      return true;
    }
  };
  check('a v1-shaped bare array is refused, never read as "no rows"', throws([{ asset: '1' }]));
  check('so is an error body', throws({ error: 'Data API v1 has been retired' }));
  check('data: null is a documented miss: no rows, no next page', v2Rows({ data: null }, 'x').rows.length === 0 && v2Rows({ data: null }, 'x').next === null);
  check(
    'next_cursor is the next page; null ends the walk',
    v2Rows({ data: [], pagination: { next_cursor: 'c1' } }, 'x').next === 'c1' && v2Rows({ data: [], pagination: { next_cursor: null } }, 'x').next === null,
  );
  const url = new URL(v2Url('trades', { user: '0xw', limit: 100, taker_only: false, cursor: undefined, offset: undefined }));
  check(
    'a v2 URL leaves unset parameters out (v2 answers 400 to any offset, 0 included)',
    url.pathname === '/v2/trades' && !url.searchParams.has('cursor') && !url.searchParams.has('offset') && url.searchParams.get('taker_only') === 'false',
    url.toString(),
  );

  // The walk: follows the cursor, sends the filters again with it, maps each page.
  const pages: Record<string, { data: Array<{ ts: number }>; pagination: { next_cursor: string | null } }> = {
    '': { data: [{ ts: 30 }, { ts: 29 }], pagination: { next_cursor: 'A' } },
    A: { data: [{ ts: 20 }, { ts: 19 }], pagination: { next_cursor: 'B' } },
    B: { data: [{ ts: 10 }], pagination: { next_cursor: null } },
  };
  const asked: URL[] = [];
  const get = async (u: string) => {
    const parsed = new URL(u);
    asked.push(parsed);
    return pages[parsed.searchParams.get('cursor') ?? ''];
  };
  const all = await v2Walk<{ ts: number }, number>(get, 'trades', { user: '0xw' }, { maxPages: 10, map: (r) => r.ts });
  check('a walk reads every page to the end', all.exhausted && all.rows.join(',') === '30,29,20,19,10', JSON.stringify(all));
  check('and sends the filters again with each cursor', asked.every((u) => u.searchParams.get('user') === '0xw') && asked[2]?.searchParams.get('cursor') === 'B');
  asked.length = 0;
  const cut = await v2Walk<{ ts: number }>(get, 'trades', { user: '0xw' }, { maxPages: 10, stop: (page) => (page.at(-1)?.ts ?? 0) < 30 });
  check('a walk stops once a page reaches back past the window', !cut.exhausted && cut.rows.length === 2 && asked.length === 1);
  const capped = await v2Walk<{ ts: number }>(get, 'trades', { user: '0xw' }, { maxPages: 2 });
  check('and a page cap is reported as not exhausted', !capped.exhausted && capped.rows.length === 4);

  // The bot's fetchers, against a stubbed fetch.
  const realFetch = globalThis.fetch;
  const urls: URL[] = [];
  let reply: (u: URL) => unknown = () => ({ data: [v2Trade], pagination: { next_cursor: 'N' } });
  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    urls.push(u);
    return new Response(JSON.stringify(reply(u)), { status: 200 });
  }) as typeof fetch;
  try {
    const page = await fetchTradesPage('0xw', 100);
    const first = urls.at(-1)!;
    check(
      "the alert poller reads v2 trades with resting fills included (taker_only=false)",
      first.pathname === '/v2/trades' && first.searchParams.get('taker_only') === 'false' && !first.searchParams.has('offset') && first.searchParams.has('_'),
      first.toString(),
    );
    check('and gets RawTrade rows and the next cursor', page.rows[0]?.asset === '777' && page.next === 'N');
    await fetchTradesPage('0xw', 100, 'N');
    check('a cursor page carries the cursor and no cache-buster', urls.at(-1)!.searchParams.get('cursor') === 'N' && !urls.at(-1)!.searchParams.has('_'));

    urls.length = 0;
    const posRow = { proxy_wallet: '0xw', token_id: '9', condition_id: '0xc', current_size: 3 };
    reply = (u) => ({ data: [posRow], pagination: { next_cursor: u.searchParams.get('cursor') ? null : 'P2' } });
    const held = await fetchPositions('0xw', '0xc');
    check(
      'positions follow the cursor (v1 silently stopped at 500) and narrow by condition',
      held.length === 2 && urls.length === 2 && urls[0]!.pathname === '/v2/positions' && urls[0]!.searchParams.get('condition') === '0xc' && !urls[0]!.searchParams.has('market'),
      urls.map((u) => u.toString()).join(' '),
    );
    reply = () => ({ data: [posRow], pagination: { next_cursor: 'again' } });
    let threw = false;
    try {
      await fetchPositions('0xw');
    } catch {
      threw = true;
    }
    check('a position list past the page cap throws rather than reading as "sold"', threw);
    reply = () => [{ asset: '9', size: 3 }];
    threw = false;
    try {
      await fetchPositions('0xw');
    } catch (err) {
      threw = err instanceof PolymarketApiError;
    }
    check('a v1-shaped body throws PolymarketApiError, which the holdings sync skips on', threw);
    reply = () => ({ data: [{ type: 'REDEEM', condition_id: '0xC', token_id: '9', size: 1, usdc_size: 1, timestamp: 5 }] });
    const redeems = await fetchRedeems('0xw');
    check('redeems come from v2 activity, mapped', redeems[0]?.conditionId === '0xC' && urls.at(-1)!.pathname === '/v2/activity' && urls.at(-1)!.searchParams.get('type') === 'REDEEM');
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── screening cache: one growing history per wallet (history-cache.ts) ──

console.log('\nScreening history cache');
{
  const H = 3_600_000;
  const now = Date.parse('2026-11-03T12:00:00Z');
  const nowS = Math.floor(now / 1000);
  const row = (ts: number, tx: string, price = 0.447) => ({ transactionHash: tx, asset: 'A', side: 'BUY', size: 10, price, timestamp: ts });
  const since30 = nowS - 30 * 86_400;
  const cache = { trades: [row(nowS - 8 * H / 1000, '0xB'), row(nowS - 10 * 86_400, '0xA')], fetchedAt: now - 8 * H, fromSec: nowS - 31 * 86_400, complete: false };

  check('no history yet: read the window in full', historyPlan(null, since30, now) === 'full');
  check('a history read 2 h ago is used as it stands (the 6-hour rule)', historyPlan({ ...cache, fetchedAt: now - 2 * H }, since30, now) === 'use');
  check('one read 8 h ago is topped up, not read again', historyPlan(cache, since30, now) === 'topup');
  check('a 90-day window past a 31-day history is read in full', historyPlan(cache, nowS - 90 * 86_400, now) === 'full');
  check('a complete history covers any window', historyPlan({ ...cache, complete: true }, nowS - 90 * 86_400, now) === 'topup');
  check('a top-up starts an hour before the newest trade on record', topupStart(cache) === nowS - 8 * 3600 - TOPUP_OVERLAP_S);

  // The overlap brings 0xB again, its price written another way; 0xC is new.
  const merged = mergeHistory(cache, [row(nowS - 60, '0xC'), row(nowS - 8 * 3600, '0xb', 0.4469999873)], now);
  check(
    'a top-up adds the new fills and counts the overlap once, however a price is written',
    merged.trades.length === 3 && merged.trades.map((t) => t.transactionHash.toLowerCase()).join(',') === '0xc,0xb,0xa' && merged.fetchedAt === now,
    JSON.stringify(merged.trades.map((t) => t.transactionHash)),
  );
  check('a window takes only its part of the history', inWindow(merged, nowS - 86_400).length === 2);
  const old = mergeHistory(
    { ...cache, complete: true, fromSec: nowS - 300 * 86_400, trades: [...cache.trades, row(nowS - 200 * 86_400, '0xOLD')] },
    [],
    now,
  );
  check(
    `fills older than ${HISTORY_KEEP_DAYS} days are dropped, and the history no longer claims the whole life`,
    old.trades.length === 2 && !old.complete && old.fromSec === nowS - HISTORY_KEEP_DAYS * 86_400,
  );

  // Entries per month: span to the read, not to now (bot 1005 on 2026-11-02).
  const oldest = Date.parse('2026-10-21T00:00:00Z');
  check(
    "a new account's span runs to when its history was read",
    Math.abs(historySpanDays(oldest, Date.parse('2026-10-28T00:00:00Z'), 30) - 7) < 1e-9 &&
      historySpanDays(oldest, Date.parse('2026-12-30T00:00:00Z'), 30) === 30,
  );

  // A past moment's data is kept only once that moment is over.
  const kickoff = Date.parse('2026-11-04T10:00:00Z');
  check("a kickoff price read before the kickoff is not final (it is the day's price)", !isFinal(kickoff - H, kickoff));
  check('nor in the minutes just after it', !isFinal(kickoff + 5 * 60_000, kickoff));
  check('read well after it, it is', isFinal(kickoff + 11 * 60_000, kickoff));
}

{
  // The daily backup's names and 7-day retention (src/backup.ts).
  const at = Date.parse('2026-11-04T03:30:00Z');
  const stem = backupStem(at);
  check('a backup is named by its UTC minute', stem === 'poly-backup-2026-11-04_0330', stem);
  check('the name reads back as its time, with or without .7z', backupTime(`${stem}.7z`) === at && backupTime(stem) === at);
  check('other files are not backups', backupTime('notes.7z') === null && backupTime('.partial-poly-backup-2026-11-04_0330.7z') === null);

  // A daily run a minute later each day: after 9 days, keep 7 days.
  const D = 86_400_000;
  const days = Array.from({ length: 9 }, (_, i) => `${backupStem(at - i * D - i * 60_000)}.7z`);
  const now = at + 60_000;
  const gone = expiredBackups([...days, 'README.md'], now, 7);
  check(
    'a backup made 7 days ago is kept as the 7-day copy, the 8-day one goes',
    gone.length === 1 && gone[0] === days[8],
    JSON.stringify(gone),
  );
  check('the newest backup is kept however old it is', expiredBackups([days[8]!], now + 30 * D, 7).length === 0);
}

{
  // Replaying the backup-to-restore gap (src/copy/gap-replay.ts).
  const yes = 'yes';
  const no = 'no';
  const tape = [
    { asset: yes, side: 'SELL', price: 0.4, timestamp: 100 },
    { asset: yes, side: 'BUY', price: 0.55, timestamp: 103 },
    { asset: no, side: 'SELL', price: 0.25, timestamp: 102 },
    { asset: yes, side: 'BUY', price: 0.9, timestamp: 110 },
  ];
  check('copy price is the first taker buy of the outcome after the latency', copyAsk(tape, yes, no, 100, 3) === 0.55);
  check('a sell of the other side is an ask at 1 − p, and it can be first', copyAsk(tape, yes, no, 99, 3) === 0.75);
  check('no trade in the window leaves the price unmeasured', copyAsk(tape, yes, no, 200, 3) === null);
  check('a fill inside the size window adds to the one before it', nextCommitted({ usd: 40, at: 1_000 }, 1_000 + 60_000, 20, 900_000) === 60);
  check('a fill outside the window starts again', nextCommitted({ usd: 40, at: 1_000 }, 1_000 + 900_001, 20, 900_000) === 20);
  check('slippage of exactly the cap is taken', !slipRejects(1, 1) && slipRejects(1.01, 1));
  check('a claim from before the gap blocks the replay; one made after it does not', blocksGap(true, false) && !blocksGap(false, false));
  check('a row this replay already wrote is not written again', blocksGap(false, true));

  const downUntil = Date.parse('2026-11-12T11:36:07Z');
  const grace = 10 * 60_000;
  check(
    'no deferral copies at the fill',
    deferFate({ at: downUntil - 60_000, gameStartMs: downUntil + 3_600_000, deferMs: 0, downUntil, now: downUntil + 60_000, graceMs: grace }).fate === 'immediate',
  );
  check(
    'a kickoff that passed while the feed was down is not bought in-play',
    deferFate({ at: downUntil - 3_600_000, gameStartMs: downUntil - 30 * 60_000, deferMs: 15 * 60_000, downUntil, now: downUntil + 60_000, graceMs: grace }).fate === 'drop',
  );
  check(
    'a window that opened during the downtime is bought then',
    deferFate({ at: downUntil - 3_600_000, gameStartMs: downUntil + 10 * 60_000, deferMs: 20 * 60_000, downUntil, now: downUntil + 60_000, graceMs: grace }).fate === 'buy',
  );
  check(
    'a window that is still in the future is queued',
    deferFate({ at: downUntil - 60_000, gameStartMs: downUntil + 3 * 3_600_000, deferMs: 15 * 60_000, downUntil, now: downUntil + 60_000, graceMs: grace }).fate === 'queue',
  );
  // Frozen bots (feed up, bot off): a running bot would have bought at the
  // window, so a kickoff inside a 2.5-day gap is no reason to drop it.
  const frozen = deferFate({
    at: downUntil - 2 * 86_400_000,
    gameStartMs: downUntil - 86_400_000,
    deferMs: 15 * 60_000,
    downUntil,
    now: downUntil + 60_000,
    graceMs: grace,
    feedUp: true,
  });
  check('feed up: a window that opened inside the gap is bought then', frozen.fate === 'buy' && frozen.readyAt === downUntil - 86_400_000 - 15 * 60_000);
  check(
    'and the same entry after an outage is still dropped',
    deferFate({ at: downUntil - 2 * 86_400_000, gameStartMs: downUntil - 86_400_000, deferMs: 15 * 60_000, downUntil, now: downUntil + 60_000, graceMs: grace }).fate === 'drop',
  );
  check(
    'feed up: a window after the gap is still queued',
    deferFate({ at: downUntil - 60_000, gameStartMs: downUntil + 3 * 3_600_000, deferMs: 15 * 60_000, downUntil, now: downUntil + 60_000, graceMs: grace, feedUp: true }).fate === 'queue',
  );
  check('--bots parses a list', JSON.stringify([...(parseBotList('1070, 1071,4042') ?? [])]) === '[1070,1071,4042]');
  check('--bots unset replays every bot', parseBotList(undefined) === null);
  let badBots = false;
  try {
    parseBotList('1070,abc');
  } catch {
    badBots = true;
  }
  check('--bots refuses a bad id', badBots);
}

{
  // Atomic cache replace (src/fs-atomic.ts): Windows EPERM on rename killed the
  // 2026-11-12 sports review mid-grade. Overwriting an existing file must work.
  const dir = mkdtempSync(join(tmpdir(), 'poly-atomic-'));
  try {
    const file = join(dir, 'cslip.json');
    writeFileAtomic(file, '{"n":1}');
    check('atomic write creates the file', readFileSync(file, 'utf8') === '{"n":1}');
    check('and leaves no .tmp behind', !existsSync(`${file}.tmp`));
    writeFileAtomic(file, '{"n":2}');
    check('atomic write replaces an existing file', readFileSync(file, 'utf8') === '{"n":2}');
    writeFileSync(`${file}.tmp`, '{"n":3}');
    renameReplace(`${file}.tmp`, file);
    check('renameReplace overwrites the destination', readFileSync(file, 'utf8') === '{"n":3}' && !existsSync(`${file}.tmp`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── copied exits, simulated (exit-sim.ts, analyze-targets --exits) ──
{
  // Evidence for copying sells must size them as copier.ts exit() does, or the
  // comparison with holding grades a bot that does not exist.
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  const noSlip = () => 0;
  const sell = (o: Partial<TheirSell>): TheirSell => ({
    at: 2_000, price: 0.7, shares: 100, heldBefore: 100, taker: true, inPlay: false, conditionId: 'c', tokenId: 't', ...o,
  });
  const copy = { settle: 1, fee: 0.05, boughtAt: 1_000 };
  // $1 at 50c, fee out of the shares: 1.95 shares, +$0.95 at settlement.
  check('no sells = held to resolution', near(exitProfit(copy, 0.5, [], 'all', noSlip).profit, 0.95));
  // Full exit at 70c on a loser: 1.95 x 0.7 less the fee 1.95 x 0.05 x 0.7 x 0.3.
  const full = exitProfit({ ...copy, settle: 0 }, 0.5, [sell({})], 'all', noSlip);
  check('a full exit sells every share at their price less the fee', near(full.profit, 1.95 * 0.7 - 1.95 * 0.05 * 0.21 - 1) && full.sold);
  check('the exit slip comes off the price', near(exitProfit({ ...copy, settle: 0 }, 0.5, [sell({})], 'all', () => 2).profit, 1.95 * 0.68 - 1.95 * 0.05 * 0.68 * 0.32 - 1));
  check('a sell under 10% of their holding is noise', near(exitProfit(copy, 0.5, [sell({ shares: 5 })], 'all', noSlip).profit, 0.95));
  check('a sell before our buy is not copied', near(exitProfit(copy, 0.5, [sell({ at: 500 })], 'all', noSlip).profit, 0.95));
  // At 20c: 4.8 shares; they sell half at 40c, we sell 2.4 and hold 2.4 to a win.
  const half = sell({ shares: 50, price: 0.4 });
  check('a partial exit sells the same share of ours', near(exitProfit(copy, 0.2, [half], 'all', noSlip).profit, 2.4 * 0.4 - 2.4 * 0.05 * 0.24 + 2.4 - 1));
  check('...but not under the full-exit rule, where they still hold', near(exitProfit(copy, 0.2, [half], 'full', noSlip).profit, 3.8));
  check('a remainder under 1 share goes with the sale', near(exitProfit({ ...copy, settle: 0 }, 0.5, [sell({ shares: 50 })], 'all', noSlip).profit, 1.95 * 0.7 - 1.95 * 0.05 * 0.21 - 1));
  check('the pregame rule holds through an in-play sell', near(exitProfit(copy, 0.5, [sell({ inPlay: true })], 'pregame', noSlip).profit, 0.95));
  check('...and copies one before kickoff', !near(exitProfit(copy, 0.5, [sell({})], 'pregame', noSlip).profit, 0.95));

  const fill = (side: 'BUY' | 'SELL', shares: number, price: number, at: number) => ({ tokenId: 't', conditionId: 'c', side, price, shares, at, taker: true });
  const sells = theirSells(
    [fill('BUY', 100, 0.5, 1_000), fill('SELL', 30, 0.6, 5_100), fill('SELL', 20, 0.5, 5_900), fill('SELL', 50, 0.8, 9_000)],
    new Set(['t']),
    () => 8_000,
  ).get('t') ?? [];
  check('fills of one sell in the same second merge into one', sells.length === 2 && near(sells[0]!.shares, 50) && near(sells[0]!.price, 0.56));
  check('each sell knows what they held before it', near(sells[0]!.heldBefore, 100) && near(sells[1]!.heldBefore, 50));
  check('a sell after kickoff is in play', !sells[0]!.inPlay && sells[1]!.inPlay);
}

// ── stale snipes (stale-snipe.ts, analyze-targets --drop-stale-snipes) ──
{
  // Until 2026-11-16 only unmeasured in-play entries under 20c were dropped;
  // 0xb595's 20-90c ones carried a passing sports grade its measured entries
  // (-3.3%) did not support. Any price now. Until 2026-11-19 pre-match
  // unmeasured entries kept the median slip; review-v2 drops those too.
  check('an unmeasured in-play entry at 85c is a stale snipe', isStaleSnipe({ inPlay: true, deferAt: 0, copySlip: null }));
  check('a measured in-play entry is not', !isStaleSnipe({ inPlay: true, deferAt: 0, copySlip: 1.5 }));
  check('an unmeasured pre-match entry is also dropped (no price the grade saw)', isStaleSnipe({ inPlay: false, deferAt: 0, copySlip: null }));
  check('a deferred entry is not (priced near kickoff, not on the post-fill tape)', !isStaleSnipe({ inPlay: true, deferAt: 1_000, copySlip: null }));
  check('an entry never measured (no --copy-slip) is not', !isStaleSnipe({ inPlay: true, deferAt: 0 }));
  // Until 2026-11-18 only sports grades dropped them; esports grades still
  // counted them filled (PROFIT-SYSTEM-ANALYSIS-2026-11-18, B1).
  check('an esports grade drops stale snipes', gradeFlags(['esports']).includes('--drop-stale-snipes'));
  check('an esports grade holds out the last week', gradeFlags(['esports']).includes(`--holdout-days=${REVIEW_RULE.holdoutDays}`));
  check('an esports grade keeps the flat fee', !gradeFlags(['esports']).includes('--fee=market'));
  check('a sports grade drops them and pays each market\'s fee', ['--fee=market', '--drop-stale-snipes'].every((f) => gradeFlags(['sports']).includes(f)));
  check('an esports+sports grade pays each market\'s fee', gradeFlags(['esports', 'sports']).includes('--fee=market'));
}

// ── market end for MAX_DAYS_TO_END (market-end.ts, copier + analyze-targets) ──
{
  // Gamma ends tennis / cricket / KBL match markets 7 days after kickoff; read
  // as is, a 3-day limit skipped them as outrights (261 signals, 11-06..11-16).
  const DAY = 86_400_000, K = Date.UTC(2026, 10, 16, 9);
  const tennis = { endMs: K + 7 * DAY, gameStartMs: K, sportsMarketType: 'moneyline', eventTitle: 'Helsinki: Luka Mikrut vs Michael Agwi' };
  check('a tennis match ends a day after kickoff, not at its 7-day placeholder', expectedEndMs(tennis) === K + DAY);
  check('an esports match keeps its own sooner end', expectedEndMs({ ...tennis, endMs: K + 6 * 3_600_000 }) === K + 6 * 3_600_000);
  check('an outright (no sportsMarketType) keeps its endDate', expectedEndMs({ endMs: K + 290 * DAY, gameStartMs: K, sportsMarketType: '' }) === K + 290 * DAY);
  check('a market with no kickoff keeps its endDate', expectedEndMs({ endMs: K + 40 * DAY, gameStartMs: 0, sportsMarketType: 'moneyline' }) === K + 40 * DAY);
  check('an outright with no endDate stays unknown (skipped)', expectedEndMs({ endMs: 0, gameStartMs: 0 }) === 0);
  check('a game market with no endDate ends a day after kickoff', expectedEndMs({ endMs: 0, gameStartMs: K, sportsMarketType: 'moneyline' }) === K + DAY);
  // A Test match really runs for days: still beyond a 3-day limit.
  check('a Test match holds five days', expectedEndMs({ ...tennis, eventTitle: 'Test Match: South Africa vs Bangladesh' }) === K + 5 * DAY);
  check('first-class cricket holds five days', expectedEndMs({ ...tennis, eventTitle: 'Sheffield Shield: Victoria vs Queensland' }) === K + 5 * DAY);
  check('T20 cricket is a one-day match', expectedEndMs({ ...tennis, eventTitle: 'T20 Series Afghanistan vs Sri Lanka: AFG vs SL' }) === K + DAY);
}

// ── weather ladders' settlement rule (weather.ts, weather-backtest) ──
{
  // The examples are the markets' own rules text (read 2026-11-17).
  check('°F: 18.3°C counts as 65°F', qualifyingValue(18.3, 'F') === 65);
  check('°F: 17.8°C counts as 64°F', qualifyingValue(17.8, 'F') === 64);
  check('°F: 19°C counts as 66°F', qualifyingValue(19, 'F') === 66);
  check('°F: −22.5°C is exactly −8.5°F and counts as −8°F (half rounds up)', qualifyingValue(-22.5, 'F') === -8);
  check('°C: 13.9 → 14, 17.4 → 17, 16.5 → 17', qualifyingValue(13.9, 'C') === 14 && qualifyingValue(17.4, 'C') === 17 && qualifyingValue(16.5, 'C') === 17);
  check('°C: −1.7 → −2, −8.5 → −8', qualifyingValue(-1.7, 'C') === -2 && qualifyingValue(-8.5, 'C') === -8);

  const tg = metarTemperature('METAR KLGA 150051Z 29010G21KT 10SM FEW030 07/01 A2987 RMK AO2 SLP115 T01390133 $');
  check('a T-group remark gives tenths (T01390133 = 13.9°C)', tg?.celsius === 13.9 && tg.tenths === true);
  check('T10171022 is −1.7°C', metarTemperature('METAR KLGA 150051Z 07/01 A2987 RMK AO2 T10171022')?.celsius === -1.7);
  check('no T-group: the body 18/12 is 18°C', metarTemperature('METAR EGLC 151220Z 24008KT 9999 FEW030 18/12 Q1012')?.celsius === 18);
  check('no T-group: M11/M17 is −11°C', metarTemperature('METAR UUEE 151200Z 00000MPS CAVOK M11/M17 Q1030 NOSIG')?.celsius === -11);
  check('visibility 1/2SM is not read as a temperature', metarTemperature('METAR KXYZ 151200Z 1/2SM FG RMK AO2') === null);
  check('a SPECI does not count', !isRoutineMetar('SPECI KLGA 151212Z 10SM 08/01 RMK T00830006', 'SPECI') && !isRoutineMetar('SPECI KLGA 151212Z 08/01'));
  check('a routine METAR counts', isRoutineMetar('METAR KLGA 151251Z 08/01', 'METAR') && isRoutineMetar('KLGA 151251Z 08/01'));

  const below = parseBucket('39°F or below');
  const pair = parseBucket('40-41°F');
  const above = parseBucket('58°F or higher');
  const single = parseBucket('2°C');
  check('bucket titles parse', below?.hi === 39 && below.lo === -Infinity && pair?.lo === 40 && pair.hi === 41 && above?.lo === 58 && above.hi === Infinity && single?.lo === 2 && single.unit === 'C');
  check('negative ranges parse', parseBucket('-3--2°F')?.lo === -3 && parseBucket('−3°C or below')?.hi === -3);
  check('an unknown title shape is refused, not misread', parseBucket('Above 40°F') === null && parseBucket('41-40°F') === null);
  check('a bucket holds its whole values', bucketHolds(pair!, 41) && !bucketHolds(pair!, 42) && bucketHolds(below!, -10));

  const ladder = [below!, pair!, ...[42, 44, 46, 48, 50, 52, 54, 56].map((v) => parseBucket(`${v}-${v + 1}°F`)!), above!];
  const sum = ladder.reduce((a, b) => a + bucketProbability(b, 10, 2), 0);
  check('a contiguous ladder\'s probabilities sum to 1', Math.abs(sum - 1) < 1e-6, sum.toFixed(8));
  // 50-51°F holds 49.5 ≤ F < 51.5, i.e. 9.722..10.833°C: centred on 10.28°C it is the likeliest bucket.
  const p50 = bucketProbability(parseBucket('50-51°F')!, 10.28, 1);
  check('the bucket around the forecast is the likeliest', ladder.every((b) => bucketProbability(b, 10.28, 1) <= p50 + 1e-12));
  // A high of 11.1°C already reported (52°F) rules out every bucket under 52-53°F.
  const given = ladder.map((b) => bucketProbabilityGiven(b, 10, 2, 11.1));
  // ladder: ≤39, 40-41, 42-43 … 50-51 (index 6), 52-53 (7), 54-55, 56-57, ≥58.
  check('a bucket under the high already seen gets nothing', given.slice(0, 7).every((p) => p === 0) && given[7]! > 0, given.map((p) => p.toFixed(3)).join(' '));
  check('the ladder still sums to 1 given what is seen', Math.abs(given.reduce((a, p) => a + p, 0) - 1) < 1e-6);
  const beyond = ladder.map((b) => bucketProbabilityGiven(b, 0, 0.5, 11.1));
  check('a forecast left far behind the reports settles where the day stands', beyond[7] === 1 && beyond.reduce((a, p) => a + p, 0) === 1);

  // "Converted to the station's local time (including any daylight-saving shift in effect)."
  check('8:00 New York is 12:00Z before the DST end and 13:00Z on it', localToUtcMs('2026-10-31', 8, 'America/New_York') === Date.UTC(2026, 9, 31, 12) && localToUtcMs('2026-11-01', 8, 'America/New_York') === Date.UTC(2026, 10, 1, 13));
  check('a report at 03:30Z on 11-16 counts toward 11-15 in New York', wxLocalDate(Date.UTC(2026, 10, 16, 3, 30), 'America/New_York') === '2026-11-15');
  check('dates move across a month end', wxAddDays('2026-10-31', 1) === '2026-11-01' && wxAddDays('2026-11-01', -1) === '2026-10-31');
}

// ── target P&L by category (target-pnl.ts, dashboard target cards) ──
console.log('\ntarget P&L history');
{
  // The card's chart was Polymarket's whole-wallet series: lemickeyfries read
  // +$7,956 all-time on an esports card whose esports P&L was -$470.
  const { TargetPnlSync, positionPnl } = await import('../target-pnl.js');
  const { eventInfoFromGamma } = await import('../markets.js');
  const { TARGET_PNL_CURSOR_KEY } = await import('../dashboard.js');
  type Pos = import('../dataapi.js').V2Position;
  type Ev = import('../types.js').GammaEvent;

  const lost = { realized_pnl: -26.64, unrealized_pnl: -1332, total_pnl: -1358.64 } as Pos;
  check('a settled loser still held counts its stake, not just its fee', positionPnl(lost) === -1358.64);
  check('without total_pnl, realised + unrealised', positionPnl({ realized_pnl: -1, unrealized_pnl: -9 } as Pos) === -10);
  const tagged = (slugs: string[]): Ev => ({ id: '1', slug: 's', title: 't', tags: slugs.map((slug) => ({ slug }) as never) });
  check('the sync classifies as the copier: esports wins over sports', eventInfoFromGamma(cfg, 's', tagged(['sports', 'esports'])).isEsports);
  check('a sports tag alone is sports', eventInfoFromGamma(cfg, 's', tagged(['sports'])).isSport);

  const dir = mkdtempSync(join(tmpdir(), 'polybot-tpnl-'));
  const s = new Store(join(dir, 't.db'));
  const W = '0xaaaa00000000000000000000000000000000000a';
  const DAY = 86_400;
  const T0 = Date.UTC(2026, 10, 10, 12) / 1000; // 2026-11-10 12:00 UTC
  const pos = (token: string, status: string, pnl: number, at: number, event: string, eventId: string, fees = 0): Pos =>
    ({ token_id: token, status, total_pnl: pnl, entry_fees_usdc: fees, last_event_at: at, event_slug: event, event_id: eventId }) as Pos;
  // The bot has already classified the CS2 match; the NBA game and the
  // election are only on Gamma, and Gamma has lost the third event.
  s.putEvent({ slug: 'cs2-a-b', title: 'CS2', isEsports: true, isSport: false, isWeather: false, disciplines: ['cs2'] });
  let closed: Pos[] = [
    pos('t1', 'CLOSED', 10, T0, 'cs2-a-b', 'e1', 0.5),
    pos('t2', 'CLOSED', -4, T0 + 60, 'nba-x-y', 'e2'),
    pos('t3', 'CLOSED', 7, T0 - DAY, 'senate-2026', 'e3'),
    pos('t4', 'CLOSED', 3, T0 - DAY, 'gone-event', 'e4'),
  ];
  let held: Pos[] = [pos('t5', 'REDEEMABLE', -20, T0 + 120, 'cs2-a-b', 'e1')];
  const calls: Array<{ status: string; stopBeforeSec?: number }> = [];
  const asked: string[][] = [];
  const source = {
    positions: async (_w: string, status: 'CLOSED' | 'REDEEMABLE', opts: { stopBeforeSec?: number; maxPages: number }) => {
      calls.push({ status, stopBeforeSec: opts.stopBeforeSec });
      return status === 'CLOSED' ? closed : held;
    },
    events: async (ids: readonly string[]) => {
      asked.push([...ids]);
      return ids.flatMap((id): Ev[] =>
        id === 'e2' ? [{ id, slug: 'nba-x-y', title: 'NBA', tags: [{ slug: 'sports' }] as never }]
        : id === 'e3' ? [{ id, slug: 'senate-2026', title: 'Senate', tags: [{ slug: 'politics' }] as never }]
        : [],
      );
    },
  };
  const sync = new TargetPnlSync(cfg, s, () => [W.toUpperCase()], source);
  const now = (T0 + 3_600) * 1000;
  check('a wallet never synced is due', (await sync.tick(now)) === 1);
  check('its first sync reads both lists whole', calls.length === 2 && calls.every((c) => c.stopBeforeSec === undefined));
  check('only events the cache lacks go to Gamma, in one call', asked.length === 1 && asked[0]!.sort().join() === 'e2,e3,e4');
  check('an event Gamma returns is cached for the copier', s.getEvent('nba-x-y')?.isSport === true);
  check('an event Gamma lacks is not cached as out of scope', s.getEvent('gone-event') === undefined);
  const days = s.targetPnlDaysAfter(0, 100);
  const day = (category: string, d: string) => days.find((r) => r.category === category && r.day === d);
  check('esports day: the closed win and the held loser', day('esports', '2026-11-10')?.pnl === -10 && day('esports', '2026-11-10')?.wins === 1 && day('esports', '2026-11-10')?.losses === 1);
  check('its fees are kept beside', day('esports', '2026-11-10')?.fees === 0.5);
  check('sports and other are their own rows', day('sports', '2026-11-10')?.pnl === -4 && day('other', '2026-11-09')?.pnl === 10);
  check('a wallet synced within the interval is not due', (await sync.tick(now + 60_000)) === 0);

  // An hour on: the held CS2 loser is redeemed (now CLOSED, its last_event_at
  // the redemption two days later), and one new position closed.
  const revBefore = Math.max(...days.map((d) => d.rev));
  closed = [pos('t6', 'CLOSED', 5, T0 + 2 * DAY, 'nba-x-y', 'e2'), pos('t5', 'CLOSED', -20, T0 + 2 * DAY, 'cs2-a-b', 'e1'), ...closed];
  held = [];
  calls.length = 0;
  asked.length = 0;
  await sync.syncWallet(W, now + 3_600_000);
  // The newest CLOSED row of the first read was t2, at T0 + 60.
  check('a top-up stops an hour behind the newest closed position seen', calls[0]?.stopBeforeSec === T0 + 60 - 3_600);
  check('and re-reads held positions 45 days back', calls[1]?.stopBeforeSec === T0 + 3_600 + 3_600 - 45 * DAY);
  check('every event is cached by now: no Gamma call', asked.length === 0);
  const after = s.targetPnlDaysAfter(revBefore, 100);
  check('a redeemed position keeps the day it settled on', after.every((d) => d.day !== '2026-11-12' || d.category !== 'esports'));
  check('only the changed day is re-sent', after.length === 1 && after[0]!.category === 'sports' && after[0]!.day === '2026-11-12' && after[0]!.pnl === 5);

  // The push: rows after the cursor, and a wallet counts as synced only once
  // the dashboard holds all its rows.
  const reporter = new DashboardReporter({ ...cfg, dashboardUrl: 'https://dash.test', dashboardSecret: 's' }, s, {} as CopyRunner);
  const part = reporter.targetPnlPart();
  check('the first push carries every day row', part.days.length === s.targetPnlDaysAfter(0, 1000).length && part.days.every((d) => !('rev' in d)));
  check('the wallet is synced once those land', part.synced.length === 1 && part.synced[0]!.wallet === W);
  s.setMeta(TARGET_PNL_CURSOR_KEY, String(Math.max(...s.targetPnlDaysAfter(0, 1000).map((d) => d.rev))));
  check('nothing new: an empty push part', reporter.targetPnlPart().days.length === 0);
  // A rebuilt dashboard says it holds no wallet: this one is re-sent whole.
  Object.assign(reporter, { dashboardTargetWallets: new Set<string>() });
  const again = reporter.targetPnlPart();
  check('a dashboard that lacks a delivered wallet gets it whole again', again.days.length === s.targetPnlDaysAfter(0, 1000).length && again.synced.length === 1);

  // Dated by market end, not by redemption: 8c0b redeemed 205 old losers at
  // 2026-07-17 13:00 UTC in one batch, which put -$1.32M on that one day.
  const { bookedAt } = await import('../target-pnl.js');
  const redeemed = Date.UTC(2026, 6, 17, 13) / 1000;
  check('a position redeemed months later is booked on its market end day', new Date(bookedAt({ last_event_at: redeemed, end_date: '2026-05-20' })).toISOString().slice(0, 10) === '2026-05-20');
  check('one sold before its market ended keeps its sell time', bookedAt({ last_event_at: Date.UTC(2026, 4, 19, 8) / 1000, end_date: '2026-05-20' }) === Date.UTC(2026, 4, 19, 8));
  check('a placeholder end after the last event leaves the last event', bookedAt({ last_event_at: redeemed, end_date: '2026-07-24' }) === redeemed * 1000);
  check('no end date (1970-01-01, absent) leaves the last event', bookedAt({ last_event_at: redeemed, end_date: '1970-01-01' }) === redeemed * 1000 && bookedAt({ last_event_at: redeemed }) === redeemed * 1000);
  // A whole read re-dates a wallet: the day the positions left goes to zero
  // (and is re-sent), the days they moved to get them.
  {
    const W2 = '0xbbbb00000000000000000000000000000000000b';
    const row = (token: string, at: number) => ({ tokenId: token, eventSlug: 'cs2-a-b', category: 'esports', status: 'CLOSED', pnl: -100, fees: 0, at });
    s.saveTargetPositions(W2, [row('x1', redeemed * 1000), row('x2', redeemed * 1000)], { closedAfter: redeemed, syncedAt: 1 });
    const rev = Math.max(...s.targetPnlDaysAfter(0, 1000).map((d) => d.rev));
    // As the migration leaves it: positions gone, daily totals kept.
    (s as unknown as { db: Database.Database }).db.prepare('DELETE FROM target_positions WHERE wallet = ?').run(W2);
    s.saveTargetPositions(W2, [row('x1', Date.UTC(2026, 4, 20, 23, 59, 59)), row('x2', Date.UTC(2026, 5, 11, 23, 59, 59))], { closedAfter: redeemed, syncedAt: 2 }, true);
    const moved = s.targetPnlDaysAfter(rev, 100).filter((d) => d.wallet === W2);
    check('the redemption day goes to zero', moved.some((d) => d.day === '2026-07-17' && d.pnl === 0 && d.positions === 0));
    check('and each loss lands on its own market day', moved.some((d) => d.day === '2026-05-20' && d.pnl === -100) && moved.some((d) => d.day === '2026-06-11' && d.pnl === -100));
  }

  s.close();
  // The one-time re-dating: a store from before it drops the positions and
  // sync state (every wallet is read whole again) and keeps the daily totals.
  {
    const raw = new Database(join(dir, 't.db'));
    raw.prepare("UPDATE meta SET v = '1' WHERE k = 'target_pnl_dating'").run();
    raw.close();
    const reopened = new Store(join(dir, 't.db'));
    check('the re-dating drops stored positions and sync state', reopened.targetSyncList().length === 0 && reopened.targetSlugCategories(W, ['cs2-a-b']).size === 0);
    check('and keeps the daily totals, for the whole reads to restate', reopened.targetPnlDaysAfter(0, 1000).length > 0);
    reopened.close();
  }
  rmSync(dir, { recursive: true, force: true });

  // The walk: newest first, ending on the page that reaches past the stop;
  // a history longer than maxPages is an error, never a partial history.
  const { walkPositions, fetchEventsByIds } = await import('../polymarket.js');
  const realFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input);
    urls.push(url);
    const page = Number(new URL(url).searchParams.get('cursor') ?? 0);
    const data = [{ token_id: `p${page}a`, last_event_at: 1000 - page * 100 }, { token_id: `p${page}b`, last_event_at: 950 - page * 100 }];
    return new Response(JSON.stringify({ data, pagination: { next_cursor: String(page + 1) } }), { status: 200 });
  }) as typeof fetch;
  try {
    const top = await walkPositions(W, 'CLOSED', { stopBeforeSec: 900, maxPages: 10 });
    check('a top-up walk stops on the page reaching past the stop', urls.length === 2 && top.length === 4);
    check('it asks newest first, by last_event_at', new URL(urls[0]!).searchParams.get('sort_by') === 'TIMESTAMP' && new URL(urls[0]!).searchParams.get('sort_direction') === 'DESC');
    check('rows are stripped to what the history needs', Object.keys(top[0]!).every((k) => k !== 'icon' && k !== 'title'));
    let threw = false;
    try {
      await walkPositions(W, 'CLOSED', { maxPages: 3 });
    } catch {
      threw = true;
    }
    check('a history past maxPages throws rather than read as whole', threw);
    let tooMany = false;
    try {
      await fetchEventsByIds(Array.from({ length: 101 }, (_, i) => String(i)));
    } catch {
      tooMany = true;
    }
    check('Gamma is never asked for more than 100 events a call', tooMany);
    urls.length = 0;
    await fetchEventsByIds(['1', '2']);
    const q = new URL(urls[0]!).searchParams;
    check('events are read without their markets (23 MB for 20 with them)', q.get('include_markets') === 'false' && q.getAll('id').join() === '1,2');
  } finally {
    globalThis.fetch = realFetch;
  }
}

// The 99.9c take-profit (exit999.ts, 2026-11-18): a won market waits at 99.9c
// for its resolution, so a sell resting there frees the cash early.
{
  console.log('\nTake profit at 99.9c');
  const book = (tickSize: number, bestBid = 0.98, minOrderSize = 5) => ({ tickSize, minOrderSize, bestBid, bestAsk: 0.999 });
  check('no sell on a 0.01 tick (99.9c is no legal price there)', planTakeProfit(10, 0, book(0.01)).kind === 'wait');
  check('a sell rests once the tick is 0.001', JSON.stringify(planTakeProfit(10, 0, book(0.001))) === JSON.stringify({ kind: 'rest', shares: 10 }));
  check('shares are offered rounded down, never more than held', JSON.stringify(planTakeProfit(10.678, 0, book(0.001))) === JSON.stringify({ kind: 'rest', shares: 10.67 }));
  const small = planTakeProfit(1.66, 0, book(0.001));
  check('a lot under the market minimum is held', small.kind === 'wait' && small.why.includes('held'), JSON.stringify(small));
  check('even with a 99.9c bid there', planTakeProfit(1.66, 0, book(0.001, 0.999)).kind === 'wait');
  check('exactly the minimum (5 sh) rests', planTakeProfit(5, 0, book(0.001)).kind === 'rest');
  check('no sell under a 96c bid, even on a 0.001 tick (a losing side under 4c)', planTakeProfit(10, 0, book(0.001, 0.02)).kind === 'wait');
  check('a 96c bid is enough', planTakeProfit(10, 0, book(0.001, 0.96)).kind === 'rest');
  check('a lot covered by its resting sell waits', planTakeProfit(10, 10, book(0.001)).kind === 'wait');
  check('an unreadable book waits', planTakeProfit(10, 0, null).kind === 'wait');

  const dir = mkdtempSync(join(tmpdir(), 'polybot-tp-'));
  const s = new Store(join(dir, 'tp.db'));
  try {
    s.putEvent({ slug: 'tpe', title: 'cs2', isEsports: true, isSport: false, isWeather: false, disciplines: ['cs2'] });
    s.putEvent({ slug: 'tps', title: 'nba', isEsports: false, isSport: true, isWeather: false, disciplines: [] });
    const buy = (tokenId: string, shares: number, slug = 'tpe', wallet = WALLET_A) =>
      s.recordCopy({
        bot: 102, tokenId, conditionId: `0xc${tokenId}`, outcome: 'Yes', title: tokenId, eventSlug: slug, sourceWallet: wallet,
        side: 'BUY', sourcePrice: 0.6, fillPrice: 0.6, usd: shares * 0.6, shares, paper: false, status: 'filled',
      });
    buy('tp1', 10);
    buy('tp2', 1.66);
    buy('tp3', 8, 'tps');
    const bot = testBot({
      id: 102, paper: false, wallets: [WALLET_A], exitMode: 'manual',
      targets: new Map([
        [`${WALLET_A}:esports`, { minCopyUsd: 0, maxSlippageCents: 1, scope: ['esports'] as const, exitMode: 'sell999' as const }],
        [`${WALLET_A}:sports`, { minCopyUsd: 0, maxSlippageCents: 1, scope: ['sports'] as const }],
      ]),
    });
    let credited = 0;
    const tpBot = { cfg: bot, ledger: { credit: (usd: number) => void (credited += usd) } };
    const posted: Array<{ tokenId: string; shares: number; price: number }> = [];
    const states = new Map<string, { matched: number; live: boolean; status: string }>();
    const placer: TakeProfitPlacer = {
      postRestingSell: async (tokenId, shares, price) => {
        posted.push({ tokenId, shares, price });
        const orderId = `o${posted.length}`;
        states.set(orderId, { matched: 0, live: true, status: 'LIVE' });
        return { ok: true, orderId, status: 'live', detail: 'ok' };
      },
      orderState: async (id) => states.get(id) ?? null,
      cancel: async () => true,
    };
    let tick = 0.001;
    let bid = 0.5;
    const recorded: string[] = [];
    const tp = new TakeProfit({
      store: s,
      placer: () => placer,
      market: async (tokenId) => ({
        conditionId: `0xc${tokenId}`, outcome: 'Yes', title: tokenId, gameStartMs: 0, eventSlug: tokenId === 'tp3' ? 'tps' : 'tpe',
        isEsports: tokenId !== 'tp3', isSport: tokenId === 'tp3', isWeather: false, takerFeeRate: 0.05,
      }),
      book: async () => ({ tickSize: tick, minOrderSize: 5, bestBid: bid, bestAsk: 0.999 }),
      canTrade: () => true,
      record: async (_b, d) => void recorded.push(d.reason),
    });

    await tp.sweep([tpBot]);
    check('nothing is posted while the price is under 96c', posted.length === 0, JSON.stringify(posted));
    bid = 0.98;
    tick = 0.01;
    await tp.sweep([tpBot]);
    check('nor while the tick is 0.01', posted.length === 0, JSON.stringify(posted));
    tick = 0.001;
    await tp.sweep([tpBot]);
    check(
      'past 96c on a 0.001 tick the sell999 lot gets one 99.9c sell for all its shares',
      posted.length === 1 && posted[0]!.tokenId === 'tp1' && posted[0]!.shares === 10 && posted[0]!.price === TAKE_PROFIT_PRICE,
      JSON.stringify(posted),
    );
    check('the same wallet\'s manual (sports) portfolio gets none', !posted.some((p) => p.tokenId === 'tp3'));
    check('nor the lot under the market minimum', !posted.some((p) => p.tokenId === 'tp2'));
    await tp.sweep([tpBot]);
    check('a lot with its sell resting gets no second one', posted.length === 1);

    states.set('o1', { matched: 4, live: true, status: 'LIVE' });
    await tp.sweep([tpBot]);
    const after4 = s.findOpenPosition(102, 'tp1', false);
    check('a partial fill is booked as a SELL of what matched', Math.abs((after4?.shares ?? 0) - 6) < 1e-9, JSON.stringify(after4));
    check('at 99.9c with no fee (a resting sell is the maker)', Math.abs(credited - 4 * 0.999) < 1e-9, String(credited));
    check('and reported as a take profit', recorded.length === 1 && recorded[0]!.startsWith('TAKE PROFIT'), recorded.join(' | '));
    await tp.sweep([tpBot]);
    check('a fill is booked once, not on every sweep', recorded.length === 1 && posted.length === 1);

    states.set('o1', { matched: 10, live: false, status: 'MATCHED' });
    await tp.sweep([tpBot]);
    check('the rest of the fill closes the position', s.findOpenPosition(102, 'tp1', false) === undefined);
    check('and the order', s.openExitOrders(102).length === 0);
    check('the lot\'s sells stay its target\'s', s.openLots(102).every((l) => l.sourceWallet === WALLET_A));

    bid = 0.999;
    const beforeSmall = posted.length;
    await tp.sweep([tpBot]);
    check('a lot under 5 shares is held, whatever the bid', posted.length === beforeSmall && s.findOpenPosition(102, 'tp2', false)?.shares === 1.66);

    // Settlement: what a sell matched before the market resolved is booked,
    // then it is closed, so only the shares left are redeemed.
    bid = 0.98;
    buy('tp4', 20);
    await tp.sweep([tpBot]);
    const o4 = posted.at(-1)!;
    check('a new lot gets its own sell', o4.tokenId === 'tp4' && o4.shares === 20, JSON.stringify(posted));
    states.set(`o${posted.length}`, { matched: 5, live: true, status: 'LIVE' });
    await tp.closeToken(tpBot, 'tp4');
    check('closeToken books the matched part before settlement', Math.abs((s.findOpenPosition(102, 'tp4', false)?.shares ?? 0) - 15) < 1e-9);
    check('and closes its sells', s.openExitOrders(102).length === 0);

    // A switched-off bot posts nothing new.
    buy('tp5', 9);
    const before = posted.length;
    const off = new TakeProfit({ store: s, placer: () => placer, market: async () => null, book: async () => book(0.001), canTrade: () => false, record: async () => undefined });
    await off.sweep([tpBot]);
    check('a bot that is switched off posts no new sell', posted.length === before);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// Open-position mark (2026-11-23): empty book and wide spread must not read as
// a realised wipeout; ask-only (no bid, often 0.1¢ after a lost match) is a
// real marked loss at 0¢ — Madrid / Hradec on eFMBS.
{
  console.log('\nOpen-position mark (mid / empty book)');
  check('empty book → unmarked (not a fabricated loss)', markFromSides(null, null) === null);
  check('ask only → mark 0 (unsellable / dead side)', markFromSides(null, 0.001) === 0);
  check('ask only at a higher ask is still mark 0', markFromSides(null, 0.8) === 0);
  check('bid alone uses the bid', markFromSides(0.42, null) === 0.42);
  check('both sides use the mid (wide spread is liquidity, not P&L)', markFromSides(0.2, 0.8) === 0.5);
  check('tight book mid is halfway', Math.abs(markFromSides(0.49, 0.51)! - 0.5) < 1e-12);
}

console.log(failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) FAILED.\n`);
process.exit(failures === 0 ? 0 : 1);