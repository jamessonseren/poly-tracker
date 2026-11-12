import { logger } from './logger.js';

const log = logger('telegram');

/** Telegram hard-rejects anything longer than this. */
export const MAX_MESSAGE_LEN = 4096;
/** Stay under the hard limit so HTML closers and a footer still fit. */
const SAFE_MESSAGE_LEN = 4000;

const HTML_TAGS = ['b', 'i', 'code', 'pre'] as const;

/** Close any tags left open after a safe cut so parse_mode=HTML still validates. */
function closeOpenHtmlTags(text: string): string {
  const open: string[] = [];
  const re = /<(\/?)([a-z]+)(?:\s[^>]*)?>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const name = m[2]!.toLowerCase();
    if (!HTML_TAGS.includes(name as (typeof HTML_TAGS)[number])) continue;
    if (m[1] === '/') {
      const idx = open.lastIndexOf(name);
      if (idx >= 0) open.splice(idx, 1);
    } else {
      open.push(name);
    }
  }
  return text + [...open].reverse().map((t) => `</${t}>`).join('');
}

/**
 * Shrink one message without splitting it across Telegram posts.
 *
 * Exported for the length tests: the 4096 ceiling is a hard rejection, so the
 * boundary is worth asserting on directly rather than through a live send.
 */
export function fitTelegramHtml(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const suffix = '\n…(truncated)';
  let cut = maxLen - suffix.length;
  const nl = text.lastIndexOf('\n', cut);
  if (nl > cut * 0.5) cut = nl;

  // The closers and the suffix are appended AFTER the cut, so they have to be
  // paid for out of the same budget. Charging only for the suffix let a message
  // with tags left open come back longer than the hard limit - which Telegram
  // answers with a 400 that no retry can fix, so the message is simply lost.
  //
  // Trimming can open a tag as easily as close one (cutting away a </b> leaves
  // its <b> unclosed), so this measures rather than predicts. Two passes are
  // enough in practice; the cap is there so a pathological string cannot spin.
  for (let attempt = 0; attempt < 8 && cut > 0; attempt++) {
    const body = closeOpenHtmlTags(text.slice(0, cut).replace(/<[^>]*$/, '')) + suffix;
    if (body.length <= maxLen) return body;
    cut -= body.length - maxLen;
  }

  // Nothing fits with its markup intact. Drop the markup rather than the
  // message: plain text always validates and always fits.
  return text.slice(0, Math.max(0, maxLen - suffix.length)).replace(/<[^>]*>?/g, '') + suffix;
}

/**
 * Split long HTML into several Telegram posts, preferring blank-line breaks so
 * multi-paragraph messages stay intact.
 */
export function splitTelegramMessage(text: string, maxLen = SAFE_MESSAGE_LEN): string[] {
  if (text.length <= maxLen) return [text];

  const parts: string[] = [];
  let rest = text;

  while (rest.length > maxLen) {
    let cut = rest.lastIndexOf('\n\n', maxLen);
    if (cut < maxLen * 0.3) cut = rest.lastIndexOf('\n', maxLen);
    if (cut <= 0) {
      parts.push(fitTelegramHtml(rest, maxLen));
      return parts;
    }
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(/^\n+/, '');
  }
  if (rest) parts.push(rest);
  return parts;
}
/** Telegram throttles a single channel at ~20 NEW messages / minute. */
const WINDOW_MS = 60_000;
const MAX_SENDS_PER_WINDOW = 20;
/**
 * Edits are budgeted separately and more generously. The per-chat flood limit
 * applies to new messages; rewriting one already posted is far cheaper, and
 * sharing a single budget let a burst of fast alerts starve the very edits
 * that complete them.
 */
const MAX_EDITS_PER_WINDOW = 60;
const MAX_ATTEMPTS = 4;
const REQUEST_TIMEOUT_MS = 20_000;
/**
 * Ceiling on the backlog.
 *
 * Copy decisions no longer wait for their message to be delivered - a fill is
 * worth more than a notification about it - which removed the backpressure
 * that used to bound this queue implicitly. So it needs a bound of its own: a
 * burst that outruns 20/minute for long enough is producing alerts that will
 * be useless by the time they land.
 */
const MAX_QUEUE = 200;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type QueueItem =
  | { kind: 'send'; text: string; resolve: (id: number | null) => void }
  | { kind: 'edit'; messageId: number; text: string; resolve: (ok: boolean) => void };

/**
 * Serialised, rate-limited sender for one chat.
 *
 * Alerts are queued rather than fired directly so that a burst - five targets
 * piling into the same market at once - degrades into a steady drip instead of
 * tripping Telegram's per-channel flood limit and losing messages.
 */
export class TelegramNotifier {
  private readonly sendEndpoint: string;
  private readonly editEndpoint: string;
  private readonly queue: QueueItem[] = [];
  private readonly sentAt: number[] = [];
  private readonly editedAt: number[] = [];
  private draining = false;
  private stopped = false;
  /** Alerts discarded to keep the backlog bounded. Reported, never silent. */
  private dropped = 0;
  /** Stands in for real message ids under DRY_RUN so edits can be traced. */
  private dryRunSeq = 0;

  constructor(
    botToken: string,
    private readonly chatId: string,
    private readonly dryRun: boolean,
  ) {
    this.sendEndpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;
    this.editEndpoint = `https://api.telegram.org/bot${botToken}/editMessageText`;
  }

  /**
   * Post a new message. Resolves with its id once Telegram has it, or null if
   * it could not be delivered - callers use the id to edit it later.
   */
  send(text: string): Promise<number | null> {
    if (this.stopped) return Promise.resolve(null);
    return new Promise<number | null>((resolve) => {
      this.makeRoom();
      this.queue.push({ kind: 'send', text, resolve });
      void this.drain();
    });
  }

  /** Post long HTML as several messages, each within Telegram's length limit. */
  async sendLong(text: string): Promise<number | null> {
    const parts = splitTelegramMessage(text);
    let lastId: number | null = null;
    for (const part of parts) {
      lastId = await this.send(part);
    }
    return lastId;
  }

  /**
   * Keep the backlog bounded, dropping the STALEST new message first.
   *
   * Edits are spared deliberately. An edit completes a provisional alert that
   * is already sitting in the channel, so dropping one strands that message on
   * "still filling" forever - worse than a missing alert, not better.
   *
   * The dropped promise is resolved rather than left hanging: a caller that
   * does await this must not be parked for the life of the process.
   */
  private makeRoom(): void {
    if (this.queue.length < MAX_QUEUE) return;

    const idx = this.queue.findIndex((q) => q.kind === 'send');
    const [dropped] = this.queue.splice(idx === -1 ? 0 : idx, 1);
    if (!dropped) return;

    if (dropped.kind === 'send') dropped.resolve(null);
    else dropped.resolve(false);

    this.dropped++;
    // Loud once, then periodically - a dropped alert is a real loss of
    // visibility and must never be inferred from silence.
    if (this.dropped === 1 || this.dropped % 25 === 0) {
      log.warn(`alert backlog past ${MAX_QUEUE} - ${this.dropped} stale alert(s) dropped so far`);
    }
  }

  /**
   * Rewrite a message already in the channel.
   *
   * Editing does not re-notify subscribers, which is the whole point: an alert
   * can go out the moment a fill is spotted and then quietly complete itself as
   * the rest of the order arrives, without a second buzz.
   */
  edit(messageId: number, text: string): Promise<boolean> {
    if (this.stopped) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      this.makeRoom();
      this.queue.push({ kind: 'edit', messageId, text, resolve });
      void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;

    try {
      while (this.queue.length > 0) {
        const item = this.queue.shift();
        if (!item) break;
        await this.respectRateLimit(item.kind);
        if (item.kind === 'send') {
          item.resolve(await this.deliver(item.text));
        } else {
          item.resolve(await this.deliverEdit(item.messageId, item.text));
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private async respectRateLimit(kind: 'send' | 'edit'): Promise<void> {
    const stamps = kind === 'send' ? this.sentAt : this.editedAt;
    const max = kind === 'send' ? MAX_SENDS_PER_WINDOW : MAX_EDITS_PER_WINDOW;

    const now = Date.now();
    while (stamps.length > 0 && now - stamps[0]! > WINDOW_MS) stamps.shift();

    if (stamps.length >= max) {
      const waitMs = WINDOW_MS - (now - stamps[0]!) + 250;
      log.warn(`local ${kind} rate limit reached, holding ${Math.round(waitMs / 1000)}s`);
      await sleep(waitMs);
      stamps.shift();
    }
  }

  private async deliver(text: string): Promise<number | null> {
    const body = fitTelegramHtml(text, MAX_MESSAGE_LEN);

    if (this.dryRun) {
      log.info(`DRY_RUN message [id ${++this.dryRunSeq}]:\n${body}\n`);
      this.sentAt.push(Date.now());
      return this.dryRunSeq;
    }

    const result = await this.call<{ message_id?: number }>(this.sendEndpoint, {
      chat_id: this.chatId,
      text: body,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }, 'send');

    return result?.message_id ?? null;
  }

  private async deliverEdit(messageId: number, text: string): Promise<boolean> {
    const body = fitTelegramHtml(text, MAX_MESSAGE_LEN);

    if (this.dryRun) {
      log.info(`DRY_RUN edit [id ${messageId}]:\n${body}\n`);
      this.editedAt.push(Date.now());
      return true;
    }

    const result = await this.call<{ message_id?: number }>(this.editEndpoint, {
      chat_id: this.chatId,
      message_id: messageId,
      text: body,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }, 'edit');

    return result !== null;
  }

  /**
   * POST a Bot API method with the shared retry and rate-limit handling.
   *
   * Returns the `result` object, or null when the call failed in a way no
   * retry can fix.
   */
  private async call<T>(endpoint: string, payload: Record<string, unknown>, kind: 'send' | 'edit'): Promise<T | null> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

        const parsed = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          result?: T;
          description?: string;
          parameters?: { retry_after?: number };
        };

        if (res.ok) {
          (kind === 'send' ? this.sentAt : this.editedAt).push(Date.now());
          return parsed.result ?? ({} as T);
        }

        if (res.status === 429) {
          const retryAfter = parsed.parameters?.retry_after ?? 5;
          log.warn(`429 from Telegram, retrying in ${retryAfter}s`);
          await sleep(retryAfter * 1000 + 500);
          continue;
        }

        // Editing to identical text is a 400. It means the message is already
        // what we wanted, so treat it as success rather than an error.
        if (parsed.description?.includes('message is not modified')) {
          return {} as T;
        }

        // Any other 4xx is a malformed request - usually bad HTML in the body.
        // Retrying cannot help, so log the reason and drop this one.
        if (res.status >= 400 && res.status < 500) {
          log.error(`Telegram rejected request (${res.status}): ${parsed.description ?? 'no description'}`);
          return null;
        }

        log.warn(`Telegram ${res.status}, attempt ${attempt}/${MAX_ATTEMPTS}`);
      } catch (err) {
        log.warn(`Telegram request failed, attempt ${attempt}/${MAX_ATTEMPTS}`, err);
      }

      if (attempt < MAX_ATTEMPTS) await sleep(1000 * 2 ** (attempt - 1));
    }

    log.error('giving up on a Telegram request after all retries');
    return null;
  }

  /**
   * A direct message to one admin, outside the channel queue: the live
   * approval DMs, rare and wanted at once. `buttons` become an inline keyboard
   * (one row). Resolves with the message id, or null if it was not delivered -
   * Telegram refuses a DM to anyone who has not started a chat with the bot.
   */
  async direct(chatId: number, text: string, buttons: Array<{ text: string; data: string }> = []): Promise<number | null> {
    if (this.dryRun) {
      log.info(`DRY_RUN DM to ${chatId} [id ${++this.dryRunSeq}]:
${text}
`);
      return this.dryRunSeq;
    }
    const result = await this.call<{ message_id?: number }>(this.sendEndpoint, {
      chat_id: chatId,
      text: fitTelegramHtml(text, MAX_MESSAGE_LEN),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...(buttons.length > 0 ? { reply_markup: { inline_keyboard: [buttons.map((b) => ({ text: b.text, callback_data: b.data }))] } } : {}),
    }, 'send');
    return result?.message_id ?? null;
  }

  /** Rewrite a DM sent by `direct`, dropping its buttons - a decided request offers none. */
  async editDirect(chatId: number, messageId: number, text: string): Promise<boolean> {
    if (this.dryRun) {
      log.info(`DRY_RUN DM edit ${chatId}/${messageId}:
${text}
`);
      return true;
    }
    const result = await this.call(this.editEndpoint, {
      chat_id: chatId,
      message_id: messageId,
      text: fitTelegramHtml(text, MAX_MESSAGE_LEN),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [] },
    }, 'edit');
    return result !== null;
  }

  /**
   * Backlog health, for `/status`.
   *
   * A drop is a real loss of visibility, and until this existed the only trace
   * of one was a line in the pm2 log on whichever machine the bot happens to
   * run on - which is exactly the "inferred from silence" that makeRoom warns
   * about. A missing alert now has somewhere to be seen from the channel.
   */
  stats(): { queued: number; dropped: number; capacity: number } {
    return { queued: this.queue.length, dropped: this.dropped, capacity: MAX_QUEUE };
  }

  /** Let queued alerts finish before the process exits. */
  async flush(timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while ((this.queue.length > 0 || this.draining) && Date.now() < deadline) {
      await sleep(100);
    }
    this.stopped = true;
  }

  /** Verify the token and that the bot can post to the configured chat. */
  async verify(botToken: string): Promise<{ ok: boolean; detail: string }> {
    try {
      const meRes = await fetch(`https://api.telegram.org/bot${botToken}/getMe`, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const me = (await meRes.json()) as { ok: boolean; result?: { username?: string }; description?: string };
      if (!me.ok) return { ok: false, detail: `getMe failed: ${me.description ?? 'unknown error'}` };

      const chatRes = await fetch(`https://api.telegram.org/bot${botToken}/getChat?chat_id=${encodeURIComponent(this.chatId)}`, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const chat = (await chatRes.json()) as { ok: boolean; result?: { title?: string }; description?: string };
      if (!chat.ok) {
        return {
          ok: false,
          detail:
            `bot @${me.result?.username} cannot read chat ${this.chatId}: ${chat.description ?? 'unknown error'}\n` +
            '  For a private channel: add the bot as an administrator.',
        };
      }

      return { ok: true, detail: `@${me.result?.username} → ${chat.result?.title ?? this.chatId}` };
    } catch (err) {
      return { ok: false, detail: `could not reach Telegram: ${String(err)}` };
    }
  }
}
