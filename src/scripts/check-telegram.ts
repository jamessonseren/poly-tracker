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
  outcomeIndex: 0,
  outcome: 'Yes',
  title: 'Will Gen.G win the LCK 2026 season playoffs?',
  eventSlug: 'lol-lck-2026-season-winner',
  eventTitle: 'LCK 2026 Season Winner',
  disciplines: ['lol'],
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
    isNew: true,
    totalSize: 2050,
    totalUsd: 879.2,
  };

  await notifier.send(renderAlert(SAMPLE, consensus, cfg));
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
