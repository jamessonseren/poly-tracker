/**
 * Atomic file replace that survives Windows antivirus locks.
 *
 * write-to-.tmp then rename is the usual pattern, but on Windows `rename`
 * throws EPERM when Defender (or another reader) briefly holds the .tmp or
 * the existing destination. The sports review of 2026-11-12 died mid-grade
 * on exactly that. Retry, then unlink-and-rename, then copy-over as last resort.
 */
import { copyFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';

function sleepSync(ms: number): void {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    /* no sync sleep in node; AV usually releases in tens of ms */
  }
}

/** Move `tmp` onto `dest`, replacing any existing file. */
export function renameReplace(tmp: string, dest: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, dest);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EPERM' && code !== 'EACCES') throw err;
      if (attempt < 8) {
        sleepSync(25 * (attempt + 1));
        continue;
      }
      try {
        unlinkSync(dest);
      } catch {
        /* no dest yet */
      }
      try {
        renameSync(tmp, dest);
        return;
      } catch (err2) {
        const code2 = (err2 as NodeJS.ErrnoException)?.code;
        if (code2 !== 'EPERM' && code2 !== 'EACCES') throw err2;
        // Dest still locked: overwrite in place, then drop the tmp.
        copyFileSync(tmp, dest);
        try {
          unlinkSync(tmp);
        } catch {
          /* left for a later run to clean */
        }
        return;
      }
    }
  }
}

/** Write `data` to `file` via a sibling `.tmp`, so a crash mid-write leaves the old file. */
export function writeFileAtomic(file: string, data: string | Buffer): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, data);
  renameReplace(tmp, file);
}
