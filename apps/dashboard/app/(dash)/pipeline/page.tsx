import Link from 'next/link';
import { cookies } from 'next/headers';
import { SESSION_COOKIE, mustChangePassword, readSessionToken } from '@/lib/auth';
import { getCommands, type CommandRow } from '@/lib/commands';
import { getBots, getMeta, type BotRow } from '@/lib/db';
import { ago, formatStamp, shortAddress } from '@/lib/format';
import { CommandButton } from '../command-button';
import { LiveTargetForm } from '../live-target-form';
import { PasswordForm } from '../password-form';
import { SlotLabel } from '../slot-label';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const metadata = { title: 'Pipeline · poly-bot' };

/**
 * The automated workflow, as the bot last reported it (`registry` in each
 * snapshot): the latest weekly review's proposals, the automatic paper bots,
 * the queue of requested changes and the append-only event log - and the
 * controls: pause / resume / retire a paper bot, run the review now. Commands
 * ride the reply to the bot's next push; live bots change only via approval.
 */

interface AutoBot {
  id: number;
  code: string;
  category: string;
  wallet: string;
  label: string;
  minCopyUsd: number;
  maxSlippageCents: number;
  status: string;
  reason: string;
  createdAt: number;
  updatedAt: number;
}
interface RegistryEvent {
  id: number;
  at: number;
  bot: number | null;
  wallet: string;
  action: string;
  detail: string;
  actor: string;
}
interface ControlItem {
  id: number;
  at: number;
  actor: string;
  kind: string;
  payload: Record<string, unknown>;
  status: string;
  result: string;
  doneAt: number | null;
}
interface Proposal {
  kind: string;
  slot: number | null;
  label: string;
  wallet: string;
  action: string;
  reasons: string[];
  queued: number | null;
}
interface PaperRecord {
  bot: number;
  label: string;
  startedAt?: number;
  closed: number;
  staked: number;
  pnl: number;
  recentClosed: number;
  recentPnl: number;
}
/** TargetSettings: a target's own gates; absent fields use the bot's. */
interface Gates {
  minCopyUsd?: number;
  maxSlippageCents?: number;
  sizeUsd?: number;
  maxBuyPrice?: number;
  dailySpendLimitUsd?: number;
}
interface LiveBot {
  bot: number;
  label: string;
  enabled: boolean;
  defaults: { minCopyUsd: number; maxSlippageCents: number; sizeUsd: number; maxBuyPrice: number };
  targets: Array<{
    wallet: string;
    label: string;
    gates: Gates;
    source: 'env' | 'approved';
    actor: string;
    since: number | null;
    twin: PaperRecord | null;
    gaps: string[];
  }>;
}
interface Candidate {
  bot: number;
  label: string;
  wallet: string;
  minCopyUsd: number;
  maxSlippageCents: number;
  twin: PaperRecord;
  gaps: string[];
}
interface Registry {
  autoBots: AutoBot[];
  events: RegistryEvent[];
  controls: ControlItem[];
  review: { date: string; generatedAt: string; counts: Record<string, number>; proposals: Proposal[] } | null;
  reviewRunning?: { pid: number; startedAt: number; actor: string } | null;
  /** From step 3 (2026-10-28): absent in snapshots from an older bot. */
  live?: LiveBot[];
  candidates?: Candidate[];
  approvals?: Array<{ control: number; kind: string; actor: string; expiresAt: number }>;
}

const STATUS_PILL: Record<string, string> = { active: 'on', paused: 'off', retired: 'off' };
const CONTROL_PILL: Record<string, string> = {
  applied: 'on',
  pending: 'paper',
  queued: 'paper',
  delivered: 'paper',
  awaiting: 'live',
  rejected: 'off',
  failed: 'off',
  expired: 'off',
};

const money = (v: number) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;

/** A command in a few words: "set_status 7 → paused", "live_set 100 0x1234…abcd min 100 slip 2". */
function describeCommand(c: CommandRow): string {
  const p = c.payload;
  const parts: string[] = [c.kind];
  if (p.bot !== undefined) parts.push(String(p.bot));
  if (typeof p.wallet === 'string') parts.push(shortAddress(p.wallet));
  if (typeof p.status === 'string') parts.push(`→ ${p.status}`);
  if (p.gates && typeof p.gates === 'object') {
    parts.push(Object.entries(p.gates as Record<string, unknown>).map(([k, v]) => `${k} ${String(v)}`).join(' '));
  }
  return parts.join(' ');
}

/** The paper twin's record in one line: closed trades, P&L, ROI, last 7 days. */
function TwinRecord({ r }: { r: PaperRecord | null }) {
  if (!r) return <span className="faint">no paper twin</span>;
  const roi = r.staked > 0 ? ` · ${((r.pnl / r.staked) * 100).toFixed(1)}%` : '';
  return (
    <span>
      <Link href={`/bots/${r.bot}`}>{r.label}</Link>{' '}
      <span className="faint">
        · {r.closed} closed · <span className={r.pnl >= 0 ? 'up' : 'down'}>{money(r.pnl)}</span>
        {roi} · 7d {money(r.recentPnl)}
      </span>
    </span>
  );
}

function Bar({ gaps }: { gaps: string[] }) {
  return gaps.length === 0 ? <span className="pill on">clears the bar</span> : <span className="pill paper" title={gaps.join('\n')}>{gaps.join(' · ')}</span>;
}

function gateText(g: Gates, d: LiveBot['defaults']): string {
  const parts = [`min $${g.minCopyUsd ?? d.minCopyUsd}`, `slip ${g.maxSlippageCents ?? d.maxSlippageCents}¢`];
  if (g.sizeUsd !== undefined) parts.push(`size $${g.sizeUsd}`);
  if (g.maxBuyPrice !== undefined) parts.push(`max ${g.maxBuyPrice}`);
  if (g.dailySpendLimitUsd !== undefined) parts.push(`daily $${g.dailySpendLimitUsd}`);
  return parts.join(' · ');
}

function Tile({ k, v, s }: { k: string; v: string; s?: string }) {
  return (
    <div className="tile">
      <div className="k">{k}</div>
      <div className="v">{v}</div>
      {s ? <div className="s">{s}</div> : null}
    </div>
  );
}

export default async function PipelinePage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { status: statusFilter } = await searchParams;
  const session = await readSessionToken((await cookies()).get(SESSION_COOKIE)?.value);
  let reg: Registry | null = null;
  let bots: BotRow[] = [];
  let commands: CommandRow[] = [];
  let dbError: string | null = null;
  try {
    [reg, bots, commands] = await Promise.all([getMeta<Registry>('registry'), getBots(), getCommands(30)]);
  } catch (e) {
    dbError = e instanceof Error ? e.message : String(e);
  }

  if (!reg) {
    return (
      <>
        <div className="page-head">
          <div>
            <h1>Pipeline</h1>
            <p className="sub">Discovery → grading → paper → review → live</p>
          </div>
        </div>
        <div className="card empty">
          {dbError ? `Could not read the registry: ${dbError}` : 'The bot has not reported its registry yet - it is sent with the next snapshot.'}
        </div>
      </>
    );
  }

  const { autoBots, events, controls, review } = reg;
  const by = (s: string) => autoBots.filter((b) => b.status === s).length;
  const shown = statusFilter ? autoBots.filter((b) => b.status === statusFilter) : autoBots;
  const awaiting = review?.proposals.filter((p) => p.queued === null) ?? [];
  const autoStatus = new Map(autoBots.map((b) => [b.id, b.status]));
  const running = reg.reviewRunning ?? null;
  const reviewWaiting = commands.some((c) => c.kind === 'run_review' && (c.status === 'queued' || c.status === 'delivered'));
  const controlled = [...bots].sort((a, b) => a.bot - b.bot);
  const liveBots = reg.live ?? [];
  const candidates = reg.candidates ?? [];
  const approvals = reg.approvals ?? [];
  const weak = session ? await mustChangePassword(session.username).catch(() => false) : false;
  const anyLiveOn = liveBots.some((b) => b.enabled);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Pipeline</h1>
          <p className="sub">
            Weekly: discover → grade → paper bots added, paused and re-gated automatically. Adding a wallet to live always
            waits for your approval.
          </p>
        </div>
      </div>

      {weak ? (
        <div className="card warn-card">
          <b>Your password is still the old default, which is published in the git history.</b> Live requests are refused
          until you change it (Security, at the bottom of this page).
        </div>
      ) : null}

      <div className="tiles">
        <Tile k="Automatic bots" v={String(autoBots.length)} s={`${by('active')} active · ${by('paused')} paused · ${by('retired')} retired`} />
        <Tile k="Last review" v={review?.date ?? '—'} s={review ? `${review.proposals.length} proposal(s)` : 'none yet'} />
        <Tile k="Waiting for you" v={String(awaiting.length)} s="proposals not applied automatically" />
        <Tile
          k="Telegram confirmations"
          v={String(approvals.length)}
          s={approvals.length ? `#${approvals.map((a) => a.control).join(', #')} - check your DM` : 'none waiting'}
        />
      </div>

      <section className="card">
        <div className="card-head">
          <h2>Live</h2>
          <span className="spacer" />
          <span className="stamp">stop and remove apply at once · add, re-gate and resume need an admin&apos;s Telegram confirmation</span>
        </div>
        {liveBots.length === 0 ? (
          <div className="empty">{reg.live ? 'No live bot is configured.' : 'The bot has not reported its live bots yet - it does after the step 3 update.'}</div>
        ) : (
          <>
            <div className="controls" style={{ padding: '15px 17px' }}>
              {anyLiveOn ? (
                <CommandButton
                  label="Stop all live buying"
                  tone="danger"
                  body={{ kind: 'live_stop' }}
                  confirm="Stop every live bot from buying now? Open positions are held; paper bots keep running. Resuming needs a Telegram confirmation."
                  queued="live buying stops within seconds"
                />
              ) : (
                <span className="pill off">all live buying stopped</span>
              )}
              <span className="faint">Telegram: /stoplive (works from the channel too) · /kill stops everything</span>
            </div>
            {liveBots.map((lb) => (
              <div key={lb.bot}>
                <div className="controls" style={{ padding: '4px 17px 10px' }}>
                  <Link href={`/bots/${lb.bot}`}>
                    <SlotLabel slot={lb.bot} label={lb.label} />
                  </Link>
                  <span className={`pill ${lb.enabled ? 'live' : 'off'}`}>{lb.enabled ? 'buying' : 'stopped'}</span>
                  {lb.enabled ? (
                    <CommandButton label="Stop" tone="danger" body={{ kind: 'live_stop', bot: lb.bot }} confirm={`Stop ${lb.label} buying? Open positions are held.`} />
                  ) : (
                    <CommandButton
                      label="Resume"
                      body={{ kind: 'live_resume', bot: lb.bot }}
                      confirm={`Resume ${lb.label} with real money? An admin confirms it in Telegram.`}
                      queued="confirm it in your Telegram DM"
                    />
                  )}
                </div>
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Target</th>
                        <th>Gates</th>
                        <th>From</th>
                        <th>Paper twin</th>
                        <th>Bar</th>
                        <th>Change</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lb.targets.map((t) => (
                        <tr key={t.wallet}>
                          <td>
                            {t.label || '—'} <span className="faint mono">{shortAddress(t.wallet)}</span>
                          </td>
                          <td className="mono">{gateText(t.gates, lb.defaults)}</td>
                          <td>{t.source === 'approved' ? <span title={t.actor}>approved {t.since ? ago(t.since) : ''}</span> : <span className="faint">.env</span>}</td>
                          <td>
                            <TwinRecord r={t.twin} />
                          </td>
                          <td>
                            <Bar gaps={t.gaps} />
                          </td>
                          <td>
                            <span className="controls">
                              <LiveTargetForm
                                bot={lb.bot}
                                wallet={t.wallet}
                                label={t.label}
                                min={t.gates.minCopyUsd ?? lb.defaults.minCopyUsd}
                                slip={t.gates.maxSlippageCents ?? lb.defaults.maxSlippageCents}
                                action="Change gates"
                                belowBar={t.gaps}
                              />
                              {lb.targets.length > 1 ? (
                                <CommandButton
                                  label="Remove"
                                  tone="danger"
                                  body={{ kind: 'live_remove', bot: lb.bot, wallet: t.wallet }}
                                  confirm={`Stop copying ${t.label || t.wallet} on ${lb.label}? Its open positions are held to resolution.`}
                                />
                              ) : null}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Promotion candidates</h2>
          <span className="spacer" />
          <span className="stamp">paper mirror bots no live bot follows · bar: ≥7 days, ≥30 closed, profitable overall and over 7 days</span>
        </div>
        {candidates.length === 0 || liveBots.length === 0 ? (
          <div className="empty">{liveBots.length === 0 ? 'No live bot to promote into.' : 'No paper bot to promote yet.'}</div>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Paper bot</th>
                  <th>Wallet</th>
                  <th>Record</th>
                  <th>Bar</th>
                  <th>Propose to {liveBots[0]!.label}</th>
                </tr>
              </thead>
              <tbody>
                {candidates.map((c) => (
                  <tr key={c.wallet}>
                    <td>
                      <Link href={`/bots/${c.bot}`}>
                        <SlotLabel slot={c.bot} label={c.label} />
                      </Link>
                    </td>
                    <td className="mono">{shortAddress(c.wallet)}</td>
                    <td>
                      <TwinRecord r={c.twin} />
                    </td>
                    <td>
                      <Bar gaps={c.gaps} />
                    </td>
                    <td>
                      {weak ? (
                        <span className="faint">change the default password first</span>
                      ) : (
                        <LiveTargetForm
                          bot={liveBots[0]!.bot}
                          wallet={c.wallet}
                          label={c.label}
                          min={c.minCopyUsd}
                          slip={c.maxSlippageCents}
                          action="Propose for live"
                          belowBar={c.gaps}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Weekly review</h2>
          <span className="spacer" />
          <span className="stamp">scheduled Mondays 01:00 · paper actions applied automatically</span>
        </div>
        <div className="controls" style={{ padding: '15px 17px' }}>
          {running ? (
            <span className="pill paper">
              running since {ago(running.startedAt)} · {running.actor}
            </span>
          ) : reviewWaiting ? (
            <span className="pill paper">start requested - waiting for the bot</span>
          ) : (
            <CommandButton
              label="Run review now"
              body={{ kind: 'run_review' }}
              confirm="Start the weekly review now? It takes 1-2 hours; new paper bots, retirements and re-gates it finds are applied automatically (live never)."
            />
          )}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Bot controls</h2>
          <span className="spacer" />
          <span className="stamp">applied by the bot within ~2 min · live bots change only through approval</span>
        </div>
        {controlled.length === 0 ? (
          <div className="empty">No bots reported yet.</div>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Bot</th>
                  <th>Status</th>
                  <th>Control</th>
                </tr>
              </thead>
              <tbody>
                {controlled.map((b) => {
                  const auto = autoStatus.get(b.bot);
                  const on = auto ? auto === 'active' : b.enabled;
                  const status = !b.paper ? `live · ${b.enabled ? 'on' : 'off'}` : (auto ?? (b.enabled ? 'on' : 'off'));
                  return (
                    <tr key={b.bot}>
                      <td>
                        <Link href={`/bots/${b.bot}`}>
                          <SlotLabel slot={b.bot} label={b.label} />
                        </Link>
                      </td>
                      <td>
                        <span className={`pill ${!b.paper ? 'live' : on ? 'on' : 'off'}`}>{status}</span>
                      </td>
                      <td>
                        {!b.paper ? (
                          <span className="faint">see Live above</span>
                        ) : auto === 'retired' ? (
                          <span className="faint">retired - kept for its history</span>
                        ) : (
                          <span className="controls">
                            {on ? (
                              <CommandButton label="Pause" body={{ kind: 'set_status', bot: b.bot, status: 'paused' }} />
                            ) : (
                              <CommandButton label="Resume" body={{ kind: 'set_status', bot: b.bot, status: 'active' }} />
                            )}
                            {auto ? (
                              <CommandButton
                                label="Retire"
                                tone="danger"
                                body={{ kind: 'set_status', bot: b.bot, status: 'retired' }}
                                confirm={`Retire ${b.label}? It stops for good and keeps its history; reinstating it is a manual decision.`}
                              />
                            ) : null}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Your commands</h2>
          <span className="spacer" />
          <span className="stamp">queued → delivered → applied or rejected</span>
        </div>
        {commands.length === 0 ? (
          <div className="empty">No commands sent from the dashboard yet.</div>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>When</th>
                  <th>By</th>
                  <th>Command</th>
                  <th>Status</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {commands.map((c) => (
                  <tr key={c.id}>
                    <td className="n">{c.id}</td>
                    <td title={c.at}>{ago(c.at)}</td>
                    <td>{c.username}</td>
                    <td className="mono">{describeCommand(c)}</td>
                    <td>
                      <span className={`pill ${CONTROL_PILL[c.status] ?? 'off'}`}>{c.status}</span>
                    </td>
                    <td>{c.result}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Latest weekly review</h2>
          <span className="spacer" />
          <span className="stamp">{review ? `${review.date} · docs/reviews/${review.date}.md` : ''}</span>
        </div>
        {!review || review.proposals.length === 0 ? (
          <div className="empty">{review ? 'No proposals this week.' : 'No review has run yet.'}</div>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Action</th>
                  <th>Bot / wallet</th>
                  <th>Why</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {review.proposals.map((p, i) => (
                  <tr key={i}>
                    <td>
                      <b>{p.action}</b>
                    </td>
                    <td>
                      {p.slot !== null ? (
                        <Link href={`/bots/${p.slot}`}>
                          <SlotLabel slot={p.slot} label={p.label} />
                        </Link>
                      ) : (
                        <>
                          {p.label} <span className="faint mono">{shortAddress(p.wallet)}</span>
                        </>
                      )}
                    </td>
                    <td>{p.reasons.join('; ')}</td>
                    <td>
                      {p.queued !== null ? (
                        <span className="pill on">queued #{p.queued}</span>
                      ) : (
                        <span className="pill paper">{p.kind === 'live' || p.action === 'PROMOTE' ? 'needs approval' : 'your decision'}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Automatic paper bots</h2>
          <span className="spacer" />
          <nav className="mode-filter" aria-label="Status">
            {['', 'active', 'paused', 'retired'].map((s) => (
              <Link key={s || 'all'} className="mode-filter-btn" data-active={(statusFilter ?? '') === s} href={s ? `/pipeline?status=${s}` : '/pipeline'}>
                {s || 'all'}
              </Link>
            ))}
          </nav>
        </div>
        {shown.length === 0 ? (
          <div className="empty">No automatic bots{statusFilter ? ` ${statusFilter}` : ''} yet.</div>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Bot</th>
                  <th>Wallet</th>
                  <th>Status</th>
                  <th className="r">Min $</th>
                  <th className="r">Slip</th>
                  <th>Since</th>
                  <th>Why</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((b) => (
                  <tr key={b.id}>
                    <td>
                      <Link href={`/bots/${b.id}`}>
                        <SlotLabel slot={b.id} label={b.label} />
                      </Link>
                    </td>
                    <td className="mono">{shortAddress(b.wallet)}</td>
                    <td>
                      <span className={`pill ${STATUS_PILL[b.status] ?? 'off'}`}>{b.status}</span>
                    </td>
                    <td className="r n">{b.minCopyUsd}</td>
                    <td className="r n">{b.maxSlippageCents}¢</td>
                    <td title={formatStamp(b.createdAt)}>{ago(b.createdAt)}</td>
                    <td>{b.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Control queue</h2>
          <span className="spacer" />
          <span className="stamp">requests the running bot validates and applies</span>
        </div>
        {controls.length === 0 ? (
          <div className="empty">Nothing has been queued yet.</div>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>When</th>
                  <th>From</th>
                  <th>Request</th>
                  <th>Status</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {controls.map((c) => (
                  <tr key={c.id}>
                    <td className="n">{c.id}</td>
                    <td title={formatStamp(c.at)}>{ago(c.at)}</td>
                    <td>{c.actor}</td>
                    <td className="mono">{c.kind}</td>
                    <td>
                      <span className={`pill ${CONTROL_PILL[c.status] ?? 'off'}`}>{c.status}</span>
                    </td>
                    <td>{c.result}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Event log</h2>
          <span className="spacer" />
          <span className="stamp">append-only · newest first</span>
        </div>
        {events.length === 0 ? (
          <div className="empty">No registry events yet.</div>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Bot</th>
                  <th>Action</th>
                  <th>Detail</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id}>
                    <td title={formatStamp(e.at)}>{ago(e.at)}</td>
                    <td>{e.bot !== null ? <Link href={`/bots/${e.bot}`}>{e.bot}</Link> : '—'}</td>
                    <td>
                      <b>{e.action}</b>
                    </td>
                    <td>{e.detail}</td>
                    <td>{e.actor}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Security</h2>
          <span className="spacer" />
          <span className="stamp">signed in as {session?.username ?? '—'}</span>
        </div>
        <div style={{ padding: '15px 17px' }}>
          <PasswordForm />
        </div>
      </section>
    </>
  );
}
