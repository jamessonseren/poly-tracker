/**
 * PM2 process file — start from the repo root:
 *   npx pm2 start ecosystem.config.cjs
 *
 * cwd is apps/bot so .env, ./data/poly-bot.db and ./logs resolve next to the
 * bot package, not the monorepo root.
 */
const path = require('path');

const botDir = path.join(__dirname, 'apps/bot');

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
  ],
};
