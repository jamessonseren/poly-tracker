/**
 * PM2 process file — start with: npx pm2 start ecosystem.config.cjs
 *
 * `cwd` stays the REPO ROOT even though the code now lives in apps/bot. That is
 * deliberate: the bot resolves .env, ./data/poly-bot.db and ./logs relative to
 * the working directory, so pointing pm2 at apps/bot would silently create a
 * second, empty database beside the real one and start the whole history over.
 * Only the script path moved.
 */
module.exports = {
  apps: [
    {
      name: 'poly-bot',
      script: 'apps/bot/dist/index.js',
      cwd: __dirname,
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
      },
      // App already writes trade logs under ./logs; keep PM2 stdout/err there too.
      error_file: './logs/pm2-error.log',
      out_file: './logs/pm2-out.log',
      merge_logs: true,
    },
  ],
};
