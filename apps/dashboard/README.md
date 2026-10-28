# poly-bot dashboard

Read-only view of every copy bot: equity, total and daily P&L, open positions
and recent trades. Deploys to Vercel.

## How the data gets here

```
VPS (bot)  ──POST /api/ingest──▶  Vercel  ──▶  Neon Postgres  ──▶  pages
           every 2 min, bearer token
```

**Outbound only.** The dashboard never connects to the trading host, so the VPS
needs no public URL, no open port and no TLS certificate, and this works from
behind NAT. The bot swallows every reporting failure after a warning — a
dashboard that is down, slow or misconfigured can never delay a copy decision.

Ingest is idempotent: bot state is replaced, the daily series and trades are
upserted by key. A retry after a network failure changes nothing, and a late
settlement repairs the day it belongs to.

## Login (Telegram OTP)

There is no registration page. Sign-in is username + password, then an
**8-letter code** sent to Telegram (includes IP and device). Sessions last
**36 hours** (`AUTH_SESSION_HOURS`).

Seed user (created on first auth use): `rio` / `rio123!@#`

Set in `apps/dashboard/.env` (copy Telegram lines from the bot `.env`):

```
TELEGRAM_BOT_TOKEN=…
TELEGRAM_CHAT_ID=…          # fallback
TELEGRAM_ADMIN_IDS=123456   # preferred — OTP is DMed here
SESSION_SECRET=<long random>
```

`/api/ingest` stays open for the bot (bearer `DASHBOARD_SECRET`). Everything
else requires a session cookie.

## Local (this PC)

The bot keeps its trading ledger in **SQLite** (`apps/bot/data/poly-bot.db`).
The dashboard needs **Postgres**. On this machine the installed Postgres
services currently refuse TCP clients, so local mode uses **PGlite** (embedded
Postgres files under `apps/dashboard/data/`).

```bash
cd apps/dashboard
cp .env.example .env   # DATABASE_URL=pglite:./data/dashboard
# set DASHBOARD_SECRET to match apps/bot/.env
npm install
npm run build
```

Run under PM2 from the repo root (same as the bot):

```bash
npx pm2 start ecosystem.config.cjs --only poly-dashboard
npx pm2 save
```

Or `npm run dev` for a one-off Next.js process. UI: http://localhost:3500

Point the bot at it (`apps/bot/.env`):

```
DASHBOARD_URL=http://localhost:3500
DASHBOARD_SECRET=<same secret>
```

Then `npx pm2 restart poly-bot`. The first snapshot creates tables and fills them.
After dashboard code changes: `npm run build` in `apps/dashboard`, then `npx pm2 restart poly-dashboard`.

To use a normal Postgres URL instead: `DATABASE_URL=postgresql://…` (driver
`pg`). Neon URLs (`*.neon.tech`) still use the Neon HTTP driver for Vercel.

## Deploy

1. **Create the Vercel project** pointing at this repo, with the root directory
   set to `apps/dashboard`.

2. **Add a Postgres store** (Storage → Create → Postgres/Neon). Vercel injects
   `DATABASE_URL` automatically. Tables are created on the first request, so
   there is no migration step.

3. **Set a shared secret** in the Vercel project's environment variables:

   ```
   DASHBOARD_SECRET=<a long random string>
   ```

4. **Point the bot at it** — in `apps/bot/.env` on the VPS:

   ```
   DASHBOARD_URL=https://your-app.vercel.app
   DASHBOARD_SECRET=<the same string>
   ```

   Restart the bot. The first snapshot arrives within two minutes; until then
   the overview page tells you exactly what is missing.

## Push notifications (optional)

Skip this and everything else still works — the toggle simply does not render.

```bash
npx web-push generate-vapid-keys
```

Then in Vercel's environment variables:

```
NEXT_PUBLIC_VAPID_PUBLIC_KEY=<public key>
VAPID_PRIVATE_KEY=<private key>
VAPID_SUBJECT=mailto:you@example.com
```

Open the dashboard and press **Alerts off** to subscribe.

Notifications are deliberately quiet: only **live money filling** and **failed
orders** raise one. A dozen paper bots filling all evening is not news, and a
dashboard you have muted is worse than one that never buzzed. A burst of events
collapses into a single notification rather than one per trade.

## Pages

| route | what it answers |
|---|---|
| `/` | How is everything doing? Live vs paper P&L, today's realised, daily bars, one row per bot |
| `/bots/[id]` | How is *this* bot doing? Equity, ROI, max drawdown, 30-day edge on turnover, open positions, config, trades |
| `/trades` | What has happened recently, across all bots, failures included |
| `/pipeline` | What is the automation doing, and what needs me? Live bots and the kill switch, Telegram confirmations waiting, the weekly review's proposals, promotion candidates, paper bot controls, and the history of every request |

The `/wallets` screening page was removed on 2026-10-28: its grades were a fee-free,
flat-1¢-slippage snapshot from 2026-10-11. The weekly review (`docs/reviews/`, shown on
`/pipeline`) grades wallets every Monday with fees and measured copy slippage.

## Local development

```bash
cp .env.example .env.local     # paste a Neon connection string
npm run dash:dev               # from the repo root → http://localhost:3500
```

To exercise ingest without the bot running:

```bash
curl -X POST http://localhost:3500/api/ingest \
  -H 'authorization: Bearer <DASHBOARD_SECRET>' \
  -H 'content-type: application/json' \
  -d '{"at":1756400000000,"timezone":"Asia/Tokyo","bots":[],"trades":[]}'
```

## A note on days

Both the bot and the dashboard use **Asia/Tokyo (JST)**. The bot buckets its
daily series in that zone before sending; the dashboard pads charts with the
same calendar days. An evening of fixtures otherwise splits across two dates
for anyone not on GMT — which is exactly when the numbers get looked at.
