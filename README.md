# poly-bot

Tracks a set of Polymarket wallets, filters their activity down to **esports**, and posts each
position change to a Telegram channel — flagging when **two or more tracked wallets take the same
side of the same outcome** inside a configurable window.

```
🟢 BUY · League of Legends

LCK 2026 Season Winner
Will Gen.G win the LCK 2026 season playoffs?

Outcome:   Yes
Shares:    1,200
Avg price: 42.1¢
Notional:  $505

Trader: Whale-1
0xa92b85c61c7e930d436a002c56c2a63b60a5a4dc

📈 Market  ·  👤 Profile  ·  🔗 Tx
2026-08-11 16:54 GMT-3 · 7 fills merged

━━━━━━━━━━━━━━━━━━━━
🔥 2 TARGETS ON THE SAME SIDE (within 60m)

• Whale-1 — 1,200 sh @ 42.1¢ ($505)  ← this trade
• Whale-2 —   850 sh @ 44.0¢ ($374)  2m ago

Combined: 2,050 sh · $879
```

## Credentials

Only Telegram needs credentials. **All Polymarket data used here is public and unauthenticated** —
no API key, no signing, and the bot never needs a private key because it only reads.

| Variable | Where to get it |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | [@BotFather](https://t.me/BotFather) → `/newbot` |
| `TELEGRAM_CHAT_ID` | `-100…` for a private channel (add the bot as **admin**), `@name` for a public one |
| `TARGET_WALLETS` | The wallets you want to follow — see the warning below |

> **Use the proxy wallet, not the EOA.** Copy the address out of the trader's profile URL
> `https://polymarket.com/profile/0x…`. Polymarket routes trades through a per-user proxy contract,
> and the data API keys off that address — a signer/EOA address returns zero trades with no error.
> `npm run check:wallets` catches this immediately.

## Setup

```bash
npm install
cp .env.example .env      # then edit .env
npm run check:wallets     # confirms each address has trade history + esports activity
npm run check:telegram    # confirms the bot can post, and sends a sample alert
npm run build
npm start
```

`npm run selftest` exercises fill merging, consensus matching and the banner de-duplication
offline — no network, no Telegram. Run it after changing any of that logic.

`npm run check:wallets` is worth reading closely: as well as catching a wrong address, it reports
what share of each wallet's recent activity is actually esports, so you find out up front if a
target is going to be quiet under `ESPORTS_ONLY=true`.

For development: `npm run dev` (watch mode). To see alerts on the console instead of Telegram,
set `DRY_RUN=true`.

## How it works

```
poll data-api /trades?user=…      every POLL_INTERVAL_MS, per wallet
        ↓
skip trades already in SQLite     dedup by a hash of the fill
        ↓
resolve event → gamma /events     cached; keeps the esports verdict
        ↓
drop non-esports                  ESPORTS_ONLY, matched on the `esports` tag
        ↓
merge fills                       AGGREGATION_WINDOW_MS debounce
        ↓
drop dust                         MIN_TRADE_USD, applied to the merged total
        ↓
record + look for peers           same conditionId + outcomeIndex + side
        ↓
send to Telegram                  rate-limited queue
```

Four decisions in there are worth knowing about, because they are what separate this from a naive
polling script:

**Fills are merged before alerting.** One Polymarket order fills against every resting order it
crosses, so a single "open a position" action produces 10–40 rows in the trades feed at slightly
different prices. Alerting per row would mean dozens of messages for one decision. Fills for the
same wallet + outcome + side are buffered and released only after `AGGREGATION_WINDOW_MS` passes
with no new fill, then reported once with a size-weighted average price and a `7 fills merged` note.

**`MIN_TRADE_USD` is applied after merging,** not per fill — otherwise a large order that happened
to fill in small pieces would be filtered away piece by piece.

**Maker fills are included.** The trades endpoint defaults to taker-only, which hides every resting
limit order that got hit — i.e. exactly how large accounts usually build a position. The client
passes `takerOnly=false`.

**Trades are marked "seen" only when their group is alerted,** inside the same SQLite transaction
that records the activity. If the process dies with fills still buffered, the next boot re-reads
them and rebuilds the group instead of silently losing the alert.

### Esports filtering

A market counts as esports when its Polymarket **event** carries the `esports` tag (id 64). This is
Polymarket's own categorisation rather than keyword matching on titles, so it does not misfire on
markets that merely mention a team name. Events also carry a discipline tag (`lol`, `cs2`, `dota`,
`valorant`, …) which becomes the badge on the alert.

Widen or narrow the net with `ESPORTS_TAG_SLUGS`, or set `ESPORTS_ONLY=false` to track everything.

### Consensus detection

When a position event is emitted, the bot looks for **other tracked wallets on the same
`conditionId` + `outcomeIndex` + `side`** within `OVERLAP_WINDOW_MS` (default 1h).

Matching on outcome *and* side means "both bought Gen.G to win" is agreement, while "one bought
Gen.G, one bought T1" is not — those are different outcomes on the same event. To treat any
same-event activity as a match instead, see the note in [src/overlap.ts](src/overlap.ts).

The full roster banner is posted **once per distinct set of wallets**. If the same group keeps
adding, later alerts get a one-line `👥 Same side as …` note instead of reposting the roster. A
*new* wallet joining changes the set, so it fires a fresh banner.

## Configuration

Every value lives in `.env`; [.env.example](.env.example) documents each one. The ones you are most
likely to tune:

| Variable | Default | Notes |
| --- | --- | --- |
| `POLL_INTERVAL_MS` | `10000` | Detection latency. Below ~5s you are mostly polling for nothing. |
| `MIN_TRADE_USD` | `50` | Raise it if the channel is noisy. |
| `AGGREGATION_WINDOW_MS` | `45000` | Higher merges more aggressively but delays alerts. |
| `OVERLAP_WINDOW_MS` | `3600000` | 1h. Raise to catch slower accumulation. |
| `ESPORTS_ONLY` | `true` | `false` tracks every market. |
| `TRACK_SELLS` | `true` | `false` for entries only. |
| `BACKFILL_ON_START` | `false` | `true` replays recent history as alerts — testing only. |
| `MAX_TRADE_AGE_MS` | `21600000` | 6h ceiling on how old an alertable trade may be. |
| `TIMEZONE` | `America/Sao_Paulo` | IANA zone for all displayed timestamps. |

### Timezone

Alerts and log lines are stamped in `TIMEZONE`, defaulting to `America/Sao_Paulo` (UTC−3). Brazil
abolished DST in 2019, so that offset holds year-round — but the zone suffix is derived per
timestamp rather than fixed at startup, so zones that *do* observe DST stay correct across the
changeover. Set `TIMEZONE_LABEL=BRT` to show a name instead of the default `GMT-3`.

This is display only. Everything internal — deduplication, the merge window, the consensus window —
compares unix milliseconds, so changing the zone cannot affect behaviour. An unrecognised zone is
rejected at startup rather than silently falling back to UTC.

Other Brazilian zones: `America/Manaus` (UTC−4), `America/Rio_Branco` (UTC−5),
`America/Noronha` (UTC−2).

### Why old trades never get alerted

Two independent guards, because this went wrong once already:

1. **A tracking watermark.** The first time the bot starts it records the timestamp in
   `meta.tracking_since_ms` and never alerts on a trade older than that. It is written *before* any
   network call, so it holds even if every API request that follows fails.
2. **`MAX_TRADE_AGE_MS`.** Bounds catch-up after downtime. Without it, a bot that was off for three
   days would return and post three days of stale trades as if they were live.

The bot also marks existing history as seen on first run, but that sweep is only an optimisation —
it is the watermark that provides the guarantee. An earlier version relied on the sweep alone, and
when a single wallet's fetch failed, that wallet's page looked entirely new, the catch-up pager
walked back five pages, and 3.5 days of history went out as alerts. `npm run selftest` now covers
that case directly.

Upgrading an existing database is safe: it adopts its recorded bootstrap time as the watermark
rather than replaying everything since.

## Deployment

`data/poly-bot.db` holds all state — back it up if you care about consensus history across
reinstalls. Deleting it makes the bot re-bootstrap silently (no replayed alerts).

### Vercel (cron, not 24/7)

This repo includes a Vercel cron handler at `/api/cron` that runs **one poll cycle per
invocation** instead of the long-running loop. It is fine for light use, but polling is limited
to once per minute and fill merging only happens within a single invocation — for live tracking
prefer a VPS below.

1. Import the GitHub repo in Vercel.
2. Copy every variable from `.env.example` into **Project → Settings → Environment Variables**
   (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TARGET_WALLETS`, …). `.env` is not deployed.
3. Optionally set `CRON_SECRET` — Vercel attaches it to scheduled cron requests automatically.
4. Deploy. The root URL serves a static page; `/api/health` returns JSON status.

On Vercel the SQLite database defaults to `/tmp/poly-bot.db` (the only writable path). It
survives warm invocations but can reset on cold starts — use a VPS if you need durable state.

### VPS / pm2 (recommended)

With pm2:

```bash
npm run build
pm2 start dist/index.js --name poly-bot --time
pm2 save
```

With systemd, the process handles `SIGTERM` gracefully — it flushes buffered fills and drains the
Telegram queue before exiting.

## Limitations

- **Polling, not streaming.** Detection lags a trade by up to `POLL_INTERVAL_MS` plus the merge
  window. Polymarket's user WebSocket only authenticates for your *own* account, so third-party
  tracking is either polling or reading `OrderFilled` events off Polygon directly. If you need
  sub-second latency, the on-chain route is the upgrade path.
- **Position events, not net positions.** The bot reports what changed. It does not reconcile
  against `/positions`, so it will not tell you a wallet's current total exposure.
- **A `SELL` is a reduction, not a short.** On Polymarket, shorting an outcome means buying the
  opposing one, which shows up as its own `BUY`.
