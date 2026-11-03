import { mapLimit } from './concurrency.js';
import type { Config, CopyBotConfig } from './config.js';
import { logger } from './logger.js';
import type { Store } from './store.js';
import { botName, escapeHtml, resolveTarget, shortAddress, walletLabel } from './format.js';
import { parseApprovalCallback } from './registry.js';
import type { TelegramNotifier } from './telegram.js';

const log = logger('commands');

const POLL_TIMEOUT_S = 25;

/**
 * Bots priced at once in `/status`.
 *
 * This multiplies: each bot's snapshot already marks its own positions six at a
 * time, so four bots is roughly two dozen price requests in flight. Enough to
 * turn a serial walk over eighteen books into something that answers promptly,
 * without turning a status command into a burst the exchange would throttle.
 */
const STATUS_PRICING_CONCURRENCY = 4;

const HELP = [
  '<b>Commands</b>',
  '/copy on|off — the whole copy module',
  '/copy&lt;N&gt; on|off — one bot, independently',
  '/copynotify on|off — all copy fill/settlement messages',
  '/copynotify live|paper on|off — live or paper copy messages only',
  '/copynotify&lt;N&gt; on|off — one bot&apos;s copy messages only',
  '/alerts on|off — watch-wallet trade alerts',
  '/mute &lt;target&gt; — silence alerts from one wallet',
  '/unmute &lt;target&gt;|all — let them through again',
  '/status — current state',
  '/balance [bot] — account statement, record and open positions',
  "/paper reset [bot] — start that bot's run over (asks to confirm)",
  '/stoplive — stop every live bot buying (paper keeps running)',
  '/kill — stop copy trading now',
].join('\n');

/**
 * Taken from the configured channel even with TELEGRAM_ALLOW_CHANNEL_COMMANDS
 * off: each only stops or reads, so the worst a stranger posting there can do
 * is stop the bot - and the kill switch should work from wherever you are.
 */
const SAFE_CHANNEL_COMMANDS = new Set(['/kill', '/stoplive', '/status', '/help']);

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
  /** A press on an inline button - the live approval DMs. */
  callback_query?: {
    id: string;
    from: { id: number; username?: string };
    data?: string;
    message?: { message_id: number; chat: TelegramChat };
  };
}

export interface ModuleState {
  alerts: boolean;
  copy: boolean;
  /** Master switch for copy fill / exit / failure / settlement messages. */
  copyNotify: boolean;
  copyNotifyLive: boolean;
  copyNotifyPaper: boolean;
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
/** The copy module's controls, wired in by the runner that owns them. */
export interface CopyControls {
  kill: () => void;
  /** Brings the chain feed up. Idempotent, so /copy on can always call it. */
  start: () => Promise<void>;
  /** Every configured bot, in slot order. */
  bots: () => Array<{ cfg: CopyBotConfig }>;
  isEnabled: (id: number) => boolean;
  setEnabled: (id: number, on: boolean) => void;
  isNotifyEnabled: (id: number) => boolean;
  setNotifyEnabled: (id: number, on: boolean) => void;
  balance: (id: number) => Promise<string>;
  /** Cash / equity snapshot for /status money lines (paper and live). */
  snapshot: (id: number) => Promise<{
    balance: number;
    startBalance: number;
    realized: number;
    unrealized: number;
    totalPnl: number;
  }>;
  resetPreview: (id: number) => { positions: number; closed: number; startBalance: number; realized: number };
  resetPaper: (id: number, to: number) => Promise<string>;
  /** /stoplive: every live bot stops buying; paper and open positions untouched. */
  stopLive: (who: string) => void;
  /** An admin's Confirm / Reject on a live request's DM. Returns the outcome line. */
  decideLive: (controlId: number, nonce: string, approve: boolean, who: string) => Promise<string>;
}

export class CommandListener {
  private offset = 0;
  private running = false;
  private readonly base: string;

  constructor(
    private readonly cfg: Config,
    private readonly store: Store,
    private readonly notifier: TelegramNotifier,
    private readonly state: ModuleState,
    /** Owned by the copy runner, which holds the ledger these read and write. */
    private readonly copy: CopyControls,
    /** Brings the alert chain feed up or down with `/alerts`. */
    private readonly onAlerts: (on: boolean) => Promise<void> = async () => {},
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
          `${this.base}/getUpdates?timeout=${POLL_TIMEOUT_S}&offset=${this.offset}&allowed_updates=["message","channel_post","callback_query"]`,
          { signal: AbortSignal.timeout((POLL_TIMEOUT_S + 10) * 1000) },
        );
        const body = (await res.json()) as {
          ok: boolean;
          result?: TelegramUpdate[];
          parameters?: { retry_after?: number };
        };
        if (!body.ok || !body.result) {
          // An error answer comes back at once, so going straight round again
          // turns one refusal into a burst: 41 of the 427 getUpdates errors on
          // 2026-11-03 were 429s. Wait as long as Telegram asks, else 5s.
          const waitS = Math.min(body.parameters?.retry_after ?? 5, 60);
          await new Promise((r) => setTimeout(r, waitS * 1000));
          continue;
        }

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
  private authorise(update: TelegramUpdate, cmd = ''): { ok: boolean; who: string; reason?: string } {
    const userId = update.message?.from?.id;
    if (userId !== undefined) {
      return this.cfg.telegramAdminIds.has(userId)
        ? { ok: true, who: `user ${userId}` }
        : { ok: false, who: `user ${userId}`, reason: 'not in TELEGRAM_ADMIN_IDS' };
    }

    const chat = update.channel_post?.chat;
    if (!chat) return { ok: false, who: 'unknown sender' };

    if (!this.cfg.telegramAllowChannelCommands && !(SAFE_CHANNEL_COMMANDS.has(cmd) && this.isConfiguredChannel(chat))) {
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
    if (update.callback_query) {
      await this.onButton(update.callback_query);
      return;
    }
    const msg = update.message ?? update.channel_post;
    const text = msg?.text?.trim();
    if (!text?.startsWith('/')) return;

    // Strip the @botname Telegram appends in groups.
    const [rawCmd, arg, ...rest] = text.trim().split(/\s+/);
    const cmd = (rawCmd ?? '').split('@')[0]?.toLowerCase();

    const auth = this.authorise(update, cmd);
    if (!auth.ok) {
      log.warn(`ignoring "${text.split(' ')[0]}" from ${auth.who}${auth.reason ? ` — ${auth.reason}` : ''}`);
      return;
    }

    // `/copy2 on` - a bot's own switch, independent of the others.
    const perBot = /^\/copy(\d+)$/.exec(cmd ?? '');
    if (perBot) {
      await this.toggleBot(Number(perBot[1]), arg);
      return;
    }

    const perBotNotify = /^\/copynotify(\d+)$/.exec(cmd ?? '');
    if (perBotNotify) {
      await this.toggleBotNotify(Number(perBotNotify[1]), arg);
      return;
    }

    switch (cmd) {
      case '/copy':
        await this.toggle('copy', arg);
        break;
      case '/alerts':
        await this.toggle('alerts', arg);
        break;
      case '/copynotify':
        await this.toggleCopyNotify(arg, rest);
        break;
      case '/mute':
        await this.mute(arg, true);
        break;
      case '/unmute':
        await this.mute(arg, false);
        break;
      case '/status':
        await this.notifier.sendLong(await this.renderStatus());
        break;
      case '/balance':
      case '/paper':
        // `/paper reset` is a different command wearing the same prefix; it
        // used to fall through to the balance report and silently do nothing,
        // which reads exactly like a reset that failed to take.
        if (arg === 'reset') {
          await this.paperReset(rest);
          break;
        }
        // Marks every open position against the live book, so it is a handful
        // of requests rather than a database read - report the failure instead
        // of leaving the command looking dead.
        try {
          // `/balance` alone is enough when there is only one bot; with several
          // it names which, rather than guessing.
          const target = await this.pickBot(arg, 'balance');
          if (!target) break;
          await this.notifier.send(await this.copy.balance(target.cfg.id));
        } catch (err) {
          log.warn('balance report failed', err);
          await this.notifier.send('⚠️ Could not price open positions just now — try again in a moment.');
        }
        break;
      case '/stoplive':
        this.copy.stopLive(auth.who);
        break;
      case '/kill':
        this.state.copy = false;
        this.store.setModuleEnabled('copy', false);
        this.copy.kill();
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

  /**
   * Confirm / Reject on a live request's DM - the second factor of the live
   * approval flow. Only an admin (TELEGRAM_ADMIN_IDS) pressing it in their own
   * private chat counts: a button press always names its user, and a forwarded
   * or group copy of the message is refused. The request's nonce must match,
   * which registry.decideApproval checks.
   */
  private async onButton(q: NonNullable<TelegramUpdate['callback_query']>): Promise<void> {
    const parsed = parseApprovalCallback(q.data ?? '');
    let answer: string;
    if (!parsed) {
      answer = 'Unknown button.';
    } else if (!this.cfg.telegramAdminIds.has(q.from.id)) {
      answer = 'Only an admin can decide this.';
      log.warn(`live request #${parsed.controlId}: button from user ${q.from.id} ignored - not in TELEGRAM_ADMIN_IDS`);
    } else if (q.message?.chat.type !== 'private') {
      answer = 'Decide this in your private chat with the bot.';
      log.warn(`live request #${parsed.controlId}: button outside a private chat ignored`);
    } else {
      const who = `admin ${q.from.username ? `@${q.from.username}` : q.from.id}`;
      try {
        answer = await this.copy.decideLive(parsed.controlId, parsed.nonce, parsed.approve, who);
      } catch (err) {
        log.error(`live request #${parsed.controlId}: deciding failed`, err);
        answer = 'Failed - nothing was changed. See the logs.';
      }
    }
    await fetch(`${this.base}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callback_query_id: q.id, text: answer.slice(0, 190) }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
  }

  /**
   * `/mute <target>` and `/unmute <target>|all`.
   *
   * Silences ALERTS about one wallet and nothing else. Its trades are still
   * recorded, so it keeps counting toward other targets' consensus banners, and
   * a copy bot following it keeps trading and keeps reporting - money moving is
   * always worth a message. This is a volume control, not an off switch.
   */
  private async mute(arg: string | undefined, on: boolean): Promise<void> {
    const verb = on ? 'mute' : 'unmute';

    if (!arg) {
      await this.notifier.send(this.renderMuteList(verb));
      return;
    }

    if (!on && arg.toLowerCase() === 'all') {
      const muted = this.mutedNow();
      for (const w of muted) this.store.setWalletMuted(w, false);
      await this.notifier.send(
        muted.length === 0
          ? 'Nothing was muted.'
          : `🔔 <b>Unmuted ${muted.length} target${muted.length === 1 ? '' : 's'}</b>\n` +
              muted.map((w) => `• ${escapeHtml(walletLabel(w, this.cfg))}`).join('\n'),
      );
      return;
    }

    const wallet = resolveTarget(arg, this.cfg.targetWallets, this.cfg);
    if (!wallet) {
      await this.notifier.send(
        `❓ No tracked wallet matches <code>${escapeHtml(arg)}</code>\n\n${this.renderMuteList(verb)}`,
      );
      return;
    }

    const already = this.store.isWalletMuted(wallet, this.cfg.alertMutedWallets.includes(wallet));
    this.store.setWalletMuted(wallet, on);
    const name = escapeHtml(walletLabel(wallet, this.cfg));

    if (already === on) {
      await this.notifier.send(`${name} was already ${on ? 'muted' : 'unmuted'}.`);
      return;
    }
    log.info(`${verb}d alerts for ${walletLabel(wallet, this.cfg)}`);
    await this.notifier.send(
      on
        ? `🔕 <b>Muted ${name}</b>\nIts trades are still recorded and still count toward other targets' consensus. ` +
            'Copy bots following it are unaffected.\nUndo with <code>/unmute ' +
            escapeHtml(shortAddress(wallet)) +
            '</code>'
        : `🔔 <b>Unmuted ${name}</b> — its alerts are back.`,
    );
  }

  /** Wallets muted right now, honouring the env default for untouched rows. */
  private mutedNow(): string[] {
    const out = new Set(this.store.mutedWallets());
    for (const w of this.cfg.alertMutedWallets) {
      if (this.store.isWalletMuted(w, true)) out.add(w);
    }
    return this.cfg.targetWallets.filter((w) => out.has(w));
  }

  private renderMuteList(verb: string): string {
    const muted = new Set(this.mutedNow());
    return [
      `Usage: <code>/${verb} &lt;alias or address&gt;</code>`,
      ...(verb === 'unmute' ? ['<code>/unmute all</code> clears every mute.'] : []),
      '',
      '<b>Targets</b>',
      ...this.cfg.targetWallets.map(
        (w) =>
          `${muted.has(w) ? '🔕' : '🔔'} ${escapeHtml(walletLabel(w, this.cfg))} ` +
          `<code>${escapeHtml(shortAddress(w))}</code>`,
      ),
    ].join('\n');
  }

  private async toggleCopyNotify(arg?: string, rest: string[] = []): Promise<void> {
    const head = arg?.toLowerCase();
    if (head === 'live' || head === 'paper') {
      const wanted = rest[0]?.toLowerCase();
      if (wanted !== 'on' && wanted !== 'off') {
        await this.notifier.send(
          `Usage: <code>/copynotify ${head} on</code> or <code>/copynotify ${head} off</code>`,
        );
        return;
      }
      const key = head === 'live' ? 'copyNotifyLive' : 'copyNotifyPaper';
      const on = wanted === 'on';
      this.state[key] = on;
      this.store.setModuleEnabled(key, on);
      log.info(`copy notify ${head} ${on ? 'enabled' : 'disabled'} via Telegram`);
      const note =
        !on
          ? '\n<i>Copy bots keep trading — only ' +
            (head === 'live' ? 'live' : 'paper') +
            ' fill and settlement messages are silenced.</i>'
          : '';
      await this.notifier.send(
        `${on ? '✅' : '⏸'} <b>copy notify ${head}</b> ${on ? 'ON' : 'OFF'}${note}`,
      );
      return;
    }
    await this.toggle('copyNotify', arg);
  }

  private async toggle(name: 'copy' | 'alerts' | 'copyNotify', arg?: string): Promise<void> {
    const wanted = arg?.toLowerCase();
    const label = name === 'copyNotify' ? 'copy notify' : name;
    if (wanted !== 'on' && wanted !== 'off') {
      const cmd = name === 'copyNotify' ? 'copynotify' : name;
      await this.notifier.send(`Usage: <code>/${cmd} on</code> or <code>/${cmd} off</code>`);
      return;
    }

    const on = wanted === 'on';
    if (name === 'copy' && on && this.cfg.copyWallets.length === 0) {
      await this.notifier.send('⚠️ COPY_WALLETS is empty — nothing to copy. Set it in .env and restart.');
      return;
    }

    this.state[name] = on;
    this.store.setModuleEnabled(name, on);
    // The watcher is started at boot only when copy was already on, so turning
    // it on later - or after /kill - has to actually bring the feed up. Without
    // this the module reports itself enabled while nothing is listening.
    if (name === 'copy') {
      if (on) await this.copy.start();
      else this.copy.kill();
    }
    if (name === 'alerts') await this.onAlerts(on);
    log.info(`${label} ${on ? 'enabled' : 'disabled'} via Telegram`);

    // Only claim 'no real orders' when that is true of every bot.
    const allPaper = this.copy.bots().every((b) => b.cfg.paper);
    const live = this.copy.bots().filter((b) => !b.cfg.paper).map((b) => b.cfg.label);
    const mode =
      name !== 'copy' || !on
        ? ''
        : allPaper
          ? ' <i>(paper mode — no real orders)</i>'
          : ` <i>(⚠️ LIVE: ${escapeHtml(live.join(', '))})</i>`;
    const note =
      name === 'copyNotify' && !on
        ? '\n<i>Copy bots keep trading — only fill and settlement messages are silenced.</i>'
        : '';
    await this.notifier.send(`${on ? '✅' : '⏸'} <b>${label}</b> ${on ? 'ON' : 'OFF'}${mode}${note}`);
  }

  /**
   * `/copy<N> on|off` - one bot's own switch.
   *
   * Independent of `/copy`, which gates the whole module: turning a single bot
   * off leaves the others trading, which is the point of running several.
   */
  private async toggleBot(id: number, wanted?: string): Promise<void> {
    const bot = this.copy.bots().find((b) => b.cfg.id === id);
    if (!bot) {
      const known = this.copy.bots().map((b) => `/copy${b.cfg.id}`).join(', ');
      await this.notifier.send(
        `❓ There is no copy bot ${id}.` + (known ? `\n\nConfigured: ${escapeHtml(known)}` : ''),
      );
      return;
    }
    if (wanted !== 'on' && wanted !== 'off') {
      const state = this.copy.isEnabled(id) ? 'on' : 'off';
      await this.notifier.send(
        `<b>${escapeHtml(botName(bot.cfg))}</b> is currently <b>${state}</b>.\n` +
          `Usage: <code>/copy${id} on</code> or <code>/copy${id} off</code>`,
      );
      return;
    }

    const on = wanted === 'on';
    this.copy.setEnabled(id, on);
    log.info(`copy bot ${bot.cfg.label} ${on ? 'enabled' : 'disabled'} via Telegram`);

    const note = on && !this.state.copy ? '\n\n⚠️ <i>The copy module itself is off — run /copy on.</i>' : '';
    await this.notifier.send(
      `${on ? '✅' : '⏸'} <b>${escapeHtml(botName(bot.cfg))}</b> ${on ? 'ON' : 'OFF'}` +
        `${bot.cfg.paper ? ' <i>(paper)</i>' : ' <b>⚠️ LIVE</b>'}${note}`,
    );
  }

  /**
   * `/copynotify<N> on|off` — one bot's copy messages, independent of trading.
   */
  private async toggleBotNotify(id: number, wanted?: string): Promise<void> {
    const bot = this.copy.bots().find((b) => b.cfg.id === id);
    if (!bot) {
      const known = this.copy.bots().map((b) => `/copynotify${b.cfg.id}`).join(', ');
      await this.notifier.send(
        `❓ There is no copy bot ${id}.` + (known ? `\n\nConfigured: ${escapeHtml(known)}` : ''),
      );
      return;
    }
    if (wanted !== 'on' && wanted !== 'off') {
      const state = this.copy.isNotifyEnabled(id) ? 'on' : 'off';
      await this.notifier.send(
        `<b>${escapeHtml(botName(bot.cfg))}</b> copy notify is <b>${state}</b>.\n` +
          `Usage: <code>/copynotify${id} on</code> or <code>/copynotify${id} off</code>`,
      );
      return;
    }

    const on = wanted === 'on';
    this.copy.setNotifyEnabled(id, on);
    log.info(`copy notify for ${bot.cfg.label} ${on ? 'enabled' : 'disabled'} via Telegram`);

    const note = on
      ? ''
      : '\n<i>This bot keeps trading — only its fill and settlement messages are silenced.</i>';
    await this.notifier.send(
      `${on ? '✅' : '⏸'} <b>${escapeHtml(botName(bot.cfg))}</b> copy notify ${on ? 'ON' : 'OFF'}` +
        `${bot.cfg.paper ? ' <i>(paper)</i>' : ' <b>⚠️ LIVE</b>'}${note}`,
    );
  }

  /**
   * Resolve `1` / `copy1` / a label to a bot, or explain the options.
   *
   * With one bot configured an omitted argument means that bot; with several it
   * is ambiguous, and guessing would send money somewhere the operator did not
   * name.
   */
  private async pickBot(arg: string | undefined, verb: string): Promise<{ cfg: CopyBotConfig } | null> {
    const bots = this.copy.bots();
    if (bots.length === 0) {
      await this.notifier.send('<i>No copy bots configured.</i>');
      return null;
    }
    if (arg === undefined) {
      if (bots.length === 1) return bots[0] ?? null;
      const list = bots.map((b) => `<code>/${verb} ${b.cfg.id}</code> — ${escapeHtml(botName(b.cfg))}`).join('\n');
      await this.notifier.send(`Which bot?\n\n${list}`);
      return null;
    }
    const key = arg.toLowerCase().replace(/^copy/, '');
    const found = bots.find((b) => String(b.cfg.id) === key || b.cfg.label.toLowerCase() === arg.toLowerCase());
    if (!found) {
      await this.notifier.send(`❓ No copy bot called <code>${escapeHtml(arg)}</code>.`);
      return null;
    }
    return found;
  }

  /**
   * `/paper reset [confirm] [amount]` - start a new paper run.
   *
   * Confirmation is required because this discards the trade record, and that
   * record is usually the whole product of the run. The preview names what
   * would be lost rather than asking abstractly.
   */
  private async paperReset(args: string[]): Promise<void> {
    const named = args.find((a) => a !== 'confirm' && a !== 'yes' && Number.isNaN(Number(a)));
    const target = await this.pickBot(named ?? (this.copy.bots().length === 1 ? undefined : args[0]), 'paper reset');
    if (!target) return;
    args = args.filter((a) => a !== String(target.cfg.id) && a.toLowerCase() !== target.cfg.label.toLowerCase());

    // Per bot, not per module: with mixed modes a live bot sits beside paper
    // ones, and only its own results are off limits.
    if (!target.cfg.paper) {
      await this.notifier.send(
        `⚠️ <b>Refused</b> — <b>${escapeHtml(botName(target.cfg))}</b> is LIVE.\n\n` +
          '<i>Reset only ever clears paper results; real positions and their history are never touched.</i>',
      );
      return;
    }

    const confirmed = args.some((a) => a === 'confirm' || a === 'yes');
    const amountArg = args.find((a) => a !== 'confirm' && a !== 'yes');
    const amount = amountArg === undefined ? target.cfg.paperStartBalance : Number(amountArg);
    if (!Number.isFinite(amount) || amount <= 0) {
      await this.notifier.send(`❓ <code>${escapeHtml(amountArg ?? '')}</code> is not a bankroll amount.`);
      return;
    }

    if (!confirmed) {
      const p = this.copy.resetPreview(target.cfg.id);
      await this.notifier.send(
        [
          `♻️ <b>Reset ${escapeHtml(botName(target.cfg))}?</b>`,
          '',
          'This discards:',
          `• ${p.closed} closed trade${p.closed === 1 ? '' : 's'}`,
          `• ${p.positions} open position${p.positions === 1 ? '' : 's'}`,
          `• realised P&amp;L of ${p.realized >= 0 ? '+' : '-'}$${Math.abs(p.realized).toFixed(2)}`,
          '',
          `New bankroll would be <b>$${amount.toFixed(2)}</b>.`,
          '',
          `Send <code>/paper reset ${target.cfg.id} confirm${amountArg ? ` ${escapeHtml(amountArg)}` : ''}</code> to go ahead.`,
        ].join('\n'),
      );
      return;
    }

    try {
      await this.notifier.send(await this.copy.resetPaper(target.cfg.id, amount));
      log.warn(`paper run reset to $${amount.toFixed(2)} via Telegram`);
    } catch (err) {
      log.error('paper reset failed', err);
      await this.notifier.send('⚠️ Reset failed — nothing was changed. See the logs.');
    }
  }

  private async renderStatus(): Promise<string> {
    const lines = [
      '<b>poly-bot status</b>',
      '',
      `<b>Alerts:</b> ${this.state.alerts ? '✅ on' : '⏸ off'}`,
      `<b>Copy:</b>   ${this.state.copy ? '✅ on' : '⏸ off'}`,
      `<b>Copy notify:</b> ${this.state.copyNotify ? '✅ on' : '⏸ off'} ` +
        `(live ${this.state.copyNotifyLive ? '✅' : '⏸'} · paper ${this.state.copyNotifyPaper ? '✅' : '⏸'})`,
    ];

    // A dropped alert looks exactly like a quiet market from the channel, so
    // the backlog reports itself. Silent while healthy: a queue that is draining
    // normally is not news, and a line that is always there stops being read.
    const q = this.notifier.stats();
    if (q.dropped > 0 || q.queued > q.capacity / 2) {
      lines.push(
        `<b>Alert queue:</b> ${q.queued}/${q.capacity} waiting` +
          (q.dropped > 0 ? ` · ⚠️ <b>${q.dropped} dropped</b> since start` : ''),
      );
    }

    // Muted targets are reported here because a silenced wallet is otherwise
    // indistinguishable from one that has stopped trading.
    const muted = this.mutedNow();
    if (muted.length > 0) {
      lines.push(
        `<b>Muted:</b>  🔕 ${muted.length} of ${this.cfg.targetWallets.length} — ` +
          muted.map((w) => escapeHtml(walletLabel(w, this.cfg))).join(', '),
      );
    }

    const bots = this.copy.bots();

    // Priced first, and all at once. A snapshot marks the bot's whole open book
    // against the live feed - a request per position - so walking the bots one
    // at a time made /status by far the slowest thing here, and the update loop
    // handles commands in series, so everything else queued behind it.
    const snapshots = await mapLimit(bots, STATUS_PRICING_CONCURRENCY, async (bot) => {
      try {
        return await this.copy.snapshot(bot.cfg.id);
      } catch (err) {
        // One bot that cannot be priced says so on its own line; the rest of
        // the report is unaffected.
        log.warn(`status money line failed for ${bot.cfg.label}`, err);
        return null;
      }
    });

    // One block per bot. They have separate bankrolls and separate books, so a
    // single combined figure would describe nothing that actually exists.
    for (const [index, bot] of bots.entries()) {
      const b = bot.cfg;
      const stats = this.store.copyStats(b.id);
      const spent = this.store.spentToday(b.id, b.paper);
      const open = this.store.openCopyPositions(b.id, b.paper);
      const closed = this.store.closedTrades(b.id, b.paper);
      const wins = closed.filter((t) => t.pnl > 0).length;
      const losses = closed.filter((t) => t.pnl < 0).length;
      const decided = wins + losses;
      const winRate =
        decided === 0
          ? 'win rate —'
          : `${wins}W/${losses}L · ${((wins / decided) * 100).toFixed(0)}% win`;
      const shape =
        b.mode === 'consensus'
          ? `consensus ${b.consensusCount}+ of ${b.wallets.length} · ${Math.round(b.consensusWindowMs / 60_000)}m`
          : `mirror · ${b.wallets.length} wallet(s)`;

      lines.push(
        '',
        `<b>${escapeHtml(botName(b))}</b> ${b.paper ? '<i>paper</i>' : '<b>⚠️ LIVE</b>'} — ` +
          `${this.copy.isEnabled(b.id) ? '✅ on' : '⏸ off'} · notify ${this.copy.isNotifyEnabled(b.id) ? '✅' : '⏸'}`,
        `<code>${escapeHtml(shape)}</code>`,
        `Size $${b.sizeUsd} (${b.sizeMode}) · slip ${b.maxSlippageCents}¢ · exits ${b.exitMode}`,
        `Spent today $${spent.toFixed(2)} of $${b.dailySpendLimitUsd} · open ${open} of ${b.maxOpenPositions}`,
        `${stats.filled} filled · ${stats.skipped} skipped · ${stats.failed} failed` +
          `${stats.unconfirmed > 0 ? ` · ${stats.unconfirmed} unconfirmed` : ''} · ${winRate}`,
      );

      // Live bots have no virtual bankroll line historically — cash and total
      // P&L still matter, and omitting them made /status look unfinished next
      // to paper. Snapshot marks open positions so unrealised is included.
      const snap = snapshots[index];
      if (snap) {
        const pnl = snap.totalPnl;
        const money = (v: number) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;
        lines.push(
          `${b.paper ? 'Bankroll' : 'Cash'} $${snap.balance.toFixed(2)} ` +
            `<i>(from $${snap.startBalance.toFixed(2)})</i> · ` +
            `pnl ${money(pnl)} · realised ${money(snap.realized)}`,
        );
      } else {
        lines.push('<i>cash/pnl unavailable</i>');
      }
    }

    if (bots.length === 0) lines.push('', '<i>No copy bots configured.</i>');
    return lines.join('\n');
  }
}
