import type { VercelRequest, VercelResponse } from '@vercel/node';

export default function handler(_req: VercelRequest, res: VercelResponse): void {
  res.status(200).json({
    ok: true,
    service: 'poly-bot',
    mode: process.env.VERCEL ? 'vercel-cron' : 'local',
    hint: 'Wallet polling runs on /api/cron (Vercel cron schedule). For 24/7 polling use pm2 or a VPS — see README.',
  });
}
