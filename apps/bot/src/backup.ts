/**
 * Naming and retention for the daily backup (scripts/backup.ts, docs/BACKUP.md).
 *
 * One archive a day, named by its UTC minute, kept for BACKUP_KEEP_DAYS: the
 * default 7 always leaves a backup about 1, 3 and 7 days old. The same rule
 * thins the local folder and the GitHub releases, so both hold the same set.
 */

export const BACKUP_PREFIX = 'poly-backup-';
/** A GitHub release's tag: the archive's name without the extension. */
export const BACKUP_TAG_RE = /^poly-backup-(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})$/;
/**
 * A day's run lands a few seconds to minutes later than the day before, so
 * the backup made 7 days ago is just over 7 days old by then. Without the
 * grace it would be deleted at the run that should keep it as the 7-day copy.
 */
const GRACE_MS = 6 * 3_600_000;

/** poly-backup-2026-11-04_0330 for 03:30 UTC on 2026-11-04. */
export function backupStem(atMs: number): string {
  const d = new Date(atMs);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${BACKUP_PREFIX}${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}_${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
}

/** When a backup was made, from its file name or tag; null for anything else. */
export function backupTime(name: string): number | null {
  const m = BACKUP_TAG_RE.exec(name.replace(/\.7z$/, ''));
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}

/**
 * The backups to delete: older than keepDays (plus the grace). The newest one
 * is never deleted, so a host that stopped making backups for a while still
 * has its last one. Names that are not backups are left alone.
 */
export function expiredBackups(names: string[], nowMs: number, keepDays: number): string[] {
  const dated = names
    .map((name) => ({ name, at: backupTime(name) }))
    .filter((b): b is { name: string; at: number } => b.at !== null)
    .sort((a, b) => b.at - a.at);
  const cutoff = nowMs - keepDays * 86_400_000 - GRACE_MS;
  return dated.slice(1).filter((b) => b.at < cutoff).map((b) => b.name);
}
