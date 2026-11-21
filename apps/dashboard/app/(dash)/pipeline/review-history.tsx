import Link from "next/link";
import { CATEGORY_SHORT, categoryOf } from "@/lib/category";
import { pendingLive, type CommandRow } from "@/lib/commands";
import { formatStamp, shortAddress, signed } from "@/lib/format";
import {
  liveTargetOf,
  needsUser,
  proposalState,
  type StateContext,
} from "@/lib/proposal-state";
import type { ControlItem, LiveBot } from "@/lib/registry";
import {
  subjectKey,
  type Decision,
  type DecisionRow,
} from "@/lib/review-decisions";
import {
  categoryOfRun,
  type ReviewCell,
  type ReviewListItem,
  type ReviewRun,
  type ReviewSubject,
  weekOf,
} from "@/lib/reviews";
import { CommandButton } from "../command-button";
import { isRuleCohort } from "@/lib/rule-cohort";
import { SlotLabel } from "../slot-label";

/**
 * The weekly review, run by run. Every run is kept (the bot names a manual
 * one by its start time, so none overwrites another) and grouped by week,
 * Monday to Sunday like the schedule. One run is shown in full: its
 * proposals, then everything it graded.
 */

const ACTIONABLE = new Set(["RETIRE", "REGATE", "PROMOTE", "DROP", "ADD"]);
const pct = (x: number | undefined | null): string =>
  x === undefined || x === null || !Number.isFinite(x)
    ? "—"
    : `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
const runTime = (
  r: Pick<ReviewListItem, "startedAt" | "generatedAt" | "date">,
): string => {
  const at = Date.parse(r.startedAt ?? "") || Date.parse(r.generatedAt);
  return Number.isFinite(at) ? formatStamp(at) : r.date;
};
/** ES / SP, as the bots' category badges. */
function CategoryBadge({ run }: { run: { id: string; category?: unknown } }) {
  const cat = categoryOfRun(run);
  return (
    <span className={`cat-badge cat-${cat}`} title={`${cat} run`}>
      {CATEGORY_SHORT[cat]}
    </span>
  );
}
const weekLabel = (monday: string): string =>
  `Week of ${new Date(`${monday}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}`;
const ACTION_PILL: Record<string, string> = {
  ADD: "on",
  PROMOTE: "on",
  RETIRE: "off",
  DROP: "off",
  REGATE: "paper",
  KEEP: "paper",
  WATCH: "paper",
  REJECT: "off",
};

/** Weeks of runs shown unfolded in the picker; older ones fold away. */
const RECENT_WEEKS = 2;

/** One run in the picker: when, which, and how many proposals - the breakdown on hover. */
function RunChip({ r, active }: { r: ReviewListItem; active: boolean }) {
  const acts = Object.entries(r.actions).filter(([a]) => ACTIONABLE.has(a));
  const n = acts.reduce((s, [, k]) => s + k, 0);
  return (
    <Link
      className="mode-filter-btn"
      data-active={active}
      href={`/pipeline?tab=review&review=${r.id}`}
      title={`${r.kind === "scheduled" ? "Scheduled" : "Manual"} ${categoryOfRun(r)} run${acts.length ? ` · ${acts.map(([a, k]) => `${k} ${a.toLowerCase()}`).join(" · ")}` : " · no proposals"}`}
    >
      <CategoryBadge run={r} /> {runTime(r)}
      {r.kind === "scheduled" ? <span className="faint">weekly</span> : null}
      {n > 0 ? <span className="tab-count">{n}</span> : null}
    </Link>
  );
}

/**
 * The bots as they are now. A report keeps the label each bot had when the run
 * was made (13th-… before the m01/a01 naming of 2026-10-29), so a bot is shown
 * by its slot's current label, and a candidate the run added by its new bot.
 */
interface Current {
  bySlot: Map<number, string>;
  /**
   * A wallet's paper bot per category, keyed `<wallet>:<category>` (the bot's
   * slot block). One wallet can have an E- and an S- bot since 2026-11-16, and a
   * run is about one category: a sports candidate whose wallet already has an
   * E- bot still has no sports bot, so it can still be added.
   */
  byWallet: Map<string, { bot: number; label: string }>;
  /** The latest "Add to paper" asked for each wallet, by the category of the run it named, until its bot shows up. */
  asked: Map<string, CommandRow>;
  /** The category of the run on show: which of a wallet's bots it is about. */
  category: string;
}

/** A wallet's bot (or request) in the run's category. */
const inRun = (current: Current, wallet: string): string => `${wallet.toLowerCase()}:${current.category}`;

export function ReviewHistory({
  list,
  run,
  previous,
  bots,
  commands,
  sort,
  dir,
  liveBots,
  controls,
  decisions,
  weak,
}: {
  list: ReviewListItem[];
  run: ReviewRun | null;
  /** The run before `run`, which the candidates are compared with. */
  previous: ReviewRun | null;
  bots: { bot: number; label: string; wallets: string[] }[];
  commands: CommandRow[];
  /** The candidates table's sort, from the URL. */
  sort?: string;
  dir?: string;
  /** The registry as it stands, to act on a proposal and to see what was done since. */
  liveBots: LiveBot[];
  controls: ControlItem[];
  /** What was decided on the run's proposals (lib/review-decisions.ts). */
  decisions: Map<string, DecisionRow>;
  /** Still on the default password: live requests are refused. */
  weak: boolean;
}) {
  const current: Current = {
    bySlot: new Map(),
    byWallet: new Map(),
    asked: new Map(),
    category: run ? categoryOfRun(run) : "esports",
  };
  for (const c of [...commands].sort((a, b) => a.id - b.id)) {
    if (c.kind === "add_candidate" && typeof c.payload.wallet === "string" && typeof c.payload.review === "string") {
      current.asked.set(`${c.payload.wallet.toLowerCase()}:${categoryOfRun({ id: c.payload.review })}`, c);
    }
  }
  // Lowest slot first, so an automatic bot (1000+) wins a wallet a .env bot also
  // follows. Rule-test cohorts share the same wallets but are not the promotion
  // twin: put them in only when no other paper bot has the wallet, else a live
  // REGATE / Live targets row shows as "rule-c-…" (sports review 2026-11-19).
  const sortedBots = [...bots].sort((x, y) => x.bot - y.bot);
  for (const b of sortedBots) {
    current.bySlot.set(b.bot, b.label);
    const cat = categoryOf(b.bot);
    if (b.wallets.length !== 1 || !cat || isRuleCohort(b.label)) continue;
    current.byWallet.set(`${b.wallets[0]!.toLowerCase()}:${cat}`, { bot: b.bot, label: b.label });
  }
  for (const b of sortedBots) {
    const cat = categoryOf(b.bot);
    if (b.wallets.length !== 1 || !cat || !isRuleCohort(b.label)) continue;
    const key = `${b.wallets[0]!.toLowerCase()}:${cat}`;
    if (!current.byWallet.has(key)) current.byWallet.set(key, { bot: b.bot, label: b.label });
  }
  const weeks = new Map<string, ReviewListItem[]>();
  for (const r of list) {
    const w = weekOf(r.date);
    weeks.set(w, [...(weeks.get(w) ?? []), r]);
  }
  // The last two weeks on show; older ones folded, opened when the run on show is one of them.
  const all = [...weeks];
  const recent = all.slice(0, RECENT_WEEKS);
  const older = all.slice(RECENT_WEEKS);
  const olderRuns = older.reduce((n, [, runs]) => n + runs.length, 0);
  const week = ([monday, runs]: [string, ReviewListItem[]]) => (
    <div key={monday} className="review-week">
      <span className="faint">{weekLabel(monday)}</span>
      {[...runs].reverse().map((r) => (
        <RunChip key={r.id} r={r} active={run?.id === r.id} />
      ))}
    </div>
  );
  return (
    <>
      <div className="review-weeks">
        {recent.map(week)}
        {older.length > 0 ? (
          <details open={older.some(([, runs]) => runs.some((r) => r.id === run?.id))}>
            <summary className="faint">
              Older runs ({olderRuns} in {older.length} week{older.length === 1 ? "" : "s"})
            </summary>
            <div className="review-weeks review-weeks-older">{older.map(week)}</div>
          </details>
        ) : null}
      </div>
      {run ? (
        <ReviewDetail
          run={run}
          previous={previous}
          current={current}
          sort={sort}
          dir={dir}
          act={{
            ctx: {
              review: run.id,
              category: current.category,
              decisions,
              liveBots,
              controls,
            },
            commands,
            weak,
          }}
        />
      ) : null}
    </>
  );
}

function ReviewDetail({
  run,
  previous,
  current,
  sort,
  dir,
  act,
}: {
  run: ReviewRun;
  previous: ReviewRun | null;
  current: Current;
  sort?: string;
  dir?: string;
  act: Act;
}) {
  const by = (k: string) => run.subjects.filter((s) => s.kind === k);
  const proposals = run.subjects.filter((s) => ACTIONABLE.has(s.action));
  // Live proposals (and PROMOTE) are the user's; the run applies paper ones itself.
  const yours = proposals.filter(needsUser);
  const applied = proposals.filter((p) => !needsUser(p));
  const open = yours.filter((p) => proposalState(p, act.ctx).kind === "open").length;
  const paper = by("paper");
  const live = by("live");
  const candidates = by("candidate");
  return (
    <>
      <p className="card-note review-run-head">
        <b>
          {run.kind === "scheduled" ? "Scheduled" : "Manual"}{" "}
          {categoryOfRun(run)} run
        </b>{" "}
        · {runTime(run)}
        {run.actor ? ` · ${run.actor}` : ""}
        {run.days ? ` · ${run.days} days of trades` : ""}
        <span className="faint mono"> · docs/reviews/{run.id}.md</span>
      </p>
      <RunSummary
        run={run}
        paper={paper}
        live={live}
        candidates={candidates}
        open={open}
      />

      <h3 className="review-sub">
        Needs you{" "}
        <span className="faint">
          {yours.length === 0
            ? "· nothing in this run"
            : `· ${open} open of ${yours.length} live proposal${yours.length === 1 ? "" : "s"}`}
        </span>
      </h3>
      {yours.length > 0 ? <ProposalTable rows={yours} current={current} act={act} /> : null}

      {applied.length > 0 ? (
        <details className="card-note">
          <summary>
            Paper changes by the review ({applied.length}) ·{" "}
            {Object.entries(countBy(applied, (r) => r.action))
              .map(([a, n]) => `${n} ${a.toLowerCase()}`)
              .join(" · ")}
          </summary>
          <ProposalTable rows={applied} current={current} act={act} />
        </details>
      ) : null}

      <h3 className="review-sub">
        Everything graded <span className="faint">· click to open</span>
      </h3>
      <Graded title="Paper bots" rows={paper} current={current} />
      <Graded title="Live targets" rows={live} current={current} />
      <Candidates
        rows={candidates}
        current={current}
        runId={run.id}
        previous={previous}
        sort={sort}
        dir={dir}
      />
    </>
  );
}

function ProposalTable({ rows, current, act }: { rows: ReviewSubject[]; current: Current; act: Act }) {
  return (
    <div className="scroll">
      <table className="review-table">
        <thead>
          <tr>
            <th>Action</th>
            <th>Bot / wallet</th>
            <th>Why</th>
            <th>Decision</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={subjectKey(p)}>
              <td>
                <span className={`pill ${ACTION_PILL[p.action] ?? "paper"}`}>{p.action}</span>
              </td>
              <td>
                <Who s={p} current={current} />
              </td>
              <td>
                <span className="review-why">{p.reasons.join("; ")}</span>
              </td>
              <td className="review-decide">
                <Decide p={p} act={act} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "5 A · 20 B · 30 watch": counts in a fixed order, zeros left out. */
function tally(rows: ReviewSubject[], key: (s: ReviewSubject) => string, order: string[]): string {
  const c = countBy(rows, key);
  const keys = [...order.filter((k) => c[k]), ...Object.keys(c).filter((k) => !order.includes(k))];
  return keys.map((k) => `${c[k]} ${k.length > 1 ? k.toLowerCase() : k}`).join(" · ");
}

/**
 * The run in a few lines, top to bottom as it ran: what discovery found and
 * dropped, what was graded and what came of it. The tables below hold the
 * detail; this is what to read first (user, 2026-11-17: the tab was too long
 * to see what a run did).
 */
function RunSummary({
  run,
  paper,
  live,
  candidates,
  open,
}: {
  run: ReviewRun;
  paper: ReviewSubject[];
  live: ReviewSubject[];
  candidates: ReviewSubject[];
  open: number;
}) {
  const f = run.discovery;
  const cat = categoryOfRun(run);
  const added = candidates.filter((s) => s.action === "ADD");
  const filtered = f ? f.filtered.fewHeld + f.filtered.lowScore + f.filtered.idle : 0;
  const rows: { k: string; v: number | string; s: string; tone?: string }[] = [];
  if (f) {
    rows.push(
      { k: "Discovered wallets", v: f.leaderboard, s: `top of the ${cat} leaderboard by 30-day P&L` },
      {
        k: "Filtered out",
        v: filtered,
        s: `${f.filtered.fewHeld} under ${f.rule.minHeld} held to resolution · ${f.filtered.lowScore} prediction score under ${f.rule.minPredictionSe} SE · ${f.filtered.idle} idle over ${f.rule.activeWithinDays} days`,
      },
      { k: "Already covered", v: f.known, s: `a ${cat} bot (retired too) or live portfolio already follows them` },
    );
    if (f.capped) rows.push({ k: "Over the cap", v: f.capped, s: "passed, but beyond --candidates" });
  } else if (candidates.length) {
    rows.push({ k: "Discovery", v: "—", s: "not recorded for runs before 17 Nov" });
  }
  if (candidates.length || f) {
    rows.push({
      k: "New candidates graded",
      v: candidates.length,
      s: tally(candidates, (s) => s.letter ?? "—", ["A", "B", "C", "WATCH", "REJECT"]) || "none passed",
    });
    rows.push({
      k: "Added to paper",
      v: added.length,
      s: added.length
        ? added.slice(0, 4).map((s) => s.label).join(", ") + (added.length > 4 ? ` +${added.length - 4} more` : "")
        : "no grade A with enough history",
      tone: added.length ? "up" : undefined,
    });
  }
  rows.push({ k: "Paper bots graded", v: paper.length, s: tally(paper, (s) => s.action, ["RETIRE", "REGATE", "PROMOTE", "KEEP"]) || "—" });
  rows.push({ k: "Live targets graded", v: live.length, s: tally(live, (s) => s.action, ["DROP", "REGATE", "KEEP"]) || "—" });
  rows.push({
    k: "Needs you",
    v: open,
    s: open ? "live proposals waiting below" : "nothing open",
    tone: open ? "warn" : undefined,
  });
  return (
    <dl className="review-summary">
      {rows.map((r) => (
        <div key={r.k} className={r.tone ? `review-summary-${r.tone}` : undefined}>
          <dt>{r.k}</dt>
          <dd className="n">{r.v}</dd>
          <dd className="faint">{r.s}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What the proposals table needs to act on a proposal and show what came of it. */
interface Act {
  ctx: StateContext;
  commands: CommandRow[];
  weak: boolean;
}

/** The decision as an action not yet done: "regate sent", "retire refused". */
const VERB: Record<Decision, string> = {
  regated: "regate",
  paused: "pause",
  removed: "remove",
  retired: "retire",
  added: "add",
  declined: "decline",
};

/**
 * A live proposal the run left to the user, answered in place: Regate, Pause,
 * Remove or Decline, each the same command the Overview sends. Once answered
 * the row says what was done - regated, paused, declined - and how far it got
 * (sent, waiting for Telegram, refused). Until 2026-11-16 it only said "your
 * decision", and acting meant finding the target on another page. Paper
 * proposals get no buttons: the review applies them itself.
 */
function Decide({ p, act }: { p: ReviewSubject; act: Act }) {
  const st = proposalState(p, act.ctx);
  const review = act.ctx.review;
  const subject = subjectKey(p);

  if (st.kind === "review") {
    const c = st.control;
    if (c && (c.status === "rejected" || c.status === "failed" || c.status === "expired")) {
      return (
        <>
          <span className="pill off">{VERB[st.done]} refused</span>
          <span className="cell-sub review-why">{c.result}</span>
        </>
      );
    }
    if (c && c.status === "pending") {
      return <span className="pill paper">{VERB[st.done]} queued (#{p.queued})</span>;
    }
    return (
      <>
        <span className="pill on" title={c?.result || undefined}>{st.done}</span>
        <span className="cell-sub faint">by the review (#{p.queued})</span>
      </>
    );
  }

  if (st.kind === "paper") {
    // Not queued: a run without --apply, or an .env bot (re-gated in .env).
    return (
      <span className="faint" title="Paper actions are applied by a review run with --apply; an .env bot is changed in .env">
        not applied by this run
      </span>
    );
  }

  if (st.kind === "decided") {
    const r = st.row;
    const by = (
      <span className="cell-sub faint">
        by {r.username} · {formatStamp(Date.parse(r.at))}
      </span>
    );
    if (r.decision === "declined") {
      return (
        <>
          <span className="pill off">declined</span>
          {by}
          <CommandButton
            label="Undo"
            endpoint="/api/review-decisions"
            body={{ review, subject, undo: true }}
            queued="open again"
          />
        </>
      );
    }
    if (r.status === "queued" || r.status === "delivered") {
      return (
        <>
          <span className="pill paper">{VERB[r.decision]} sent (#{r.commandId})</span>
          <span className="cell-sub faint">waiting for the bot</span>
          {by}
        </>
      );
    }
    if (r.status === "awaiting") {
      return (
        <>
          <span className="pill paper">{VERB[r.decision]} · confirm in Telegram</span>
          <span className="cell-sub faint">request #{r.commandId} waits for an admin</span>
          {by}
        </>
      );
    }
    return (
      <>
        <span className="pill on" title={r.result || undefined}>{r.decision}</span>
        {by}
      </>
    );
  }

  if (st.kind === "now") {
    return (
      <>
        <span className="pill on" title="Done outside this review, as it stands now">{st.done}</span>
        <span className="cell-sub faint">{st.why}</span>
      </>
    );
  }

  const decision = { review, subject };
  return (
    <>
      {st.refused ? (
        <span className="cell-sub down">
          {VERB[st.refused.decision]} #{st.refused.commandId} {st.refused.status}
          {st.refused.result ? `: ${st.refused.result}` : ""}
        </span>
      ) : null}
      <div className="review-decide-actions">
        <ProposalActions p={p} act={act} decision={decision} />
        <CommandButton
          label="Decline"
          endpoint="/api/review-decisions"
          body={decision}
          queued="declined"
        />
      </div>
    </>
  );
}

/** The buttons that carry out a proposal; Decline is added by Decide. */
function ProposalActions({
  p,
  act,
  decision,
}: {
  p: ReviewSubject;
  act: Act;
  decision: { review: string; subject: string };
}) {
  const sug = p.suggested;

  if (p.kind === "live") {
    const found = liveTargetOf(act.ctx.liveBots, p.slot, p.wallet, act.ctx.category);
    if (!found?.target) {
      return <span className="faint">live bot {p.slot} has not reported this target</span>;
    }
    const { bot, target: t } = found;
    const cat = t.category ?? null;
    // Only a target with a category names one; a legacy target is the wallet's only one.
    const target = cat ? { bot: bot.bot, wallet: t.wallet, category: cat } : { bot: bot.bot, wallet: t.wallet };
    const name = `${t.label || shortAddress(t.wallet)}${cat ? ` (${cat})` : ""} on ${bot.label}`;
    let regate = null;
    if (p.action === "REGATE" && sug) {
      const waiting = pendingLive(act.commands, bot.bot, t.wallet, cat);
      if (act.weak) {
        regate = <span className="faint">change the default password to regate</span>;
      } else if (waiting) {
        regate = <span className="pill paper">request #{waiting.id} {waiting.status}</span>;
      } else {
        // The approved gates replace the target's whole COPY<N>_TARGET_ line
        // (as live-target-form.tsx), so its other own fields ride along.
        const g = t.gates;
        const portfolio = cat ?? act.ctx.category;
        const gates: Record<string, number | string> = { min: sug.minUsd, slip: sug.cap };
        if (g.sizeUsd !== undefined) gates.size = g.sizeUsd;
        if (g.maxBuyPrice !== undefined) gates.maxbuy = g.maxBuyPrice;
        if (g.dailySpendLimitUsd !== undefined) gates.daily = g.dailySpendLimitUsd;
        gates.scope = portfolio;
        const fromMin = g.minCopyUsd ?? bot.defaults.minCopyUsd;
        const fromSlip = g.maxSlippageCents ?? bot.defaults.maxSlippageCents;
        const below = p.gaps.length ? `\n\nBELOW THE PAPER BAR: ${p.gaps.join(", ")}` : "";
        regate = (
          <CommandButton
            label="Regate"
            tone="ok"
            body={{ kind: "live_set", bot: bot.bot, wallet: t.wallet, category: portfolio, label: t.label, gates, decision }}
            confirm={
              `Regate ${name}: min $${fromMin} / ${fromSlip}¢ → $${sug.minUsd} / ${sug.cap}¢, as this review suggests - real money.${below}\n\n` +
              "An admin then confirms it in Telegram. Send the request?"
            }
            queued="confirm it in your Telegram DM"
          />
        );
      }
    }
    return (
      <>
        {regate}
        <CommandButton
          label="Pause"
          tone="warn"
          body={{ kind: "live_pause", ...target, decision }}
          confirm={`Pause ${name}? No new buys from it; its gates and open positions are kept. Resuming needs a Telegram confirmation.`}
          queued="paused within seconds"
        />
        {p.action === "DROP" && bot.targets.length > 1 ? (
          <CommandButton
            label="Remove"
            tone="danger"
            body={{ kind: "live_remove", ...target, decision }}
            confirm={`Stop copying ${name}? Its open positions are held to resolution.`}
          />
        ) : null}
      </>
    );
  }

  // A paper bot that clears the bar: going live is proposed from Overview's
  // Promotion candidates, where the live bot and gates are picked.
  if (p.action === "PROMOTE") {
    return (
      <Link className="btn btn-ok" href="/pipeline">
        Propose for live →
      </Link>
    );
  }
  return null;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const futureNews = (wallet: string): string => `https://future.news/address/${wallet.toLowerCase()}`;

/**
 * A bot links to its page; a candidate to its future.news profile, to check
 * the wallet before deciding on it - and, once the run added it, to its bot too.
 */
function Who({ s, current }: { s: ReviewSubject; current: Current }) {
  if (s.slot !== null) {
    // A live target is stored as "<live bot> · <its paper twin>".
    const label =
      s.kind === "live"
        ? `${current.bySlot.get(s.slot) ?? s.label.split(" · ")[0]} · ${
            current.byWallet.get(inRun(current, s.wallet))?.label ?? s.label.split(" · ").slice(1).join(" · ")
          }`
        : (current.bySlot.get(s.slot) ?? s.label);
    return (
      <Link href={`/bots/${s.slot}`} className="who-name" title={label}>
        <SlotLabel slot={s.slot} label={label} />
      </Link>
    );
  }
  const added = current.byWallet.get(inRun(current, s.wallet));
  if (added) {
    return (
      <>
        <Link href={`/bots/${added.bot}`} className="who-name" title={added.label}>
          <SlotLabel slot={added.bot} label={added.label} />
        </Link>
        {ADDRESS_RE.test(s.wallet) ? (
          <>
            {" "}
            <a href={futureNews(s.wallet)} target="_blank" rel="noopener noreferrer" title="Open on future.news">
              ↗
            </a>
          </>
        ) : null}
      </>
    );
  }
  const named = s.label && !s.label.startsWith("0x");
  const name = (
    <>
      <span className="who-name">{named ? s.label : shortAddress(s.wallet)}</span>
      {named ? <span className="cell-sub mono">{shortAddress(s.wallet)}</span> : null}
    </>
  );
  return ADDRESS_RE.test(s.wallet) ? (
    <a
      href={futureNews(s.wallet)}
      target="_blank"
      rel="noopener noreferrer"
      title={`${s.label || s.wallet} - open on future.news`}
    >
      {name}
    </a>
  ) : (
    name
  );
}

function Roi({ c }: { c: ReviewCell | null }) {
  if (!c) return <span className="faint">—</span>;
  return (
    <>
      {pct(c.roi)}
      <span className="cell-sub">
        {pct(c.ci[0])}…{pct(c.ci[1])}
      </span>
    </>
  );
}

/** Every paper bot or live target one run graded - folded, like the candidates. */
function Graded({
  title,
  rows,
  current,
}: {
  title: string;
  rows: ReviewSubject[];
  current: Current;
}) {
  if (rows.length === 0) return null;
  const sorted = [...rows].sort(
    (a, b) =>
      Number(ACTIONABLE.has(b.action)) - Number(ACTIONABLE.has(a.action)) ||
      (b.r3?.monthlyProfit ?? -1e9) - (a.r3?.monthlyProfit ?? -1e9),
  );
  return (
    <details className="card-note">
      <summary>
        {title} ({rows.length}) ·{" "}
        {Object.entries(countBy(rows, (r) => r.action))
          .map(([a, n]) => `${n} ${a}`)
          .join(" · ")}
      </summary>
      <div className="scroll">
        <table className="review-table">
          <thead>
            <tr>
              <th>Bot</th>
              <th title="Grade">Gr.</th>
              <th title="ROI copying 3 s behind, with its 95% range">ROI 3 s</th>
              <th title="ROI copying 6 s behind, with its 95% range">6 s</th>
              <th className="r" title="Trades a month">/mo</th>
              <th className="r" title="Profit a month, copying $1 a trade">$/mo</th>
              <th title="Min copy $ / max slippage ¢ (→ the review's suggestion)">Gates</th>
              <th>Paper record</th>
              <th>Decision</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((s) => (
              <tr key={`${s.kind}${s.wallet}${s.slot ?? ""}`}>
                <td>
                  <Who s={s} current={current} />
                </td>
                <td>{s.letter ?? "—"}</td>
                <td>
                  <Roi c={s.r3} />
                </td>
                <td>
                  <Roi c={s.r6} />
                </td>
                <td className="n">{s.r3 ? Math.round(s.r3.perMonth) : "—"}</td>
                <td className="n">{s.r3 ? signed(s.r3.monthlyProfit) : "—"}</td>
                <td>
                  {s.gates ? `$${s.gates.minUsd} / ${s.gates.cap}¢` : ""}
                  {s.suggested &&
                  (!s.gates ||
                    s.gates.minUsd !== s.suggested.minUsd ||
                    s.gates.cap !== s.suggested.cap) ? (
                    <span className={s.gates ? "faint" : undefined}>
                      {s.gates ? " → " : ""}${s.suggested.minUsd} / {s.suggested.cap}¢
                    </span>
                  ) : null}
                </td>
                <td>
                  {s.paper ? (
                    <>
                      {signed(s.paper.pnl)} on {s.paper.closed} closed
                      {s.gaps.length ? (
                        <span className="cell-sub review-why">{s.gaps.join(", ")}</span>
                      ) : null}
                    </>
                  ) : (
                    <span className="faint">—</span>
                  )}
                </td>
                <td>
                  <span className={`pill ${ACTION_PILL[s.action] ?? "paper"}`}>
                    {s.action}
                  </span>
                  <span className="cell-sub review-why">{s.reasons.join("; ")}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

type Dir = "asc" | "desc";

/** The candidates' sortable columns. "review" is the run's own order: its proposals, then $/mo. */
const CANDIDATE_SORTS = {
  review: { first: "desc" as Dir, value: (s: ReviewSubject) => (ACTIONABLE.has(s.action) ? 1e9 : 0) + (s.r3?.monthlyProfit ?? -1e8) },
  grade: { first: "asc" as Dir, value: (s: ReviewSubject) => GRADE_ORDER[s.letter ?? ""] ?? 9 },
  roi: { first: "desc" as Dir, value: (s: ReviewSubject) => s.r3?.roi ?? NaN },
  mo: { first: "desc" as Dir, value: (s: ReviewSubject) => s.r3?.perMonth ?? NaN },
  usd: { first: "desc" as Dir, value: (s: ReviewSubject) => s.r3?.monthlyProfit ?? NaN },
};
type CandidateSort = keyof typeof CANDIDATE_SORTS;
const GRADE_ORDER: Record<string, number> = { A: 0, B: 1, C: 2, WATCH: 3, REJECT: 4 };
/** Where the first boundary line goes. */
const TOP_N = 10;
/**
 * A $/mo change within this share of the previous run's figure, with the
 * same grade and gates, reads as SAME. A fixed dollar step was wrong at both
 * ends: $0.50 flagged 49 of the 11-02 candidates, mostly a dollar or two on
 * $25-65/mo wallets; 20% left the 9 that really moved.
 */
const SAME_SHARE = 0.2;
/** Green when the figure is better now than in the run before, red when worse. */
const trend = (now: number | undefined, then: number | undefined): string =>
  now === undefined || then === undefined || Math.abs(now - then) < 1e-9 ? "" : now > then ? "up" : "down";

/**
 * Every candidate the run graded, sortable, each against the run before it,
 * with two lines that follow the sort: under the top 10, and where the rows
 * making money ($/mo above zero) end.
 */
function Candidates({
  rows,
  current,
  runId,
  previous,
  sort: sortParam,
  dir: dirParam,
}: {
  rows: ReviewSubject[];
  current: Current;
  runId: string;
  previous: ReviewRun | null;
  sort?: string;
  dir?: string;
}) {
  if (rows.length === 0) return null;
  const sort: CandidateSort = sortParam && sortParam in CANDIDATE_SORTS ? (sortParam as CandidateSort) : "review";
  const dir: Dir = dirParam === "asc" || dirParam === "desc" ? dirParam : CANDIDATE_SORTS[sort].first;
  const sign = dir === "asc" ? 1 : -1;
  const value = CANDIDATE_SORTS[sort].value;
  const sorted = [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    // A candidate with no figure goes last whichever way the column runs.
    if (Number.isFinite(va) !== Number.isFinite(vb)) return Number.isFinite(va) ? -1 : 1;
    return (Number.isFinite(va) ? sign * (va - vb) : 0) || (b.r3?.monthlyProfit ?? -1e9) - (a.r3?.monthlyProfit ?? -1e9);
  });
  // The money line sits where the leading run of profitable rows ends - under
  // a $/mo or ROI sort that is every profitable candidate; under another, only
  // as far as they lead.
  const firstLoser = sorted.findIndex((s) => !((s.r3?.monthlyProfit ?? 0) > 0));
  const profitEnd = firstLoser > 0 ? firstLoser : -1;
  const lineClass = (i: number) =>
    [i === TOP_N ? "line-top" : "", i === profitEnd ? "line-profit" : ""].filter(Boolean).join(" ") || undefined;

  const prevByWallet = new Map((previous?.subjects ?? []).map((s) => [s.wallet.toLowerCase(), s]));
  const href = (k: CandidateSort, d: Dir) => `/pipeline?tab=review&review=${runId}&sort=${k}&dir=${d}`;
  const Th = ({ k, label, title, right }: { k: CandidateSort; label: string; title: string; right?: boolean }) => {
    const on = sort === k;
    const next: Dir = on ? (dir === "asc" ? "desc" : "asc") : CANDIDATE_SORTS[k].first;
    return (
      <th className={right ? "r" : undefined} title={title} aria-sort={on ? (dir === "asc" ? "ascending" : "descending") : undefined}>
        <Link className="th-sort" data-active={on} href={href(k, next)} scroll={false}>
          {label}
          <span className="th-sort-arrow">{on ? (dir === "asc" ? "▲" : "▼") : "↕"}</span>
        </Link>
      </th>
    );
  };

  return (
    // Kept open once sorted: a sort is a reload, and the table would fold away.
    <details className="card-note" open={sortParam !== undefined}>
      <summary>
        Candidates ({rows.length}) ·{" "}
        {Object.entries(countBy(rows, (r) => r.action))
          .map(([a, n]) => `${n} ${a}`)
          .join(" · ")}
      </summary>
      <div className="scroll">
        <table className="review-table">
          <thead>
            <tr>
              <Th k="review" label="Wallet" title="The run's own order: its proposals first, then $/mo" />
              <Th k="grade" label="Gr." title="Grade" />
              <Th k="roi" label="ROI 3 s" title="ROI copying 3 s behind, with its 95% range" />
              <th title="ROI copying 6 s behind, with its 95% range">6 s</th>
              <Th k="mo" label="/mo" title="Trades a month" right />
              <Th k="usd" label="$/mo" title="Profit a month, copying $1 a trade" right />
              <th title="Min copy $ / max slippage ¢ (→ the review's suggestion)">Gates</th>
              <th
                title={
                  previous
                    ? `Against the run before, ${runTime(previous)}: NEW = not graded then; SAME = same grade and gates, $/mo within ${SAME_SHARE * 100}% of its figure then; otherwise its grade, $/mo / trades a month and ROI then - green where it is better now, red where worse`
                    : "No earlier run to compare with"
                }
              >
                Last run
              </th>
              <th>Decision</th>
              <th className="review-add">Paper bot</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((s, i) => (
              <tr key={`${s.kind}${s.wallet}`} className={lineClass(i)}>
                <td>
                  <Who s={s} current={current} />
                </td>
                <td>{s.letter ?? "—"}</td>
                <td>
                  <Roi c={s.r3} />
                </td>
                <td>
                  <Roi c={s.r6} />
                </td>
                <td className="n">{s.r3 ? Math.round(s.r3.perMonth) : "—"}</td>
                <td className="n">{s.r3 ? signed(s.r3.monthlyProfit) : "—"}</td>
                <td>
                  {s.suggested ? `$${s.suggested.minUsd} / ${s.suggested.cap}¢` : <span className="faint">—</span>}
                </td>
                <td>
                  <LastRun s={s} before={previous ? (prevByWallet.get(s.wallet.toLowerCase()) ?? null) : undefined} />
                </td>
                <td>
                  <span className={`pill ${ACTION_PILL[s.action] ?? "paper"}`}>{s.action}</span>
                  <span className="cell-sub review-why">{s.reasons.join("; ")}</span>
                </td>
                <td className="review-add">
                  <AddToPaper s={s} runId={runId} current={current} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/**
 * The same wallet in the run before. `before` is undefined when there is no
 * earlier run, null when that run did not grade the wallet.
 */
function LastRun({ s, before }: { s: ReviewSubject; before: ReviewSubject | null | undefined }) {
  if (before === undefined) return <span className="faint">—</span>;
  if (before === null) return <span className="pill on">NEW</span>;
  const figures = before.r3
    ? `${signed(before.r3.monthlyProfit)}/${Math.round(before.r3.perMonth)} · ROI ${pct(before.r3.roi)}`
    : "no figures";
  // Same grade alone is too loose: of the 172 candidates 11-02 shared a grade
  // with 10-31, 47 had moved $0.50/mo or more (11 by $5+). SAME means nothing
  // you would act on differently.
  const then = before.r3?.monthlyProfit ?? 0;
  const now = s.r3?.monthlyProfit ?? 0;
  const same =
    before.letter === s.letter &&
    before.suggested?.minUsd === s.suggested?.minUsd &&
    before.suggested?.cap === s.suggested?.cap &&
    Math.abs(now - then) <= SAME_SHARE * Math.abs(then);
  if (same) {
    return (
      <span className="pill off" title={`As in the run before: ${before.letter ?? "—"} · ${figures}`}>
        SAME
      </span>
    );
  }
  // A lower GRADE_ORDER is the better grade, so the comparison is flipped.
  const grade = trend(-(GRADE_ORDER[s.letter ?? ""] ?? 9), -(GRADE_ORDER[before.letter ?? ""] ?? 9));
  return (
    <span title="Grade, $/mo / trades a month and ROI in the run before - green where it is better now, red where worse">
      <b className={grade}>{before.letter ?? "—"}</b>
      {before.r3 ? (
        <>
          {" "}
          · <span className={trend(s.r3?.monthlyProfit, before.r3.monthlyProfit)}>{signed(before.r3.monthlyProfit)}</span>/
          {Math.round(before.r3.perMonth)}
          <span className="cell-sub">
            ROI <span className={trend(s.r3?.roi, before.r3.roi)}>{pct(before.r3.roi)}</span>
          </span>
        </>
      ) : null}
    </span>
  );
}

/**
 * Paper-test a candidate the review did not add (a WATCH, a B, a short
 * history). Only the run and the wallet are sent: the bot reads the gates the
 * review suggested and names the bot after the run (m01-…, a02-…), the same
 * as the review's own adds. Paper only - live still needs your approval.
 */
function AddToPaper({ s, runId, current }: { s: ReviewSubject; runId: string; current: Current }) {
  const wallet = s.wallet.toLowerCase();
  if (current.byWallet.has(inRun(current, wallet))) return <span className="faint">has a {current.category} bot</span>;
  if (!ADDRESS_RE.test(s.wallet)) return null;
  if (!s.suggested) return <span className="faint" title="No slippage cap was profitable in this review">no gates</span>;
  const asked = current.asked.get(inRun(current, wallet));
  if (asked && (asked.status === "queued" || asked.status === "delivered")) {
    return <span className="pill paper">requested</span>;
  }
  if (asked?.status === "applied") {
    return <span className="pill on" title={asked.result}>added · shows on the next snapshot</span>;
  }
  const g = s.suggested;
  return (
    <>
      <CommandButton
        label="Add to paper"
        body={{ kind: "add_candidate", review: runId, wallet }}
        confirm={
          `Add ${s.label || wallet} as a paper bot?\n\n` +
          `Grade ${s.letter ?? "?"} - ${s.action}: ${s.reasons.join("; ")}\n` +
          `Gates from this review: min $${g.minUsd} / ${g.cap}¢.\n\n` +
          "It starts copying within a minute. Paper only, no money."
        }
        queued="the bot adds it within a minute"
      />
      {asked?.status === "rejected" ? <span className="cell-sub down">{asked.result}</span> : null}
    </>
  );
}

function countBy<T>(xs: T[], key: (x: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of xs) out[key(x)] = (out[key(x)] ?? 0) + 1;
  return out;
}
