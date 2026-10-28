import Link from "next/link";
import { formatStamp, shortAddress, signed } from "@/lib/format";
import {
  type ReviewCell,
  type ReviewListItem,
  type ReviewRun,
  type ReviewSubject,
  weekOf,
} from "@/lib/reviews";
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

export function ReviewHistory({
  list,
  run,
}: {
  list: ReviewListItem[];
  run: ReviewRun | null;
}) {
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
                {runTime(r)}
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
      {run ? <ReviewDetail run={run} /> : null}
    </>
  );
}

function ReviewDetail({ run }: { run: ReviewRun }) {
  const by = (k: string) => run.subjects.filter((s) => s.kind === k);
  const proposals = run.subjects.filter((s) => ACTIONABLE.has(s.action));
  const paper = by("paper");
  const live = by("live");
  const candidates = by("candidate");
  return (
    <>
      <p className="card-note">
        <b>{run.kind === "scheduled" ? "Scheduled run" : "Manual run"}</b> ·{" "}
        {runTime(run)}
        {run.actor ? ` · started by ${run.actor}` : ""} · {paper.length} paper
        bots, {live.length} live targets and {candidates.length} candidates
        graded{run.days ? ` over ${run.days} days` : ""} ·{" "}
        <span className="faint mono">docs/reviews/{run.id}.md</span>
      </p>
      {proposals.length === 0 ? (
        <div className="empty">No proposals in this run.</div>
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
                    <Who s={p} />
                  </td>
                  <td>{p.reasons.join("; ")}</td>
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
      <Graded title="Paper bots" rows={paper} />
      <Graded title="Live targets" rows={live} />
      <Graded title="Candidates" rows={candidates} />
    </>
  );
}

function Who({ s }: { s: ReviewSubject }) {
  return s.slot !== null ? (
    <Link href={`/bots/${s.slot}`}>
      <SlotLabel slot={s.slot} label={s.label} />
    </Link>
  ) : (
    <>
      {s.label || "—"}{" "}
      <span className="faint mono">{shortAddress(s.wallet)}</span>
    </>
  );
}

function Roi({ c }: { c: ReviewCell | null }) {
  if (!c) return <span className="faint">—</span>;
  return (
    <>
      {pct(c.roi)}{" "}
      <span className="faint">
        ({pct(c.ci[0])}…{pct(c.ci[1])})
      </span>
    </>
  );
}

/** Everything one run graded of one kind - folded, since a run grades hundreds of candidates. */
function Graded({ title, rows }: { title: string; rows: ReviewSubject[] }) {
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
        <table>
          <thead>
            <tr>
              <th>{title === "Candidates" ? "Wallet" : "Bot"}</th>
              <th>Grade</th>
              <th>ROI at 3 s (95%)</th>
              <th>at 6 s</th>
              <th className="n">Trades/mo</th>
              <th className="n">$/mo at $1</th>
              <th>Gates (min / slip)</th>
              {title === "Candidates" ? null : <th>Paper record</th>}
              <th>Decision</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((s) => (
              <tr key={`${s.kind}${s.wallet}${s.slot ?? ""}`}>
                <td>
                  <Who s={s} />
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
                    <span className="faint">
                      {s.gates ? " → " : "suggested "}${s.suggested.minUsd} /{" "}
                      {s.suggested.cap}¢
                    </span>
                  ) : null}
                </td>
                {title === "Candidates" ? null : (
                  <td>
                    {s.paper ? (
                      <>
                        {signed(s.paper.pnl)} on {s.paper.closed} closed
                        {s.gaps.length ? (
                          <span className="faint"> · {s.gaps.join(", ")}</span>
                        ) : null}
                      </>
                    ) : (
                      <span className="faint">—</span>
                    )}
                  </td>
                )}
                <td>
                  <span className={`pill ${ACTION_PILL[s.action] ?? "paper"}`}>
                    {s.action}
                  </span>{" "}
                  <span className="faint">{s.reasons.join("; ")}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function countBy<T>(xs: T[], key: (x: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of xs) out[key(x)] = (out[key(x)] ?? 0) + 1;
  return out;
}
