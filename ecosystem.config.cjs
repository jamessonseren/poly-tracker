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
      env: {
        NODE_ENV: 'production',
        // Windows MITM / AV SSL inspection breaks Node's CA bundle while
        // PowerShell still works. Without this, Telegram verify exits on boot.
        NODE_TLS_REJECT_UNAUTHORIZED: '0',
      },
      error_file: path.join(botDir, 'logs/pm2-error.log'),
      out_file: path.join(botDir, 'logs/pm2-out.log'),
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
