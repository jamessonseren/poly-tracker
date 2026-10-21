import { logger } from '../logger.js';
import type { CopySignal } from './onchain.js';

const log = logger('polynode');

const WS_URL = 'wss://ws.polynode.dev/ws';
/** Backoff between reconnects, so an outage is not hammered. */
const RECONNECT_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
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
  counted: boolean;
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
      e = { owner: feed, firstAt: {}, side: {}, token: {}, counted: false };
      this.entries.set(k, e);
    }
    if (e.firstAt[feed] === undefined) {
      e.firstAt[feed] = s.seenAt;
      e.side[feed] = s.side;
      e.token[feed] = s.tokenId;
    }
    if (!e.counted && e.firstAt.chain !== undefined && e.firstAt.polynode !== undefined) {
      e.counted = true;
      this.leads.push(e.firstAt.chain - e.firstAt.polynode);
      if (e.side.chain !== e.side.polynode || e.token.chain !== e.token.polynode) this.sideMismatch++;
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

/**
 * polynode's fill stream for a set of wallets.
 *
 * Fills arrive while their settlement transaction is still pending - typically
 * ~3s before the block the chain feed waits for. Reconnects on its own; the
 * chain feed keeps copying whether or not this is up, so an outage here costs
 * seconds of speed, never a missed copy.
 */
export class PolynodeWatcher {
  private ws: WebSocket | null = null;
  private stopped = true;
  private attempt = 0;
  private timer: NodeJS.Timeout | null = null;
  private connectedAt = 0;
  private lastAttemptAt = 0;
  private lastMessageAt = 0;
  private reconnects = 0;
  private readonly walletSet: Set<string>;

  constructor(
    private readonly apiKey: string,
    wallets: string[],
    private readonly onSignal: (signal: CopySignal) => void,
  ) {
    this.walletSet = new Set(wallets.map((w) => w.toLowerCase()));
  }

  get isRunning(): boolean {
    return !this.stopped;
  }

  get walletCount(): number {
    return this.walletSet.size;
  }

  health(): { connected: boolean; lastMessageAt: number; reconnects: number } {
    return { connected: this.ws?.readyState === WebSocket.OPEN, lastMessageAt: this.lastMessageAt, reconnects: this.reconnects };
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
    try {
      this.ws?.close();
    } catch {
      // closing a dead socket is not worth reporting
    }
    this.ws = null;
  }

  private connect(): void {
    this.lastAttemptAt = Date.now();
    const ws = new WebSocket(`${WS_URL}?key=${encodeURIComponent(this.apiKey)}`);
    this.ws = ws;
    ws.addEventListener('open', () => {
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
    ws.addEventListener('close', () => this.scheduleReconnect());
    ws.addEventListener('error', () => {
      // 'close' follows and schedules the reconnect.
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.timer) return;
    const delay = RECONNECT_MS[Math.min(this.attempt, RECONNECT_MS.length - 1)] as number;
    // A refused handshake (2026-10-21: 403 "Invalid or inactive API key") closes
    // without ever opening and was silent - say so on the first refusal and
    // every 20th after, not on each 30s retry.
    if (this.attempt % 20 === 0 && this.ws?.readyState !== WebSocket.OPEN && this.connectedAt < this.lastAttemptAt) {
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
