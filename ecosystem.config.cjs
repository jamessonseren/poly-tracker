/**
 * PM2 process file — start from the repo root:
 *   npx pm2 start ecosystem.config.cjs
 *
 * Bot cwd is apps/bot so .env, ./data/poly-bot.db and ./logs resolve next to
 * the bot package. Dashboard cwd is apps/dashboard (Next.js + PGlite/.env).
 */
const path = require('path');

const botDir = path.join(__dirname, 'apps/bot');
const dashDir = path.join(__dirname, 'apps/dashboard');

module.exports = {
  apps: [
    {
      name: 'poly-bot',
      script: 'dist/index.js',
      cwd: botDir,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_restarts: 20,
      min_uptime: '10s',
      exp_backoff_restart_delay: 1000,
      watch: false,
      time: true,
      // Trust the Windows certificate store as well as Node's bundle. Antivirus
      // SSL inspection (a local root CA) once broke Node's bundle while
      // PowerShell still worked, and Telegram verify exited on boot. The fix
      // was NODE_TLS_REJECT_UNAUTHORIZED=0, which switched certificate checks
      // off for every request - order placement and the private key's API
      // calls included. Removed 2026-10-28: all hosts verified with the
      // default bundle and with --use-system-ca.
      node_args: ['--use-system-ca'],
      env: {
        NODE_ENV: 'production',
      },
      error_file: path.join(botDir, 'logs/pm2-error.log'),
      out_file: path.join(botDir, 'logs/pm2-out.log'),
      merge_logs: true,
    },
    {
      // The weekly review (src/scripts/weekly-review.ts): grades and compares; with
      // --apply it queues its PAPER actions for the running bot (src/registry.ts).
      // Live is never touched - it needs the user's approval. Mondays 01:00 host
      // time; pm2 also runs a cron app once on start, which --skip-if-done turns
      // into a no-op when that day's report already exists.
      name: 'poly-review',
      script: path.join(__dirname, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
      args: 'src/scripts/weekly-review.ts --apply --telegram --skip-if-done',
      cwd: botDir,
      instances: 1,
      exec_mode: 'fork',
      autorestart: false,
      cron_restart: '0 1 * * 1',
      watch: false,
      time: true,
      node_args: ['--use-system-ca'],
      error_file: path.join(botDir, 'logs/review-error.log'),
      out_file: path.join(botDir, 'logs/review-out.log'),
      merge_logs: true,
    },
    {
      // The daily encrypted backup (src/scripts/backup.ts, docs/BACKUP.md):
      // 03:30 host time, outside the Monday 01:00 review. pm2 also runs a cron
      // app once on start; that only adds one more backup, which the 7-day
      // retention thins like any other. --telegram reports a failure or a
      // missing part, never a success.
      name: 'poly-backup',
      script: path.join(__dirname, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
      args: 'src/scripts/backup.ts --telegram',
      cwd: botDir,
      instances: 1,
      exec_mode: 'fork',
      autorestart: false,
      cron_restart: '30 3 * * *',
      watch: false,
      time: true,
      node_args: ['--use-system-ca'],
      error_file: path.join(botDir, 'logs/backup-error.log'),
      out_file: path.join(botDir, 'logs/backup-out.log'),
      merge_logs: true,
    },
    {
      name: 'poly-dashboard',
      // Production Next server (run `npm run build` in apps/dashboard first).
      // Next is hoisted to the workspace root node_modules.
      script: path.join(__dirname, 'node_modules', 'next', 'dist', 'bin', 'next'),
      args: 'start -p 3500',
      cwd: dashDir,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_restarts: 20,
      min_uptime: '10s',
      exp_backoff_restart_delay: 1000,
      watch: false,
      time: true,
      env: {
        NODE_ENV: 'production',
        PORT: '3500',
      },
      error_file: path.join(dashDir, 'logs/pm2-error.log'),
      out_file: path.join(dashDir, 'logs/pm2-out.log'),
      merge_logs: true,
    },
  ],
};
