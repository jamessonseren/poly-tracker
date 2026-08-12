import type { VercelRequest, VercelResponse } from '@vercel/node';
import { formatRunOnceError, runOnce } from '../dist/run-once.js';

function isAuthorized(req: VercelRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return true;

  const auth = req.headers.authorization;
  return auth === `Bearer ${secret}`;
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    res.status(405).json({ ok: false, detail: 'Method not allowed' });
    return;
  }

  if (!isAuthorized(req)) {
    res.status(401).json({ ok: false, detail: 'Unauthorized' });
    return;
  }

  try {
    const result = await runOnce();
    res.status(result.ok ? 200 : 500).json(result);
  } catch (err) {
    const result = formatRunOnceError(err);
    res.status(500).json(result);
  }
}
