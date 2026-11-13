import {
  avgMs,
  bytes,
  count,
  dailyFromCumulative,
  monthPeriod,
  paceOf,
  periodOf,
  errorRate,
  getApiUsage,
  GROUPS,
  healthOf,
  isStream,
  windows,
  type AlchemyAccount,
  type ApiService,
  type ApiUsage,
  type Counters,
  type Health,
  type Pace,
  type Windows,
} from '@/lib/apis';
import { ago } from '@/lib/format';
import { Gauge, paceTone, PeriodChart } from './usage-visuals';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const metadata = { title: 'APIs' };

interface Row {
  s: ApiService;
  w: Windows;
  h: { state: Health; label: string };
}

/**
 * Every outside service the bot calls - chain feeds, Polymarket, Telegram, this
 * dashboard - with its health and usage, from the meters the bot pushes
 * (lib/apis.ts). Plan usage on top: Alchemy's own compute-unit summary when the
 * bot has an access key, and polynode's delivered bytes, which polynode bills
 * on but offers no API for.
 */
export default async function ApisPage() {
  let usage: ApiUsage | null = null;
  try {
    usage = await getApiUsage();
  } catch {
    usage = null;
  }

  if (!usage) {
    return (
      <>
        <Head />
        <div className="card empty">
          No API usage reported yet. The bot starts metering after its next restart, and the first figures arrive
          with the push after that.
        </div>
      </>
    );
  }

  const { at, today } = usage;
  const rows: Row[] = usage.services.map((s) => {
    const w = windows(s, today);
    return { s, w, h: healthOf(s, w, at) };
  });
  const sum = (pick: (r: Row) => number, only: (r: Row) => boolean = () => true) =>
    rows.filter(only).reduce((a, r) => a + pick(r), 0);

  const healthy = rows.filter((r) => r.h.state === 'ok' || r.h.state === 'idle').length;
  const warn = rows.filter((r) => r.h.state === 'warn').length;
  const down = rows.filter((r) => r.h.state === 'down').length;
  const requestsToday = sum((r) => r.w.today.calls);
  const requestsYesterday = sum((r) => r.w.yesterday.calls);
  const eventsToday = sum((r) => r.w.today.events);
  const errorsToday = sum((r) => r.w.today.errors);
  const limitedToday = sum((r) => r.w.today.limited);
  const change = requestsYesterday > 0 ? requestsToday / requestsYesterday - 1 : null;

  return (
    <>
      <Head at={at} since={usage.since} />

      <div className="tiles">
        <div className={`tile api-tile-${down ? 'down' : warn ? 'warn' : 'ok'}`}>
          <div className="k">Services</div>
          <div className="v">
            {healthy}
            <span className="v-small">/{rows.length}</span>
          </div>
          <div className="s">
            {down || warn ? [down && `${down} down`, warn && `${warn} with errors`].filter(Boolean).join(' · ') : 'All services normal'}
          </div>
        </div>
        <div className="tile">
          <div className="k">Requests today</div>
          <div className="v">{count(requestsToday)}</div>
          <div className="s">
            {change === null ? 'no figures for yesterday' : `${change >= 0 ? '+' : '−'}${Math.abs(change * 100).toFixed(0)}% vs yesterday (${count(requestsYesterday)})`}
          </div>
        </div>
        <div className="tile">
          <div className="k">Stream deliveries today</div>
          <div className="v">{count(eventsToday)}</div>
          <div className="s">RPC logs and polynode messages</div>
        </div>
        <div className={`tile ${errorsToday ? 'api-tile-warn' : ''}`}>
          <div className="k">Errors today</div>
          <div className="v">{count(errorsToday)}</div>
          <div className="s">
            {requestsToday ? `${((errorsToday / requestsToday) * 100).toFixed(2)}% of requests` : 'no requests'}
            {limitedToday ? ` · ${count(limitedToday)} rate-limited` : ''}
          </div>
        </div>
      </div>

      <section>
        <h2>Plan usage</h2>
        <div className="api-accounts">
          <AlchemyCard usage={usage} rows={rows} />
          <PolynodeCard usage={usage} row={rows.find((r) => r.s.id === 'polynode') ?? null} />
        </div>
      </section>

      {GROUPS.map((g) => {
        const list = rows.filter((r) => r.s.group === g.id);
        if (list.length === 0) return null;
        return (
          <section key={g.id}>
            <div className="card">
              <div className="card-head">
                <h2>{g.title}</h2>
                <span className="api-group-note">{g.note}</span>
              </div>
              <div className="scroll">
                <table className="api-table">
                  <thead>
                    <tr>
                      <th>Service</th>
                      <th>Status</th>
                      <th>Last activity</th>
                      <th className="r" title="Requests; for a stream, its deliveries">Today</th>
                      <th className="r">7 days</th>
                      <th className="r">30 days</th>
                      <th className="r" title="Failed calls in the last 7 days, and how many were 429 Too Many Requests">Errors · 7d</th>
                      <th className="r" title="Average response time over 7 days">Latency</th>
                      <th title="Daily volume over 30 days; red = errors">30-day trend</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((r) => (
                      <ServiceRow key={r.s.id} row={r} today={today} />
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        );
      })}

      <p className="api-footnote">
        Counted by the bot where each call leaves it: every HTTP request, the CLOB client&apos;s orders, and the two
        websocket feeds. Days are JST. The weekly review runs as its own process and is not included.
      </p>
    </>
  );
}

function Head({ at, since }: { at?: number; since?: string | null }) {
  return (
    <div className="page-head">
      <div>
        <h1>APIs</h1>
        <p className="sub">Every outside service the bot depends on: health, traffic and plan usage.</p>
      </div>
      {at ? (
        <div className="stamp api-stamp">
          Updated {ago(at)}
          {since ? ` · metering since ${shortDay(since)}` : ''}
        </div>
      ) : null}
    </div>
  );
}

function ServiceRow({ row, today }: { row: Row; today: string }) {
  const { s, w, h } = row;
  const stream = isStream(s);
  const lastActive = Math.max(s.live.lastOkAt, s.live.lastEventAt);
  const rate = errorRate(w.d7);
  const total = s.methods.reduce((a, m) => a + m.count, 0);
  return (
    <tr>
      <td className="api-service">
        <div className="api-name">
          <b>{s.name}</b>
          <span className="api-provider">{s.provider}</span>
        </div>
        <div className="api-purpose">{s.purpose}</div>
        <div className="api-meta">
          {s.transport}
          {s.host ? ` · ${s.host}` : ''}
          {s.live.wallets > 0 ? ` · ${s.live.wallets} wallet${s.live.wallets === 1 ? '' : 's'}` : ''}
        </div>
        {s.methods.length > 0 ? (
          <details className="api-methods">
            <summary>
              {s.methods.length} endpoint{s.methods.length === 1 ? '' : 's'} this month
            </summary>
            <ul>
              {s.methods.map((m) => (
                <li key={m.name}>
                  <code>{m.name}</code>
                  <span className="api-method-bar">
                    <span style={{ width: `${total ? Math.max(2, (m.count / s.methods[0]!.count) * 100) : 0}%` }} />
                  </span>
                  <span className="n">{count(m.count)}</span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </td>
      <td>
        <span className={`api-status ${h.state}`} title={s.live.lastError ? `Last error ${ago(s.live.lastErrorAt)}: ${s.live.lastError}` : undefined}>
          <i />
          {h.label}
        </span>
        {s.live.reconnects > 0 ? <div className="api-sub">{s.live.reconnects} reconnect{s.live.reconnects === 1 ? '' : 's'}</div> : null}
      </td>
      <td>
        <div>{lastActive ? ago(lastActive) : '—'}</div>
        {s.live.lastErrorAt ? (
          <div className="api-sub api-err" title={s.live.lastError}>
            error {ago(s.live.lastErrorAt)}
          </div>
        ) : null}
      </td>
      <Volume c={w.today} stream={stream} />
      <Volume c={w.d7} stream={stream} />
      <Volume c={w.d30} stream={stream} />
      <td className="r n">
        <div className={w.d7.errors ? 'api-err' : 'faint'}>{count(w.d7.errors)}</div>
        <div className="api-sub">
          {w.d7.calls ? `${(rate * 100).toFixed(rate < 0.01 ? 2 : 1)}%` : '—'}
          {w.d7.limited ? ` · ${count(w.d7.limited)}×429` : ''}
        </div>
      </td>
      <td className="r n">{avgMs(w.d7)}</td>
      <td>
        <UsageBars series={w.series} today={today} stream={stream} />
      </td>
    </tr>
  );
}

function Volume({ c, stream }: { c: Counters; stream: boolean }) {
  const main = stream ? c.events : c.calls;
  const sub = stream ? (c.bytes > 0 ? bytes(c.bytes) : `${count(c.calls)} calls`) : 'requests';
  return (
    <td className="r n">
      <div className={main ? '' : 'faint'}>{count(main)}</div>
      <div className="api-sub">{sub}</div>
    </td>
  );
}

/** 30 days of volume, errors in red from the base. Today is the bright bar. */
function UsageBars({ series, today, stream }: { series: Windows['series']; today: string; stream: boolean }) {
  const W = 3;
  const GAP = 1;
  const H = 28;
  const vol = (d: Counters) => (stream ? d.events + d.calls : d.calls);
  const max = Math.max(1, ...series.map(vol));
  return (
    <svg className="api-bars" width={series.length * (W + GAP)} height={H} role="img" aria-label="30-day volume">
      {series.map((d, i) => {
        const v = vol(d);
        const h = v > 0 ? Math.max(2, (v / max) * (H - 2)) : 1;
        const eh = d.errors > 0 ? Math.max(1.5, (d.errors / max) * (H - 2)) : 0;
        return (
          <g key={d.day}>
            <title>{`${d.day}: ${count(v)} ${stream ? 'deliveries + calls' : 'requests'}${d.errors ? ` · ${count(d.errors)} errors` : ''}`}</title>
            <rect x={i * (W + GAP)} y={H - h} width={W} height={h} rx={1} className={d.day === today ? 'today' : v ? 'day' : 'empty'} />
            {eh ? <rect x={i * (W + GAP)} y={H - Math.min(eh, h)} width={W} height={Math.min(eh, h)} rx={1} className="err" /> : null}
          </g>
        );
      })}
    </svg>
  );
}

/** Feed variable → the block it serves, as the page names it. */
const FEED_NAME: Record<string, string> = {
  POLYGON_RPC_URL: 'Esports',
  POLYGON_RPC_URL_2: 'Weather',
  POLYGON_RPC_URL_3: 'Sports',
  POLYGON_RPC_URL_4: 'Live',
};

/** The access-key variable a feed reads (config.ts alchemyAccessKeys). */
const accessVar = (feed: string) => feed.replace('POLYGON_RPC_URL', 'ALCHEMY_ACCESS_KEY');

const FREE_TIER_CU = 30_000_000;

/** Used, remaining, allowance and the period's projection, beside the gauge. */
function PaceStats({ pace, fmt, unit, allowanceNote }: { pace: Pace; fmt: (n: number) => string; unit: string; allowanceNote: string }) {
  const tone = paceTone(pace);
  return (
    <dl className="api-pace">
      <dt>Used</dt>
      <dd className="n">
        {fmt(pace.used)} {unit}
      </dd>
      <dt>Remaining</dt>
      <dd className={`n ${tone === 'ok' ? 'up' : tone === 'warn' ? 'api-warn' : 'down'}`}>
        {fmt(pace.remaining)} {unit}
      </dd>
      <dt>Allowance</dt>
      <dd className="n">
        {fmt(pace.allowance)} {unit} <span className="faint">{allowanceNote}</span>
      </dd>
      <dt>Per day</dt>
      <dd className="n">{pace.perDay > 0 ? `${fmt(pace.perDay)} ${unit}` : '—'}</dd>
      <dt>Month end</dt>
      <dd className={`n ${pace.runsOutOn ? 'down' : ''}`}>
        {pace.perDay > 0 ? `≈ ${fmt(pace.projected)} ${unit} (${Math.round((pace.projected / pace.allowance) * 100)}%)` : '—'}
        {pace.runsOutOn ? <div className="api-runout">runs out ≈ {shortDay(pace.runsOutOn)}</div> : null}
      </dd>
    </dl>
  );
}

/**
 * One panel per Alchemy account. The four feeds run on four keys, which may be
 * four accounts: each is read with its own access key and says which feeds it
 * holds, so one account's units are never shown as the whole. The billing
 * period is Alchemy's (the UTC calendar month), the same for every account, so
 * it is shown once.
 */
function AlchemyCard({ usage, rows }: { usage: ApiUsage; rows: Row[] }) {
  const { accounts, unlinked } = usage.accounts.alchemy;
  const allowanceDefault = usage.accounts.alchemy.allowanceCu ?? FREE_TIER_CU;
  const feedRow = (feed: string) => rows.find((r) => r.s.name === `${feed} feed`);
  const measured = (feeds: string[]) =>
    feeds.reduce(
      (a, f) => {
        const r = feedRow(f);
        return { calls: a.calls + (r?.w.month.calls ?? 0), events: a.events + (r?.w.month.events ?? 0) };
      },
      { calls: 0, events: 0 },
    );
  const linked = accounts.reduce((n, a) => n + a.feeds.length, 0);
  const total = linked + unlinked.length;
  const read = accounts.filter((a) => a.summary?.ok);
  const first = read[0]?.summary;
  const period =
    first?.periodStart && first.periodEnd
      ? periodOf(Date.parse(first.periodStart), Date.parse(first.periodEnd), usage.at)
      : periodOf(Date.UTC(new Date(usage.at).getUTCFullYear(), new Date(usage.at).getUTCMonth(), 1), Date.UTC(new Date(usage.at).getUTCFullYear(), new Date(usage.at).getUTCMonth() + 1, 1), usage.at);
  const todayUtc = new Date(usage.at).toISOString().slice(0, 10);
  const allowanceOf = (a: AlchemyAccount) => (a.limit && a.limit.limit > 0 && a.limit.unit !== 'USD' ? a.limit.limit : allowanceDefault);
  const sumUsed = read.reduce((s, a) => s + (a.summary?.monthToDate?.cu ?? 0), 0);
  const sumAllowed = read.reduce((s, a) => s + allowanceOf(a.summary!), 0);
  const totalPace = paceOf(sumUsed, sumAllowed, period);

  return (
    <div className="card api-account api-wide">
      <div className="card-head">
        <h2>Alchemy</h2>
        <span className="api-group-note">compute units by account</span>
        <span className="spacer" />
        <span className={`pill ${linked === total && read.length === accounts.length && total > 0 ? 'on' : 'off'}`}>
          {linked}/{total} feeds linked
        </span>
      </div>
      <div className="api-account-body">
        <div className="api-period">
          <div className="api-period-text">
            <b>Billing period</b> {shortDay(period.days[0]!)} – {shortDay(period.days.at(-1)!)} <span className="faint">(UTC month, same for every account)</span>
            <span className="api-period-left">
              day {Math.min(period.days.length, Math.floor(period.elapsed) + 1)} of {period.days.length} · resets in {period.left} day{period.left === 1 ? '' : 's'}
            </span>
          </div>
          <div className="api-period-bar">
            <span style={{ width: `${(period.elapsed / period.days.length) * 100}%` }} />
          </div>
          {read.length > 1 ? (
            <div className="api-total">
              <span>
                All {read.length} accounts: <b className="n">{count(sumUsed)}</b> of <b className="n">{count(sumAllowed)}</b> CU
              </span>
              <span className="faint">
                {(totalPace.share * 100).toFixed(totalPace.share < 0.1 ? 2 : 1)}% used · ≈ {count(totalPace.projected)} by month end
              </span>
            </div>
          ) : null}
        </div>

        <div className="api-acct-grid">
          {accounts.map((a) => {
            const m = measured(a.feeds);
            // With no good read (every read refused since, as by the usage API's monthly
            // limit on 2026-11-08), this month's saved history still says where it stood.
            const saved = (a.history ?? []).filter((h) => h.day >= period.days[0]!).at(-1);
            const s: AlchemyAccount | null = a.summary?.ok
              ? a.summary
              : saved
                ? { ok: true, fetchedAt: Math.min(usage.at, Date.parse(`${saved.day}T23:59:59Z`)), monthToDate: { cu: saved.cu, usd: null } }
                : null;
            const stale = !a.summary?.ok || Boolean(a.limited);
            const head = (
              <div className="api-acct-head">
                {a.feeds.map((f) => (
                  <span className="api-feed-chip" key={f} title={f}>
                    {FEED_NAME[f] ?? f}
                  </span>
                ))}
                <span className="api-acct-key">{[...new Set(a.feeds.map(accessVar))].join(' · ')}</span>
              </div>
            );
            if (!s) {
              return (
                <div className="api-acct" key={a.feeds.join()}>
                  {head}
                  {/* No summary at all is a bot that has not read the account since it started
                      (it reads when due, every 2 h), not a bad key: only a refusal names the scope. */}
                  {a.summary ? (
                    <p className="api-hint api-err">
                      The usage API answered {a.summary.error}.
                      {/HTTP 40[13]/.test(a.summary.error ?? '') ? (
                        <>
                          {' '}
                          The access key needs the <b>Usage</b> scope - it is not the key in the RPC URL.
                        </>
                      ) : null}
                    </p>
                  ) : (
                    <p className="api-hint">Waiting for the first reading - it arrives within two hours.</p>
                  )}
                </div>
              );
            }
            const capped = Boolean(s.limit && s.limit.limit > 0 && s.limit.unit !== 'USD');
            // An old read is paced over the days up to it, not up to now.
            const pace = paceOf(s.monthToDate?.cu ?? 0, allowanceOf(s), stale ? periodOf(period.startMs, period.endMs, s.fetchedAt) : period);
            const points = (a.history ?? []).map((h) => ({ day: h.day, v: h.cu }));
            // Today's figure is the live summary, newer than the last saved read.
            if (!stale && !points.some((p) => p.day === todayUtc)) points.push({ day: todayUtc, v: pace.used });
            const daily = dailyFromCumulative(points, period.days);
            const idle = pace.used === 0 && m.calls > 0;
            return (
              <div className="api-acct" key={a.feeds.join()}>
                {head}
                <div className="api-acct-main">
                  <Gauge share={pace.share} tone={paceTone(pace)} caption="used" />
                  <PaceStats pace={pace} fmt={count} unit="CU" allowanceNote={capped ? 'hard cap' : 'free tier'} />
                </div>
                <PeriodChart period={period} cumulative={points} daily={daily} pace={pace} today={todayUtc} fmt={count} unit="CU" />
                {stale ? (
                  <p className="api-hint api-warn-text">
                    {a.limited || /HTTP 429/.test(a.summary?.error ?? '') ? (
                      <>
                        Alchemy&apos;s usage API allows 500 reads a month per account, and this one&apos;s are spent
                        {a.limited ? <> until {shortDay(new Date(a.limited.until).toISOString().slice(0, 10))}</> : null}.
                      </>
                    ) : (
                      <>
                        The usage API answered {a.summary?.error ?? 'nothing'}.
                        {/HTTP 40[13]/.test(a.summary?.error ?? '') ? ' The access key needs the Usage scope - it is not the key in the RPC URL.' : ''}
                      </>
                    )}{' '}
                    Figures as of {ago(s.fetchedAt)}; the bot&apos;s own call counts below are current.
                  </p>
                ) : null}
                {idle ? (
                  <p className="api-hint api-warn-text">
                    This account shows 0 CU while the bot is calling this feed: the access key may belong to another Alchemy
                    account than the feed&apos;s RPC key.
                  </p>
                ) : null}
                <div className="api-acct-local">
                  {s.last7Days ? (
                    <>
                      7 days <b className="n">{count(s.last7Days.cu)}</b> · 30 days <b className="n">{count(s.last30Days?.cu ?? 0)}</b> ·{' '}
                    </>
                  ) : null}
                  {s.monthToDate?.usd ? `$${s.monthToDate.usd.toFixed(2)} this month · ` : ''}bot counted{' '}
                  <b className="n">{count(m.calls)}</b> calls, <b className="n">{count(m.events)}</b> logs · read {ago(s.fetchedAt)}
                </div>
              </div>
            );
          })}

          {/* One empty credit card per feed with no ALCHEMY_ACCESS_KEY_* - the
              RPC socket still runs; only the CU gauge is blank until a key is set. */}
          {unlinked.map((f) => {
            const m = measured([f]);
            const empty = paceOf(0, allowanceDefault, period);
            return (
              <div className="api-acct api-acct-unlinked" key={f}>
                <div className="api-acct-head">
                  <span className="api-feed-chip off" title={f}>
                    {FEED_NAME[f] ?? f}
                  </span>
                  <span className="api-acct-key">{accessVar(f)} · not set</span>
                </div>
                <div className="api-acct-main">
                  <Gauge share={0} tone="ok" caption="no CU" />
                  <PaceStats pace={empty} fmt={() => '—'} unit="CU" allowanceNote="no access key" />
                </div>
                <p className="api-hint">
                  Set <code>{accessVar(f)}</code> in <code>apps/bot/.env</code> to an access key with the{' '}
                  <b>Usage</b> scope from the Alchemy account that holds this feed (Alchemy dashboard → Security →
                  Access Keys). The socket keeps running either way.
                </p>
                <div className="api-acct-local">
                  bot counted <b className="n">{count(m.calls)}</b> calls, <b className="n">{count(m.events)}</b> logs this
                  month
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function PolynodeCard({ usage, row }: { usage: ApiUsage; row: Row | null }) {
  const { configured, plan, allowanceBytes } = usage.accounts.polynode;
  const planName = plan ? plan[0]!.toUpperCase() + plan.slice(1) : null;
  const period = monthPeriod(usage.today, usage.at);
  const month = usage.today.slice(0, 7);
  const days = (row?.s.daily ?? []).filter((d) => d.day.startsWith(month));
  let run = 0;
  const cumulative = days.map((d) => ({ day: d.day, v: (run += d.bytes) }));
  const daily = new Map(days.map((d) => [d.day, d.bytes]));
  // Metered only since the bot started counting: the pace is what those days
  // show, not this month's bytes spread over days nobody counted.
  const startIdx = usage.since ? period.days.indexOf(usage.since) : -1;
  const counted = startIdx > 0 ? { ...period, elapsed: Math.max(0, period.elapsed - startIdx) } : period;
  const pace = paceOf(row?.w.month.bytes ?? 0, allowanceBytes ?? 0, counted);
  return (
    <div className="card api-account api-wide">
      <div className="card-head">
        <h2>polynode</h2>
        <span className="api-group-note">on-chain events · bytes delivered</span>
        <span className="spacer" />
        <span className={`pill ${configured ? 'on' : 'off'}`}>{planName ? `${planName} plan` : configured ? 'plan not set' : 'not configured'}</span>
      </div>
      <div className="api-account-body">
        {!configured || !row ? (
          <p className="api-hint">
            <code>POLYNODE_API_KEY</code> is not set: live bots are detected on the chain feed alone.
          </p>
        ) : (
          <div className="api-acct api-acct-solo">
            <div className="api-acct-main">
              {allowanceBytes ? (
                <Gauge share={pace.share} tone={paceTone(pace)} caption="used" />
              ) : (
                <div className="api-gauge-none">{plan === 'enterprise' ? 'no limit' : 'set POLYNODE_PLAN'}</div>
              )}
              {allowanceBytes ? (
                <PaceStats pace={pace} fmt={bytes} unit="" allowanceNote={`${planName} plan`} />
              ) : (
                <dl className="api-pace">
                  <dt>Used</dt>
                  <dd className="n">{bytes(pace.used)}</dd>
                  <dt>Per day</dt>
                  <dd className="n">{pace.perDay > 0 ? bytes(pace.perDay) : '—'}</dd>
                </dl>
              )}
              <dl className="api-pace">
                <dt>Messages</dt>
                <dd className="n">{count(row.w.month.events)} this month</dd>
                <dt>Today</dt>
                <dd className="n">
                  {count(row.w.today.events)} · {bytes(row.w.today.bytes)}
                </dd>
                <dt>Connection</dt>
                <dd>
                  <span className={`api-status ${row.h.state}`}>
                    <i />
                    {row.h.label}
                  </span>
                </dd>
                <dt>Wallets</dt>
                <dd className="n">{row.s.live.wallets}</dd>
              </dl>
            </div>
            {allowanceBytes ? (
              <PeriodChart period={period} cumulative={cumulative} daily={daily} pace={pace} today={usage.today} fmt={bytes} unit="" />
            ) : null}
          </div>
        )}
        <p className="api-local faint">
          polynode has no usage API, so the bot measures what polynode bills: payload bytes delivered, pings excluded. Shown by
          calendar month (JST); your polynode service period may start on another day, and monthly limits are not enforced yet.{' '}
          <a href="https://polynode.dev/dashboard/usage" target="_blank" rel="noreferrer">
            Official meter ↗
          </a>
        </p>
      </div>
    </div>
  );
}

const DAY_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** `2026-11-03` or an ISO stamp → `Nov 3`. */
function shortDay(v: string): string {
  const ms = Date.parse(v.length === 10 ? `${v}T00:00:00Z` : v);
  return Number.isFinite(ms) ? DAY_FMT.format(ms) : v;
}
