export type BotMode = 'all' | 'live' | 'paper';

export function parseMode(value: string | string[] | undefined): BotMode {
  const v = Array.isArray(value) ? value[0] : value;
  if (v === 'live' || v === 'paper') return v;
  return 'all';
}

export function filterBots<T extends { paper: boolean }>(rows: T[], mode: BotMode): T[] {
  if (mode === 'live') return rows.filter((b) => !b.paper);
  if (mode === 'paper') return rows.filter((b) => b.paper);
  return rows;
}

export function modeLabel(mode: BotMode): string {
  if (mode === 'live') return 'live';
  if (mode === 'paper') return 'paper';
  return 'all bots';
}
