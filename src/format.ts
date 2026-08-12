import type { Config } from './config.js';
import { disciplineLabel } from './esports.js';
import type { ConsensusResult } from './overlap.js';
import { formatDateTime } from './time.js';
import type { PositionEvent } from './types.js';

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

export function eventUrl(slug: string): string | null {
  return slug ? `https://polymarket.com/event/${slug}` : null;
}

export function profileUrl(address: string): string {
  return `https://polymarket.com/profile/${address}`;
}

/**
 * Render one position event, with the consensus block appended when other
 * targets are on the same side.
 *
 * Deliberately a single message rather than two: the overlap is context for
 * the trade that triggered it, and splitting them separates the two halves in
 * the channel whenever traffic is busy.
 */
export function renderAlert(event: PositionEvent, consensus: ConsensusResult, cfg: Config): string {
  const isBuy = event.side === 'BUY';
  const icon = isBuy ? '🟢' : '🔴';
  const verb = isBuy ? 'BUY' : 'SELL';
  const badge = event.disciplines.length > 0 ? ` · ${escapeHtml(disciplineLabel(event.disciplines[0]!))}` : '';

  const lines: string[] = [];

  lines.push(`${icon} <b>${verb}</b>${badge}`);
  lines.push('');

  // Event title first, then the specific market question when they differ -
  // on multi-market events ("LCK Season Winner") the question is what matters.
  lines.push(`<b>${escapeHtml(event.eventTitle)}</b>`);
  if (event.title && event.title !== event.eventTitle) {
    lines.push(escapeHtml(event.title));
  }
  lines.push('');

  lines.push(`<b>Outcome:</b>   ${escapeHtml(event.outcome)}`);
  lines.push(`<b>Shares:</b>    ${shares(event.size)}`);
  lines.push(`<b>Avg price:</b> ${cents(event.avgPrice)}`);
  lines.push(`<b>Notional:</b>  ${usd(event.usd)}`);
  lines.push('');

  const label = walletLabel(event.wallet, cfg);
  lines.push(`<b>Trader:</b> ${escapeHtml(label)}`);
  lines.push(`<code>${escapeHtml(event.wallet)}</code>`);
  lines.push('');

  const links: string[] = [];
  const market = eventUrl(event.eventSlug);
  if (market) links.push(`<a href="${market}">📈 Market</a>`);
  links.push(`<a href="${profileUrl(event.wallet)}">👤 Profile</a>`);
  const tx = event.txHashes[0];
  if (tx) links.push(`<a href="https://polygonscan.com/tx/${tx}">🔗 Tx</a>`);
  lines.push(links.join('  ·  '));

  const fillNote = event.fillCount > 1 ? ` · ${event.fillCount} fills merged` : '';
  lines.push(`<i>${formatDateTime(event.lastFillAt)}${fillNote}</i>`);

  // The full banner is posted once per distinct wallet set. Later top-ups by
  // an already-announced group get a one-liner instead, so a group that keeps
  // adding does not repost the same roster every fill.
  if (consensus.peers.length > 0 && !consensus.isNew) {
    const names = consensus.peers.map((p) => escapeHtml(walletLabel(p.wallet, cfg))).join(', ');
    lines.push(`👥 <i>Same side as ${names} — consensus already posted</i>`);
  }

  if (consensus.peers.length > 0 && consensus.isNew) {
    const total = consensus.peers.length + 1;
    const window = Math.round(cfg.overlapWindowMs / 60_000);

    lines.push('');
    lines.push('━━━━━━━━━━━━━━━━━━━━');
    lines.push(`🔥 <b>${total} TARGETS ON THE SAME SIDE</b> <i>(within ${window}m)</i>`);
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
    lines.push('');
    for (const peer of consensus.peers) {
      lines.push(`<code>${escapeHtml(peer.wallet)}</code>`);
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
  lines.push(`<b>Sells:</b> ${cfg.trackSells ? 'tracked' : 'ignored'}`);
  lines.push(`<b>Poll:</b> every ${Math.round(cfg.pollIntervalMs / 1000)}s`);
  lines.push(`<b>Consensus window:</b> ${Math.round(cfg.overlapWindowMs / 60_000)}m`);
  lines.push(`<b>Times shown in:</b> ${escapeHtml(cfg.timezone)}`);
  lines.push('');
  lines.push(`<i>${formatDateTime(Date.now())}</i>`);
  return lines.join('\n');
}
