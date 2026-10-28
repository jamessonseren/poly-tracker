import Link from 'next/link';
import { getMeta } from '@/lib/db';
import { ago, formatStamp, shortAddress } from '@/lib/format';
import { SlotLabel } from '../slot-label';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const metadata = { title: 'Pipeline · poly-bot' };

/**
 * The automated workflow, as the bot last reported it (`registry` in each
 * snapshot): the latest weekly review's proposals, the automatic paper bots,
 * the queue of requested changes and the append-only event log. Read-only for
 * now - controls arrive with the command channel.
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
interface Registry {
  autoBots: AutoBot[];
  events: RegistryEvent[];
  controls: ControlItem[];
  review: { date: string; generatedAt: string; counts: Record<string, number>; proposals: Proposal[] } | null;
}

const STATUS_PILL: Record<string, string> = { active: 'on', paused: 'off', retired: 'off' };
const CONTROL_PILL: Record<string, string> = { applied: 'on', pending: 'paper', rejected: 'off', failed: 'off' };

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
  let reg: Registry | null = null;
  let dbError: string | null = null;
  try {
    reg = await getMeta<Registry>('registry');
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
  const pending = controls.filter((c) => c.status === 'pending').length;
  const shown = statusFilter ? autoBots.filter((b) => b.status === statusFilter) : autoBots;
  const awaiting = review?.proposals.filter((p) => p.queued === null) ?? [];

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

      <div className="tiles">
        <Tile k="Automatic bots" v={String(autoBots.length)} s={`${by('active')} active · ${by('paused')} paused · ${by('retired')} retired`} />
        <Tile k="Last review" v={review?.date ?? '—'} s={review ? `${review.proposals.length} proposal(s)` : 'none yet'} />
        <Tile k="Waiting for you" v={String(awaiting.length)} s="proposals not applied automatically" />
        <Tile k="Queue" v={String(pending)} s={pending ? 'applied within a minute' : 'nothing pending'} />
      </div>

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
    </>
  );
}
