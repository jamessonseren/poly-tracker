/** PM2 process file — start with: npx pm2 start ecosystem.config.cjs */
module.exports = {
  apps: [
    {
      name: 'poly-bot',
      script: 'dist/index.js',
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
