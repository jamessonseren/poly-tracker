// End-to-end: a real chain fill driven through the real code.
//
// Nothing here is a mock of poly-bot's own logic - the config loader, store,
// copier, ledger, runner, trade log and Telegram renderer are all the shipping
// ones. Only the OUTSIDE world is stubbed: `fetch` serves canned gamma / clob /
// data-api responses, so this exercises the integration between the pieces
// rather than any one of them in isolation.
//
// What it proves, in order: config loads, a signal becomes an order, the order
// lands in the book, gates actually gate, a resolved market settles, the
// reporting path draws it, and the dashboard payload matches what ingest wants.
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'polybot-e2e-'));

// ── the outside world ────────────────────────────────────────────────────
const TOKEN = '71321045679252212594626385532706912750332728571942532289631379312455583992563';
const COND = '0xcondition0001';
// The CLOB returns levels as objects, not tuples.
let bookAsks = [{ price: '0.42', size: '500' }, { price: '0.45', size: '500' }];
let resolved = false;
const calls: Record<string, number> = {};

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const key = url.split('?')[0]!.replace(/^https:\/\//, '');
  calls[key] = (calls[key] ?? 0) + 1;
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

  if (url.includes('gamma-api') && url.includes('/markets')) {
    return json([
      {
        conditionId: COND,
        question: 'T1 vs Gen.G — Map 1 Winner',
        outcomes: JSON.stringify(['T1', 'Gen.G']),
        clobTokenIds: JSON.stringify([TOKEN, 'other-token']),
        outcomePrices: JSON.stringify(['1', '0']),
        events: [{ slug: 'lol-t1-geng', title: 'LoL', tags: [{ slug: 'esports' }] }],
        closed: resolved,
        umaResolutionStatus: resolved ? 'resolved' : undefined,
        gameStartTime: '2030-01-01 00:00:00+00',
      },
    ]);
  }
  if (url.includes('gamma-api') && url.includes('/events')) {
    return json([{ slug: 'lol-t1-geng', title: 'LoL', tags: [{ slug: 'esports' }] }]);
  }
  if (url.includes('/book')) return json({ asks: bookAsks, bids: [{ price: '0.40', size: '500' }] });
  if (url.includes('/markets/')) return json({ minimum_order_size: '5', minimum_tick_size: '0.01' });
  if (url.includes('data-api') && url.includes('/positions')) return json([]);
  if (url.includes('data-api') && url.includes('/trades')) return json([]);
  if (url.includes('api.telegram.org')) return json({ ok: true, result: { message_id: 1 } });
  return json([]);
}) as typeof fetch;

// ── config ───────────────────────────────────────────────────────────────
const W = '0xaaaa000000000000000000000000000000000001';
const envPath = join(dir, '.env');
writeFileSync(
  envPath,
  [
    'TELEGRAM_BOT_TOKEN=test:token',
    'TELEGRAM_CHAT_ID=@test',
    'TELEGRAM_ADMIN_IDS=1',
    `TARGET_WALLETS=${W}`,
    `WALLET_ALIASES=${W}=whale-a`,
    'MARKET_SCOPE=both',
    'MAX_BUY_PRICE=0.9',
    'DRY_RUN=true',
    `DB_PATH=${join(dir, 'e2e.db').replace(/\\/g, '/')}`,
    `LOG_DIR=${join(dir, 'logs').replace(/\\/g, '/')}`,
    'COPY_SIZE_USD=1',
    'COPY_PAPER=true',
    'COPY_EXIT_MODE=manual',
    'MIN_COPY_USD=0',
    'COPY1_LABEL=e2e-mirror',
    `COPY1_WALLETS=${W}`,
    'COPY1_MODE=mirror',
    'COPY1_MAX_SLIPPAGE_CENTS=3',
    'COPY1_MAX_OPEN_POSITIONS=5',
    'COPY1_DAILY_SPEND_LIMIT_USD=3',
    'COPY1_PAPER_START_BALANCE=100',
    'COPY1_ENABLED=true',
  ].join('\n'),
  'utf8',
);
process.env.DOTENV_CONFIG_PATH = envPath;
for (const k of Object.keys(process.env)) {
  if (/^(COPY|TELEGRAM|TARGET|WALLET|MARKET|DB_|LOG_|MIN_|DRY)/.test(k)) delete process.env[k];
}
const dotenv = await import('dotenv');
dotenv.default.config({ path: envPath, override: true });

const { loadConfig } = await import('../config.js');
const { Store } = await import('../store.js');
const { TelegramNotifier } = await import('../telegram.js');
const { CopyRunner } = await import('../copy/runner.js');
const { DashboardReporter } = await import('../dashboard.js');

let failures = 0;
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++;
  console.log(`  ${ok ? '✅' : '❌'} ${label}${ok || !detail ? '' : ` — ${detail}`}`);
};

const cfg = loadConfig();
console.log('\nConfig');
check('loads', cfg.copyBots.length === 1, `${cfg.copyBots.length} bot(s)`);
check('wallet is tracked', cfg.copyWallets.includes(W));

const store = new Store(cfg.dbPath);
const notifier = new TelegramNotifier(cfg.telegramBotToken, cfg.telegramChatId, true);
const modules = { alerts: true, copy: true, copyNotify: true, copyNotifyLive: true, copyNotifyPaper: true };
const runner = new CopyRunner(cfg, store, notifier, modules);
const bot = runner.roster[0]!;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const drive = (r: any, signal: unknown) => r.handle(signal);
const signal = (over: Record<string, unknown> = {}) => ({
  wallet: W,
  side: 'BUY' as const,
  tokenId: TOKEN,
  shares: 1000,
  usd: 420,
  price: 0.42,
  isMaker: false,
  txHash: `0x${Math.random().toString(16).slice(2).padEnd(64, '0')}`,
  blockNumber: 1n,
  logIndex: 0,
  seenAt: Date.now(),
  ...over,
});

// ── 1. a fill becomes a position ─────────────────────────────────────────
console.log('\nEntry');
const first = signal();
await drive(runner, first);
await bot.reportQueue;

const open = store.openPositions(1, true);
check('the signal opened one position', open.length === 1, `${open.length} open`);
check('it is the right outcome', open[0]?.outcome === 'T1', open[0]?.outcome);
check('sized at COPY_SIZE_USD', Math.abs((open[0]?.cost ?? 0) - 1) < 0.01, `$${open[0]?.cost?.toFixed(2)}`);
check('priced at the book, not their price', (open[0]?.entryPrice ?? 0) >= 0.42, `${open[0]?.entryPrice}`);
check('the bankroll was debited', Math.abs(bot.ledger.balance - 99) < 0.01, `$${bot.ledger.balance.toFixed(2)}`);
check('the roll-up matches the rows', store.openPositions(1, true).length === store.openPositionsFromRows(1, true).length);

// ── 2. gates ─────────────────────────────────────────────────────────────
console.log('\nGates');
await drive(runner, signal());
await bot.reportQueue;
check('the same fill is not copied twice (dedup + re-entry)', store.openPositions(1, true).length === 1);

bookAsks = [{ price: '0.60', size: '500' }]; // book ran away from their price
await drive(runner, signal({ tokenId: 'token-b', txHash: '0xbb'.padEnd(66, '0') }));
check('a book past the slippage cap is skipped', store.openPositions(1, true).length === 1);
bookAsks = [{ price: '0.42', size: '500' }, { price: '0.45', size: '500' }];

// Both sides of the cap. The gate is a strict ">", so a buy exactly AT
// MAX_BUY_PRICE must still trade - asserting only the skip would pass against
// an off-by-one that silently stopped trading the whole top of the range.
await drive(runner, signal({ price: 0.95, usd: 950, tokenId: 'token-c', txHash: '0xcc'.padEnd(66, '0') }));
await bot.reportQueue;
check('a buy ABOVE MAX_BUY_PRICE is skipped', store.openPositions(1, true).length === 1);
await drive(runner, signal({ price: 0.9, usd: 900, tokenId: 'token-d', txHash: '0xde'.padEnd(66, '0') }));
await bot.reportQueue;
check('a buy exactly AT MAX_BUY_PRICE still trades', store.openPositions(1, true).length === 2);

const beforeSell = store.openPositions(1, true).length;
await drive(runner, signal({ side: 'SELL', tokenId: TOKEN, txHash: '0xdd'.padEnd(66, '0') }));
await bot.reportQueue;
check(
  'a sell is ignored under EXIT_MODE=manual',
  store.openPositions(1, true).length === beforeSell && !!store.findOpenPosition(1, TOKEN, true),
);

// ── 3. settlement ────────────────────────────────────────────────────────
console.log('\nSettlement');
resolved = true;
await runner.maintain(true);
// token-d is a different market and does not resolve, so it stays open.
check('the resolved market was booked', !store.findOpenPosition(1, TOKEN, true), 'still open');
check('an unresolved market is left alone', store.openPositions(1, true).length === 1);
const pnl = store.realizedPnl(1, true);
check('realised P&L is the win', pnl > 1.2 && pnl < 1.6, `$${pnl.toFixed(4)}`);
check('realised matches the rows', Math.abs(pnl - store.realizedPnlFromRows(1, true)) < 1e-9);
check('the bankroll was credited', bot.ledger.balance > 100, `$${bot.ledger.balance.toFixed(2)}`);

// ── 4. reporting ─────────────────────────────────────────────────────────
console.log('\nReporting');
const logFile = readdirSync(join(dir, 'logs')).find((f) => f.includes('e2e-mirror'));
const logText = logFile ? readFileSync(join(dir, 'logs', logFile), 'utf8') : '';
check('a trade log was written', logText.length > 0, logFile ?? 'no file');
check('it records the entry', /BUY/.test(logText));
check('it records the settlement', /REDEEM/.test(logText));

const { snapshot: snap, positions: marks } = await bot.ledger.valuation();
const rendered = await runner.renderBalance(bot);
check('/balance renders', rendered.includes('e2e-mirror') || rendered.length > 50);
const marked = marks.reduce((t, p) => t + p.value, 0);
check(
  'equity is cash plus the marked book',
  Math.abs(snap.equity - (snap.balance + marked)) < 1e-9,
  `${snap.equity} vs ${snap.balance} + ${marked}`,
);
check(
  'valuation() agrees with snapshot()',
  Math.abs((await bot.ledger.snapshot()).equity - snap.equity) < 1e-9,
);

// ── 5. the dashboard contract ────────────────────────────────────────────
console.log('\nDashboard payload');
const reporter = new DashboardReporter(cfg, store, runner);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const payload = await (reporter as any).build();
check('has bots', Array.isArray(payload.bots) && payload.bots.length === 1);
check('has trades', Array.isArray(payload.trades));
const b0 = payload.bots[0];
const required = [
  'id', 'label', 'paper', 'enabled', 'mode', 'wallets', 'sizeUsd', 'minCopyUsd',
  'maxSlippageCents', 'maxOpenPositions', 'balance', 'equity', 'startBalance',
  'realized', 'unrealized', 'totalPnl', 'openPositions', 'liveCash', 'positions', 'daily',
];
const missing = required.filter((k) => !(k in b0));
check('every field ingest expects is present', missing.length === 0, `missing ${missing.join(', ')}`);
const t0 = payload.trades[0];
const tradeFields = ['key', 'at', 'bot', 'label', 'paper', 'side', 'status', 'outcome', 'title', 'price', 'usd', 'shares'];
check(
  'trade rows carry every ingest field',
  !t0 || tradeFields.every((k) => k in t0),
  t0 ? tradeFields.filter((k) => !(k in t0)).join(', ') : 'no trades',
);
// The header ring counts down to the bot's settlement sweep, so the schedule
// rides every snapshot and moves only when the timer's owner says so.
runner.noteNextSweep(1_900_000_000_000);
const timed = await (reporter as any).build(); // eslint-disable-line @typescript-eslint/no-explicit-any
check(
  'the snapshot carries the settlement schedule',
  timed.settle?.nextAt === 1_900_000_000_000 && timed.settle?.intervalMs === cfg.copySettleIntervalMs && typeof timed.settle?.lastAt === 'number',
  JSON.stringify(timed.settle),
);
check('the payload is JSON-serialisable', (() => { try { JSON.stringify(payload); return true; } catch { return false; } })());

// ── 6. shutdown ──────────────────────────────────────────────────────────
//
// Reporting runs off the signal queue, so a fill can still be pending when the
// process is asked to stop. pm2 restarts on every deploy, so "the last trade
// before a restart" is a routine case, not an edge one.
console.log('\nShutdown');
{
  const lineCount = () => readFileSync(join(dir, 'logs', logFile!), 'utf8').split('\n').length;
  const beforeLines = lineCount();
  bookAsks = [{ price: '0.42', size: '500' }, { price: '0.45', size: '500' }];
  resolved = false;
  await drive(runner, signal({ tokenId: 'token-e', txHash: '0xee'.padEnd(66, '0') }));
  // Deliberately NOT awaiting bot.reportQueue - draining it is shutdown's job.
  await runner.drainReports();
  runner.flushLog();
  check('a fill still being reported survives shutdown', lineCount() > beforeLines, `${beforeLines} -> ${lineCount()}`);
  check('draining twice is harmless', await runner.drainReports().then(() => true));
}

console.log('\nOutside calls made:');
for (const [k, n] of Object.entries(calls).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(3)}x ${k}`);

runner.stop();
store.close();
globalThis.fetch = realFetch;
rmSync(dir, { recursive: true, force: true });
console.log(failures === 0 ? '\nEnd-to-end: all checks passed.\n' : `\nEnd-to-end: ${failures} FAILED.\n`);
process.exit(failures === 0 ? 0 : 1);
