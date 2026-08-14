import { ConfigError, loadConfig } from './config.js';
import { logger } from './logger.js';
import { Store } from './store.js';
import { TelegramNotifier } from './telegram.js';
import { Tracker } from './tracker.js';

const log = logger('main');

async function main(): Promise<void> {
  const cfg = loadConfig();

  log.info('─'.repeat(60));
  log.info('Polymarket esports tracker');
  log.info(`  wallets:   ${cfg.targetWallets.length}`);
  log.info(`  scope:     ${cfg.esportsOnly ? `esports only [${[...cfg.esportsTagSlugs].join(', ')}]` : 'all markets'}`);
  log.info(`  min size:  $${cfg.minTradeUsd}`);
  log.info(`  sells:     ${cfg.trackSells ? 'tracked' : 'ignored'}`);
  log.info(`  poll:      ${cfg.pollIntervalMs}ms`);
  log.info(`  merge win: ${cfg.aggregationWindowMs}ms`);
  log.info(`  overlap:   ${cfg.overlapWindowMs}ms`);
  log.info(`  timezone:  ${cfg.timezone}${cfg.timezoneLabel ? ` (shown as ${cfg.timezoneLabel})` : ''}`);
  log.info(`  dry run:   ${cfg.dryRun}`);
  log.info('─'.repeat(60));

  const notifier = new TelegramNotifier(cfg.telegramBotToken, cfg.telegramChatId, cfg.dryRun);

  if (!cfg.dryRun) {
    const check = await notifier.verify(cfg.telegramBotToken);
    if (!check.ok) {
      log.error(`Telegram check failed: ${check.detail}`);
      process.exit(1);
    }
    log.info(`Telegram ok: ${check.detail}`);
  }

  const store = new Store(cfg.dbPath);
  const tracker = new Tracker(cfg, store, notifier);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`${signal} received, shutting down`);
    try {
      await tracker.shutdown();
      await notifier.flush();
    } finally {
      store.close();
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => log.error('unhandled rejection', reason));
  process.on('uncaughtException', (err) => {
    log.error('uncaught exception', err);
    void shutdown('uncaughtException');
  });

  // Before anything is announced or polled: two bots on one database double
  // every alert.
  try {
    tracker.assertSoleInstance();
  } catch (err) {
    log.error(err instanceof Error ? err.message : String(err));
    store.close();
    process.exit(1);
  }

  await tracker.bootstrap();
  await tracker.announceStartup();
  await tracker.run();
}

main().catch((err) => {
  if (err instanceof ConfigError) {
    log.error(`configuration error: ${err.message}`);
    log.error('copy .env.example to .env and fill it in');
  } else {
    log.error('fatal', err);
  }
  process.exit(1);
});
