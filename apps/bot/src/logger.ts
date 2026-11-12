import { inspect } from 'node:util';
import { formatLogTime } from './time.js';

type Level = 'debug' | 'info' | 'warn' | 'error';

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

let threshold = ORDER.info;

export function setLogLevel(level: string): void {
  const key = level.toLowerCase() as Level;
  threshold = ORDER[key] ?? ORDER.info;
}

function ts(): string {
  return formatLogTime(Date.now());
}

/**
 * RPC keys out of any text: the path after /v2/ or /v3/ (Alchemy, Infura) and
 * key-like query parameters. Every line and every error object the logger
 * prints goes through it - viem's errors carry the transport URL ("URL:
 * wss://polygon-mainnet.g.alchemy.com/v2/<key>"), and on 2026-11-05 a
 * collateral-read timeout wrote the Alchemy key into pm2-error.log that way.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/(\b(?:https?|wss?):\/\/[^\s"'`/]+\/v[23]\/)[^\s"'`/?#]+/gi, '$1…')
    .replace(/([?&](?:api[-_]?key|key|token|access[-_]?token)=)[^\s&"'`#]+/gi, '$1…');
}

function emit(level: Level, tag: string, msg: string, extra?: unknown): void {
  if (ORDER[level] < threshold) return;
  const line = redactSecrets(`${ts()} ${level.toUpperCase().padEnd(5)} [${tag}] ${msg}`);
  const stream = level === 'error' || level === 'warn' ? console.error : console.log;
  if (extra === undefined) stream(line);
  // Printed as console.* would print it (inspect: stack, cause, fields), then redacted.
  else stream(line, redactSecrets(typeof extra === 'string' ? extra : inspect(extra, { depth: 4 })));
}

export function logger(tag: string) {
  return {
    debug: (msg: string, extra?: unknown) => emit('debug', tag, msg, extra),
    info: (msg: string, extra?: unknown) => emit('info', tag, msg, extra),
    warn: (msg: string, extra?: unknown) => emit('warn', tag, msg, extra),
    error: (msg: string, extra?: unknown) => emit('error', tag, msg, extra),
  };
}

export type Logger = ReturnType<typeof logger>;
