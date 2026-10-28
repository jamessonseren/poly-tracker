import Link from "next/link";
import { cookies } from "next/headers";
import {
  SESSION_COOKIE,
  mustChangePassword,
  readSessionToken,
} from "@/lib/auth";
import { getCommands, type CommandRow } from "@/lib/commands";
import { getBots, type BotRow } from "@/lib/db";
import { ago, formatStamp, shortAddress, signed } from "@/lib/format";
import {
  CONTROL_PILL,
  describeCommand,
  getRegistry,
  type Gates,
  type LiveBot,
  type Registry,
} from "@/lib/registry";
import { CommandButton } from "../command-button";
import { LiveTargetForm } from "../live-target-form";
import { Bar, TargetPause, TwinRecord } from "../registry-view";
import { SlotLabel } from "../slot-label";
import {
  getReview,
  listReviews,
  type ReviewListItem,
  type ReviewRun,
} from "@/lib/reviews";
import { ReviewHistory } from "./review-history";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata = { title: "Pipeline · poly-bot" };

/**
 * The automated workflow, as the bot last reported it (`registry` in each
 * snapshot), in four tabs so each fits on about a screen:
 *
 *   Overview   what needs you (Telegram confirmations, review proposals left to
 *              you, candidates clearing the bar) and the live bots: kill switch,
 *              targets, change gates, remove
 *   Review     run the weekly review, its latest proposals, promotion candidates
 *   Paper bots every paper bot, automatic and .env, with pause / resume / retire
 *   History    every request - from you, the review or Telegram - and its result
 *
 * Commands ride the bot's command poll (seconds); live additions wait for an
 * admin's Telegram confirmation. The password lives on /account.
 */

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "review", label: "Review" },
  { key: "paper", label: "Paper bots" },
  { key: "history", label: "History" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const STATUS_PILL: Record<string, string> = {
  active: "on",
  paused: "off",
  retired: "off",
};

function gateText(g: Gates, d: LiveBot["defaults"]): string {
  const parts = [
    `min $${g.minCopyUsd ?? d.minCopyUsd}`,
    `slip ${g.maxSlippageCents ?? d.maxSlippageCents}¢`,
  ];
  if (g.sizeUsd !== undefined) parts.push(`size $${g.sizeUsd}`);
  if (g.maxBuyPrice !== undefined) parts.push(`max ${g.maxBuyPrice}`);
  if (g.dailySpendLimitUsd !== undefined)
    parts.push(`daily $${g.dailySpendLimitUsd}`);
  return parts.join(" · ");
}

export default async function PipelinePage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; status?: string; review?: string }>;
}) {
  const sp = await searchParams;
  const tab: Tab = TABS.some((t) => t.key === sp.tab)
    ? (sp.tab as Tab)
    : "overview";
  const session = await readSessionToken(
    (await cookies()).get(SESSION_COOKIE)?.value,
  );
  let reg: Registry | null = null;
  let bots: BotRow[] = [];
  let commands: CommandRow[] = [];
  let dbError: string | null = null;
  try {
    [reg, bots, commands] = await Promise.all([
      getRegistry(),
      getBots(),
      getCommands(100),
    ]);
  } catch (e) {
    dbError = e instanceof Error ? e.message : String(e);
  }
  const weak = session
    ? await mustChangePassword(session.username).catch(() => false)
    : false;
  // The review history (lib/reviews.ts), read only for its tab: the newest run unless one is picked.
  let reviewList: ReviewListItem[] = [];
  let reviewRun: ReviewRun | null = null;
  if (tab === "review") {
    reviewList = await listReviews().catch(() => []);
    const pick =
      sp.review && reviewList.some((r) => r.id === sp.review)
        ? sp.review
        : reviewList[0]?.id;
    reviewRun = pick ? await getReview(pick).catch(() => null) : null;
  }

  if (!reg) {
    return (
      <>
        <div className="page-head">
          <div>
            <h1>Pipeline</h1>
          </div>
        </div>
        <div className="card empty">
          {dbError
            ? `Could not read the registry: ${dbError}`
            : "The bot has not reported its registry yet - it is sent with the next snapshot."}
        </div>
      </>
    );
  }

  const approvals = reg.approvals ?? [];
  const liveBots = reg.live ?? [];
  const candidates = reg.candidates ?? [];
  const proposals = reg.review?.proposals ?? [];
  const yours = proposals.filter((p) => p.queued === null);
  // Only a bot that clears the bar is a candidate; the rest are listed apart,
  // with no Propose button (CLAUDE.md: a wallet goes live only past the bar).
  const ready = candidates.filter((c) => c.gaps.length === 0);
  const notYet = candidates.filter((c) => c.gaps.length > 0);
  // The live rails (bot copy/guards.ts) act between reviews: a stopped live bot
  // (the loss breaker, or a stop) and a target whose paper twin fell below the bar.
  const stopped = liveBots.filter((b) => !b.enabled);
  const belowBar = liveBots.flatMap((b) =>
    b.targets.filter((t) => t.gaps.length > 0).map((t) => ({ bot: b, t })),
  );
  const needs =
    approvals.length +
    yours.length +
    ready.length +
    stopped.length +
    belowBar.length;
  const paperBots = bots.filter((b) => b.paper);
  const auto = new Map(reg.autoBots.map((b) => [b.id, b]));
  const statusOf = (b: BotRow): string =>
    auto.get(b.bot)?.status ?? (b.enabled ? "active" : "paused");
  const counts: Record<Tab, string> = {
    overview: needs ? String(needs) : "",
    review: yours.length ? String(yours.length) : "",
    paper: String(paperBots.filter((b) => statusOf(b) === "active").length),
    history: "",
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Pipeline</h1>
          <p className="sub">
            Weekly: discover → grade → paper bots added, paused and re-gated
            automatically. Live changes always wait for your Telegram
            confirmation.
          </p>
        </div>
        <nav className="mode-filter" aria-label="Section">
          {TABS.map((t) => (
            <Link
              key={t.key}
              className="mode-filter-btn"
              data-active={tab === t.key}
              href={
                t.key === "overview" ? "/pipeline" : `/pipeline?tab=${t.key}`
              }
            >
              {t.label}
              {counts[t.key] ? (
                <span className="tab-count">{counts[t.key]}</span>
              ) : null}
            </Link>
          ))}
        </nav>
      </div>

      {weak ? (
        <div className="card warn-card">
          <b>
            Your password is still the old default, which is published in the
            git history.
          </b>{" "}
          Live requests are refused until you{" "}
          <Link href="/account">change it</Link>.
        </div>
      ) : null}

      {tab === "overview" ? (
        <>
          <section className="card">
            <div className="card-head">
              <h2>Needs you</h2>
              <span className="spacer" />
              <span className="stamp">everything else runs on its own</span>
            </div>
            {needs === 0 ? (
              <div className="empty">Nothing needs you right now.</div>
            ) : (
              <ul className="needs">
                {stopped.map((b) => (
                  <li key={`s${b.bot}`}>
                    <span className="pill off">Live stopped</span> {b.label} is
                    not buying (a stop, or the loss breaker - see History) ·{" "}
                    <Link href={`/bots/${b.bot}`}>resume it</Link> with a
                    Telegram confirmation when you are ready
                  </li>
                ))}
                {belowBar.map(({ bot, t }) => (
                  <li key={`w${bot.bot}${t.wallet}`}>
                    <span className="pill off">Below bar</span> live target{" "}
                    {t.label || t.wallet.slice(0, 10)} on {bot.label}:{" "}
                    {t.gaps.join(", ")} · still copied; remove it in the Live
                    card below if you agree
                  </li>
                ))}
                {approvals.map((a) => (
                  <li key={`a${a.control}`}>
                    <span className="pill live">Telegram</span> Live request #
                    {a.control} ({a.kind}) waits for your Confirm in the DM ·
                    expires in{" "}
                    {Math.max(
                      0,
                      Math.round((a.expiresAt - Date.now()) / 60_000),
                    )}{" "}
                    min
                  </li>
                ))}
                {yours.length > 0 ? (
                  <li>
                    <span className="pill paper">Review</span> {yours.length}{" "}
                    proposal{yours.length === 1 ? "" : "s"} from the{" "}
                    {reg.review?.date} review{" "}
                    {yours.length === 1 ? "is" : "are"} your decision:{" "}
                    {yours.map((p) => `${p.action} ${p.label}`).join(", ")} ·{" "}
                    <Link href="/pipeline?tab=review">Review</Link>
                  </li>
                ) : null}
                {ready.map((c) => (
                  <li key={`c${c.bot}`}>
                    <span className="pill on">Promote</span> {c.label} clears
                    the paper bar ({c.twin.closed} closed, {signed(c.twin.pnl)})
                    ·{" "}
                    <Link href="/pipeline?tab=review">propose it for live</Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <h2>Live</h2>
              <span className="spacer" />
              <span className="stamp">
                stop, pause and remove apply at once · change gates and resume need
                your Telegram confirmation
              </span>
            </div>
            {liveBots.length === 0 ? (
              <div className="empty">
                {reg.live
                  ? "No live bot is configured."
                  : "The bot has not reported its live bots yet."}
              </div>
            ) : (
              <>
                <div className="controls" style={{ padding: "15px 17px" }}>
                  {liveBots.some((b) => b.enabled) ? (
                    <CommandButton
                      label="Stop all live buying"
                      tone="danger"
                      body={{ kind: "live_stop" }}
                      confirm="Stop every live bot from buying now? Open positions are held; paper bots keep running. Resuming needs a Telegram confirmation."
                      queued="live buying stops within seconds"
                    />
                  ) : (
                    <span className="pill off">all live buying stopped</span>
                  )}
                  <span className="faint">
                    Telegram: /stoplive (also from the channel) · /kill stops
                    everything
                  </span>
                </div>
                {liveBots.map((lb) => (
                  <div key={lb.bot}>
                    <div
                      className="controls"
                      style={{ padding: "4px 17px 10px" }}
                    >
                      <Link href={`/bots/${lb.bot}`}>
                        <SlotLabel slot={lb.bot} label={lb.label} />
                      </Link>
                      <span className={`pill ${lb.enabled ? "live" : "off"}`}>
                        {lb.enabled ? "buying" : "stopped"}
                      </span>
                      {lb.enabled ? (
                        <CommandButton
                          label="Stop"
                          tone="danger"
                          body={{ kind: "live_stop", bot: lb.bot }}
                          confirm={`Stop ${lb.label} buying? Open positions are held.`}
                        />
                      ) : weak ? null : (
                        <CommandButton
                          label="Resume"
                          body={{ kind: "live_resume", bot: lb.bot }}
                          confirm={`Resume ${lb.label} with real money? You confirm it in Telegram.`}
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
                            <th>Paper twin</th>
                            <th>Bar</th>
                            <th>Change</th>
                          </tr>
                        </thead>
                        <tbody>
                          {lb.targets.map((t) => (
                            <tr key={t.wallet}>
                              <td>
                                {t.paused ? (
                                  <span className="pill off">paused</span>
                                ) : null}{" "}
                                {t.label || "—"}{" "}
                                <span className="faint mono">
                                  {shortAddress(t.wallet)}
                                </span>
                                <div className="faint" title={t.actor}>
                                  {t.source === "approved"
                                    ? `approved ${t.since ? ago(t.since) : ""}`
                                    : "from .env"}
                                </div>
                              </td>
                              <td className="mono">
                                {gateText(t.gates, lb.defaults)}
                              </td>
                              <td>
                                <TwinRecord r={t.twin} />
                              </td>
                              <td>
                                <Bar gaps={t.gaps} />
                              </td>
                              <td>
                                <span className="controls">
                                  {weak ? null : (
                                    <LiveTargetForm
                                      bot={lb.bot}
                                      wallet={t.wallet}
                                      label={t.label}
                                      min={
                                        t.gates.minCopyUsd ??
                                        lb.defaults.minCopyUsd
                                      }
                                      slip={
                                        t.gates.maxSlippageCents ??
                                        lb.defaults.maxSlippageCents
                                      }
                                      action="Change gates"
                                      belowBar={t.gaps}
                                    />
                                  )}
                                  <TargetPause
                                    bot={lb.bot}
                                    wallet={t.wallet}
                                    label={t.label}
                                    paused={t.paused === true}
                                    weak={weak}
                                  />
                                  {lb.targets.length > 1 ? (
                                    <CommandButton
                                      label="Remove"
                                      tone="danger"
                                      body={{
                                        kind: "live_remove",
                                        bot: lb.bot,
                                        wallet: t.wallet,
                                      }}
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
        </>
      ) : null}

      {tab === "review" ? (
        <>
          <section className="card">
            <div className="card-head">
              <h2>Weekly review</h2>
              <span className="spacer" />
              {reg.reviewRunning ? (
                <span className="pill paper">
                  running since {ago(reg.reviewRunning.startedAt)} ·{" "}
                  {reg.reviewRunning.actor}
                </span>
              ) : commands.some(
                  (c) =>
                    c.kind === "run_review" &&
                    (c.status === "queued" || c.status === "delivered"),
                ) ? (
                <span className="pill paper">start requested</span>
              ) : (
                <CommandButton
                  label="Run review now"
                  body={{ kind: "run_review" }}
                  confirm="Start the weekly review now? It takes 1-2 hours; new paper bots, retirements and re-gates it finds are applied automatically (live never)."
                />
              )}
            </div>
            {reviewList.length > 0 ? (
              <>
                <p className="faint card-note">
                  Every run is kept, week by week (Monday to Sunday) · scheduled
                  Mondays 01:00 US Eastern; Run review now adds a manual run.
                  Paper actions are applied automatically; the rest is your
                  decision.
                </p>
                <ReviewHistory list={reviewList} run={reviewRun} />
              </>
            ) : (
              <>
                <p className="faint card-note">
                  {reg.review
                    ? `Last run ${reg.review.date} (docs/reviews/${reg.review.date}.md) · scheduled Mondays 01:00. Paper actions are applied automatically; the rest is your decision.`
                    : "No review has run yet · scheduled Mondays 01:00."}
                </p>
                {proposals.length === 0 ? (
                  <div className="empty">
                    {reg.review ? "No proposals in the last review." : ""}
                  </div>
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
                        {proposals.map((p, i) => (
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
                                  {p.label}{" "}
                                  <span className="faint mono">
                                    {shortAddress(p.wallet)}
                                  </span>
                                </>
                              )}
                            </td>
                            <td>{p.reasons.join("; ")}</td>
                            <td>
                              {p.queued !== null ? (
                                <span className="pill on">
                                  applied (#{p.queued})
                                </span>
                              ) : (
                                <span className="pill paper">
                                  your decision
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <h2>Promotion candidates</h2>
              <span className="spacer" />
              <span className="stamp">
                bar: ≥7 days, ≥30 closed, profitable overall and over the last 7
                days
              </span>
            </div>
            <p className="faint card-note">
              Paper bots that clear the bar, copying a wallet no live bot
              follows yet. Proposing one sends you a Telegram DM to confirm.
            </p>
            {ready.length === 0 || liveBots.length === 0 ? (
              <div className="empty">
                {liveBots.length === 0
                  ? "No live bot to promote into."
                  : "No paper bot clears the bar yet."}
              </div>
            ) : (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Paper bot</th>
                      <th>Record</th>
                      <th>Bar</th>
                      <th>Propose to {liveBots[0]!.label}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ready.map((c) => (
                      <tr key={c.wallet}>
                        <td>
                          <Link href={`/bots/${c.bot}`}>
                            <SlotLabel slot={c.bot} label={c.label} />
                          </Link>
                        </td>
                        <td>
                          <TwinRecord r={c.twin} />
                        </td>
                        <td>
                          <Bar gaps={c.gaps} />
                        </td>
                        <td>
                          {weak ? (
                            <span className="faint">
                              change the default password first
                            </span>
                          ) : (
                            <LiveTargetForm
                              bot={liveBots[0]!.bot}
                              wallet={c.wallet}
                              label={c.label}
                              min={c.minCopyUsd}
                              slip={c.maxSlippageCents}
                              action="Propose"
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
            {notYet.length > 0 ? (
              <details className="card-note">
                <summary className="faint">
                  Not ready yet ({notYet.length}) - what each still needs
                </summary>
                <div className="scroll">
                  <table>
                    <tbody>
                      {notYet.map((c) => (
                        <tr key={c.wallet}>
                          <td>
                            <Link href={`/bots/${c.bot}`}>
                              <SlotLabel slot={c.bot} label={c.label} />
                            </Link>
                          </td>
                          <td>
                            <TwinRecord r={c.twin} />
                          </td>
                          <td>
                            <Bar gaps={c.gaps} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            ) : null}
          </section>
        </>
      ) : null}

      {tab === "paper" ? (
        <PaperBots
          bots={paperBots}
          reg={reg}
          statusOf={statusOf}
          filter={sp.status}
        />
      ) : null}

      {tab === "history" ? <History reg={reg} commands={commands} /> : null}
    </>
  );
}

/** Every paper bot - automatic (E-/S-/W-) and .env - with its switch. */
function PaperBots({
  bots,
  reg,
  statusOf,
  filter,
}: {
  bots: BotRow[];
  reg: Registry;
  statusOf: (b: BotRow) => string;
  filter?: string;
}) {
  const auto = new Map(reg.autoBots.map((b) => [b.id, b]));
  const shown = [...bots]
    .filter((b) => !filter || statusOf(b) === filter)
    .sort((a, b) => a.bot - b.bot);
  const n = (s: string) => bots.filter((b) => statusOf(b) === s).length;
  return (
    <section className="card">
      <div className="card-head">
        <h2>Paper bots</h2>
        <span className="spacer" />
        <nav className="mode-filter" aria-label="Status">
          {(["", "active", "paused", "retired"] as const).map((s) => (
            <Link
              key={s || "all"}
              className="mode-filter-btn"
              data-active={(filter ?? "") === s}
              href={
                s ? `/pipeline?tab=paper&status=${s}` : "/pipeline?tab=paper"
              }
            >
              {s || "all"} {s ? n(s) : bots.length}
            </Link>
          ))}
        </nav>
      </div>
      <p className="faint card-note">
        E-/S-/W- bots were added by the weekly review; the others come from
        .env. Changes apply within seconds.
      </p>
      {shown.length === 0 ? (
        <div className="empty">No paper bots{filter ? ` ${filter}` : ""}.</div>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Bot</th>
                <th>Status</th>
                <th className="r">Min $</th>
                <th className="r">Slip</th>
                <th className="r">P&amp;L</th>
                <th className="r">Open</th>
                <th>Added</th>
                <th>Control</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((b) => {
                const a = auto.get(b.bot);
                const status = statusOf(b);
                const pnl = Number(b.total_pnl);
                return (
                  <tr key={b.bot}>
                    <td>
                      <Link href={`/bots/${b.bot}`}>
                        <SlotLabel slot={b.bot} label={b.label} />
                      </Link>
                    </td>
                    <td>
                      <span className={`pill ${STATUS_PILL[status] ?? "off"}`}>
                        {status}
                      </span>
                    </td>
                    <td className="r n">{a?.minCopyUsd ?? b.min_copy_usd}</td>
                    <td className="r n">
                      {a?.maxSlippageCents ?? b.max_slippage_cents}¢
                    </td>
                    <td className={`r n ${pnl >= 0 ? "up" : "down"}`}>
                      {signed(pnl)}
                    </td>
                    <td className="r n">{b.open_positions}</td>
                    <td title={a?.reason}>
                      {a ? (
                        `review · ${ago(a.createdAt)}`
                      ) : (
                        <span className="faint">.env</span>
                      )}
                    </td>
                    <td>
                      {status === "retired" ? (
                        <span className="faint">kept for its history</span>
                      ) : (
                        <span className="controls">
                          {status === "active" ? (
                            <CommandButton
                              label="Pause"
                              body={{
                                kind: "set_status",
                                bot: b.bot,
                                status: "paused",
                              }}
                            />
                          ) : (
                            <CommandButton
                              label="Resume"
                              body={{
                                kind: "set_status",
                                bot: b.bot,
                                status: "active",
                              }}
                            />
                          )}
                          {a ? (
                            <CommandButton
                              label="Retire"
                              tone="danger"
                              body={{
                                kind: "set_status",
                                bot: b.bot,
                                status: "retired",
                              }}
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
  );
}

/**
 * One log instead of three: every request the bot received (the control
 * queue - from the dashboard, the weekly review or Telegram) with its result,
 * plus dashboard commands the bot has not picked up yet.
 */
function History({ reg, commands }: { reg: Registry; commands: CommandRow[] }) {
  const seen = new Set(
    reg.controls
      .map((c) => c.payload.ref)
      .filter((r): r is string => typeof r === "string"),
  );
  const rows = [
    ...reg.controls.map((c) => ({
      key: `c${c.id}`,
      at: c.at,
      from: c.actor,
      request: describeCommand(c),
      status: c.status,
      result: c.result,
    })),
    ...commands
      .filter((c) => !seen.has(`dash-${c.id}`))
      .map((c) => ({
        key: `d${c.id}`,
        at: new Date(c.at).getTime(),
        from: `dashboard:${c.username}`,
        request: describeCommand(c),
        status: c.status,
        result:
          c.result ||
          (c.status === "expired"
            ? "the bot did not pick it up within a day"
            : "waiting for the bot"),
      })),
  ].sort((a, b) => b.at - a.at);
  return (
    <section className="card">
      <div className="card-head">
        <h2>History</h2>
        <span className="spacer" />
        <span className="stamp">newest first · last 100 requests</span>
      </div>
      {rows.length === 0 ? (
        <div className="empty">Nothing has been requested yet.</div>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>From</th>
                <th>Request</th>
                <th>Status</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td title={formatStamp(r.at)}>{ago(r.at)}</td>
                  <td>{r.from}</td>
                  <td className="mono">{r.request}</td>
                  <td>
                    <span className={`pill ${CONTROL_PILL[r.status] ?? "off"}`}>
                      {r.status}
                    </span>
                  </td>
                  <td>{r.result}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
