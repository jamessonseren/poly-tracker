/**
 * Preflight for the Telegram credentials.
 *
 * Verifies the token, verifies the bot can see the target chat, then posts a
 * sample alert so the formatting can be eyeballed before going live.
 *
 *   npm run check:telegram
 */
import { ConfigError, loadConfig } from '../config.js';
import { renderAlert } from '../format.js';
import { TelegramNotifier } from '../telegram.js';
import type { PositionEvent } from '../types.js';

const SAMPLE: PositionEvent = {
  key: 'sample',
  wallet: '0xa92b85c61c7e930d436a002c56c2a63b60a5a4dc',
  side: 'BUY',
  conditionId: '0xd69e599bc966916fd20265b6bdc02b2eddba2bab01a109ae5ed7c18fb0c6ea69',
  asset: '0',
  outcomeIndex: 1,
  // A match-style market with a team outcome: this is the shape cross-market
  // consensus actually applies to. Generic Yes/No outcomes are excluded from
  // tier-2 matching, so a "Yes" sample would misrepresent the behaviour.
  outcome: 'Astralis',
  title: 'Counter-Strike: Team Falcons vs Astralis - Map 1 Winner',
  eventSlug: 'cs2-fal2-ast10-2026-08-13',
  eventTitle: 'Counter-Strike: Team Falcons vs Astralis (BO3) - Esports World Cup Group B',
  disciplines: ['counter-strike-2'],
  size: 1200,
  avgPrice: 0.421,
  usd: 505.2,
  firstFillAt: Date.now() - 40_000,
  lastFillAt: Date.now(),
  fillCount: 7,
  txHashes: ['0x68bdc32a2f83838f66eccca44d77461c216c546260c29ed65e326a525b854f0f'],
  tradeKeys: [],
};

async function main(): Promise<void> {
  const cfg = loadConfig();
  const notifier = new TelegramNotifier(cfg.telegramBotToken, cfg.telegramChatId, cfg.dryRun);

  const check = await notifier.verify(cfg.telegramBotToken);
  if (!check.ok) {
    console.error(`❌ ${check.detail}`);
    process.exit(1);
  }
  console.log(`✅ ${check.detail}`);

  const consensus = {
    peers: [
      { wallet: '0x329e4846f2e4dff8dedc1e0d89cc1e88f45096ea', size: 850, avgPrice: 0.44, usd: 374, ts: Date.now() - 120_000 },
    ],
    related: [
      {
        wallet: '0x945a49252f772a10c6ddd1d1e1e24ee20438a48c',
        conditionId: '0xother',
        title: 'Counter-Strike: Team Falcons vs Astralis (BO3) - Esports World Cup',
        size: 400,
        avgPrice: 0.51,
        usd: 204,
        ts: Date.now() - 600_000,
      },
    ],
    isNew: true,
    totalSize: 2050,
    totalUsd: 879.2,
  };

  // First sample: a top-up on an existing position, with consensus.
  await notifier.send(
    renderAlert(SAMPLE, consensus, cfg, {
      holding: {
        size: 3400,
        avgPrice: 0.398,
        curPrice: 0.58,
        currentValue: 1972,
        cashPnl: 618.8,
        percentPnl: 45.7,
        realizedPnl: 0,
        totalBought: 3400,
      },
      tracked: { count: 3, size: 3400, usd: 1353.2 },
    }),
  );

  // Second sample: a sell on the same market.
  const sellEvent = { ...SAMPLE, side: 'SELL' as const, size: 700, avgPrice: 0.58, usd: 406, fillCount: 4 };
  await notifier.send(
    renderAlert(sellEvent, { peers: [], related: [], isNew: false, totalSize: 700, totalUsd: 406 }, cfg, {
      tracked: { count: 1, size: 700, usd: 406 },
      holding: {
        size: 500,
        avgPrice: 0.421,
        curPrice: 0.58,
        currentValue: 290,
        cashPnl: 79.5,
        percentPnl: 37.8,
        realizedPnl: 111.3,
        totalBought: 1200,
      },
    }),
  );

  await notifier.flush();
  console.log(
    cfg.dryRun
      ? '✅ sample alert rendered above (DRY_RUN=true, nothing was sent)'
      : '✅ sample alert sent - check the channel',
  );
  process.exit(0);
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? `\n❌ configuration error: ${err.message}\n` : err);
  process.exit(1);
});
