import { logger } from './logger.js';

const log = logger('telegram');

/** Telegram hard-rejects anything longer than this. */
const MAX_MESSAGE_LEN = 4096;
/** Telegram throttles a single channel at ~20 messages / minute. */
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 20;
const MAX_ATTEMPTS = 4;
const REQUEST_TIMEOUT_MS = 20_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface QueueItem {
  text: string;
  resolve: () => void;
}

/**
 * Serialised, rate-limited sender for one chat.
 *
 * Alerts are queued rather than fired directly so that a burst - five targets
 * piling into the same market at once - degrades into a steady drip instead of
 * tripping Telegram's per-channel flood limit and losing messages.
 */
export class TelegramNotifier {
  private readonly endpoint: string;
  private readonly queue: QueueItem[] = [];
  private readonly sentAt: number[] = [];
  private draining = false;
  private stopped = false;

  constructor(
    botToken: string,
    private readonly chatId: string,
    private readonly dryRun: boolean,
  ) {
    this.endpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;
  }

  /** Resolves once the message has actually been handed to Telegram. */
  send(text: string): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.queue.push({ text, resolve });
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
        await this.respectRateLimit();
        await this.deliver(item.text);
        item.resolve();
      }
    } finally {
      this.draining = false;
    }
  }

  private async respectRateLimit(): Promise<void> {
    const now = Date.now();
    while (this.sentAt.length > 0 && now - this.sentAt[0]! > WINDOW_MS) this.sentAt.shift();

    if (this.sentAt.length >= MAX_PER_WINDOW) {
      const waitMs = WINDOW_MS - (now - this.sentAt[0]!) + 250;
      log.warn(`local rate limit reached, holding ${Math.round(waitMs / 1000)}s`);
      await sleep(waitMs);
      this.sentAt.shift();
    }
  }

  private async deliver(text: string): Promise<void> {
    const body = text.length > MAX_MESSAGE_LEN ? `${text.slice(0, MAX_MESSAGE_LEN - 20)}\n…(truncated)` : text;

    if (this.dryRun) {
      log.info(`DRY_RUN message:\n${body}\n`);
      this.sentAt.push(Date.now());
      return;
    }

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const res = await fetch(this.endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            chat_id: this.chatId,
            text: body,
            parse_mode: 'HTML',
            disable_web_page_preview: true,
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

        if (res.ok) {
          this.sentAt.push(Date.now());
          return;
        }

        const payload = (await res.json().catch(() => ({}))) as {
          description?: string;
          parameters?: { retry_after?: number };
        };

        if (res.status === 429) {
          const retryAfter = payload.parameters?.retry_after ?? 5;
          log.warn(`429 from Telegram, retrying in ${retryAfter}s`);
          await sleep(retryAfter * 1000 + 500);
          continue;
        }

        // 400 is almost always malformed HTML in the message body. Retrying
        // cannot help, so log the reason loudly and drop just this alert.
        if (res.status >= 400 && res.status < 500) {
          log.error(`Telegram rejected message (${res.status}): ${payload.description ?? 'no description'}`);
          return;
        }

        log.warn(`Telegram ${res.status}, attempt ${attempt}/${MAX_ATTEMPTS}`);
      } catch (err) {
        log.warn(`Telegram request failed, attempt ${attempt}/${MAX_ATTEMPTS}`, err);
      }

      if (attempt < MAX_ATTEMPTS) await sleep(1000 * 2 ** (attempt - 1));
    }

    log.error('giving up on a Telegram message after all retries');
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
