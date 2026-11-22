import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import {
  SESSION_COOKIE,
  mustChangePassword,
  readSessionToken,
} from "@/lib/auth";
import { twinScope } from "@/lib/category";
import { keyOf } from "@/lib/portfolio-key";
import { getCommands, pendingLive, type CommandRow } from "@/lib/commands";
import { getBots, getDaily, type BotRow } from "@/lib/db";
import {
  ago,
  calendarDay,
  formatStamp,
  shortAddress,
  signed,
} from "@/lib/format";
import {
  botCategories,
  CONTROL_PILL,
  describeCommand,
  getRegistry,
  type Gates,
  type LiveBot,
  marketsText,
  type Registry,
} from "@/lib/registry";
import { CommandButton } from "../command-button";
import { LiveTargetForm, ProposeAnyway } from "../live-target-form";
import { FavControl, MarkBadge } from "../portfolio-meta";
import { comparePortfolio } from "@/lib/portfolio-meta";
import { Bar, TargetPause, TwinRecord } from "../registry-view";
import { PortfolioCat, SlotLabel } from "../slot-label";
import { Sparkline } from "../sparkline";
import {
  categoryOfRun,
  getReview,
  listReviews,
  type ReviewListItem,
  type ReviewRun,
} from "@/lib/reviews";
import { tabTitle } from "@/lib/title";
import { proposalState } from "@/lib/proposal-state";
import { getDecisions, type DecisionRow } from "@/lib/review-decisions";
import { ReviewHistory } from "./review-history";
import { ReviewProgress } from "./review-progress";

export const dynamic = "force-dynamic";
export const revalidate = 0;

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

/**
 * A target's gates as chips; the scope as the category badge the bots wear -
 * one, a portfolio's category, for every target added since 2026-11-16; a
 * legacy target may still show several, or "all scopes".
 */
function GateChips({ g, d }: { g: Gates; d: LiveBot["defaults"] }) {
  const chips: Array<[string, string]> = [
    ["min", `$${g.minCopyUsd ?? d.minCopyUsd}`],
    ["slip", `${g.maxSlippageCents ?? d.maxSlippageCents}¢`],
  ];
  if (g.sizeUsd !== undefined) chips.push(["size", `$${g.sizeUsd}`]);
  if (g.maxBuyPrice !== undefined) chips.push(["max", `${Math.round(g.maxBuyPrice * 100)}¢`]);
  // Its own order type (slot 102 mixes usd and share portfolios).
  if (g.sizeMode !== undefined) chips.push(["mode", g.sizeMode]);
  // Its own sell mode: sell999 rests a 99.9c sell on each position.
  if (g.exitMode !== undefined) chips.push(["sell", g.exitMode === "sell999" ? "99.9¢" : g.exitMode]);
  // Its market filter (e.g. spreads+totals.under); else the bot's, if it has one.
  const markets = marketsText(g.markets) || d.markets || "";
  if (markets) chips.push(["markets", markets]);
  // When it buys relative to kickoff; else the bot's, when that is not "any time".
  const timing = g.timing ?? d.timing;
  if (timing && timing !== "any") chips.push(["timing", timing === "inplay" ? "in-play" : "pre-game"]);
  // Its league filter (e.g. itf); else the bot's, if it has one.
  const leagues = g.leagues?.join("+") || d.leagues || "";
  if (leagues) chips.push(["leagues", leagues]);
  if (g.dailySpendLimitUsd !== undefined)
    chips.push(["daily", `$${g.dailySpendLimitUsd}`]);
  return (
    <span className="gate-chips">
      {chips.map(([k, v]) => (
        <span key={k} className="gate-chip">
          <span>{k}</span>
          {v}
        </span>
      ))}
      {g.scope?.length ? (
        g.scope.map((c) => (
          <span key={c} className={`cat-badge cat-${c}`} title={`copied on ${c} only`}>
            {c === "esports" ? "ES" : c === "sports" ? "SP" : "WE"}
          </span>
        ))
      ) : (
        <span className="gate-chip faint" title="no scope of its own: the bot's whole scope">
          all scopes
        </span>
      )}
    </span>
  );
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}): Promise<Metadata> {
  const { tab } = await searchParams;
  const t = TABS.find((x) => x.key === tab && x.key !== "overview");
  return { title: tabTitle("Pipeline", t?.label) };
}

export default async function PipelinePage({
  searchParams,
}: {
  searchParams: Promise<{
    tab?: string;
    /** Overview Live card: which live bot's targets to show (`?live=101`). */
    live?: string;
    status?: string;
    review?: string;
    sort?: string;
    dir?: string;
  }>;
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
  // The run before the one shown, for the candidates' "Last run" column.
  let previousRun: ReviewRun | null = null;
  if (tab === "review") {
    reviewList = await listReviews().catch(() => []);
    const pick =
      sp.review && reviewList.some((r) => r.id === sp.review)
        ? sp.review
        : reviewList[0]?.id;
    // The run before it of the same category: a sports run's candidates are
    // compared with the last sports run, not the esports run in between.
    const at = reviewList.findIndex((r) => r.id === pick);
    const cat = at >= 0 ? categoryOfRun(reviewList[at]!) : null;
    const before = reviewList.slice(at + 1).find((r) => categoryOfRun(r) === cat)?.id;
    [reviewRun, previousRun] = await Promise.all([
      pick ? getReview(pick).catch(() => null) : null,
      before ? getReview(before).catch(() => null) : null,
    ]);
  }
  // What was decided on the shown run's proposals, and on the latest run's for
  // the Overview's count of proposals still open.
  const decisions: Map<string, DecisionRow> = await getDecisions(
    [reviewRun?.id, reg?.review?.id].filter((x): x is string => !!x),
  ).catch(() => new Map());
  // Each paper bot's last 30 days of realised P&L, for its 7d / 30d sparklines.
  const recent =
    tab === "paper" ? recentDays(await getDaily(30).catch(() => [])) : null;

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

  const liveBots = reg.live ?? [];
  // Overview Live card: one tab per live bot so 100 and 101 are not stacked
  // (size/remove on the wrong bot looked like a dashboard bug, 2026-11-12).
  const livePick = Number(sp.live);
  const selectedLive =
    liveBots.find((b) => b.bot === livePick) ??
    liveBots.find((b) => b.enabled) ??
    liveBots[0];
  // Propose defaults to a buying live bot (enabled), not liveBots[0] — slot 100
  // stopped while 101 runs used to send every Propose to the stopped one.
  const proposeInto = liveBots.find((b) => b.enabled) ?? liveBots[0];
  // Per portfolio: a request for a wallet's sports portfolio does not hold up its esports one.
  const intoFor = (wallet: string, category: string | null) =>
    liveBots.map((b) => ({
      bot: b.bot,
      label: b.label,
      sizeUsd: b.defaults.sizeUsd,
      sizeMode: b.defaults.sizeMode,
      exitMode: b.defaults.exitMode,
      botScope: botCategories(b),
      waiting: pendingLive(commands, b.bot, wallet, category),
    }));
  /** The portfolio a candidate would become: what the bot says, else its paper slot's block. */
  const candidateCat = (c: { bot: number; category?: string }): string => c.category ?? twinScope(c.bot);
  const liveHref = (bot: number) => {
    const fallback = liveBots.find((b) => b.enabled)?.bot ?? liveBots[0]?.bot;
    return bot === fallback ? "/pipeline" : `/pipeline?live=${bot}`;
  };
  const candidates = reg.candidates ?? [];
  const proposals = reg.review?.proposals ?? [];
  // Still to decide: live proposals (and PROMOTE) not answered on the Review
  // tab nor already done elsewhere - the review applies paper ones itself
  // (lib/proposal-state.ts).
  const latestCategory = reg.review
    ? (reg.review.category ?? categoryOfRun({ id: reg.review.id ?? reg.review.date }))
    : "esports";
  const yours = proposals.filter(
    (p) =>
      proposalState(p, {
        review: reg.review?.id ?? "",
        category: latestCategory,
        decisions,
        liveBots: reg.live ?? [],
        controls: reg.controls,
      }).kind === "open",
  );
  // Only a bot that clears the bar is a candidate; the rest are listed apart,
  // their Propose folded under "Propose anyway" with the gaps in the confirm
  // and the Telegram DM (the bar warns, it does not block: 2026-11-06, user).
  const ready = candidates.filter((c) => c.gaps.length === 0);
  const notYet = candidates.filter((c) => c.gaps.length > 0);
  // The live rails (bot copy/guards.ts) act between reviews: a stopped live bot
  // (the loss breaker, or a stop) and a target whose paper twin fell below the bar.
  // Overview puts those on each live-bot tab; review/promote stay fleet-wide.
  const stopped = liveBots.filter((b) => !b.enabled);
  const belowBar = liveBots.flatMap((b) =>
    b.targets.filter((t) => t.gaps.length > 0).map((t) => ({ bot: b, t })),
  );
  const openLiveCmds = (bot: number) =>
    commands.filter(
      (c) =>
        (c.kind === "live_set" || c.kind === "live_resume") &&
        Number(c.payload.bot) === bot &&
        (c.status === "awaiting" ||
          c.status === "queued" ||
          c.status === "delivered"),
    );
  const needsFor = (b: LiveBot) =>
    (!b.enabled ? 1 : 0) +
    b.targets.filter((t) => t.gaps.length > 0).length +
    openLiveCmds(b.bot).length;
  const fleetNeeds = yours.length + ready.length;
  const needs =
    fleetNeeds +
    stopped.length +
    belowBar.length +
    liveBots.reduce((n, b) => n + openLiveCmds(b.bot).length, 0);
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
            Reviews (scheduled every Monday, or run by hand): discover → grade →
            paper bots added, paused and re-gated automatically. Live changes always wait for your Telegram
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
          {fleetNeeds > 0 ? (
            <section className="card">
              <div className="card-head">
                <h2>Fleet</h2>
                <span className="spacer" />
                <span className="stamp">not tied to one live bot</span>
              </div>
              <ul className="needs">
                {yours.length > 0 ? (
                  <li>
                    <span className="pill paper">Review</span> {yours.length}{" "}
                    proposal{yours.length === 1 ? "" : "s"} from the{" "}
                    {reg.review?.date} review{" "}
                    {yours.length === 1 ? "is" : "are"} still open:{" "}
                    {yours.map((p) => `${p.action} ${p.label}`).join(", ")} ·{" "}
                    <Link href={`/pipeline?tab=review${reg.review?.id ? `&review=${reg.review.id}` : ""}`}>
                      regate, pause or decline them
                    </Link>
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
            </section>
          ) : null}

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
                <div className="controls" style={{ padding: "15px 17px 10px" }}>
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
                {liveBots.length > 1 ? (
                  <nav className="live-bot-tabs" aria-label="Live bot">
                    {liveBots.map((b) => {
                      const n = needsFor(b);
                      return (
                        <Link
                          key={b.bot}
                          className="live-bot-tab"
                          data-active={selectedLive?.bot === b.bot}
                          data-stopped={b.enabled ? undefined : "true"}
                          href={liveHref(b.bot)}
                          scroll={false}
                        >
                          <span className="live-bot-tab-slot">{b.bot}</span>
                          <span className="live-bot-tab-body">
                            <span className="live-bot-tab-label">{b.label}</span>
                            <span className="live-bot-tab-row">
                              <span
                                className={`pill ${b.enabled ? "live" : "off"}`}
                              >
                                {b.enabled ? "buying" : "stopped"}
                              </span>
                              <span className="faint">
                                {b.targets.length} target
                                {b.targets.length === 1 ? "" : "s"}
                              </span>
                              {n > 0 ? (
                                <span className="live-bot-tab-needs">{n}</span>
                              ) : null}
                            </span>
                          </span>
                        </Link>
                      );
                    })}
                  </nav>
                ) : null}
                {selectedLive ? (
                  <div key={selectedLive.bot}>
                    {(() => {
                      const botBelow = selectedLive.targets.filter(
                        (t) => t.gaps.length > 0,
                      );
                      const botOpen = openLiveCmds(selectedLive.bot);
                      const botNeeds =
                        (!selectedLive.enabled ? 1 : 0) +
                        botBelow.length +
                        botOpen.length;
                      return (
                        <div className="live-bot-needs">
                          <div className="card-head live-bot-needs-head">
                            <h3>Needs you</h3>
                            <span className="spacer" />
                            <span className="stamp">
                              for slot {selectedLive.bot}
                            </span>
                          </div>
                          {botNeeds === 0 ? (
                            <div className="empty live-bot-needs-empty">
                              Nothing needs you on this bot.
                            </div>
                          ) : (
                            <ul className="needs">
                              {!selectedLive.enabled ? (
                                <li>
                                  <span className="pill off">Live stopped</span>{" "}
                                  not buying (a stop, or the loss breaker - see
                                  History) · resume below with a Telegram
                                  confirmation when you are ready
                                </li>
                              ) : null}
                              {botBelow.map((t) => (
                                <li key={`w${keyOf(t)}`}>
                                  <span className="pill off">Below bar</span>{" "}
                                  {t.label || t.wallet.slice(0, 10)}{" "}
                                  <PortfolioCat category={t.category} />:{" "}
                                  {t.gaps.join(", ")} · still copied; remove it
                                  in the table if you agree
                                </li>
                              ))}
                              {botOpen.map((c) => (
                                <li key={`a${c.id}`}>
                                  <span className="pill live">Telegram</span>{" "}
                                  {c.kind} for{" "}
                                  {String(c.payload.label || c.payload.wallet || "this bot")}{" "}
                                  waits for your Confirm in the DM
                                  {c.status === "awaiting"
                                    ? " · confirm it in Telegram"
                                    : " · queued"}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      );
                    })()}
                    <div
                      className="controls"
                      style={{ padding: "4px 17px 10px" }}
                    >
                      <Link href={`/bots/${selectedLive.bot}`}>
                        <SlotLabel
                          slot={selectedLive.bot}
                          label={selectedLive.label}
                        />
                      </Link>
                      <span
                        className={`pill ${selectedLive.enabled ? "live" : "off"}`}
                      >
                        {selectedLive.enabled ? "buying" : "stopped"}
                      </span>
                      {selectedLive.enabled ? (
                        <CommandButton
                          label="Stop"
                          tone="danger"
                          body={{ kind: "live_stop", bot: selectedLive.bot }}
                          confirm={`Stop ${selectedLive.label} buying? Open positions are held.`}
                        />
                      ) : weak ? null : (
                        <CommandButton
                          label="Resume"
                          body={{ kind: "live_resume", bot: selectedLive.bot }}
                          confirm={`Resume ${selectedLive.label} with real money? You confirm it in Telegram.`}
                          queued="confirm it in your Telegram DM"
                        />
                      )}
                    </div>
                    <div className="scroll">
                      <table className="live-targets">
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>Target</th>
                            <th>Fav</th>
                            <th>Gates</th>
                            <th>Paper twin</th>
                            <th>Bar</th>
                            <th>Change</th>
                          </tr>
                        </thead>
                        <tbody>
                          {[...selectedLive.targets]
                            .sort(comparePortfolio)
                            .map((t) => (
                              <tr key={keyOf(t)}>
                                <td>
                                  {t.mark != null ? (
                                    <MarkBadge mark={t.mark} />
                                  ) : (
                                    <span className="faint">—</span>
                                  )}
                                </td>
                                <td>
                                  <div className="target-stack">
                                    <div>
                                      {t.paused ? (
                                        <span className="pill paused">paused</span>
                                      ) : null}
                                      {t.paused ? " " : null}
                                      {t.label || "—"}{" "}
                                      <PortfolioCat category={t.category} />
                                    </div>
                                    <div className="faint mono">
                                      {shortAddress(t.wallet)}
                                    </div>
                                    <div className="faint" title={t.actor}>
                                      {t.source === "approved"
                                        ? `approved ${t.since ? ago(t.since) : ""}`
                                        : "from .env"}
                                    </div>
                                  </div>
                                </td>
                                <td>
                                  {t.fav != null || t.mark != null ? (
                                    <FavControl
                                      bot={selectedLive.bot}
                                      wallet={t.wallet}
                                      category={t.category}
                                      fav={t.fav ?? 0}
                                    />
                                  ) : (
                                    <span className="faint">—</span>
                                  )}
                                </td>
                                <td>
                                  <GateChips
                                    g={t.gates}
                                    d={selectedLive.defaults}
                                  />
                                </td>
                                <td>
                                  <TwinRecord r={t.twin} />
                                </td>
                                <td>
                                  <Bar gaps={t.gaps} clearedBy={t.clearedBy} />
                                </td>
                                <td className="live-change">
                                  {(() => {
                                    // Pause and Remove sit on the form's action row, under the fields.
                                    const more = (
                                      <>
                                        <TargetPause
                                          bot={selectedLive.bot}
                                          wallet={t.wallet}
                                          category={t.category}
                                          label={t.label}
                                          paused={t.paused === true}
                                          weak={weak}
                                        />
                                        {selectedLive.targets.length > 1 ? (
                                          <CommandButton
                                            label="Remove"
                                            tone="danger"
                                            body={{
                                              kind: "live_remove",
                                              bot: selectedLive.bot,
                                              wallet: t.wallet,
                                              ...(t.category ? { category: t.category } : {}),
                                            }}
                                            confirm={`Stop copying ${t.label || t.wallet}${t.category ? ` (its ${t.category} portfolio)` : ""} on ${selectedLive.label}? Its open positions are held to resolution.`}
                                          />
                                        ) : null}
                                      </>
                                    );
                                    return weak ? (
                                      <div className="gate-actions">{more}</div>
                                    ) : (
                                      <LiveTargetForm
                                        bot={selectedLive.bot}
                                        wallet={t.wallet}
                                        label={t.label}
                                        min={
                                          t.gates.minCopyUsd ??
                                          selectedLive.defaults.minCopyUsd
                                        }
                                        slip={
                                          t.gates.maxSlippageCents ??
                                          selectedLive.defaults
                                            .maxSlippageCents
                                        }
                                        size={
                                          t.gates.sizeUsd ??
                                          selectedLive.defaults.sizeUsd
                                        }
                                        botMode={selectedLive.defaults.sizeMode}
                                        botExit={selectedLive.defaults.exitMode}
                                        botMarkets={selectedLive.defaults.markets}
                                        botTiming={selectedLive.defaults.timing}
                                        botLeagues={selectedLive.defaults.leagues}
                                        own={t.gates}
                                        category={t.category}
                                        scope={t.gates.scope?.join("+") ?? ""}
                                        botScope={botCategories(selectedLive)}
                                        waiting={pendingLive(
                                          commands,
                                          selectedLive.bot,
                                          t.wallet,
                                          t.category ?? null,
                                        )}
                                        action="Change gates"
                                        belowBar={t.gaps}
                                      >
                                        {more}
                                      </LiveTargetForm>
                                    );
                                  })()}
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </section>
        </>
      ) : null}

      {tab === "review" ? (
        <>
          <section className="card">
            <div className="card-head">
              {/* Scheduled (weekly) and manual runs both live here; each run says which. */}
              <h2>Reviews</h2>
              <span className="spacer" />
              {reg.reviewRunning ? (
                <span className="pill paper">
                  {reg.reviewRunning.category ?? "esports"} running
                </span>
              ) : commands.some(
                  (c) =>
                    c.kind === "run_review" &&
                    (c.status === "queued" || c.status === "delivered"),
                ) ? (
                <span className="pill paper">start requested</span>
              ) : (
                // One category per run, and one run at a time (the bot's review lock).
                <span className="controls">
                  <CommandButton
                    label="Run esports review"
                    body={{ kind: "run_review", category: "esports" }}
                    confirm="Start the esports review now? It grades the esports paper bots, the live bots' esports portfolios and the esports leaderboard (a wallet already copied for sports is graded again on its esports trades), in 1-2 hours; new paper bots, retirements and re-gates it finds are applied automatically (live never)."
                  />
                  <CommandButton
                    label="Run sports review"
                    body={{ kind: "run_review", category: "sports" }}
                    confirm="Start the sports review now? It grades the sports paper bots, the live bots' sports portfolios and the sports leaderboard (each market's own fee, stale in-play snipes left out; a wallet already copied for esports is graded again on its sports trades); new S- paper bots, retirements and re-gates it finds are applied automatically (live never). Sports wallets trade more, so it can run longer than the esports one."
                  />
                </span>
              )}
            </div>
            {reg.reviewRunning ? (
              <ReviewProgress running={reg.reviewRunning} />
            ) : null}
            {reviewList.length > 0 ? (
              <>
                <p className="faint card-note">
                  Pick a run · weekly runs Mondays 01:00 ET, esports then
                  sports · paper changes apply themselves, live ones wait for you.
                </p>
                <ReviewHistory
                  list={reviewList}
                  run={reviewRun}
                  previous={previousRun}
                  bots={bots}
                  commands={commands}
                  sort={sp.sort}
                  dir={sp.dir}
                  liveBots={reg.live ?? []}
                  controls={reg.controls}
                  decisions={decisions}
                  weak={weak}
                />
              </>
            ) : (
              <>
                <p className="faint card-note">
                  {reg.review
                    ? `Last run ${reg.review.date} (docs/reviews/${reg.review.date}.md) · scheduled Mondays 01:00. Paper actions are applied automatically; the rest waits until the run reaches this dashboard, where each row gets its buttons.`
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
                              {p.category ? (
                                <>
                                  {" "}
                                  <PortfolioCat category={p.category} />
                                </>
                              ) : null}
                            </td>
                            <td>{p.reasons.join("; ")}</td>
                            <td>
                              {p.queued !== null ? (
                                <span className="pill on">
                                  applied (#{p.queued})
                                </span>
                              ) : (
                                <span className="pill paper">open</span>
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
              follows yet in that category - an E- and an S- bot of one wallet
              are two candidates, each proposed as its own portfolio.
              Proposing one sends you a Telegram DM to confirm.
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
                      <th>
                        Propose to{" "}
                        {liveBots.length > 1
                          ? "a live bot"
                          : proposeInto!.label}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {ready.map((c) => (
                      <tr key={`${c.wallet}:${candidateCat(c)}`}>
                        <td>
                          <Link href={`/bots/${c.bot}`}>
                            <SlotLabel slot={c.bot} label={c.label} />
                          </Link>
                        </td>
                        <td>
                          <TwinRecord r={c.twin} />
                        </td>
                        <td>
                          <Bar gaps={c.gaps} clearedBy={c.clearedBy} />
                        </td>
                        <td>
                          {weak ? (
                            <span className="faint">
                              change the default password first
                            </span>
                          ) : (
                            <LiveTargetForm
                              bot={proposeInto!.bot}
                              wallet={c.wallet}
                              label={c.label}
                              min={c.minCopyUsd}
                              slip={c.maxSlippageCents}
                              size={proposeInto!.defaults.sizeUsd}
                              scope={candidateCat(c)}
                              botScope={botCategories(proposeInto!)}
                              waiting={pendingLive(commands, proposeInto!.bot, c.wallet, candidateCat(c) || null)}
                              into={intoFor(c.wallet, candidateCat(c) || null)}
                              action="Propose"
                              belowBar={c.gaps}
                              twinMarkets={c.markets ?? null}
                              botMarkets={proposeInto!.defaults.markets}
                              twinTiming={c.timing}
                              botTiming={proposeInto!.defaults.timing}
                              twinLeagues={c.leagues}
                              botLeagues={proposeInto!.defaults.leagues}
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
                  Not ready yet ({notYet.length}) - what each still needs ·
                  propose one anyway, below the bar
                </summary>
                <div className="scroll">
                  <table>
                    <tbody>
                      {notYet.map((c) => (
                        <tr key={`${c.wallet}:${candidateCat(c)}`}>
                          <td>
                            <Link href={`/bots/${c.bot}`}>
                              <SlotLabel slot={c.bot} label={c.label} />
                            </Link>
                          </td>
                          <td>
                            <TwinRecord r={c.twin} />
                          </td>
                          <td>
                            <Bar gaps={c.gaps} clearedBy={c.clearedBy} />
                          </td>
                          <td>
                            {weak || !proposeInto ? null : (
                              <ProposeAnyway
                                bot={proposeInto.bot}
                                wallet={c.wallet}
                                label={c.label}
                                min={c.minCopyUsd}
                                slip={c.maxSlippageCents}
                                size={proposeInto.defaults.sizeUsd}
                                scope={candidateCat(c)}
                                botScope={botCategories(proposeInto)}
                                waiting={pendingLive(commands, proposeInto.bot, c.wallet, candidateCat(c) || null)}
                                into={intoFor(c.wallet, candidateCat(c) || null)}
                                action="Propose below the bar"
                                belowBar={c.gaps}
                                twinMarkets={c.markets ?? null}
                                botMarkets={proposeInto.defaults.markets}
                                twinTiming={c.timing}
                                botTiming={proposeInto.defaults.timing}
                                twinLeagues={c.leagues}
                                botLeagues={proposeInto.defaults.leagues}
                              />
                            )}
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
          recent={recent ?? new Map()}
          sort={sp.sort}
          dir={sp.dir}
        />
      ) : null}

      {tab === "history" ? <History reg={reg} commands={commands} /> : null}
    </>
  );
}

const RECENT_DAYS = 30;

/**
 * bot → realised P&L per day for the last 30 JST days, oldest first, today
 * last. A day with nothing settled is 0, so every sparkline has the same span.
 */
function recentDays(
  rows: { bot: number; day: string; realized: number }[],
): Map<number, number[]> {
  const keys = Array.from({ length: RECENT_DAYS }, (_, i) =>
    calendarDay(Date.now() - (RECENT_DAYS - 1 - i) * 86_400_000),
  );
  const index = new Map(keys.map((k, i) => [k, i]));
  const out = new Map<number, number[]>();
  for (const r of rows) {
    const i = index.get(r.day);
    if (i === undefined) continue;
    let days = out.get(r.bot);
    if (!days) out.set(r.bot, (days = new Array<number>(RECENT_DAYS).fill(0)));
    days[i]! += Number(r.realized);
  }
  return out;
}

type Dir = "asc" | "desc";
const STATUS_ORDER: Record<string, number> = { active: 0, paused: 1, retired: 2 };
const sum = (xs: number[]): number => xs.reduce((s, x) => s + x, 0);

/**
 * The paper bots table's sortable columns: what each sorts by, and which way a
 * first click goes - money and counts biggest first, the rest in reading order.
 * A .env bot has no "added" time and sorts as the oldest.
 */
const PAPER_SORTS = {
  bot: { label: "Bot", first: "asc", right: false },
  status: { label: "Status", first: "asc", right: false },
  min: { label: "Min $", first: "desc", right: true },
  slip: { label: "Slip", first: "desc", right: true },
  pnl: { label: "P&L", first: "desc", right: true },
  d7: { label: "7d", first: "desc", right: false },
  d30: { label: "30d", first: "desc", right: false },
  open: { label: "Open", first: "desc", right: true },
  added: { label: "Added", first: "desc", right: false },
} as const satisfies Record<string, { label: string; first: Dir; right: boolean }>;
type PaperSort = keyof typeof PAPER_SORTS;

/** Every paper bot - automatic (E-/S-/W-) and .env - with its switch. */
function PaperBots({
  bots,
  reg,
  statusOf,
  filter,
  recent,
  sort: sortParam,
  dir: dirParam,
}: {
  bots: BotRow[];
  reg: Registry;
  statusOf: (b: BotRow) => string;
  filter?: string;
  recent: Map<number, number[]>;
  sort?: string;
  dir?: string;
}) {
  const none = new Array<number>(RECENT_DAYS).fill(0);
  const auto = new Map(reg.autoBots.map((b) => [b.id, b]));
  const sort: PaperSort =
    sortParam && sortParam in PAPER_SORTS ? (sortParam as PaperSort) : "bot";
  const dir: Dir =
    dirParam === "asc" || dirParam === "desc"
      ? dirParam
      : PAPER_SORTS[sort].first;
  const valueOf = (b: BotRow): number => {
    const a = auto.get(b.bot);
    const days = recent.get(b.bot) ?? none;
    switch (sort) {
      case "bot":
        return b.bot;
      case "status":
        return STATUS_ORDER[statusOf(b)] ?? 9;
      case "min":
        return Number(a?.minCopyUsd ?? b.min_copy_usd);
      case "slip":
        return Number(a?.maxSlippageCents ?? b.max_slippage_cents);
      case "pnl":
        return Number(b.total_pnl);
      case "d7":
        return sum(days.slice(-7));
      case "d30":
        return sum(days);
      case "open":
        return Number(b.open_positions);
      case "added":
        return a?.createdAt ?? -Infinity;
    }
  };
  const sign = dir === "asc" ? 1 : -1;
  const shown = [...bots]
    .filter((b) => !filter || statusOf(b) === filter)
    .map((b) => ({ b, v: valueOf(b) }))
    // Ties keep slot order, whichever way the column runs.
    .sort((x, y) => sign * (x.v - y.v || 0) || x.b.bot - y.b.bot)
    .map((x) => x.b);
  const n = (s: string) => bots.filter((b) => statusOf(b) === s).length;
  const href = (next: { status?: string; sort?: PaperSort; dir?: Dir }) => {
    const q = new URLSearchParams({ tab: "paper" });
    const st = "status" in next ? next.status : filter;
    if (st) q.set("status", st);
    const so = next.sort ?? sort;
    const di = next.dir ?? dir;
    if (so !== "bot" || di !== PAPER_SORTS.bot.first) {
      q.set("sort", so);
      q.set("dir", di);
    }
    return `/pipeline?${q}`;
  };
  const Th = ({ k }: { k: PaperSort }) => {
    const col = PAPER_SORTS[k];
    const on = sort === k;
    const next: Dir = on ? (dir === "asc" ? "desc" : "asc") : col.first;
    return (
      <th
        className={col.right ? "r" : undefined}
        aria-sort={on ? (dir === "asc" ? "ascending" : "descending") : undefined}
      >
        <Link className="th-sort" data-active={on} href={href({ sort: k, dir: next })}>
          {col.label}
          <span className="th-sort-arrow">{on ? (dir === "asc" ? "▲" : "▼") : "↕"}</span>
        </Link>
      </th>
    );
  };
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
              href={href({ status: s || undefined })}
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
                <Th k="bot" />
                <Th k="status" />
                <Th k="min" />
                <Th k="slip" />
                <Th k="pnl" />
                <Th k="d7" />
                <Th k="d30" />
                <Th k="open" />
                <Th k="added" />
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
                    <td>
                      <Sparkline
                        id={`${b.bot}-7`}
                        days={(recent.get(b.bot) ?? none).slice(-7)}
                        label="7 days"
                      />
                    </td>
                    <td>
                      <Sparkline
                        id={`${b.bot}-30`}
                        days={recent.get(b.bot) ?? none}
                        label="30 days"
                      />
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
