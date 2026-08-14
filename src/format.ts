import type { Config } from './config.js';
import { disciplineLabel } from './esports.js';
import type { ConsensusResult } from './overlap.js';
import { formatDateTime } from './time.js';
import type { PositionEvent, RemainingPosition } from './types.js';

/** Totals for one wallet on one outcome, summed over separate orders. */
export interface TrackedTotals {
  /** How many separate position events, including the one being reported. */
  count: number;
  size: number;
  usd: number;
}

/**
 * Live context around the trade that triggered an alert.
 *
 * Used mainly so a scale-in can restate the whole position (live holding when
 * available, otherwise the bot's own tracked totals).
 */
export interface PositionContext {
  /** Current holding from the positions API. Null when the lookup failed. */
  holding: RemainingPosition | null;
  /** What this bot has itself observed on this outcome+side. */
  tracked: TrackedTotals;
}

/** Telegram HTML parse_mode only requires these three to be escaped. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function walletLabel(address: string, cfg: Config): string {
  return cfg.walletAliases.get(address.toLowerCase()) ?? shortAddress(address);
}

function num(value: number, decimals: number): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function usd(value: number): string {
  if (value >= 1000) return `$${num(value, 0)}`;
  if (value >= 1) return `$${num(value, 2)}`;
  return `$${num(value, 4)}`;
}

export function shares(value: number): string {
  return num(value, value >= 1000 ? 0 : 2);
}

/** 0.4213 -> "42.1¢". Prices are probabilities; cents is how traders read them. */
export function cents(price: number): string {
  return `${num(price * 100, 1)}¢`;
}

export function ago(fromMs: number, nowMs = Date.now()): string {
  const seconds = Math.max(0, Math.round((nowMs - fromMs) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/**
 * Trim a market question down to the part that distinguishes it.
 *
 * Every market in an event repeats the fixture ("Counter-Strike: Team Falcons
 * vs Astralis - Map 1 Winner"), and the alert has already named it, so only
 * the tail is worth repeating.
 */
/** 1 -> "1st", 2 -> "2nd", 4 -> "4th", 11 -> "11th". */
export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function marketLabel(title: string): string {
  const tail = title.split(' - ').pop()?.trim() ?? title;
  const label = tail.length > 0 ? tail : title;
  return label.length > 60 ? `${label.slice(0, 57)}…` : label;
}

/** "+$412" / "-$151" - sign always shown, since PnL is read at a glance. */
export function signedUsd(value: number): string {
  const sign = value >= 0 ? '+' : '-';
  return `${sign}${usd(Math.abs(value))}`;
}

export function signedPct(value: number): string {
  const sign = value >= 0 ? '+' : '-';
  return `${sign}${num(Math.abs(value), 1)}%`;
}

export function eventUrl(slug: string): string | null {
  return slug ? `https://polymarket.com/event/${slug}` : null;
}

export function profileUrl(address: string): string {
  return `https://polymarket.com/profile/${address}`;
}

/** Running total bar when this is not the first order on the outcome. */
function renderTotalBar(count: number, size: number, avgPrice: number, totalUsd: number): string[] {
  const label = count > 1 ? `Total(${count})` : 'Total';
  return [
    '━━━━━━━━━━━━━━━━━━━━',
    `<b>${label}:</b> ${shares(size)}sh * ${cents(avgPrice)} = ${usd(totalUsd)}`,
    '━━━━━━━━━━━━━━━━━━━━',
  ];
}

/**
 * Render one position event, with the consensus block appended when other
 * targets are on the same side.
 *
 * Template (top → bottom):
 *   1. BUY/SELL · ADD #N · game type
 *   2. Market (event + question)
 *   3. This trade (outcome / shares / avg / notional)
 *   4. Total bar (only when scaling in / out across orders)
 *   5. Trader
 *   6. Links
 *   7. Date
 *   8. Same-side overlap (when applicable)
 */
export function renderAlert(
  event: PositionEvent,
  consensus: ConsensusResult,
  cfg: Config,
  ctx?: PositionContext,
): string {
  const isBuy = event.side === 'BUY';
  const icon = isBuy ? '🟢' : '🔴';
  const badge = event.disciplines.length > 0 ? ` · ${escapeHtml(disciplineLabel(event.disciplines[0]!))}` : '';

  const holding = ctx?.holding;
  const tracked = ctx?.tracked;
  const orderNumber = tracked?.count ?? 1;

  let verb = isBuy ? 'BUY' : 'SELL';
  if (isBuy && orderNumber > 1) {
    verb = `BUY · ADD #${orderNumber}`;
  }

  const lines: string[] = [];

  // 1. Header
  lines.push(`${icon} <b>${verb}</b>${badge}`);
  lines.push('');

  // 2. Market
  lines.push(`<b>${escapeHtml(event.eventTitle)}</b>`);
  if (event.title && event.title !== event.eventTitle) {
    lines.push(escapeHtml(event.title));
  }
  lines.push('');

  // 3. This action
  lines.push(`<b>Outcome:</b>   ${escapeHtml(event.outcome)}`);
  lines.push(`<b>Shares:</b>    ${shares(event.size)}`);
  lines.push(`<b>Avg price:</b> ${cents(event.avgPrice)}`);
  lines.push(`<b>Notional:</b>  ${usd(event.usd)}`);

  // 4. Total (several buys/sells, or a live holding larger than this single trade)
  const heldMoreThanThisTrade =
    isBuy && holding !== null && holding !== undefined && holding.size > event.size * 1.01;
  const showTotal = orderNumber > 1 || heldMoreThanThisTrade;

  if (showTotal && tracked) {
    lines.push('');
    if (holding && holding.size > 0) {
      lines.push(
        ...renderTotalBar(orderNumber, holding.size, holding.avgPrice, holding.size * holding.avgPrice),
      );
    } else {
      const avg = tracked.size > 0 ? tracked.usd / tracked.size : event.avgPrice;
      lines.push(...renderTotalBar(orderNumber, tracked.size, avg, tracked.usd));
    }
  }

  lines.push('');

  // 5. Trader
  const label = walletLabel(event.wallet, cfg);
  lines.push(`<b>Trader:</b> ${escapeHtml(label)}`);
  lines.push(`<code>${escapeHtml(event.wallet)}</code>`);
  lines.push('');

  // 6. Links
  const links: string[] = [];
  const market = eventUrl(event.eventSlug);
  if (market) links.push(`<a href="${market}">📈 Market</a>`);
  links.push(`<a href="${profileUrl(event.wallet)}">👤 Profile</a>`);
  const tx = event.txHashes[0];
  if (tx) links.push(`<a href="https://polygonscan.com/tx/${tx}">🔗 Tx</a>`);
  lines.push(links.join('  ·  '));

  // 7. Date
  const fillNote = event.fillCount > 1 ? ` · ${event.fillCount} fills merged` : '';
  lines.push(`<i>${formatDateTime(event.lastFillAt)}${fillNote}</i>`);

  // 8. Same-side overlap
  // Full banner once per distinct wallet set; later top-ups get a one-liner.
  const hasOverlap = consensus.peers.length > 0 || consensus.related.length > 0;

  if (hasOverlap && !consensus.isNew) {
    const names = [...consensus.peers, ...consensus.related]
      .map((p) => escapeHtml(walletLabel(p.wallet, cfg)))
      .filter((name, i, all) => all.indexOf(name) === i)
      .join(', ');
    lines.push(`👥 <i>Same side as ${names} — consensus already posted</i>`);
  }

  if (hasOverlap && consensus.isNew) {
    const window = Math.round(cfg.overlapWindowMs / 60_000);
    const allWallets = new Set([
      event.wallet,
      ...consensus.peers.map((p) => p.wallet),
      ...consensus.related.map((r) => r.wallet),
    ]);

    lines.push('');
    lines.push('━━━━━━━━━━━━━━━━━━━━');

    if (consensus.peers.length > 0) {
      lines.push(
        `🔥 <b>${consensus.peers.length + 1} TARGETS ON THE SAME SIDE</b> <i>(within ${window}m)</i>`,
      );
      lines.push('');
      lines.push(
        `• <b>${escapeHtml(walletLabel(event.wallet, cfg))}</b> — ` +
          `${shares(event.size)} sh @ ${cents(event.avgPrice)} (${usd(event.usd)})  ← this trade`,
      );
      for (const peer of consensus.peers) {
        lines.push(
          `• <b>${escapeHtml(walletLabel(peer.wallet, cfg))}</b> — ` +
            `${shares(peer.size)} sh @ ${cents(peer.avgPrice)} (${usd(peer.usd)})  ${ago(peer.ts, event.lastFillAt)}`,
        );
      }
      lines.push('');
      lines.push(`<b>Combined:</b> ${shares(consensus.totalSize)} sh · ${usd(consensus.totalUsd)}`);
    } else {
      lines.push(
        `🔥 <b>${allWallets.size} TARGETS BACKING ${escapeHtml(event.outcome.toUpperCase())}</b>`,
      );
      lines.push(`<i>same match, different markets, within ${window}m</i>`);
    }

    if (consensus.related.length > 0) {
      lines.push('');
      lines.push(`↔️ <b>Also on ${escapeHtml(event.outcome)} elsewhere in this match:</b>`);
      for (const rel of consensus.related) {
        lines.push(
          `• <b>${escapeHtml(walletLabel(rel.wallet, cfg))}</b> — ${escapeHtml(marketLabel(rel.title))}`,
        );
        lines.push(
          `   ${shares(rel.size)} sh @ ${cents(rel.avgPrice)} (${usd(rel.usd)})  ${ago(rel.ts, event.lastFillAt)}`,
        );
      }
    }

    lines.push('');
    for (const wallet of allWallets) {
      if (wallet === event.wallet) continue;
      lines.push(`<code>${escapeHtml(wallet)}</code>`);
    }
  }

  return lines.join('\n');
}

/** Boot banner so the channel shows the bot came up and with what settings. */
export function renderStartup(cfg: Config): string {
  const lines: string[] = [];
  lines.push('🤖 <b>Polymarket tracker online</b>');
  lines.push('');
  lines.push(`<b>Wallets:</b> ${cfg.targetWallets.length}`);
  for (const wallet of cfg.targetWallets) {
    lines.push(`• ${escapeHtml(walletLabel(wallet, cfg))} — <code>${escapeHtml(shortAddress(wallet))}</code>`);
  }
  lines.push('');
  lines.push(`<b>Scope:</b> ${cfg.esportsOnly ? 'esports only' : 'all markets'}`);
  lines.push(`<b>Min size:</b> ${usd(cfg.minTradeUsd)}`);
  lines.push(`<b>Max buy price:</b> ${cfg.maxBuyPrice >= 1 ? 'off' : cents(cfg.maxBuyPrice)}`);
  lines.push(`<b>Consensus:</b> ${cfg.consensusScope === 'event' ? 'same team across the match' : 'exact market only'}`);
  lines.push(`<b>Sells:</b> ${cfg.trackSells ? 'tracked' : 'ignored'}`);
  lines.push(`<b>Poll:</b> every ${Math.round(cfg.pollIntervalMs / 1000)}s`);
  lines.push(`<b>Consensus window:</b> ${Math.round(cfg.overlapWindowMs / 60_000)}m`);
  lines.push(`<b>Times shown in:</b> ${escapeHtml(cfg.timezone)}`);
  lines.push('');
  lines.push(`<i>${formatDateTime(Date.now())}</i>`);
  return lines.join('\n');
}
