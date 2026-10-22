import { logger } from '../logger.js';
import type { CopySignal } from './onchain.js';

const log = logger('polynode');

const WS_URL = 'wss://ws.polynode.dev/ws';
/** Backoff between reconnects, so an outage is not hammered. */
const RECONNECT_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
/**
 * A socket not open after this long is abandoned and retried. 2026-10-22 23:53
 * JST: a reconnect neither opened nor closed, so no event ever scheduled the
 * next try and the live bot ran on the chain feed alone until a restart.
 */
const CONNECT_TIMEOUT_MS = 15_000;
/** WebSocket.OPEN, spelled out so the selftest's fake sockets need no global. */
const SOCKET_OPEN = 1;
/** A key seen on one feed only, this long ago, is counted as missed by the other. */
const PAIR_WINDOW_MS = 120_000;
/** Race records older than this are dropped. */
const RACE_TTL_MS = 30 * 60_000;

/** One flat fill from polynode's `fills` stream (pending or confirmed). */
export interface PolynodeFill {
  user?: string;
  taker?: string;
  side?: string;
  price?: number | string;
  shares?: number | string;
  shares_normalized?: number | string;
  token_id?: string;
  tx_hash?: string;
  order_hash?: string;
  block_number?: number | null;
  log_index?: number | null;
  timestamp?: number;
}

/**
 * What polynode puts in `taker` on a wallet's OWN taker fill: the exchange that
 * matched it, never the wallet. Measured 2026-10-21 on 340 live transactions -
 * 216 named the CTF Exchange, 124 the Neg Risk CTF Exchange, and no fill had
 * taker === user. The venue's newer exchange/adapter are listed too, in case
 * polynode starts naming those.
 */
const EXCHANGE_TAKERS = new Set([
  '0x4bfb41d5b3570defd03c39a9a4d8de6bd8b8982e',
  '0xc5d563a36ae78145c45a50134d48a1215220f80a',
  '0xe111180000d2663c0091e4f400237545b87b996b',
  '0xe2222d279d744050d28e00520010520000310f59',
  '0xd91e80cf2e7be2e162c6513ced06f1dd0da35296',
]);

/**
 * A polynode fill as the copier's signal - or null when it is not one of ours.
 *
 * `user` is the wallet whose order this fill is, `side` its side. A wallet that
 * crossed the spread appears once for its own order (taker = an exchange
 * contract) with the order's whole size, where the chain shows one log per
 * maker it matched; a wallet whose resting order was hit appears as a maker,
 * with `taker` naming the wallet that hit it.
 *
 * Exported for the selftest: like `toSignal`, it is pure and a wrong mapping
 * here copies the wrong direction with real money.
 */
export function fromPolynodeFill(data: PolynodeFill, wallets: Set<string>): CopySignal | null {
  const wallet = (data.user ?? '').toLowerCase();
  if (!wallets.has(wallet)) return null;
  const side = data.side === 'BUY' || data.side === 'SELL' ? data.side : null;
  const price = Number(data.price);
  const shares =
    data.shares_normalized !== undefined ? Number(data.shares_normalized) : Number(data.shares ?? 0) / 1_000_000;
  if (!side || !(price > 0) || !(price < 1) || !(shares > 0) || !data.token_id || !data.tx_hash) return null;
  const taker = (data.taker ?? '').toLowerCase();
  return {
    wallet,
    side,
    tokenId: String(data.token_id),
    shares,
    usd: price * shares,
    price,
    isMaker: taker !== '' && taker !== wallet && !EXCHANGE_TAKERS.has(taker),
    txHash: data.tx_hash.toLowerCase(),
    blockNumber: BigInt(data.block_number ?? 0),
    logIndex: data.log_index ?? -1,
    seenAt: Date.now(),
    feed: 'polynode',
    orderHash: data.order_hash,
  };
}

type Feed = 'chain' | 'polynode';

interface RaceEntry {
  owner: Feed;
  firstAt: Partial<Record<Feed, number>>;
  side: Partial<Record<Feed, string>>;
  token: Partial<Record<Feed, string>>;
  /** The chain's first report came from the counterparty's log (wallet = taker there). */
  chainLeg: boolean;
  counted: boolean;
}

/**
 * Whether the two feeds' first reports describe the same trade.
 *
 * polynode reports the wallet's own order. The chain's first report may instead
 * be the counterparty's log (its `taker` subscription can deliver before the
 * `maker` one), which carries the counterparty's token with the side inverted.
 * In a match against the other outcome (BUY YES filled by someone's BUY NO, or
 * SELL YES against SELL NO) that reads as SELL NO at 1 - p: the same trade.
 * Replaying 108 live-target transactions on 2026-10-23, 101 had such a log
 * first, and every one was this case - so it is not a mismatch. A matched
 * order is always in one market, so on a counterparty log a different token
 * can only be the other outcome.
 */
export function sameTrade(
  polynode: { side: string; token: string },
  chain: { side: string; token: string; counterpartyLeg: boolean },
): boolean {
  if (chain.token === polynode.token) return chain.side === polynode.side;
  return chain.counterpartyLeg && chain.side !== polynode.side;
}

/**
 * Who reported a fill first, so it is copied once - and how much earlier
 * polynode was.
 *
 * Keyed by transaction and wallet, not by fill: polynode reports a taker's
 * order once with its whole size where the chain shows one log per maker, so
 * the two never agree fill-for-fill. The first feed to report a transaction
 * for a wallet owns it; the other feed's reports of it are dropped.
 */
export class FeedRace {
  private readonly entries = new Map<string, RaceEntry>();
  /** Fills seen on both feeds: how much earlier polynode was (negative = chain first). */
  private readonly leads: number[] = [];
  private sideMismatch = 0;
  private polynodeOnly = 0;
  private chainOnly = 0;

  private key(s: CopySignal): string {
    return `${s.txHash.toLowerCase()}|${s.wallet.toLowerCase()}`;
  }

  /** Record a report. Returns true when this feed owns the fill and it should be acted on. */
  claim(feed: Feed, s: CopySignal, now = Date.now()): boolean {
    this.prune(now);
    const k = this.key(s);
    let e = this.entries.get(k);
    if (!e) {
      e = { owner: feed, firstAt: {}, side: {}, token: {}, chainLeg: false, counted: false };
      this.entries.set(k, e);
    }
    if (e.firstAt[feed] === undefined) {
      e.firstAt[feed] = s.seenAt;
      e.side[feed] = s.side;
      e.token[feed] = s.tokenId;
      // toSignal marks a log where the wallet is the maker - its own order, or
      // its own log of a taker order - as isMaker; anything else is the counterparty's.
      if (feed === 'chain') e.chainLeg = !s.isMaker;
    }
    if (!e.counted && e.firstAt.chain !== undefined && e.firstAt.polynode !== undefined) {
      e.counted = true;
      this.leads.push(e.firstAt.chain - e.firstAt.polynode);
      const agree = sameTrade(
        { side: e.side.polynode as string, token: e.token.polynode as string },
        { side: e.side.chain as string, token: e.token.chain as string, counterpartyLeg: e.chainLeg },
      );
      if (!agree) this.sideMismatch++;
    }
    return e.owner === feed;
  }

  private prune(now: number): void {
    for (const [k, e] of this.entries) {
      const first = Math.min(e.firstAt.chain ?? Infinity, e.firstAt.polynode ?? Infinity);
      if (!e.counted && now - first > PAIR_WINDOW_MS) {
        if (e.firstAt.chain === undefined) this.polynodeOnly++;
        else if (e.firstAt.polynode === undefined) this.chainOnly++;
        e.counted = true;
      }
      if (now - first > RACE_TTL_MS) this.entries.delete(k);
    }
  }

  /** Summary since the last call, then reset - for a periodic log line. */
  drain(): { matched: number; medianLeadMs: number; p90LeadMs: number; sideMismatch: number; polynodeOnly: number; chainOnly: number } {
    this.prune(Date.now());
    const s = [...this.leads].sort((a, b) => a - b);
    const q = (p: number) => (s.length ? (s[Math.min(s.length - 1, Math.floor(p * s.length))] as number) : 0);
    const out = {
      matched: s.length,
      medianLeadMs: q(0.5),
      p90LeadMs: q(0.9),
      sideMismatch: this.sideMismatch,
      polynodeOnly: this.polynodeOnly,
      chainOnly: this.chainOnly,
    };
    this.leads.length = 0;
    this.sideMismatch = this.polynodeOnly = this.chainOnly = 0;
    return out;
  }
}

/** The part of a WebSocket the watcher uses - a seam for the selftest. */
export interface PolynodeSocket {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (ev: { data?: unknown }) => void): void;
}

export interface PolynodeWatcherOptions {
  createSocket?: (url: string) => PolynodeSocket;
  connectTimeoutMs?: number;
  reconnectMs?: number[];
}

/**
 * polynode's fill stream for a set of wallets.
 *
 * Fills arrive while their settlement transaction is still pending - typically
 * ~3s before the block the chain feed waits for. Reconnects on its own; the
 * chain feed keeps copying whether or not this is up, so an outage here costs
 * seconds of speed, never a missed copy.
 *
 * Holds at most ONE socket (the project's single polynode connection): a new
 * attempt closes and detaches the previous socket first, and events from a
 * detached socket are ignored, so a late 'close' can never start a second one.
 */
export class PolynodeWatcher {
  private ws: PolynodeSocket | null = null;
  private stopped = true;
  private attempt = 0;
  private timer: NodeJS.Timeout | null = null;
  private connectTimer: NodeJS.Timeout | null = null;
  private connectedAt = 0;
  private lastAttemptAt = 0;
  private lastMessageAt = 0;
  private reconnects = 0;
  private readonly walletSet: Set<string>;
  private readonly createSocket: (url: string) => PolynodeSocket;
  private readonly connectTimeoutMs: number;
  private readonly reconnectMs: number[];

  constructor(
    private readonly apiKey: string,
    wallets: string[],
    private readonly onSignal: (signal: CopySignal) => void,
    opts: PolynodeWatcherOptions = {},
  ) {
    this.walletSet = new Set(wallets.map((w) => w.toLowerCase()));
    this.createSocket = opts.createSocket ?? ((url) => new WebSocket(url));
    this.connectTimeoutMs = opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    this.reconnectMs = opts.reconnectMs ?? RECONNECT_MS;
  }

  get isRunning(): boolean {
    return !this.stopped;
  }

  get walletCount(): number {
    return this.walletSet.size;
  }

  health(): { connected: boolean; lastMessageAt: number; reconnects: number } {
    return { connected: this.ws?.readyState === SOCKET_OPEN, lastMessageAt: this.lastMessageAt, reconnects: this.reconnects };
  }

  start(): void {
    if (!this.stopped || this.walletSet.size === 0) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.dropSocket();
  }

  /** Detach and close the current socket, so nothing it does later counts. */
  private dropSocket(): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close();
    } catch {
      // closing a dead socket is not worth reporting
    }
  }

  private connect(): void {
    this.dropSocket();
    this.lastAttemptAt = Date.now();
    const ws = this.createSocket(`${WS_URL}?key=${encodeURIComponent(this.apiKey)}`);
    this.ws = ws;
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (this.ws !== ws || ws.readyState === SOCKET_OPEN) return;
      log.warn(`polynode not open after ${this.connectTimeoutMs / 1000}s - abandoning the attempt and retrying (chain feed still copying)`);
      this.dropSocket();
      this.scheduleReconnect(true);
    }, this.connectTimeoutMs);
    this.connectTimer.unref?.();
    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      if (this.connectTimer) clearTimeout(this.connectTimer);
      this.connectTimer = null;
      this.attempt = 0;
      this.connectedAt = Date.now();
      // snapshot_count 0: a reconnect must not replay fills as if they were new.
      ws.send(
        JSON.stringify({
          action: 'subscribe',
          type: 'fills',
          filters: { wallets: [...this.walletSet], snapshot_count: 0 },
        }),
      );
      log.info(`polynode connected · watching ${this.walletSet.size} wallet(s) (pending fills)`);
    });
    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return;
      this.lastMessageAt = Date.now();
      let msg: { type?: string; data?: PolynodeFill; events?: unknown; error?: string; message?: string };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.type === 'event' && msg.data) {
        const signal = fromPolynodeFill(msg.data, this.walletSet);
        if (signal) this.onSignal(signal);
      } else if (msg.type === 'error' || msg.error) {
        log.warn(`polynode: ${msg.error ?? msg.message ?? JSON.stringify(msg).slice(0, 200)}`);
      }
      // 'subscribed' acks and the (empty) snapshot need nothing.
    });
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.dropSocket();
      this.scheduleReconnect();
    });
    ws.addEventListener('error', () => {
      // 'close' follows and schedules the reconnect; if it never does, the
      // connect timeout (still CONNECTING) retries instead.
    });
  }

  /** `hung`: the attempt timed out rather than being closed, so it was no refusal. */
  private scheduleReconnect(hung = false): void {
    if (this.stopped || this.timer) return;
    const delay = this.reconnectMs[Math.min(this.attempt, this.reconnectMs.length - 1)] as number;
    // A refused handshake (2026-10-21: 403 "Invalid or inactive API key") closes
    // without ever opening and was silent - say so on the first refusal and
    // every 20th after, not on each 30s retry.
    if (!hung && this.attempt % 20 === 0 && this.connectedAt < this.lastAttemptAt) {
      log.warn('polynode refused the connection - check POLYNODE_API_KEY and that the plan is active (chain feed still copying)');
    }
    this.attempt++;
    this.reconnects++;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.stopped) this.connect();
    }, delay);
    this.timer.unref?.();
    if (this.connectedAt) log.warn(`polynode disconnected - reconnecting in ${delay / 1000}s (chain feed still copying)`);
  }
}
