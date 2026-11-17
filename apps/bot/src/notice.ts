/**
 * One layout for every operator message the bot sends to Telegram - registry
 * changes, live approvals, guards, feeds, reviews - so they read alike:
 *
 *   ⏸ Paper bot paused                     ← icon + title (bold)
 *   E-1026 · m03-cs2dota-d37d              ← the bot, then the portfolio
 *   #011 · m03-cs2dota-d37d · Esports
 *
 *   Status:    Active → Paused             ← what changed: before → after
 *   Max price: 90¢ → 49¢
 *   Wallet:    0x1234…abcd                  ← facts that did not change
 *
 *   Open positions are held.               ← what it means
 *   Dashboard (rio) · request #412          ← who asked (italic)
 *
 * Until 2026-11-17 the registry posted its raw log line
 * ("✅ registry set_status (dashboard:rio): E-1026 m03-…: active → paused"),
 * which named neither state clearly nor the portfolio.
 *
 * Every value is plain text and escaped here; only the layout is HTML.
 */
import { autoRange, isLiveSlot, type MarketCategory } from './config.js';
import { escapeHtml, shortAddress } from './format.js';
import { formatMark } from './portfolio-meta.js';

export interface NoticeChange {
  label: string;
  from: string;
  to: string;
}

export interface Notice {
  icon: string;
  title: string;
  /** The bot it concerns, as botRef() writes it. */
  bot?: string;
  /** The portfolio it concerns, as portfolioRef() writes it. */
  portfolio?: string;
  /** What changed. A change whose two sides are equal reads "x (unchanged)". */
  changes?: NoticeChange[];
  /** Facts that did not change. */
  fields?: Array<{ label: string; value: string }>;
  /** Plain sentences: what it means, what to do. */
  notes?: string[];
  /** Who asked, and the request number. */
  footer?: string;
}

/** The notice as Telegram HTML. */
export function renderNotice(n: Notice): string {
  const head = [`${n.icon} <b>${escapeHtml(n.title)}</b>`];
  if (n.bot) head.push(escapeHtml(n.bot));
  if (n.portfolio) head.push(escapeHtml(n.portfolio));
  const body: string[] = [];
  for (const c of n.changes ?? []) {
    body.push(
      c.from === c.to
        ? `<b>${escapeHtml(c.label)}:</b> ${escapeHtml(c.to)} <i>(unchanged)</i>`
        : `<b>${escapeHtml(c.label)}:</b> ${escapeHtml(c.from)} → <b>${escapeHtml(c.to)}</b>`,
    );
  }
  for (const f of n.fields ?? []) body.push(`<b>${escapeHtml(f.label)}:</b> ${escapeHtml(f.value)}`);
  const tail = (n.notes ?? []).filter(Boolean).map((l) => escapeHtml(l));
  if (n.footer) tail.push(`<i>${escapeHtml(n.footer)}</i>`);
  return [head.join('\n'), body.join('\n'), tail.join('\n')].filter((s) => s.length > 0).join('\n\n');
}

/** "E-1026 · m03-cs2dota-d37d", "Live 101 · main", "Paper 7 · 8th-cs2-x". */
export function botRef(bot: { id: number; label: string; paper?: boolean }): string {
  const r = autoRange(bot.id);
  const code = r ? `${r.letter}-${bot.id}` : isLiveSlot(bot.id) || bot.paper === false ? `Live ${bot.id}` : `Paper ${bot.id}`;
  return bot.label ? `${code} · ${bot.label}` : code;
}

export const categoryName = (c: string | null | undefined): string =>
  c ? `${c.charAt(0).toUpperCase()}${c.slice(1)}` : 'All categories';

/** "#011 · m03-cs2dota-d37d · Esports" - a live portfolio by its mark, name and category. */
export function portfolioRef(p: { wallet: string; category?: MarketCategory | string | null; label?: string; mark?: number | null }): string {
  const parts: string[] = [];
  if (p.mark !== undefined && p.mark !== null) parts.push(`#${formatMark(p.mark)}`);
  parts.push(p.label || shortAddress(p.wallet));
  parts.push(categoryName(p.category ?? null));
  return parts.join(' · ');
}

/**
 * Who asked, readably: `dashboard:rio` → "Dashboard (rio)", `telegram:@x` →
 * "Telegram (@x)", `loss-breaker` → "Loss breaker", a review's
 * `review 2026-11-12 (cursor)` → "Review 2026-11-12 (cursor)".
 */
export function actorName(actor: string): string {
  const one = (a: string): string => {
    const m = /^(dashboard|telegram):(.+)$/i.exec(a.trim());
    if (m) return `${m[1]!.charAt(0).toUpperCase()}${m[1]!.slice(1).toLowerCase()} (${m[2]})`;
    // Only a kebab name (loss-breaker) loses its hyphens; a date in "review 2026-11-03" keeps them.
    const t = /^[a-z]+(-[a-z]+)+$/i.test(a.trim()) ? a.trim().replace(/-/g, ' ') : a.trim();
    return t ? `${t.charAt(0).toUpperCase()}${t.slice(1)}` : 'Unknown';
  };
  // "dashboard:rio, confirmed by admin @x" names both.
  return actor
    .split(/,\s*/)
    .map((part, i) => (i === 0 ? one(part) : part))
    .join(', ');
}

/** A request's footer: who, and its number. */
export function requestFooter(actor: string, id?: number): string {
  return id === undefined ? actorName(actor) : `${actorName(actor)} · request #${id}`;
}

/** Dollars for a notice: $250, $0.50. */
export const noticeUsd = (v: number): string => `$${Number.isInteger(v) ? v.toLocaleString('en-US') : v.toFixed(2)}`;
/** A price as cents: 0.49 → 49¢. */
export const noticeCents = (p: number): string => `${Math.round(p * 1000) / 10}¢`;
