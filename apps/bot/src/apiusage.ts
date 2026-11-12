/**
 * Usage meters for every outside service the bot calls (dashboard → APIs).
 *
 * Counted where the traffic leaves the process, so no call site has to
 * remember: one wrapper around `fetch` (Gamma, Data API, CLOB reads, Telegram,
 * the dashboard push, http RPC, Alchemy's admin API), an axios interceptor (the
 * CLOB client places live orders through axios), and the two websocket feeds,
 * which report their own subscriptions, probes and deliveries.
 *
 * Neither provider says how much the bot used through the RPC itself. polynode
 * has no usage API at all (only its web dashboard), so its "on-chain events"
 * meter - payload bytes delivered to the connection - is measured here, the
 * same way polynode counts it. Alchemy does have one: each Alchemy account
 * with an access key (ALCHEMY_ACCESS_KEY, ALCHEMY_ACCESS_KEY_<n> per feed) has
 * its summary - compute units this month - read every 2 hours.
 *
 * Telemetry only: a meter that throws is caught, and a metered request behaves
 * exactly as an unmetered one. Never stores a URL - Alchemy keys sit in the
 * path and Telegram's bot token too - only a service id and a short endpoint.
 */
import type { Config } from './config.js';
import { logger } from './logger.js';
import type { Store } from './store.js';
import { formatDay } from './time.js';

const log = logger('apiusage');

const META_KEY = 'api_usage';
/** Days of history kept in the database; the page shows 30. */
const KEEP_DAYS = 62;
/** Days sent to the dashboard with each push. */
const SEND_DAYS = 31;
const FLUSH_MS = 60_000;
/**
 * Alchemy's admin API allows 500 requests a month per account (429 "Monthly API
 * request limit reached", resetting on the 1st, UTC). Read every 15 min, each
 * account spent its 500 by 2026-11-08 and the APIs page lost its figures for
 * the rest of the month. Every 2 h is 12 a day, at most 372 a month; a restart
 * waits for the saved next read instead of reading at boot.
 */
const ALCHEMY_POLL_MS = 2 * 3600_000;
/** How often due reads are looked for. */
const ALCHEMY_TICK_MS = 5 * 60_000;
const ALCHEMY_USAGE_URL = 'https://admin-api.alchemy.com/v1/usage/summary';

export interface Counters {
  /** Requests (REST), or calls made over a socket (subscribe, probe, connect). */
  calls: number;
  errors: number;
  /** Of the errors, how many were 429 Too Many Requests. */
  limited: number;
  /** Total latency of timed calls, for the average. */
  ms: number;
  /** Deliveries on a stream: logs from an RPC subscription, polynode messages. */
  events: number;
  /** Payload bytes delivered on a stream (polynode bills on these). */
  bytes: number;
}

const zero = (): Counters => ({ calls: 0, errors: 0, limited: 0, ms: 0, events: 0, bytes: 0 });

type Group = 'chain' | 'polymarket' | 'ops' | 'other';

interface Service {
  name: string;
  provider: string;
  group: Group;
  purpose: string;
  transport: 'websocket' | 'https' | 'http polling';
  host: string;
}

/** The fixed services, by host. RPC feeds and the dashboard are registered at boot. */
const HOSTS: Record<string, { id: string } & Service> = {
  'gamma-api.polymarket.com': {
    id: 'gamma', name: 'Gamma API', provider: 'Polymarket', group: 'polymarket', transport: 'https',
    host: 'gamma-api.polymarket.com',
    purpose: 'Events and markets: category tags, kickoff times, fee schedules, resolutions',
  },
  'data-api.polymarket.com': {
    id: 'data', name: 'Data API', provider: 'Polymarket', group: 'polymarket', transport: 'https',
    host: 'data-api.polymarket.com',
    purpose: "Target wallets' trades, activity and positions; alert polling and settlement checks",
  },
  'clob.polymarket.com': {
    id: 'clob', name: 'CLOB', provider: 'Polymarket', group: 'polymarket', transport: 'https',
    host: 'clob.polymarket.com',
    purpose: 'Order books and prices for every copy; live orders and their status',
  },
  'polymarket.com': {
    id: 'polymarket-web', name: 'Geoblock check', provider: 'Polymarket', group: 'polymarket', transport: 'https',
    host: 'polymarket.com',
    purpose: 'Confirms the live account may trade from this host',
  },
  'api.telegram.org': {
    id: 'telegram', name: 'Telegram Bot API', provider: 'Telegram', group: 'ops', transport: 'https',
    host: 'api.telegram.org',
    purpose: 'Alerts, copy notices, admin commands and live confirmations',
  },
  'admin-api.alchemy.com': {
    id: 'alchemy-admin', name: 'Alchemy Admin API', provider: 'Alchemy', group: 'ops', transport: 'https',
    host: 'admin-api.alchemy.com',
    purpose: "The account's compute-unit usage, shown on this page",
  },
};

const POLYNODE: Service = {
  name: 'polynode stream', provider: 'polynode', group: 'chain', transport: 'websocket', host: 'ws.polynode.dev',
  purpose: 'Pending fills of live targets, about 3 s before the block',
};

/** What each chain feed carries (SLOT_RANGES in config.ts). */
const RPC_ROLES: Array<{ key: string; role: string }> = [
  { key: 'POLYGON_RPC_URL', role: 'esports bots (1–50, E-) and wallet alerts' },
  { key: 'POLYGON_RPC_URL_2', role: 'weather bots (51–70, W-)' },
  { key: 'POLYGON_RPC_URL_3', role: 'sports bots (71–99, S-)' },
  { key: 'POLYGON_RPC_URL_4', role: 'live bots (100–110), behind polynode' },
];

/** polynode's monthly "on-chain events" allowance by plan (docs.polynode.dev/guides/rate-limits). */
export const POLYNODE_ALLOWANCE_BYTES: Record<string, number | null> = {
  free: 5e9,
  starter: 250e9,
  growth: 1e12,
  enterprise: null,
};

function providerOf(host: string): string {
  if (host.endsWith('alchemy.com')) return 'Alchemy';
  if (host.endsWith('publicnode.com')) return 'PublicNode';
  if (host.endsWith('infura.io')) return 'Infura';
  if (host.endsWith('quiknode.pro')) return 'QuickNode';
  return host;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** `GET /markets/:id` - ids, hashes and long tokens never reach the meter. */
function endpointOf(method: string, url: URL, keep = 2): string {
  const parts = url.pathname
    .split('/')
    .filter(Boolean)
    .slice(0, keep)
    .map((s) => (/^\d+$/.test(s) || /^(0x)?[0-9a-f]{16,}$/i.test(s) || s.length > 32 ? ':id' : s));
  return `${method.toUpperCase()} /${parts.join('/')}`;
}

/** A short, URL-free reason: "HTTP 429", "TimeoutError", "ECONNRESET". */
export function errorLabel(err: unknown, status?: number): string {
  if (status) return `HTTP ${status}`;
  if (err && typeof err === 'object') {
    const e = err as { name?: unknown; code?: unknown; cause?: { code?: unknown } };
    const code = e.cause?.code ?? e.code;
    if (typeof code === 'string' && /^[A-Z_]{3,}$/.test(code)) return code;
    if (typeof e.name === 'string' && e.name !== 'Error') return e.name;
  }
  return 'request failed';
}

interface Meter {
  days: Record<string, Counters>;
  /** Month ('2026-11') → endpoint → calls. */
  methods: Record<string, Record<string, number>>;
  lastOkAt: number;
  lastErrorAt: number;
  lastError: string;
}

interface Live {
  connected: boolean | null;
  lastEventAt: number;
  reconnects: number;
  /** Wallets watched, per watcher on this service (the copy feed and the alert feed share rpc1). */
  wallets: Map<string, number>;
}

export interface AlchemyAccount {
  fetchedAt: number;
  ok: boolean;
  error?: string;
  periodStart?: string;
  periodEnd?: string;
  monthToDate?: { cu: number; usd: number | null };
  last7Days?: { cu: number; usd: number | null };
  last30Days?: { cu: number; usd: number | null };
  limit?: { unit: string; limit: number; used: number; remaining: number | null; percentUsed: number | null } | null;
  dataThrough?: string;
}

interface AlchemyState {
  feeds: string[];
  summary: AlchemyAccount | null;
  /** No read before this; saved, so a restart does not spend one. */
  nextReadAt: number;
  limited: { until: number; error: string } | null;
}

export interface ApiServiceRow extends Service {
  id: string;
  live: {
    connected: boolean | null;
    lastOkAt: number;
    lastEventAt: number;
    lastErrorAt: number;
    lastError: string;
    reconnects: number;
    wallets: number;
  };
  daily: Array<{ day: string } & Counters>;
  /** This month's calls by endpoint, busiest first. */
  methods: Array<{ name: string; count: number }>;
}

export interface ApiUsageSnapshot {
  at: number;
  /** Today in the operator's zone: the day keys below are in it too. */
  today: string;
  /** First day on record. */
  since: string | null;
  services: ApiServiceRow[];
  accounts: {
    alchemy: {
      /** One per distinct access key: the feeds (POLYGON_RPC_URL…) its account holds. */
      accounts: Array<{
        feeds: string[];
        summary: AlchemyAccount | null;
        /** The usage API's monthly request limit is spent: no read before `until`, `summary` is the last good one. */
        limited: { until: number; error: string } | null;
        /** Month-to-date CU at the last read of each UTC day: the free plan's API has no daily series. */
        history: Array<{ day: string; cu: number }>;
      }>;
      /** Alchemy feeds with no access key. */
      unlinked: string[];
      /** CU a month each account may use when it sets no hard cap (ALCHEMY_MONTHLY_CU; free tier 30M). */
      allowanceCu: number;
    };
    polynode: { configured: boolean; plan: string | null; allowanceBytes: number | null };
  };
}

export interface RequestTag {
  id: string;
  endpoints: string[];
}

export class ApiMeter {
  private meters = new Map<string, Meter>();
  private live = new Map<string, Live>();
  private services = new Map<string, Service>();
  private rpcByUrl = new Map<string, string>();
  private dashboardHost = '';
  private store: Store | null = null;
  private flushTimer: NodeJS.Timeout | null = null;
  private alchemyTimer: NodeJS.Timeout | null = null;
  /** Access key → the account's feeds and its last summary. The key never leaves this map. */
  private alchemyAccounts = new Map<string, AlchemyState>();
  private alchemyUnlinked: string[] = [];
  /** Account (its feeds, joined) → UTC day → month-to-date CU at that day's last read. */
  private alchemyHistory = new Map<string, Record<string, number>>();
  private alchemyAllowanceCu = 30_000_000;
  private polynode = { configured: false, plan: null as string | null };

  constructor(private readonly now: () => number = Date.now) {
    for (const s of Object.values(HOSTS)) this.services.set(s.id, s);
  }

  /** Name the chain feeds and the dashboard from the config; their URLs stay in here. */
  configure(cfg: Config, env: Record<string, string | undefined> = process.env): void {
    this.alchemyAccounts.clear();
    this.alchemyUnlinked = [];
    this.alchemyAllowanceCu = cfg.alchemyMonthlyCu ?? 30_000_000;
    RPC_ROLES.forEach(({ key, role }, i) => {
      const url = key === 'POLYGON_RPC_URL' ? cfg.polygonRpcUrl : env[key];
      if (!url) return;
      if (hostOf(url).endsWith('alchemy.com')) {
        const access = cfg.alchemyAccessKeys?.[key];
        if (!access) this.alchemyUnlinked.push(key);
        else {
          const account = this.alchemyAccounts.get(access) ?? { feeds: [], summary: null, nextReadAt: 0, limited: null };
          account.feeds.push(key);
          this.alchemyAccounts.set(access, account);
        }
      }
      const existing = this.rpcByUrl.get(url);
      if (existing) {
        // Two blocks on one endpoint share one meter, and say so.
        const s = this.services.get(existing)!;
        s.purpose += `; ${role}`;
        return;
      }
      const id = `rpc${i + 1}`;
      const host = hostOf(url);
      this.rpcByUrl.set(url, id);
      this.services.set(id, {
        name: `${key} feed`,
        provider: providerOf(host),
        group: 'chain',
        transport: url.startsWith('ws') ? 'websocket' : 'http polling',
        host,
        purpose: `On-chain fills for ${role}`,
      });
    });
    if (cfg.dashboardUrl) {
      this.dashboardHost = hostOf(cfg.dashboardUrl);
      this.services.set('dashboard', {
        name: 'Dashboard', provider: 'Prowl', group: 'ops', transport: 'https', host: this.dashboardHost,
        purpose: 'Snapshots to this dashboard and its command poll',
      });
    }
    if (cfg.polynodeApiKey) this.services.set('polynode', POLYNODE);
    this.polynode = { configured: Boolean(cfg.polynodeApiKey), plan: cfg.polynodePlan ?? null };
  }

  /** The meter id of a chain feed URL: rpc1-rpc4 by its POLYGON_RPC_URL key. */
  rpcId(url: string): string {
    const known = this.rpcByUrl.get(url);
    if (known) return known;
    // A COPY<N>_RPC_URL outside the four blocks: its own meter, named by host.
    const id = `rpc-${hostOf(url) || 'custom'}`;
    this.rpcByUrl.set(url, id);
    const host = hostOf(url);
    this.services.set(id, {
      name: 'Custom RPC feed', provider: providerOf(host), group: 'chain',
      transport: url.startsWith('ws') ? 'websocket' : 'http polling', host, purpose: 'On-chain fills for bots with their own COPY<N>_RPC_URL',
    });
    return id;
  }

  // ── recording ──────────────────────────────────────────────────────

  private meter(id: string): Meter {
    let m = this.meters.get(id);
    if (!m) {
      m = { days: {}, methods: {}, lastOkAt: 0, lastErrorAt: 0, lastError: '' };
      this.meters.set(id, m);
    }
    return m;
  }

  private today(id: string): Counters {
    const m = this.meter(id);
    const day = formatDay(this.now());
    return (m.days[day] ??= zero());
  }

  private countEndpoint(id: string, endpoint: string, n = 1): void {
    const month = formatDay(this.now()).slice(0, 7);
    const byName = (this.meter(id).methods[month] ??= {});
    byName[endpoint] = (byName[endpoint] ?? 0) + n;
  }

  /** One finished call: ok, or failed with an HTTP status or an error. */
  call(id: string, endpoint: string, outcome: { ok: boolean; ms?: number; status?: number; err?: unknown }): void {
    try {
      const c = this.today(id);
      c.calls++;
      if (outcome.ms !== undefined) c.ms += outcome.ms;
      this.countEndpoint(id, endpoint);
      const m = this.meter(id);
      if (outcome.ok) {
        m.lastOkAt = this.now();
      } else {
        c.errors++;
        if (outcome.status === 429) c.limited++;
        m.lastErrorAt = this.now();
        m.lastError = `${endpoint} · ${errorLabel(outcome.err, outcome.status)}`;
      }
    } catch {
      // telemetry never fails the caller
    }
  }

  /** Deliveries on a stream. */
  event(id: string, n: number, bytes = 0, kind = 'event'): void {
    try {
      const c = this.today(id);
      c.events += n;
      c.bytes += bytes;
      this.countEndpoint(id, kind, n);
      const now = this.now();
      this.meter(id).lastOkAt = now;
      this.liveOf(id).lastEventAt = now;
    } catch {
      // telemetry never fails the caller
    }
  }

  private liveOf(id: string): Live {
    let l = this.live.get(id);
    if (!l) {
      l = { connected: null, lastEventAt: 0, reconnects: 0, wallets: new Map() };
      this.live.set(id, l);
    }
    return l;
  }

  /** A socket's state, for the services that hold one open. */
  setConnected(id: string, connected: boolean): void {
    const l = this.liveOf(id);
    if (l.connected === true && !connected) l.reconnects++;
    l.connected = connected;
  }

  setWallets(id: string, watcher: string, wallets: number): void {
    this.liveOf(id).wallets.set(watcher, wallets);
  }

  // ── fetch / axios ──────────────────────────────────────────────────

  /** Which service a request goes to, and under what endpoint name(s). Null = not metered. */
  tag(input: string | URL | Request, init?: RequestInit): RequestTag | null {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET');
    return this.tagUrl(href, method, init?.body);
  }

  tagUrl(href: string, method: string, body?: unknown): RequestTag | null {
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      return null;
    }
    const rpc = this.rpcByUrl.get(href);
    if (rpc) return { id: rpc, endpoints: rpcMethods(body) };
    const fixed = HOSTS[url.hostname];
    if (fixed) {
      // The token is the path's first segment (/bot<token>/sendMessage): the method is the last.
      if (fixed.id === 'telegram') return { id: 'telegram', endpoints: [url.pathname.split('/').pop() || 'call'] };
      // Deep enough to tell /auth/api-key from /auth/derive-api-key, /v1/usage from /v1/apps,
      // and the Data API's /v2/trades from /v2/positions (every route sits under /v2 since v1's retirement).
      const depth =
        fixed.id === 'alchemy-admin' ? 3 : fixed.id === 'polymarket-web' || fixed.id === 'clob' || fixed.id === 'data' ? 2 : 1;
      return { id: fixed.id, endpoints: [endpointOf(method, url, depth)] };
    }
    if (this.dashboardHost && url.hostname === this.dashboardHost) {
      return { id: 'dashboard', endpoints: [endpointOf(method, url, 3)] };
    }
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return null;
    // Anything else still shows up, filed by host.
    const id = `host:${url.hostname}`;
    if (!this.services.has(id)) {
      this.services.set(id, { name: url.hostname, provider: url.hostname, group: 'other', transport: 'https', host: url.hostname, purpose: 'Unclassified outside calls' });
    }
    return { id, endpoints: [endpointOf(method, url, 1)] };
  }

  finish(tag: RequestTag, ms: number, status: number, err?: unknown): void {
    // The CLOB client's createOrDeriveApiKey tries to create first and is told
    // 400 when the key exists (every start), then derives it: that 400 is the
    // normal path, not a failure, and would flag the CLOB for 15 minutes.
    const expected = tag.id === 'clob' && status === 400 && tag.endpoints[0] === 'POST /auth/api-key';
    const ok = (status >= 200 && status < 400) || expected;
    tag.endpoints.forEach((e, i) => this.call(tag.id, e, { ok, ms: i === 0 ? ms : undefined, status: ok ? undefined : status || undefined, err }));
  }

  // ── persistence ────────────────────────────────────────────────────

  /** Load what earlier runs counted, and save every minute from now on. */
  attach(store: Store): void {
    this.store = store;
    try {
      const saved = JSON.parse(store.getMeta(META_KEY) ?? '{}') as {
        meters?: Record<string, Meter>;
        alchemy?: Record<string, Record<string, number>>;
        alchemyLast?: Record<string, AlchemyAccount>;
        alchemyNext?: Record<string, { at?: number; limitedUntil?: number; error?: string }>;
      };
      for (const [account, days] of Object.entries(saved.alchemy ?? {})) {
        // A read made before attach is newer than anything saved for its day.
        this.alchemyHistory.set(account, { ...days, ...(this.alchemyHistory.get(account) ?? {}) });
      }
      // The last good summary carries over a restart: on 2026-11-03 every card
      // read "Not read yet" (with a wrong hint about the key's scope) for the
      // minute between boot and the first read. Saved by feed set, never by key.
      for (const account of this.alchemyAccounts.values()) {
        const last = saved.alchemyLast?.[account.feeds.join('+')];
        if (!account.summary && last?.ok) account.summary = last;
        const next = saved.alchemyNext?.[account.feeds.join('+')];
        account.nextReadAt = Math.max(account.nextReadAt, Number(next?.at) || 0);
        const until = Number(next?.limitedUntil) || 0;
        if (!account.limited && until > this.now()) account.limited = { until, error: String(next?.error ?? 'HTTP 429') };
      }
      for (const [id, m] of Object.entries(saved.meters ?? {})) {
        const mine = this.meter(id);
        // Counts made before attach (boot calls) are added to the saved day.
        for (const [day, c] of Object.entries(m.days ?? {})) {
          const into = (mine.days[day] ??= zero());
          for (const k of Object.keys(into) as Array<keyof Counters>) into[k] += Number(c[k]) || 0;
        }
        for (const [month, byName] of Object.entries(m.methods ?? {})) {
          const into = (mine.methods[month] ??= {});
          for (const [name, n] of Object.entries(byName)) into[name] = (into[name] ?? 0) + (Number(n) || 0);
        }
        mine.lastOkAt = Math.max(mine.lastOkAt, m.lastOkAt || 0);
        if ((m.lastErrorAt || 0) > mine.lastErrorAt) {
          mine.lastErrorAt = m.lastErrorAt;
          mine.lastError = m.lastError ?? '';
        }
      }
    } catch (err) {
      log.warn('saved API usage unreadable - starting the meters from zero', err);
    }
    this.flushTimer = setInterval(() => this.flush(), FLUSH_MS);
    this.flushTimer.unref();
  }

  flush(): void {
    if (!this.store) return;
    try {
      this.prune();
      const alchemyLast: Record<string, AlchemyAccount> = {};
      const alchemyNext: Record<string, { at: number; limitedUntil?: number; error?: string }> = {};
      for (const a of this.alchemyAccounts.values()) {
        if (a.summary?.ok) alchemyLast[a.feeds.join('+')] = a.summary;
        alchemyNext[a.feeds.join('+')] = { at: a.nextReadAt, ...(a.limited ? { limitedUntil: a.limited.until, error: a.limited.error } : {}) };
      }
      this.store.setMeta(
        META_KEY,
        JSON.stringify({ v: 1, meters: Object.fromEntries(this.meters), alchemy: Object.fromEntries(this.alchemyHistory), alchemyLast, alchemyNext }),
      );
    } catch (err) {
      log.warn('could not save API usage', err);
    }
  }

  stop(): void {
    if (this.flushTimer) clearInterval(this.flushTimer);
    if (this.alchemyTimer) clearInterval(this.alchemyTimer);
    this.flushTimer = null;
    this.alchemyTimer = null;
    this.flush();
  }

  private prune(): void {
    const oldest = formatDay(this.now() - KEEP_DAYS * 86_400_000);
    const thisMonth = formatDay(this.now()).slice(0, 7);
    const lastMonth = formatDay(this.now() - 32 * 86_400_000).slice(0, 7);
    for (const m of this.meters.values()) {
      for (const day of Object.keys(m.days)) if (day < oldest) delete m.days[day];
      for (const month of Object.keys(m.methods)) if (month !== thisMonth && month !== lastMonth) delete m.methods[month];
    }
    const oldestUtc = utcDay(this.now() - KEEP_DAYS * 86_400_000);
    for (const days of this.alchemyHistory.values()) for (const day of Object.keys(days)) if (day < oldestUtc) delete days[day];
  }

  // ── Alchemy account ────────────────────────────────────────────────

  /** Read each linked account's compute units when due: every 2 hours, or after its limit resets. No key = nothing. */
  startAlchemy(): void {
    if (this.alchemyAccounts.size === 0 || this.alchemyTimer) return;
    this.pollAlchemy();
    this.alchemyTimer = setInterval(() => this.pollAlchemy(), ALCHEMY_TICK_MS);
    this.alchemyTimer.unref();
  }

  private pollAlchemy(): void {
    const now = this.now();
    for (const [key, a] of this.alchemyAccounts) if (now >= a.nextReadAt) void this.readAlchemy(key);
  }

  private async readAlchemy(accessKey: string): Promise<void> {
    const account = this.alchemyAccounts.get(accessKey);
    if (!account) return;
    const feeds = account.feeds.join(', ');
    // Set before the call, so a slow answer is never read twice.
    account.nextReadAt = this.now() + ALCHEMY_POLL_MS;
    try {
      const res = await fetch(ALCHEMY_USAGE_URL, {
        headers: { authorization: `Bearer ${accessKey}`, accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string; context?: { resetAt?: string } } } | null;
        const error = `HTTP ${res.status}${body?.error?.message ? ` · ${String(body.error.message).slice(0, 120)}` : ''}`;
        if (res.status === 429) {
          // The month's reads are spent: keep the last figures and wait for the reset
          // rather than spend nothing every 2 h (on 2026-11-08..11 every read was a 429).
          const until = limitResetOf(body?.error?.context?.resetAt, res.headers.get('ratelimit-reset'), this.now());
          if (!account.limited) log.warn(`Alchemy usage API limit reached for ${feeds} - next read ${new Date(until).toISOString()}`);
          account.limited = { until, error };
          account.nextReadAt = until;
          return;
        }
        account.summary = { fetchedAt: this.now(), ok: false, error };
        if (res.status === 401 || res.status === 403) log.warn(`Alchemy usage API refused the access key for ${feeds} (${res.status}) - it needs the Usage scope`);
        return;
      }
      account.limited = null;
      account.summary = parseAlchemySummary(await res.json(), this.now());
      if (account.summary.ok && account.summary.monthToDate) {
        const days = this.alchemyHistory.get(account.feeds.join('+')) ?? {};
        days[utcDay(this.now())] = account.summary.monthToDate.cu;
        this.alchemyHistory.set(account.feeds.join('+'), days);
      }
    } catch (err) {
      account.summary = { fetchedAt: this.now(), ok: false, error: errorLabel(err) };
    }
  }

  // ── snapshot ───────────────────────────────────────────────────────

  snapshot(): ApiUsageSnapshot {
    const now = this.now();
    const firstDay = formatDay(now - (SEND_DAYS - 1) * 86_400_000);
    const month = formatDay(now).slice(0, 7);
    let since: string | null = null;
    const ids = new Set([...this.services.keys()].filter((id) => this.meters.has(id) || this.isConfigured(id)));
    const services: ApiServiceRow[] = [];
    for (const id of ids) {
      const s = this.services.get(id)!;
      const m = this.meter(id);
      const l = this.live.get(id);
      for (const day of Object.keys(m.days)) if (!since || day < since) since = day;
      services.push({
        id,
        ...s,
        live: {
          connected: l?.connected ?? null,
          lastOkAt: m.lastOkAt,
          lastEventAt: l?.lastEventAt ?? 0,
          lastErrorAt: m.lastErrorAt,
          lastError: m.lastError,
          reconnects: l?.reconnects ?? 0,
          wallets: [...(l?.wallets.values() ?? [])].reduce((a, b) => a + b, 0),
        },
        daily: Object.entries(m.days)
          .filter(([day]) => day >= firstDay)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([day, c]) => ({ day, ...c })),
        methods: Object.entries(m.methods[month] ?? {})
          .sort((a, b) => b[1] - a[1])
          .slice(0, 15)
          .map(([name, count]) => ({ name, count })),
      });
    }
    return {
      at: now,
      today: formatDay(now),
      since,
      services,
      accounts: {
        alchemy: {
          accounts: [...this.alchemyAccounts.values()].map((a) => ({
            feeds: [...a.feeds],
            summary: a.summary,
            limited: a.limited,
            history: Object.entries(this.alchemyHistory.get(a.feeds.join('+')) ?? {})
              .filter(([day]) => day >= utcDay(now - 40 * 86_400_000))
              .sort(([x], [y]) => x.localeCompare(y))
              .map(([day, cu]) => ({ day, cu })),
          })),
          unlinked: [...this.alchemyUnlinked],
          allowanceCu: this.alchemyAllowanceCu,
        },
        polynode: {
          configured: this.polynode.configured,
          plan: this.polynode.plan,
          allowanceBytes: this.polynode.plan ? (POLYNODE_ALLOWANCE_BYTES[this.polynode.plan] ?? null) : null,
        },
      },
    };
  }

  /** Listed even before its first call: the configured feeds and keys. */
  private isConfigured(id: string): boolean {
    if (id.startsWith('rpc') || id === 'dashboard' || id === 'polynode') return true;
    if (id === 'alchemy-admin') return this.alchemyAccounts.size > 0;
    return false;
  }
}

/**
 * When a spent usage-API limit lets the next read through: the body's `resetAt`,
 * else the `ratelimit-reset` header (seconds from now), else a day. Never past
 * the next month, so a bad date cannot stop the reads for good.
 */
export function limitResetOf(resetAt: string | undefined, header: string | null, now: number): number {
  const fromBody = resetAt ? Date.parse(resetAt) : NaN;
  const fromHeader = header && Number.isFinite(Number(header)) ? now + Number(header) * 1000 : NaN;
  const at = Number.isFinite(fromBody) ? fromBody : Number.isFinite(fromHeader) ? fromHeader : now + 86_400_000;
  return Math.min(Math.max(at, now + ALCHEMY_TICK_MS), now + 32 * 86_400_000);
}

/** Alchemy bills by UTC calendar month, so its history is kept in UTC days. */
function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** JSON-RPC method name(s) of a request body; a batch counts each call. */
function rpcMethods(body: unknown): string[] {
  if (typeof body !== 'string') return ['rpc'];
  try {
    const parsed = JSON.parse(body) as { method?: unknown } | Array<{ method?: unknown }>;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const names = list.map((p) => (typeof p.method === 'string' ? p.method : 'rpc'));
    return names.length ? names : ['rpc'];
  } catch {
    return ['rpc'];
  }
}

export function parseAlchemySummary(json: unknown, now: number): AlchemyAccount {
  const d = (json as { data?: Record<string, unknown> } | null)?.data;
  if (!d) return { fetchedAt: now, ok: false, error: 'unexpected response' };
  const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const usd = (v: unknown): number | null => (v === undefined || v === null || !Number.isFinite(Number(v)) ? null : Number(v));
  const totals = (d.totals ?? {}) as Record<string, { amount?: unknown; usd?: unknown } | undefined>;
  const win = (k: string) => ({ cu: num(totals[k]?.amount), usd: usd(totals[k]?.usd) });
  const period = (d.billingPeriod ?? {}) as { startTime?: string; endTime?: string };
  const lim = d.usageLimit as { unit?: string; limit?: unknown; used?: unknown; remaining?: unknown; percentUsed?: unknown } | undefined;
  const fresh = (d.freshness ?? {}) as { dataThrough?: string };
  return {
    fetchedAt: now,
    ok: true,
    periodStart: period.startTime,
    periodEnd: period.endTime,
    monthToDate: win('monthToDate'),
    last7Days: win('last7Days'),
    last30Days: win('last30Days'),
    limit: lim
      ? {
          unit: String(lim.unit ?? 'CU'),
          limit: num(lim.limit),
          used: num(lim.used),
          remaining: lim.remaining === undefined ? null : num(lim.remaining),
          percentUsed: lim.percentUsed === undefined ? null : num(lim.percentUsed),
        }
      : null,
    dataThrough: fresh.dataThrough,
  };
}

/** The process-wide meter. */
export const apiMeter = new ApiMeter();

/**
 * Meter every `fetch` in the process. Installed once, before anything calls out.
 * The response is returned untouched; the body is never read here.
 */
export function installFetchMeter(meter: ApiMeter = apiMeter): void {
  const g = globalThis as typeof globalThis & { __apiMeterInstalled?: boolean };
  if (g.__apiMeterInstalled) return;
  g.__apiMeterInstalled = true;
  const inner = g.fetch.bind(globalThis);
  g.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    let tag: RequestTag | null = null;
    try {
      tag = meter.tag(input, init);
    } catch {
      tag = null;
    }
    const t0 = Date.now();
    try {
      const res = await inner(input, init);
      if (tag) meter.finish(tag, Date.now() - t0, res.status);
      return res;
    } catch (err) {
      if (tag) meter.finish(tag, Date.now() - t0, 0, err);
      throw err;
    }
  };
}

/**
 * Meter the CLOB client, which places orders through axios rather than fetch.
 * The bot is ESM, as is the client, so this is the same axios instance it uses.
 */
export async function installAxiosMeter(meter: ApiMeter = apiMeter): Promise<void> {
  try {
    const { default: axios } = await import('axios');
    const started = new WeakMap<object, number>();
    const record = (config: { url?: string; method?: string; baseURL?: string } | undefined, status: number, err?: unknown) => {
      if (!config?.url) return;
      const href = config.baseURL && !/^https?:/.test(config.url) ? `${config.baseURL}${config.url}` : config.url;
      const tag = meter.tagUrl(href, config.method ?? 'GET');
      if (tag) meter.finish(tag, Date.now() - (started.get(config) ?? Date.now()), status, err);
    };
    axios.interceptors.request.use((config) => {
      started.set(config, Date.now());
      return config;
    });
    axios.interceptors.response.use(
      (res) => {
        record(res.config, res.status);
        return res;
      },
      (err: { config?: { url?: string; method?: string }; response?: { status?: number } }) => {
        record(err?.config, err?.response?.status ?? 0, err);
        return Promise.reject(err);
      },
    );
  } catch {
    // No axios, no CLOB client to meter.
  }
}
