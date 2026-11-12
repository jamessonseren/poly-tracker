/**
 * A step's progress for the weekly review's bar on the dashboard.
 *
 * The review runs each step as a child script and, until 2026-11-04, knew
 * only when a step ended: the candidate grading is one call of ~50 min per
 * latency, so the dashboard could show nothing but "running since". The review
 * now hands each child REVIEW_PROGRESS_FILE and reads it while the child works;
 * a script run by hand has no file and writes nothing.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const FILE = process.env.REVIEW_PROGRESS_FILE;
/** Written at most this often - the review reads it every few seconds. */
const EVERY_MS = 2_000;
let lastAt = 0;

export function reportProgress(done: number, total: number, now = Date.now()): void {
  if (!FILE || (done < total && now - lastAt < EVERY_MS)) return;
  lastAt = now;
  try {
    writeFileSync(FILE, JSON.stringify({ done, total, at: now }));
  } catch {
    // The bar is a convenience: a failed write never fails the step.
  }
}

/** What a child last wrote, or null when it has written nothing readable yet. */
export function readProgress(file: string): { done: number; total: number } | null {
  try {
    const p = JSON.parse(readFileSync(file, 'utf8')) as { done?: unknown; total?: unknown };
    const done = Number(p.done);
    const total = Number(p.total);
    return Number.isFinite(done) && Number.isFinite(total) && total > 0 ? { done: Math.min(done, total), total } : null;
  } catch {
    return null;
  }
}
