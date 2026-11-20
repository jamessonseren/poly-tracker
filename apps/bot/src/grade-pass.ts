/**
 * The weekly review's grade passes, read back from its reports for the live
 * promotion bar (copy/promotion.ts promotionVerdict).
 *
 * Since 2026-11-19 (at the user's request) a wallet's held-out week stands in
 * for the 7-day paper wait: the review grades on days 97-8, discovers on a
 * leaderboard that ends where the held-out week starts, and checks the last 7
 * days the selection never saw. A twin younger than the paper bar clears it
 * when the newest verdict for its wallet and category is a pass. Once the twin
 * has the paper bar's sample, its own record judges it as before.
 *
 * Reports are files the review writes (docs/reviews/*.json, field
 * `subjects[].gradePass`), so the bot - the registry's only writer - needs no
 * new table and the review no new queue item.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { MarketCategory } from './config.js';
import { REVIEW_RULE } from './review.js';

export interface GradePassRecord {
  ok: boolean;
  reason: string;
  /** The review run (report name) the verdict came from. */
  runId: string;
  /** When that run started. */
  at: number;
}

/** Looks up the newest verdict for a wallet in a category; undefined = none fresh enough. */
export type GradeLookup = (wallet: string, category: MarketCategory) => GradePassRecord | undefined;

interface ReportJson {
  run?: { id?: string; category?: string; startedAt?: string };
  subjects?: { wallet?: string; gradePass?: { ok?: boolean; reason?: string } | null }[];
}

/**
 * Newest verdict per `wallet:category`, from reports no older than maxAgeDays.
 * A subject with no verdict (gradePass null or absent - reports before
 * 2026-11-19, a twin too young to judge) leaves an older verdict standing.
 */
export function gradePassesFromReports(
  reports: readonly { id: string; json: ReportJson }[],
  now: number,
  maxAgeDays: number = REVIEW_RULE.gradePassMaxAgeDays,
): Map<string, GradePassRecord> {
  const out = new Map<string, GradePassRecord>();
  const runs = reports
    .map((r) => ({ id: r.json.run?.id ?? r.id, at: Date.parse(r.json.run?.startedAt ?? '') || 0, cat: r.json.run?.category ?? 'esports', subjects: r.json.subjects ?? [] }))
    .filter((r) => r.at > 0 && now - r.at <= maxAgeDays * 86_400_000)
    .sort((a, b) => b.at - a.at);
  for (const r of runs) {
    for (const s of r.subjects) {
      const gp = s.gradePass;
      if (!s.wallet || !gp || typeof gp.ok !== 'boolean') continue;
      const key = `${s.wallet.toLowerCase()}:${r.cat}`;
      if (!out.has(key)) out.set(key, { ok: gp.ok, reason: gp.reason ?? '', runId: r.id, at: r.at });
    }
  }
  return out;
}

/** Where the weekly review writes, from the bot's working directory (apps/bot), as registry.ts. */
const REVIEWS_DIR = join(process.cwd(), '..', '..', 'docs', 'reviews');
/** The bar is read on every dashboard push and live approval: reread the reports at most this often. */
const RELOAD_MS = 60_000;
let cache: { at: number; dir: string; sig: string; map: Map<string, GradePassRecord> } | null = null;

/** The reports' grade passes, cached for a minute and re-read when a report is added or rewritten. */
export function loadGradePasses(dir = REVIEWS_DIR, now = Date.now()): Map<string, GradePassRecord> {
  if (cache && cache.dir === dir && now - cache.at < RELOAD_MS) return cache.map;
  let files: { id: string; file: string; mtime: number }[] = [];
  try {
    if (existsSync(dir)) {
      files = readdirSync(dir)
        .filter((f) => /^\d{4}-\d{2}-\d{2}(?:_\d{4})?(?:_sports)?\.json$/.test(f))
        .map((f) => ({ id: f.slice(0, -5), file: join(dir, f), mtime: statSync(join(dir, f)).mtimeMs }));
    }
  } catch {
    files = [];
  }
  const sig = files.map((f) => `${f.id}@${f.mtime}`).sort().join('|');
  if (cache && cache.dir === dir && cache.sig === sig) {
    cache.at = now;
    return cache.map;
  }
  // Only reports young enough to matter are parsed (each is up to a few MB).
  const young = files.filter((f) => now - f.mtime <= (REVIEW_RULE.gradePassMaxAgeDays + 1) * 86_400_000);
  const reports: { id: string; json: ReportJson }[] = [];
  for (const f of young) {
    try {
      reports.push({ id: f.id, json: JSON.parse(readFileSync(f.file, 'utf8')) as ReportJson });
    } catch {
      // A report being written, or a broken one: no verdict from it.
    }
  }
  const map = gradePassesFromReports(reports, now);
  cache = { at: now, dir, sig, map };
  return map;
}

/** The lookup the bot uses by default: the reports in docs/reviews. */
export const reportGradeLookup: GradeLookup = (wallet, category) => loadGradePasses().get(`${wallet.toLowerCase()}:${category}`);

/** A lookup that never finds a pass: the paper bar alone, as before 2026-11-19 (tests, scripts). */
export const noGradeLookup: GradeLookup = () => undefined;
