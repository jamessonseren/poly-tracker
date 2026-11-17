import { apiMeter, installAxiosMeter, installFetchMeter } from './apiusage.js';
import { CommandListener, type ModuleState } from './commands.js';
import { type Config, ConfigError, loadConfig } from './config.js';
import { CopyRunner } from './copy/runner.js';
import { DashboardReporter } from './dashboard.js';
import { applyLiveOverlay, applyPausedTargets } from './registry.js';
import { logger } from './logger.js';
import { Store } from './store.js';
import { TargetPnlSync } from './target-pnl.js';
import { TelegramNotifier } from './telegram.js';
import { Tracker } from './tracker.js';

const log = logger('main');
/** How often queued registry changes (weekly review, dashboard) are applied. */
const REGISTRY_SYNC_MS = 60_000;
/** How often the target P&L sync looks for wallets due (each is due every TARGET_PNL_SYNC_MS). */
const TARGET_PNL_TICK_MS = 5 * 60_000;

/** Which tag lists the configured scope actually consults. */
function scopeTags(cfg: Config): string {
  const parts: string[] = [];
  if (cfg.marketScope === 'esports' || cfg.marketScope === 'both') {
    parts.push(`esports [${[...cfg.esportsTagSlugs].join(', ')}]`);
  }
  if (cfg.marketScope === 'sports' || cfg.marketScope === 'both') {
    parts.push(`sports [${[...cfg.sportsTagSlugs].join(', ')}]`);
  }
  return parts.length > 0 ? parts.join(' + ') : 'every market, unfiltered';
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  // Before the first outside call (the Telegram check below), so every one is counted.
  apiMeter.configure(cfg);
  installFetchMeter();
  await installAxiosMeter();

  log.info('─'.repeat(60));
  log.info('Polymarket esports tracker');
  log.info(`  wallets:   ${cfg.targetWallets.length}`);
  log.info(`  scope:     ${cfg.marketScope} — ${scopeTags(cfg)}`);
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
  apiMeter.attach(store);
  apiMeter.startAlchemy();
  const tracker = new Tracker(cfg, store, notifier);

  const shutdownHooks: Array<() => void> = [];
  /** Awaited on shutdown, after the synchronous hooks have stopped the timers. */
  const drainHooks: Array<() => Promise<void>> = [];
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`${signal} received, shutting down`);
    try {
      for (const hook of shutdownHooks) hook();
      // Reporting runs off the signal queue, so a just-filled trade may still
      // be waiting to be written. Drained before the log is flushed, or the
      // last fill before a restart loses its record.
      for (const hook of drainHooks) await hook();
      await tracker.shutdown();
      await notifier.flush();
    } finally {
      apiMeter.stop();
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

  // Module switches survive restarts, so a /copy off before a reboot stays off.
  const modules: ModuleState = {
    alerts: store.isModuleEnabled('alerts', true),
    copy: store.isModuleEnabled('copy', false),
    copyNotify: store.isModuleEnabled('copyNotify', true),
    copyNotifyLive: store.isModuleEnabled('copyNotifyLive', true),
    copyNotifyPaper: store.isModuleEnabled('copyNotifyPaper', true),
  };
  tracker.setModules(modules);

  // Live targets approved through the dashboard + Telegram DM are laid over
  // .env before anything reads the bots' wallets (feeds, polynode, promotion).
  for (const line of applyLiveOverlay(cfg, store.listLiveTargets())) log.info(`  live (approved): ${line}`);
  for (const line of applyPausedTargets(cfg, store.listPausedTargets())) log.info(`  live (paused target): ${line}`);

  const copyRunner = new CopyRunner(cfg, store, notifier, modules);
  // Automatic paper bots (the registry) join before the feeds start, so they are
  // watched from the first block; queued changes are then picked up every minute.
  copyRunner.syncRegistry();
  copyRunner.reportInterruptedReview();
  const registryTimer = setInterval(() => copyRunner.syncRegistry(), REGISTRY_SYNC_MS);
  registryTimer.unref();
  /** Look a bot up by slot, throwing rather than silently acting on the wrong one. */
  const bot = (id: number) => {
    const found = copyRunner.find(id);
    if (!found) throw new Error(`no copy bot ${id}`);
    return found;
  };
  const commands = new CommandListener(cfg, store, notifier, modules, {
    kill: () => copyRunner.stop(),
    start: () => copyRunner.start(),
    bots: () => copyRunner.roster,
    isEnabled: (id) => copyRunner.isEnabled(bot(id)),
    setEnabled: (id, on) => copyRunner.setEnabled(bot(id), on),
    isNotifyEnabled: (id) => copyRunner.isNotifyEnabled(bot(id)),
    setNotifyEnabled: (id, on) => copyRunner.setNotifyEnabled(bot(id), on),
    balance: (id) => copyRunner.renderBalance(bot(id)),
    resetPreview: (id) => copyRunner.resetPreview(bot(id)),
    resetPaper: async (id, to) => {
      const msg = await copyRunner.resetPaper(bot(id), to);
      void dashboard.push(true);
      return msg;
    },
    stopLive: (who) => copyRunner.stopLive(who),
    decideLive: async (controlId, nonce, approve, who) => {
      const line = await copyRunner.decideLive(controlId, nonce, approve, who);
      void dashboard.push(true);
      return line;
    },
    feedsHealth: () => copyRunner.feedsHealth(),
  }, (on) => tracker.setChainFeed(on));

  // Telemetry only. Every failure inside it is swallowed, so a dashboard that
  // is down can never delay a copy decision.
  const dashboard = new DashboardReporter(cfg, store, copyRunner);
  if (dashboard.configured) {
    log.info(`  dashboard: reporting to ${cfg.dashboardUrl} every ${Math.round(cfg.dashboardIntervalMs / 1000)}s`);
  }

  log.info(`  alerts:      ${modules.alerts ? 'on' : 'off'}`);
  log.info(`  copy:        ${modules.copy ? 'on' : 'off'} · ${cfg.copyBots.length} bot(s), ${cfg.copyBots.filter((b) => !b.paper).length} live`);
  log.info(`  copy notify: ${modules.copyNotify ? 'on' : 'off'} (live ${modules.copyNotifyLive ? 'on' : 'off'} · paper ${modules.copyNotifyPaper ? 'on' : 'off'})`);
  if (cfg.copyWallets.length > 0) {
    log.info(`  copying:   ${cfg.copyWallets.length} wallet(s) · $${cfg.copySizeUsd}/entry`);
  }

  commands.start();
  if (modules.copy) {
    await copyRunner.start();
    // Redeem anything that resolved while the bot was down, rather than
    // leaving it until the first timer tick. Forced past the interval gate,
    // since a restart is exactly when there is most likely to be a backlog.
    // A minute in, not at once: the first signals after a restart should not
    // queue behind (or share Gamma's rate limit with) the backlog sweep.
    setTimeout(() => {
      void copyRunner.maintain(true).catch((err) => log.warn('startup maintenance failed', err));
    }, 60_000).unref();
  }

  // One tick per settlement sweep (COPY_SETTLE_INTERVAL_MS, 5 min); the hourly
  // mark line rides the same ticks. Once a sweep is done its results go to the
  // dashboard at once, and the next tick's time with them - the header ring
  // counts down to it, so the page refreshes right after positions settle
  // instead of up to a whole DASHBOARD_INTERVAL_MS later.
  const sweepMs = cfg.copySettleIntervalMs;
  copyRunner.noteNextSweep(Date.now() + sweepMs);
  const markTimer = setInterval(() => {
    const tick = Date.now();
    const sweep = modules.copy ? copyRunner.maintain().catch(() => undefined) : Promise.resolve();
    void sweep.then(() => {
      copyRunner.noteNextSweep(tick + sweepMs);
      return dashboard.push(true);
    });
  }, sweepMs);
  markTimer.unref();

  // Its own timer rather than riding the mark tick: the dashboard is worth
  // refreshing more often than settlement is worth sweeping, and pacing it
  // separately keeps one from dictating the other.
  const dashboardTimer = setInterval(() => void dashboard.push(), Math.max(15_000, cfg.dashboardIntervalMs));
  dashboardTimer.unref();
  void dashboard.push(true);
  const commandTimer =
    cfg.dashboardCommandPollMs > 0 ? setInterval(() => void dashboard.pollCommands(), cfg.dashboardCommandPollMs) : null;
  commandTimer?.unref();

  // Copied wallets' settled P&L by category, for the target cards (target-pnl.ts).
  // Ticks every few minutes and syncs the wallets that are due; the first tick
  // waits like the startup sweep, so a restart's first signals go first.
  let targetPnlTimer: NodeJS.Timeout | null = null;
  let targetPnlStart: NodeJS.Timeout | null = null;
  if (dashboard.configured && cfg.targetPnlSyncMs > 0) {
    const targetPnl = new TargetPnlSync(cfg, store, () => copyRunner.roster.flatMap((b) => b.cfg.wallets));
    const tick = () => void targetPnl.tick().catch((err) => log.warn('target P&L sync failed', err));
    targetPnlStart = setTimeout(tick, 120_000);
    targetPnlStart.unref();
    targetPnlTimer = setInterval(tick, TARGET_PNL_TICK_MS);
    targetPnlTimer.unref();
    log.info(`  target P&L: each copied wallet topped up every ${Math.round(cfg.targetPnlSyncMs / 60_000)} min`);
  }

  shutdownHooks.push(() => {
    if (targetPnlStart) clearTimeout(targetPnlStart);
    if (targetPnlTimer) clearInterval(targetPnlTimer);
    clearInterval(dashboardTimer);
    clearInterval(registryTimer);
    if (commandTimer) clearInterval(commandTimer);
    clearInterval(markTimer);
    commands.stop();
    copyRunner.stop();
  });
  drainHooks.push(async () => {
    await copyRunner.drainReports();
    // A trailing burst of collapsed skips is still buffered at this point, and
    // draining above may have added more.
    copyRunner.flushLog();
  });

  await tracker.bootstrap();
  // Before the banner, so it reports the feed that actually came up rather
  // than the one that was configured. Bootstrap first: the watermark has to
  // exist before any chain fill is judged against it.
  const alertChain = await tracker.startChainFeed();

  await tracker.announceStartup({
    alertChain,
    alerts: modules.alerts,
    copy: modules.copy,
    copyNotify: modules.copyNotify,
    copyNotifyLive: modules.copyNotifyLive,
    copyNotifyPaper: modules.copyNotifyPaper,
    // The real account is read once here so a LIVE bot announces its actual
    // money rather than the virtual bankroll it never uses.
    bots: await Promise.all(
      copyRunner.roster.map(async (b) => ({
        cfg: b.cfg,
        enabled: copyRunner.isEnabled(b),
        liveCash: await copyRunner.liveCash(b),
      })),
    ),
  });
  await tracker.run();
}

main().catch((err) => {
  if (err instanceof ConfigError) {
    log.error(`configuration error: ${err.message}`);
    log.error('copy apps/bot/.env.example to apps/bot/.env and fill it in');
  } else {
    log.error('fatal', err);
  }
  process.exit(1);
});
