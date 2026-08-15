import type { Config } from './config.js';
import { logger } from './logger.js';
import type { Store } from './store.js';
import { escapeHtml } from './format.js';
import type { TelegramNotifier } from './telegram.js';

const log = logger('commands');

const POLL_TIMEOUT_S = 25;

const HELP = [
  '<b>Commands</b>',
  '/copy on|off — mirror trades',
  '/alerts on|off — notifications',
  '/status — current state',
  '/kill — stop copy trading now',
].join('\n');

interface TelegramChat {
  id: number;
  type?: string;
  username?: string;
  title?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: { text?: string; chat?: TelegramChat; from?: { id: number; username?: string } };
  channel_post?: { text?: string; chat?: TelegramChat; author_signature?: string };
}

export interface ModuleState {
  alerts: boolean;
  copy: boolean;
}

/**
 * Long-polls Telegram for commands and toggles the two modules.
 *
 * Commands are restricted to TELEGRAM_ADMIN_IDS rather than "anyone who can
 * post in the channel", because `/copy on` spends real money and channel
 * membership is a much weaker claim than identity. With no ids configured the
 * listener refuses to run at all - failing closed is the only safe default for
 * a control surface.
 */
export class CommandListener {
  private offset = 0;
  private running = false;
  private readonly base: string;

  constructor(
    private readonly cfg: Config,
    private readonly store: Store,
    private readonly notifier: TelegramNotifier,
    private readonly state: ModuleState,
    private readonly onKill: () => void,
  ) {
    this.base = `https://api.telegram.org/bot${cfg.telegramBotToken}`;
  }

  start(): void {
    if (this.cfg.telegramAdminIds.size === 0) {
      log.warn('TELEGRAM_ADMIN_IDS is empty - Telegram commands are disabled');
      return;
    }
    if (this.running) return;
    this.running = true;
    log.info(`listening for commands from ${this.cfg.telegramAdminIds.size} admin(s)`);
    if (this.cfg.telegramAllowChannelCommands) {
      log.warn(
        `commands accepted from the channel ${this.cfg.telegramChatId} — channel posts carry no user id, ` +
          'so anyone able to post there can control the bot (TELEGRAM_ALLOW_CHANNEL_COMMANDS=false to require DMs)',
      );
    }
    void this.loop();
  }

  stop(): void {
    this.running = false;
  }

  private async loop(): Promise<void> {
    while (this.running) {
      try {
        const res = await fetch(
          `${this.base}/getUpdates?timeout=${POLL_TIMEOUT_S}&offset=${this.offset}&allowed_updates=["message","channel_post"]`,
          { signal: AbortSignal.timeout((POLL_TIMEOUT_S + 10) * 1000) },
        );
        const body = (await res.json()) as { ok: boolean; result?: TelegramUpdate[] };
        if (!body.ok || !body.result) continue;

        for (const update of body.result) {
          this.offset = Math.max(this.offset, update.update_id + 1);
          await this.dispatch(update);
        }
      } catch {
        // Long-poll timeouts are normal; anything else retries on the next lap.
        await new Promise((r) => setTimeout(r, 2_000));
      }
    }
  }

  /**
   * Is this update allowed to control the bot?
   *
   * Two distinct paths, because Telegram identifies their senders differently:
   *
   *  - A direct message carries `from.id`, so it is checked against the admin
   *    allowlist. This is the strong form: it names a person.
   *  - A CHANNEL POST carries no `from` at all - Telegram attributes posts to
   *    the channel, not to whoever typed them. There is no user id to check,
   *    so the only thing that can be verified is that the post came from the
   *    bot's own configured channel. That means anyone able to post there can
   *    control the bot, which is why it is a deliberate opt-in.
   */
  private authorise(update: TelegramUpdate): { ok: boolean; who: string; reason?: string } {
    const userId = update.message?.from?.id;
    if (userId !== undefined) {
      return this.cfg.telegramAdminIds.has(userId)
        ? { ok: true, who: `user ${userId}` }
        : { ok: false, who: `user ${userId}`, reason: 'not in TELEGRAM_ADMIN_IDS' };
    }

    const chat = update.channel_post?.chat;
    if (!chat) return { ok: false, who: 'unknown sender' };

    if (!this.cfg.telegramAllowChannelCommands) {
      return {
        ok: false,
        who: `channel ${chat.title ?? chat.id}`,
        reason: 'channel commands are off — set TELEGRAM_ALLOW_CHANNEL_COMMANDS=true, or DM the bot instead',
      };
    }
    if (!this.isConfiguredChannel(chat)) {
      return { ok: false, who: `channel ${chat.title ?? chat.id}`, reason: 'not the configured channel' };
    }
    return { ok: true, who: `channel ${chat.title ?? chat.id}` };
  }

  /** Matches TELEGRAM_CHAT_ID in either "@name" or numeric-id form. */
  private isConfiguredChannel(chat: TelegramChat): boolean {
    const configured = this.cfg.telegramChatId.trim();
    if (configured.startsWith('@')) {
      return (chat.username ?? '').toLowerCase() === configured.slice(1).toLowerCase();
    }
    return String(chat.id) === configured;
  }

  private async dispatch(update: TelegramUpdate): Promise<void> {
    const msg = update.message ?? update.channel_post;
    const text = msg?.text?.trim();
    if (!text?.startsWith('/')) return;

    const auth = this.authorise(update);
    if (!auth.ok) {
      log.warn(`ignoring "${text.split(' ')[0]}" from ${auth.who}${auth.reason ? ` — ${auth.reason}` : ''}`);
      return;
    }

    // Strip the @botname Telegram appends in groups.
    const [rawCmd, arg] = text.split(/\s+/);
    const cmd = (rawCmd ?? '').split('@')[0]?.toLowerCase();

    switch (cmd) {
      case '/copy':
        await this.toggle('copy', arg);
        break;
      case '/alerts':
        await this.toggle('alerts', arg);
        break;
      case '/status':
        await this.notifier.send(this.renderStatus());
        break;
      case '/kill':
        this.state.copy = false;
        this.store.setModuleEnabled('copy', false);
        this.onKill();
        await this.notifier.send('🛑 <b>KILLED</b> — copy trading stopped. Alerts unaffected.\nRe-enable with /copy on');
        log.warn('kill switch used - copy trading disabled');
        break;
      case '/help':
      case '/start':
        await this.notifier.send(HELP);
        break;
      default:
        // The sender is authorised, so a miss is a typo - "/statis" silently
        // doing nothing is indistinguishable from the bot being broken.
        await this.notifier.send(`❓ Unknown command <code>${escapeHtml(cmd ?? '')}</code>\n\n${HELP}`);
        break;
    }
  }

  private async toggle(name: 'copy' | 'alerts', arg?: string): Promise<void> {
    const wanted = arg?.toLowerCase();
    if (wanted !== 'on' && wanted !== 'off') {
      await this.notifier.send(`Usage: <code>/${name} on</code> or <code>/${name} off</code>`);
      return;
    }

    const on = wanted === 'on';
    if (name === 'copy' && on && this.cfg.copyWallets.length === 0) {
      await this.notifier.send('⚠️ COPY_WALLETS is empty — nothing to copy. Set it in .env and restart.');
      return;
    }

    this.state[name] = on;
    this.store.setModuleEnabled(name, on);
    log.info(`${name} module ${on ? 'enabled' : 'disabled'} via Telegram`);

    const mode = name === 'copy' && on && this.cfg.copyPaper ? ' <i>(paper mode — no real orders)</i>' : '';
    await this.notifier.send(`${on ? '✅' : '⏸'} <b>${name}</b> ${on ? 'ON' : 'OFF'}${mode}`);
  }

  private renderStatus(): string {
    const stats = this.store.copyStats();
    const spent = this.store.spentToday();
    const lines = [
      '<b>poly-bot status</b>',
      '',
      `<b>Alerts:</b> ${this.state.alerts ? '✅ on' : '⏸ off'}`,
      `<b>Copy:</b>   ${this.state.copy ? '✅ on' : '⏸ off'}${this.cfg.copyPaper ? ' <i>(paper)</i>' : ''}`,
      '',
      `<b>Copy wallets:</b> ${this.cfg.copyWallets.length}`,
      `<b>Size:</b> $${this.cfg.copySizeUsd} · <b>max slip:</b> ${this.cfg.copyMaxSlippageCents}¢`,
      `<b>Spent today:</b> $${spent.toFixed(2)} of $${this.cfg.copyDailySpendLimitUsd}`,
      `<b>Open positions:</b> ${this.store.openCopyPositions()} of ${this.cfg.copyMaxOpenPositions}`,
      '',
      `<b>Copies:</b> ${stats.filled} filled · ${stats.skipped} skipped · ${stats.failed} failed`,
      `<b>Exits:</b> ${this.cfg.copyExitMode}`,
    ];

    if (this.cfg.copyPaper) {
      const balance = this.store.getPaperBalance(this.cfg.paperStartBalance);
      const start = this.store.getPaperStart(this.cfg.paperStartBalance);
      const realized = this.store.getRealizedPnl();
      lines.push(
        '',
        `<b>Paper balance:</b> $${balance.toFixed(2)} <i>(from $${start.toFixed(2)})</i>`,
        `<b>Realised P&amp;L:</b> ${realized >= 0 ? '+' : '-'}$${Math.abs(realized).toFixed(2)}`,
      );
    }
    return lines.join('\n');
  }
}
