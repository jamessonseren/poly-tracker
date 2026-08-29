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

function emit(level: Level, tag: string, msg: string, extra?: unknown): void {
  if (ORDER[level] < threshold) return;
  const line = `${ts()} ${level.toUpperCase().padEnd(5)} [${tag}] ${msg}`;
  const stream = level === 'error' || level === 'warn' ? console.error : console.log;
  if (extra === undefined) stream(line);
  else stream(line, extra);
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
