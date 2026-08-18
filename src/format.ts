import type { Config, CopyBotConfig, MarketScope } from './config.js';
import { disciplineLabel } from './markets.js';
import type { ConsensusResult } from './overlap.js';
import { formatDateTime } from './time.js';
import type { PositionEvent, RemainingPosition, TrackedEntry } from './types.js';

/**
 * Live context around the trade that triggered an alert.
 *
 * `history` is every order this bot has recorded for the wallet on this
 * outcome and side, oldest first, including the one being reported.
 */
export interface PositionContext {
  /** Current holding from the positions API. Null when the lookup failed. */
  holding: RemainingPosition | null;
  history: TrackedEntry[];
}

/** How MARKET_SCOPE reads in the startup banner and /status. */
export const SCOPE_LABEL: Record<MarketScope, string> = {
  esports: 'Esports only',
  sports: 'Sports only',
  both: 'Sports & esports',
  all: 'All markets',
};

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

/**
 * Find one tracked wallet from whatever the operator typed.
 *
 * Accepts a full address, an alias, the `0x1234…5678` short form the alerts
 * themselves print - which is what someone is most likely to copy off their
 * screen, and what a plain `startsWith` would fail on - or any unique
 * fragment of either.
 *
 * Returns undefined when nothing matches AND when several do: silently acting
 * on the first of two candidates is how the wrong wallet gets muted.
 */
export function resolveTarget(arg: string, wallets: string[], cfg: Config): string | undefined {
  const q = arg.trim().toLowerCase();
  if (!q) return undefined;

  const exact = wallets.find((w) => w.toLowerCase() === q);
  if (exact) return exact;

  const byAlias = wallets.find((w) => walletLabel(w, cfg).toLowerCase() === q);
  if (byAlias) return byAlias;

  // `0x1234…5678`, with either the real ellipsis or three plain dots.
  const parts = q.split(/…|\.\.\./);
  const head = parts[0];
  const tail = parts[1];
  if (parts.length === 2 && head && tail) {
    const hit = wallets.filter((w) => w.toLowerCase().startsWith(head) && w.toLowerCase().endsWith(tail));
    if (hit.length === 1) return hit[0];
  }

  const loose = wallets.filter(
    (w) => w.toLowerCase().includes(q) || walletLabel(w, cfg).toLowerCase().includes(q),
  );
  return loose.length === 1 ? loose[0] : undefined;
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

/**
 * Longest history printed in full. Beyond this the oldest orders collapse to a
 * single line so an aggressive scaler cannot push the message past Telegram's
 * 4096-character limit.
 */
const MAX_LISTED_ORDERS = 12;

function orderLine(n: number, e: TrackedEntry): string {
  return `<b>#${n}:</b> ${shares(e.size)}sh * ${cents(e.avgPrice)} = ${usd(e.usd)}`;
}

/**
 * Itemised order history plus its total.
 *
 * Every order the bot has recorded for this wallet on this outcome is listed
 * in the order it happened, so the total is auditable against the lines above
 * it rather than being a number the reader has to trust.
 *
 * Returns null for a first order - one line and a total restating it adds
 * nothing.
 */
function renderHistoryBlock(history: TrackedEntry[]): string[] | null {
  if (history.length < 2) return null;

  const size = history.reduce((sum, e) => sum + e.size, 0);
  const spend = history.reduce((sum, e) => sum + e.usd, 0);
  // Blended across every order, so it is the true average paid.
  const avgPrice = size > 0 ? spend / size : 0;

  const lines: string[] = ['━━━━━━━━━━━━━━━━━━━━'];

  if (history.length <= MAX_LISTED_ORDERS) {
    history.forEach((e, i) => lines.push(orderLine(i + 1, e)));
  } else {
    // Keep absolute numbering so #17 still means the seventeenth order.
    const shown = MAX_LISTED_ORDERS - 1;
    const omitted = history.length - shown;
    lines.push(`<i>… ${omitted} earlier orders</i>`);
    history.slice(omitted).forEach((e, i) => lines.push(orderLine(omitted + i + 1, e)));
  }

  lines.push(`<b>Total:</b> ${shares(size)}sh * ${cents(avgPrice)} = ${usd(spend)}`);
  lines.push('━━━━━━━━━━━━━━━━━━━━');
  return lines;
}

/**
 * Render one position event, with the consensus block appended when other
 * targets are on the same side.
 *
 * Template (top → bottom):
 *   1. BUY/SELL · ADD #N · game type
 *   2. Market (event + question)
 *   3. This trade (outcome / shares / avg / notional)
 *   4. Total bar (only when cumulative size > this trade)
 *   5. Trader
 *   6. Links
 *   7. Date
 *   8. Same-side overlap (when applicable)
 */
/** Consensus placeholder for an alert sent before the order has settled. */
export const NO_CONSENSUS: ConsensusResult = {
  peers: [],
  related: [],
  isNew: false,
  totalSize: 0,
  totalUsd: 0,
};

/**
 * First-look alert, sent as soon as a fill is spotted.
 *
 * Carries only what is already known for certain - side, market, outcome and
 * the fills seen so far. Order history and consensus need the trade committed
 * to the database, which only happens once it stops filling, so they arrive in
 * the edit that replaces this.
 */
export function renderProvisionalAlert(event: PositionEvent, cfg: Config): string {
  return `${renderAlert(event, NO_CONSENSUS, cfg)}\n<i>⏳ still filling…</i>`;
}

export function renderAlert(
  event: PositionEvent,
  consensus: ConsensusResult,
  cfg: Config,
  ctx?: PositionContext,
): string {
  const isBuy = event.side === 'BUY';
  const icon = isBuy ? '🟢' : '🔴';
  const badge = event.disciplines.length > 0 ? ` · ${escapeHtml(disciplineLabel(event.disciplines[0]!))}` : '';

  const history = ctx?.history ?? [];
  const orderNumber = Math.max(1, history.length);
  // Buys only: a sell already reports what is left, which is the useful figure
  // when reducing.
  const historyBlock = isBuy ? renderHistoryBlock(history) : null;

  let verb = isBuy ? 'BUY' : 'SELL';
  if (isBuy && historyBlock) {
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

  // 4. Order history + total — only once there is more than one order
  if (historyBlock) {
    lines.push('');
    lines.push(...historyBlock);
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
/** Runtime state the banner reports alongside the static config. */
export interface StartupState {
  alerts: boolean;
  copy: boolean;
  bots: Array<{
    cfg: CopyBotConfig;
    enabled: boolean;
    /**
     * Real collateral behind a LIVE bot. null for a paper bot, and null when
     * the chain could not be read - the two are reported differently, because
     * "no account" and "could not look" are not the same claim.
     */
    liveCash?: number | null;
  }>;
}

/**
 * The boot banner: what is running, and on whose money.
 *
 * Split by module because they are independently switchable and answer
 * different questions - the alerts half is "what am I watching", the copy half
 * is "what is about to spend". Every bot is listed with its own mode, size and
 * bankroll rather than a summary, since the whole point of running several is
 * that they differ.
 */
export function renderStartup(cfg: Config, state?: StartupState): string {
  const lines: string[] = [];
  const onOff = (on: boolean) => (on ? '✅ on' : '⏸ off');
  lines.push('🤖 <b>Polymarket tracker online</b>');

  lines.push('');
  lines.push(`📡 <b>ALERTS</b> — ${state ? onOff(state.alerts) : 'on'}`);
  lines.push(`<b>Wallets:</b> ${cfg.targetWallets.length}`);
  for (const wallet of cfg.targetWallets) {
    lines.push(`• ${escapeHtml(walletLabel(wallet, cfg))} — <code>${escapeHtml(shortAddress(wallet))}</code>`);
  }
  lines.push(
    `${SCOPE_LABEL[cfg.marketScope]} · min ${usd(cfg.minTradeUsd)} · ` +
      `max ${cfg.maxBuyPrice >= 1 ? 'off' : cents(cfg.maxBuyPrice)} · sells ${cfg.trackSells ? 'tracked' : 'ignored'}`,
  );
  lines.push(
    `Consensus: ${cfg.consensusScope === 'event' ? 'same team across the match' : 'exact market only'}, ` +
      `within ${Math.round(cfg.overlapWindowMs / 60_000)}m`,
  );
  lines.push(`Trade feed: REST, polled every ${Math.round(cfg.pollIntervalMs / 1000)}s`);

  // The fallback has no account read, so a live bot reports "unreadable"
  // rather than borrowing the paper bankroll.
  const bots: StartupState['bots'] =
    state?.bots ?? cfg.copyBots.map((b) => ({ cfg: b, enabled: b.enabled, liveCash: null }));
  lines.push('');
  if (bots.length === 0) {
    lines.push('🤖 <b>COPY</b> — not configured');
  } else {
    const live = bots.filter((b) => !b.cfg.paper).length;
    lines.push(
      `🤖 <b>COPY</b> — ${state ? onOff(state.copy) : 'off'} · ${bots.length} bot${bots.length === 1 ? '' : 's'}` +
        // Real money is worth saying twice, in the one message that is always read.
        `${live > 0 ? ` · <b>⚠️ ${live} LIVE</b>` : ' · all paper'}`,
    );
    // Named because the alerts section above says "Poll: every 10s" and the two
    // are unrelated: that is REST polling for alerts, this is how fills reach
    // the copy module. Without this line the banner looks like it contradicts
    // a wss:// endpoint.
    lines.push(
      `Chain feed: ${cfg.polygonRpcUrl.startsWith('ws') ? 'websocket (~2s)' : 'http polling (2s) — wss:// is faster and cheaper'}`,
    );
    for (const { cfg: b, enabled, liveCash } of bots) {
      const shape =
        b.mode === 'consensus'
          ? `consensus ${b.consensusCount}+ of ${b.wallets.length} within ${Math.round(b.consensusWindowMs / 60_000)}m`
          : `mirror · ${b.wallets.length} wallet${b.wallets.length === 1 ? '' : 's'}`;
      lines.push(
        `• <b>${escapeHtml(b.label)}</b> — ${onOff(enabled)} · ${b.paper ? 'paper' : '<b>⚠️ LIVE</b>'}`,
      );
      // A live bot has no bankroll - PAPER_START_BALANCE is the virtual figure
      // live mode ignores entirely, and printing it announced "$100.00" over an
      // account holding $10.49. Live reports the real collateral instead.
      const money = b.paper
        ? `bankroll ${usd(b.paperStartBalance)}`
        : liveCash === null || liveCash === undefined
          ? 'account <b>unreadable</b>'
          : `account <b>${usd(liveCash)}</b>`;
      lines.push(
        `  <i>${escapeHtml(shape)} · ${usd(b.sizeUsd)}/entry · ` +
          `${b.minCopyUsd > 0 ? `floor ${usd(b.minCopyUsd)}/${Math.round(b.minCopyWindowMs / 60_000)}m · ` : ''}` +
          `exits ${b.exitMode} · ${money}</i>`,
      );
    }
  }

  lines.push('');
  lines.push(`<i>Times in ${escapeHtml(cfg.timezone)} · ${formatDateTime(Date.now())}</i>`);
  return lines.join('\n');
}
