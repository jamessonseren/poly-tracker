/**
 * Start a process that outlives this one - a pm2 restart included.
 *
 * `detached: true` is not enough on Windows: pm2 stops an app with
 * `taskkill /T`, which walks parent ids and kills every descendant. On
 * 2026-11-03 the dashboard's "run review now" (started 17:46 JST) died with
 * the bot's 18:00 restart, 14 minutes in, and wrote no report. So the bot
 * starts a launcher that starts the real process and exits at once: the
 * process's parent is then gone, and no tree walk from the bot reaches it.
 */
import { type ChildProcess, spawn } from 'node:child_process';

const ENV_KEY = 'POLY_ORPHAN_CMD';

/** The launcher, run with `node -e`. The command travels in the environment, not argv. */
export const LAUNCHER = `
const { spawn } = require('node:child_process');
const [cmd, ...args] = JSON.parse(process.env.${ENV_KEY});
delete process.env.${ENV_KEY};
const c = spawn(cmd, args, { detached: true, stdio: 'inherit', windowsHide: true });
c.on('error', (e) => { console.error('launch failed:', e.message); process.exit(1); });
c.on('spawn', () => { console.log('launched pid ' + c.pid); c.unref(); process.exit(0); });
`;

export function spawnOrphan(
  cmd: string,
  args: string[],
  opts: { cwd: string; stdout: number | 'ignore'; env?: NodeJS.ProcessEnv },
): ChildProcess {
  const launcher = spawn(process.execPath, ['-e', LAUNCHER], {
    cwd: opts.cwd,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', opts.stdout, opts.stdout],
    env: { ...(opts.env ?? process.env), [ENV_KEY]: JSON.stringify([cmd, ...args]) },
  });
  launcher.unref();
  return launcher;
}
