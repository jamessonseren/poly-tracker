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

const KEYCAPS = ['0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣'];

/** Slot number as keycap emoji: 7 → 7️⃣, 10 → 🔟, 13 → 1️⃣3️⃣. */
export function slotEmoji(slot: number): string {
  if (slot === 10) return '🔟';
  return String(slot)
    .split('')
    .map((d) => KEYCAPS[Number(d)] ?? d)
    .join('');
}

/** A bot as Telegram names it: its slot, then its label. */
export function botName(bot: { id: number; label: string }): string {
  return `${slotEmoji(bot.id)} ${bot.label}`;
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
  const sell = e.side === 'SELL';
  // A sell is rendered as the negative it is, so the column sums to the net
  // by eye. A reader should not have to know the sign convention to add up.
  const size = `${sell ? '-' : ''}${shares(e.size)}sh`;
  const money = `${sell ? '-' : ''}${usd(e.usd)}`;
  return `<b>#${n}</b> ${sell ? 'SELL' : 'BUY '} ${size} * ${cents(e.avgPrice)} = ${money}`;
}

/**
 * Itemised order history, netted.
 *
 * Lists every order on this outcome in the order it happened - BUYS AND SELLS
 * - and ends on what the wallet is left holding. Summing buys alone reported a
 * wallet that had bought 3,400 and sold 2,000 as holding 3,400: the position
 * shown was one the target had already largely exited.
 *
 * Returns null for a lone first order, where a total would only restate the
 * line above it.
 */
function renderHistoryBlock(history: TrackedEntry[], live?: RemainingPosition | null): string[] | null {
  if (history.length < 2) return null;

  const signed = (e: TrackedEntry) => (e.side === 'SELL' ? -1 : 1);
  const size = history.reduce((sum, e) => sum + signed(e) * e.size, 0);
  const spend = history.reduce((sum, e) => sum + signed(e) * e.usd, 0);
  // Net cost over net shares: what the remaining position actually cost.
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

  const closed = size <= 0.01;
  lines.push(
    closed
      ? '<b>Position:</b> closed'
      : `<b>Position:</b> ${shares(size)}sh * ${cents(avgPrice)} = ${usd(spend)}`,
  );

  // The live figure is the wallet's REAL holding, which includes anything it
  // bought before tracking began. Shown only when it disagrees with what we
  // watched, so the usual case stays one line and the exception is explicit
  // rather than silently wrong.
  if (live && live.size > 0.01 && Math.abs(live.size - size) > Math.max(0.01, size * 0.01)) {
    lines.push(`<i>live holding ${shares(live.size)}sh — includes buys from before tracking</i>`);
  }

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
 *   8. Other targets in this market (when applicable)
 */
/** Consensus placeholder for an alert sent before the order has settled. */
export const NO_CONSENSUS: ConsensusResult = {
  peers: [],
  agree: true,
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
  // Runs on BOTH sides. A sell needs it most: "what is left" is the whole
  // question when a target trims, and buys-only meant a sell said nothing
  // about the position it had just reduced.
  const historyBlock = renderHistoryBlock(history, ctx?.holding);
  const netSize = history.reduce((sum, e) => sum + (e.side === 'SELL' ? -e.size : e.size), 0);

  let verb: string = event.side;
  if (historyBlock) {
    // Same-side count only, so "ADD #3" means the third BUY rather than the
    // third time the wallet touched this outcome.
    const sameSide = history.filter((e) => e.side === event.side).length;
    verb = isBuy ? `BUY · ADD #${sameSide}` : netSize <= 0.01 ? 'SELL · CLOSED' : 'SELL · PARTIAL';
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

  // 8. Other targets in this same market
  // Full banner once per distinct wallet set; later top-ups get a one-liner.
  if (consensus.peers.length > 0 && !consensus.isNew) {
    const names = consensus.peers
      .map((p) => escapeHtml(walletLabel(p.wallet, cfg)))
      .filter((name, i, all) => all.indexOf(name) === i)
      .join(', ');
    lines.push(`👥 <i>Also here: ${names} — already posted</i>`);
  }

  if (consensus.peers.length > 0 && consensus.isNew) {
    const window = Math.round(cfg.overlapWindowMs / 60_000);
    const total = new Set([event.wallet, ...consensus.peers.map((p) => p.wallet)]).size;

    lines.push('');
    lines.push('━━━━━━━━━━━━━━━━━━━━');
    // Agreement and disagreement are opposite signals and never share a
    // headline: calling two wallets on opposite sides "the same side" was
    // simply false, and the split is what a reader most needs to notice.
    lines.push(
      consensus.agree
        ? `🔥 <b>${total} TARGETS AGREE</b> <i>(within ${window}m)</i>`
        : `⚔️ <b>${total} TARGETS IN THIS MARKET — SPLIT</b> <i>(within ${window}m)</i>`,
    );
    lines.push('');

    // Every row names its outcome, so a split reads at a glance instead of
    // asking the reader to remember who backed what.
    const row = (
      label: string,
      outcome: string,
      side: string,
      sz: number,
      px: number,
      val: number,
      when: string,
    ): string =>
      `• <b>${escapeHtml(label)}</b> — ${escapeHtml(outcome)} ` +
      `${side === 'SELL' ? 'SELL ' : ''}${shares(sz)} sh @ ${cents(px)} (${usd(val)})  ${when}`;

    lines.push(
      row(walletLabel(event.wallet, cfg), event.outcome, event.side, event.size, event.avgPrice, event.usd, '← this trade'),
    );
    for (const peer of consensus.peers) {
      lines.push(
        row(
          walletLabel(peer.wallet, cfg),
          peer.outcome,
          peer.side,
          peer.size,
          peer.avgPrice,
          peer.usd,
          ago(peer.ts, event.lastFillAt),
        ),
      );
    }

    if (consensus.agree) {
      lines.push('');
      lines.push(`<b>Combined:</b> ${shares(consensus.totalSize)} sh · ${usd(consensus.totalUsd)}`);
    }

    lines.push('');
    for (const wallet of new Set(consensus.peers.map((p) => p.wallet))) {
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
  copyNotify?: boolean;
  copyNotifyLive?: boolean;
  copyNotifyPaper?: boolean;
  /**
   * Did the alert chain feed actually come up?
   *
   * Reported rather than inferred from config: a wrong-chain RPC disables the
   * feed and leaves alerts on REST alone, and a banner that announced the fast
   * path anyway would be the one place an operator looks to check.
   */
  alertChain?: { live: boolean; transport: string };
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
  lines.push(`Consensus: same market only, within ${Math.round(cfg.overlapWindowMs / 60_000)}m`);
  // Both feeds, because both are running: the chain is what makes an alert
  // fast, and the poller behind it is what makes a dropped subscription cost
  // latency rather than silence.
  lines.push(
    state?.alertChain?.live
      ? `Trade feed: chain ${state.alertChain.transport} (~3s) · REST backfill every ${Math.round(cfg.pollIntervalMs / 1000)}s`
      : `Trade feed: REST only, polled every ${Math.round(cfg.pollIntervalMs / 1000)}s${cfg.chainAlerts ? ' — chain feed did not start' : ''}`,
  );

  // The fallback has no account read, so a live bot reports "unreadable"
  // rather than borrowing the paper bankroll.
  const bots: StartupState['bots'] =
    state?.bots ?? cfg.copyBots.map((b) => ({ cfg: b, enabled: b.enabled, liveCash: null }));
  lines.push('');
  if (bots.length === 0) {
    lines.push('🤖 <b>COPY</b> — not configured');
  } else {
    const live = bots.filter((b) => !b.cfg.paper).length;
    const notifyOff =
      state?.copyNotify === false
        ? ' · notify ⏸ off'
        : state?.copyNotifyLive === false && state?.copyNotifyPaper === false
          ? ' · notify ⏸ off'
          : state?.copyNotifyLive === false
            ? ' · live notify ⏸'
            : state?.copyNotifyPaper === false
              ? ' · paper notify ⏸'
              : '';
    lines.push(
      `🤖 <b>COPY</b> — ${state ? onOff(state.copy) : 'off'} · ${bots.length} bot${bots.length === 1 ? '' : 's'}` +
        // Real money is worth saying twice, in the one message that is always read.
        `${live > 0 ? ` · <b>⚠️ ${live} LIVE</b>` : ' · all paper'}` +
        notifyOff,
    );
    // Named because the alerts section above says "Poll: every 10s" and the two
    // are unrelated: that is REST polling for alerts, this is how fills reach
    // the copy module. Without this line the banner looks like it contradicts
    // a wss:// endpoint.
    const feedUrls = new Set(bots.map(({ cfg: b }) => b.rpcUrl ?? cfg.polygonRpcUrl));
    const allWs = [...feedUrls].every((u) => u.startsWith('ws'));
    lines.push(
      `Chain feed${feedUrls.size > 1 ? `s: ${feedUrls.size} ·` : ':'} ` +
        `${allWs ? 'websocket (~2s)' : 'http polling (2s) on at least one — wss:// is faster and cheaper'}`,
    );
    for (const { cfg: b, enabled, liveCash } of bots) {
      const shape =
        b.mode === 'consensus'
          ? `consensus ${b.consensusCount}+ of ${b.wallets.length} within ${Math.round(b.consensusWindowMs / 60_000)}m`
          : `mirror · ${b.wallets.length} wallet${b.wallets.length === 1 ? '' : 's'}`;
      lines.push(
        `• <b>${escapeHtml(botName(b))}</b> — ${onOff(enabled)} · ${b.paper ? 'paper' : '<b>⚠️ LIVE</b>'}`,
      );
      // Dedicated live: on-chain account. Shared live: notional bankroll + wallet.
      const sharing =
        !b.paper &&
        !!b.funder &&
        bots.filter((x) => !x.cfg.paper && x.cfg.funder === b.funder).length > 1;
      const money = b.paper
        ? `bankroll ${usd(b.paperStartBalance)}`
        : sharing
          ? liveCash === null || liveCash === undefined
            ? `bankroll ${usd(b.paperStartBalance)} · shared account <b>unreadable</b>`
            : `bankroll ${usd(b.paperStartBalance)} · shared account <b>${usd(liveCash)}</b>` +
              (b.funder ? ` <code>${escapeHtml(shortAddress(b.funder))}</code>` : '')
          : liveCash === null || liveCash === undefined
            ? 'account <b>unreadable</b>'
            : `account <b>${usd(liveCash)}</b>` +
              (b.funder ? ` <code>${escapeHtml(shortAddress(b.funder))}</code>` : '');
      lines.push(
        // `$1+/entry` in share mode: the size is a floor, not a fixed cost.
        `  <i>${escapeHtml(shape)} · ${usd(b.sizeUsd)}${b.sizeMode === 'share' ? '+' : ''}/entry · ` +
          `${b.minCopyUsd > 0 ? `floor ${usd(b.minCopyUsd)}/${Math.round(b.minCopyWindowMs / 60_000)}m · ` : ''}` +
          `exits ${b.exitMode} · ${money}</i>`,
      );
    }
  }

  lines.push('');
  lines.push(`<i>Times in ${escapeHtml(cfg.timezone)} · ${formatDateTime(Date.now())}</i>`);
  return lines.join('\n');
}
