/**
 * Reset paper trading history for every paper-configured bot, or only the
 * slots given. Live rows are never touched. Stop the bot first: a running
 * process keeps its own view of the ledger.
 *
 *   npx tsx src/scripts/reset-all-paper.ts
 *   npx tsx src/scripts/reset-all-paper.ts --slots=4,5,13
 */
import { loadConfig } from '../config.js';
import { TradeLog } from '../copy/tradelog.js';
import { logger } from '../logger.js';
import { Store } from '../store.js';

const log = logger('reset-paper');

function main(): void {
  const cfg = loadConfig();
  const store = new Store(cfg.dbPath);

  const slotArg = process.argv.find((a) => a.startsWith('--slots='))?.slice('--slots='.length);
  const slots = slotArg ? new Set(slotArg.split(',').map((s) => Number(s.trim()))) : null;
  if (slots) {
    const unknown = [...slots].filter((s) => !cfg.copyBots.some((b) => b.id === s));
    if (unknown.length > 0) {
      log.error(`no configured bot in slot(s) ${unknown.join(', ')} — nothing reset`);
      store.close();
      process.exit(1);
    }
  }
  const chosen = cfg.copyBots.filter((b) => !slots || slots.has(b.id));
  const paper = chosen.filter((b) => b.paper);
  const live = chosen.filter((b) => !b.paper);
  if (live.length > 0) {
    log.info(`leaving ${live.length} LIVE bot(s) untouched: ${live.map((b) => b.label).join(', ')}`);
  }
  if (paper.length === 0) {
    log.warn('no paper bots configured — nothing to reset');
    store.close();
    return;
  }

  let totalPos = 0;
  let totalEntries = 0;
  for (const bot of paper) {
    const to = bot.paperStartBalance;
    const cleared = store.resetPaperRun(bot.id);
    store.setPaperBalance(bot.id, to);
    store.setMeta(`paper_start_balance_${bot.id}`, String(to));

    const tradeLog = new TradeLog(cfg.logDir, bot.label, true);
    tradeLog.startNewRun({
      botId: bot.id,
      label: bot.label,
      paper: true,
      mode: bot.mode,
      sizeUsd: bot.sizeUsd,
      exitMode: bot.exitMode,
      wallets: bot.wallets,
      startBalance: to,
    });
    tradeLog.writeSnapshot(
      {
        balance: to,
        equity: to,
        realized: 0,
        unrealized: 0,
        openPositions: 0,
        totalPnl: 0,
        startBalance: to,
      },
      `reset to ${to.toFixed(2)}`,
    );
    tradeLog.flush();

    totalPos += cleared.positions;
    totalEntries += cleared.entries;
    log.info(
      `#${bot.id} ${bot.label}: bankroll $${to.toFixed(2)} · ` +
        `discarded ${cleared.positions} pos · released ${cleared.entries} entries`,
    );
  }

  store.close();
  log.info(
    `done — ${paper.length} paper bot(s) reset · ${totalPos} positions · ${totalEntries} entry claims`,
  );
}

main();
