import { ConfigError, loadConfig } from './config.js';
import { logger } from './logger.js';
import { Store } from './store.js';
import { TelegramNotifier } from './telegram.js';
import { Tracker } from './tracker.js';

const log = logger('run-once');

export interface RunOnceResult {
  ok: boolean;
  detail: string;
}

/**
 * Execute one poll cycle — used by Vercel cron instead of the long-running loop.
 * Flushes any buffered fills before closing so nothing is lost between invocations.
 */
export async function runOnce(): Promise<RunOnceResult> {
  const cfg = loadConfig();
  const store = new Store(cfg.dbPath);
  const notifier = new TelegramNotifier(cfg.telegramBotToken, cfg.telegramChatId, cfg.dryRun);

  try {
    if (!cfg.dryRun) {
      const check = await notifier.verify(cfg.telegramBotToken);
      if (!check.ok) {
        return { ok: false, detail: `Telegram check failed: ${check.detail}` };
      }
    }

    const tracker = new Tracker(cfg, store, notifier);
    await tracker.bootstrap();
    await tracker.tick();
    await tracker.shutdown();
    await notifier.flush();

    log.info('tick complete');
    return { ok: true, detail: 'tick complete' };
  } finally {
    store.close();
  }
}

export function formatRunOnceError(err: unknown): RunOnceResult {
  if (err instanceof ConfigError) {
    return {
      ok: false,
      detail: `configuration error: ${err.message}. Set env vars in the Vercel project settings.`,
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { ok: false, detail: message };
}
