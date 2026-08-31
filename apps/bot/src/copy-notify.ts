import type { ModuleState } from './commands.js';
import type { Store } from './store.js';

/** Persisted per-bot copy-notification switch (independent of /copy&lt;N&gt; trading). */
export function copyNotifyBotKey(botId: number): string {
  return `copyNotify${botId}`;
}

/** Should this bot's fill / exit / settlement messages go to Telegram? */
export function shouldCopyNotify(
  modules: ModuleState,
  store: Store,
  botId: number,
  paper: boolean,
): boolean {
  if (!modules.copyNotify) return false;
  if (paper ? !modules.copyNotifyPaper : !modules.copyNotifyLive) return false;
  return store.isModuleEnabled(copyNotifyBotKey(botId), true);
}
