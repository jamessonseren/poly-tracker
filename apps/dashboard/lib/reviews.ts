/**
 * Every weekly review run, kept here for the Review tab's history.
 *
 * The bot cannot be asked for a file (it listens on no port), so it sends each
 * report on its own push, a few at a time, and the ingest reply tells it which
 * ones this database already holds (`reviewIds`). A wiped database therefore
 * refills itself. Reports are written once and never change, so a resend just
 * overwrites the same row.
 */
import { sql } from "./sql";

/** 'scheduled' = the Monday pm2 run; 'manual' = Run review now, or a hand run. */
export type ReviewKind = "scheduled" | "manual";

/** What a run graded - one category per run since 2026-11-04; every run before was esports. */
export type ReviewCategory = "esports" | "sports";

export function categoryOfRun(r: { id: string; category?: unknown }): ReviewCategory {
  if (r.category === "sports" || r.category === "esports") return r.category;
  return r.id.endsWith("_sports") ? "sports" : "esports";
}

export interface ReviewCell {
  roi: number;
  ci: [number, number];
  perMonth: number;
  monthlyProfit: number;
  winRate: number;
}

export interface ReviewSubject {
  kind: string;
  wallet: string;
  slot: number | null;
  label: string;
  letter: string | null;
  leagueMix: string;
  gates: { minUsd: number; cap: number } | null;
  r3: ReviewCell | null;
  r6: ReviewCell | null;
  suggested: {
    minUsd: number;
    cap: number;
    roi: number;
    monthlyProfit: number;
    /** Present on reports pushed after 2026-11-10; older rows derive it. */
    perMonth?: number;
    ci?: [number, number];
  } | null;
  suggestedLetter?: string | null;
  paper: {
    closed: number;
    staked: number;
    pnl: number;
    recentPnl: number;
    days: number;
  } | null;
  gaps: string[];
  daysSinceFill: number | null;
  action: string;
  reasons: string[];
  queued: number | null;
}

/**
 * Where a run's leaderboard went, as the bot counts it (`discoveryFunnel` in
 * apps/bot/src/review.ts): each row once, a filtered one under the first rule
 * it fails. On runs from 2026-11-17; null on older ones and --skip-discovery.
 */
export interface DiscoveryFunnel {
  leaderboard: number;
  filtered: { fewHeld: number; lowScore: number; idle: number };
  known: number;
  capped: number;
  candidates: number;
  rule: { minHeld: number; minPredictionSe: number; activeWithinDays: number };
}

export interface ReviewRun {
  id: string;
  date: string;
  kind: ReviewKind;
  /** Absent on runs stored before 2026-11-04 - read it with categoryOfRun. */
  category?: ReviewCategory;
  actor: string;
  generatedAt: string;
  startedAt: string | null;
  days: number | null;
  discovery?: DiscoveryFunnel | null;
  subjects: ReviewSubject[];
}

/** A run in the history list: everything but its subjects and funnel. */
export type ReviewListItem = Omit<ReviewRun, "subjects" | "discovery"> & {
  counts: Record<string, number>;
  actions: Record<string, number>;
};

/** 2026-11-02 (scheduled) or 2026-11-02_1435 (manual), then _sports for a sports run, as the bot names them. */
const ID_RE = /^\d{4}-\d{2}-\d{2}(?:_\d{4})?(?:_sports)?$/;

let schemaReady: Promise<void> | null = null;

function ensureReviewsSchema(): Promise<void> {
  schemaReady ??= (async () => {
    await sql()`
      CREATE TABLE IF NOT EXISTS reviews (
        id           TEXT PRIMARY KEY,
        run_date     TEXT NOT NULL,
        kind         TEXT NOT NULL,
        actor        TEXT NOT NULL DEFAULT '',
        generated_at TEXT NOT NULL DEFAULT '',
        -- The list view reads only this; a full report is ~250 KB at top 1000.
        summary      JSONB NOT NULL,
        data         JSONB NOT NULL
      )`;
  })();
  return schemaReady;
}

/** From the ingest body: keep what parses, drop the rest (a bad report never fails a push). */
export async function storeReviews(raw: unknown): Promise<number> {
  if (!Array.isArray(raw)) return 0;
  await ensureReviewsSchema();
  let stored = 0;
  for (const r of raw as Partial<ReviewRun>[]) {
    if (
      !r ||
      typeof r.id !== "string" ||
      !ID_RE.test(r.id) ||
      !Array.isArray(r.subjects)
    )
      continue;
    const kind: ReviewKind = r.kind === "scheduled" ? "scheduled" : "manual";
    const counts: Record<string, number> = {};
    const actions: Record<string, number> = {};
    for (const s of r.subjects) {
      counts[s.kind] = (counts[s.kind] ?? 0) + 1;
      actions[s.action] = (actions[s.action] ?? 0) + 1;
    }
    const summary: ReviewListItem = {
      id: r.id,
      date: r.id.slice(0, 10),
      kind,
      category: categoryOfRun({ id: r.id, category: r.category }),
      actor: String(r.actor ?? ""),
      generatedAt: String(r.generatedAt ?? ""),
      startedAt: r.startedAt ?? null,
      days: r.days ?? null,
      counts,
      actions,
    };
    await sql()`
      INSERT INTO reviews (id, run_date, kind, actor, generated_at, summary, data)
      VALUES (${r.id}, ${r.id.slice(0, 10)}, ${kind}, ${summary.actor}, ${summary.generatedAt}, ${JSON.stringify(summary)}, ${JSON.stringify(r)})
      ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, actor = EXCLUDED.actor,
        generated_at = EXCLUDED.generated_at, summary = EXCLUDED.summary, data = EXCLUDED.data`;
    stored++;
  }
  return stored;
}

/** What the ingest reply tells the bot this database already has. */
export async function reviewIds(): Promise<string[]> {
  await ensureReviewsSchema();
  const rows = (await sql()`SELECT id FROM reviews`) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

function parse<T>(v: unknown): T {
  return (typeof v === "string" ? JSON.parse(v) : v) as T;
}

/** Every run, newest first, with its counts - small enough for the whole history. */
export async function listReviews(): Promise<ReviewListItem[]> {
  await ensureReviewsSchema();
  const rows =
    (await sql()`SELECT summary FROM reviews ORDER BY generated_at DESC, id DESC`) as Array<{
      summary: unknown;
    }>;
  return rows.map((r) => parse<ReviewListItem>(r.summary));
}

export async function getReview(id: string): Promise<ReviewRun | null> {
  if (!ID_RE.test(id)) return null;
  await ensureReviewsSchema();
  const rows =
    (await sql()`SELECT data FROM reviews WHERE id = ${id}`) as Array<{
      data: unknown;
    }>;
  return rows[0] ? parse<ReviewRun>(rows[0].data) : null;
}

/** The Monday a run's date falls in (weeks run Monday to Sunday, like the schedule). */
export function weekOf(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
