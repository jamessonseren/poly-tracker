import Link from "next/link";
import { CATEGORY_SHORT, categoryOf } from "@/lib/category";
import type { CommandRow } from "@/lib/commands";
import { formatStamp, shortAddress, signed } from "@/lib/format";
import {
  categoryOfRun,
  type ReviewCell,
  type ReviewListItem,
  type ReviewRun,
  type ReviewSubject,
  weekOf,
} from "@/lib/reviews";
import { CommandButton } from "../command-button";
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
  // Lowest slot first, so an automatic bot (1000+) wins a wallet a .env bot also follows.
  for (const b of [...bots].sort((x, y) => x.bot - y.bot)) {
    current.bySlot.set(b.bot, b.label);
    const cat = categoryOf(b.bot);
    if (b.wallets.length === 1 && cat) current.byWallet.set(`${b.wallets[0]!.toLowerCase()}:${cat}`, { bot: b.bot, label: b.label });
  }
  const weeks = new Map<string, ReviewListItem[]>();
  for (const r of list) {
    const w = weekOf(r.date);
    weeks.set(w, [...(weeks.get(w) ?? []), r]);
  }
  return (
    <>
      <div className="review-weeks">
        {[...weeks].map(([monday, runs]) => (
          <div key={monday} className="review-week">
            <span className="faint">{weekLabel(monday)}</span>
            {[...runs].reverse().map((r) => (
              <Link
                key={r.id}
                className="mode-filter-btn"
                data-active={run?.id === r.id}
                href={`/pipeline?tab=review&review=${r.id}`}
              >
                <span
                  className={`pill ${r.kind === "scheduled" ? "on" : "paper"}`}
                >
                  {r.kind === "scheduled" ? "Scheduled" : "Manual"}
                </span>{" "}
                <CategoryBadge run={r} /> {runTime(r)}
                {Object.entries(r.actions)
                  .filter(([a]) => ACTIONABLE.has(a))
                  .map(([a, n]) => (
                    <span key={a} className="tab-count">
                      {n} {a}
                    </span>
                  ))}
              </Link>
            ))}
          </div>
        ))}
      </div>
      {run ? <ReviewDetail run={run} previous={previous} current={current} sort={sort} dir={dir} /> : null}
    </>
  );
}

function ReviewDetail({
  run,
  previous,
  current,
  sort,
  dir,
}: {
  run: ReviewRun;
  previous: ReviewRun | null;
  current: Current;
  sort?: string;
  dir?: string;
}) {
  const by = (k: string) => run.subjects.filter((s) => s.kind === k);
  const proposals = run.subjects.filter((s) => ACTIONABLE.has(s.action));
  const paper = by("paper");
  const live = by("live");
  const candidates = by("candidate");
  return (
    <>
      <p className="card-note">
        <b>
          {run.kind === "scheduled" ? "Scheduled" : "Manual"}{" "}
          {categoryOfRun(run)} run
        </b>{" "}
        · {runTime(run)}
        {run.actor ? ` · started by ${run.actor}` : ""} · {paper.length} paper
        bots, {live.length} live targets and {candidates.length} candidates
        graded{run.days ? ` over ${run.days} days` : ""} ·{" "}
        <span className="faint mono">docs/reviews/{run.id}.md</span>
      </p>
      {proposals.length === 0 ? (
        <div className="empty">No proposals in this run.</div>
      ) : (
        <div className="scroll">
          <table className="review-table">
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
                    <Who s={p} current={current} />
                  </td>
                  <td>
                    <span className="review-why">{p.reasons.join("; ")}</span>
                  </td>
                  <td>
                    {p.queued !== null ? (
                      <span className="pill on">applied (#{p.queued})</span>
                    ) : (
                      <span className="pill paper">your decision</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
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
