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
drop dust / overpriced buys       MIN_TRADE_USD and MAX_BUY_PRICE, on the merged total
        ↓
record + look for peers           tier 1: same market · tier 2: same team, same match
        ↓
read live position                cumulative size/cost on adds; remaining + P&L on sells
        ↓
on a SELL, who else still holds   live positions across every tracked wallet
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

When a position event is emitted, the bot looks for other tracked wallets on the same side within
`OVERLAP_WINDOW_MS` (default 1h), in two tiers:

**Tier 1 — same market.** Same `conditionId` + `outcomeIndex` + `side`. "Both bought Gen.G to win."
This is the strong signal and drives the `🔥 N TARGETS ON THE SAME SIDE` banner.

**Tier 2 — same team, different market** (`CONSENSUS_SCOPE=event`, the default). One esports match
is listed as **~20 separate markets** — Map 1 Winner, Map 2 Winner, series, map handicaps, round
handicaps, totals. A real example, `cs2-fal2-ast10-2026-08-13`, carries 20 markets of which 9 have
`Astralis` as an outcome. Two targets can hold the identical directional view and never share a
`conditionId`. Tier 2 catches that and reports which market each took.

Tier 2 deliberately **ignores generic outcome names** (`Yes`, `No`, `Over`, `Under`, `Draw`). Those
repeat across unrelated markets in the same event, and on a neg-risk event like "LCK Season Winner"
every contender is its own Yes/No market — so matching on `Yes` would report two targets backing
*opposite teams* as agreement. Only named outcomes (team names) match across markets. Set
`CONSENSUS_SCOPE=market` to switch tier 2 off entirely.

Opposite outcomes never match in either tier: "one bought Gen.G, one bought T1" have different
`outcomeIndex` values *and* different outcome names.

The roster banner is posted **once per distinct set of wallets**. If the same group keeps adding,
later alerts get a one-line `👥 Same side as …` note instead of reposting the roster. A *new* wallet
joining changes the set, so it fires a fresh banner.

### Alert layout

Every trade alert follows the same template:

1. **Header** — BUY/SELL · ADD #N (scale-ins) · game type
2. **Market** — event title + market question
3. **This trade** — Outcome / Shares / Avg price / Notional
4. **Total** — only when there are several orders (or a live holding larger than this trade)
5. **Trader** — alias + full address
6. **Links** — Market · Profile · Tx
7. **Date** — timestamp · fills merged
8. **Same-side block** — when 2+ targets overlap (within the consensus window)

### Repeat buys (scaling in)

The fill aggregator merges the burst of fills from a *single order*, but a target that adds again an
hour later places a new order — so that is a second alert, correctly. What each alert would
otherwise miss is the total: reported in isolation, three separate adds look like three small
positions rather than one large one.

So every buy after the first restates the whole position:

```
🟢 BUY · ADD #3 · CS2

Outcome:   Astralis
Shares:    1,200
Avg price: 42.1¢
Notional:  $505.20

━━━━━━━━━━━━━━━━━━━━
Total(3): 3,400sh * 39.8¢ = $1,353
━━━━━━━━━━━━━━━━━━━━
```

The totals come from the **live positions API**, not from summing observed trades, so they include
anything the wallet bought before tracking started — a target already holding 5,000 shares who adds
1,000 shows 6,000, not 1,000. The `ADD #n` counter is the bot's own observation count.

A first-ever buy shows no total bar, since it would just repeat the trade. If the positions lookup
fails, the alert falls back to summed tracked buys in the same Total(N) format.

### Sells

Sells use the same template (red SELL header). The total bar appears when the bot has seen several
sell orders on that outcome; otherwise the alert is just this trade + links + date, plus any
same-side overlap block.

## Configuration

Every value lives in `.env`; [.env.example](.env.example) documents each one. The ones you are most
likely to tune:

| Variable | Default | Notes |
| --- | --- | --- |
| `POLL_INTERVAL_MS` | `10000` | Detection latency. Below ~5s you are mostly polling for nothing. |
| `MIN_TRADE_USD` | `50` | Raise it if the channel is noisy. |
| `MAX_BUY_PRICE` | `0.95` | Ignore BUYs above this price. Sells are exempt. `1` disables. |
| `CONSENSUS_SCOPE` | `event` | `market` = exact market only; `event` = also match a team across the match. |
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

Three independent guards, because this went wrong twice already:

1. **A global tracking watermark.** The first time the bot starts it records the timestamp in
   `meta.tracking_since_ms` and never alerts on a trade older than that. It is written *before* any
   network call, so it holds even if every API request that follows fails.
2. **A per-wallet watermark.** Each address gets its own row in `wallet_state` recording when it
   joined the watchlist. See below — this is the one that makes adding a wallet safe.
3. **`MAX_TRADE_AGE_MS`.** Bounds catch-up after downtime. Without it, a bot that was off for three
   days would return and post three days of stale trades as if they were live.

### Adding a wallet to a running bot

Just add it to `TARGET_WALLETS` and restart. On every start the bot compares the configured
addresses against `wallet_state`, and for any it has not seen before it marks their existing
history as seen and starts tracking them from that moment. No flood, no alerts for what they did
before you added them.

This used to be broken. Bootstrap was guarded by a single global flag, so once *any* first run had
happened it never ran again — a wallet added later had no history suppressed, its entire recent
feed looked new, and up to `MAX_TRADE_AGE_MS` of it went out at once. In practice that meant ~45
alerts covering 5.7 hours, arriving in one block, every time an address was added.

Removing a wallet is also safe: its `wallet_state` row is left alone, so putting it back later
resumes from its original join time rather than replaying.

The bot also marks existing history as seen on first run, but that sweep is only an optimisation —
it is the watermark that provides the guarantee. An earlier version relied on the sweep alone, and
when a single wallet's fetch failed, that wallet's page looked entirely new, the catch-up pager
walked back five pages, and 3.5 days of history went out as alerts. `npm run selftest` now covers
that case directly.

Upgrading an existing database is safe: it adopts its recorded bootstrap time as the watermark
rather than replaying everything since.

## Deployment

The bot is a **long-running process** and it is **stateful**. `data/poly-bot.db` holds the
deduplication table, the tracking watermark, and the trade history that consensus compares
against.

> **The database must be on durable storage.** If it is wiped between runs, every start looks
> like a first run: the bot marks all existing history as seen so it does not flood the channel,
> polls, finds nothing new, and sends nothing. It fails *silently* — the process looks healthy and
> the channel stays empty. This rules out serverless/ephemeral filesystems; run it on a VPS or any
> host with a persistent disk.

### VPS with pm2

```bash
npm install
npm run build

pm2 start dist/index.js --name poly-bot --time
pm2 save
pm2 startup          # print the command that survives reboot, then run it

pm2 logs poly-bot    # follow
pm2 restart poly-bot # after changing .env or rebuilding
```

### VPS with systemd

`/etc/systemd/system/poly-bot.service`:

```ini
[Unit]
Description=Polymarket esports tracker
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/poly-bot
ExecStart=/usr/bin/node dist/index.js
Restart=always
RestartSec=10
User=poly
EnvironmentFile=/opt/poly-bot/.env

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now poly-bot
journalctl -u poly-bot -f
```

Either way the process handles `SIGTERM` gracefully — it flushes buffered fills and drains the
Telegram queue before exiting, so a restart does not swallow an in-progress order.

Back up `data/poly-bot.db` if you care about consensus history across reinstalls. Deleting it is
safe but resets the watermark to now and erases the trade history consensus needs.

### Run exactly one instance

Two bots pointed at the same Telegram channel send every alert twice, and nothing inside either
one can tell that is happening — they are separate processes with separate databases.

Against a shared database the bot now refuses to start: it keeps a heartbeat in `meta` and exits
with a clear message if another process is still refreshing it. That catches a double `pm2 start`
or a manual run alongside the service. It **cannot** catch a second deployment on another machine
with its own database, so that remains yours to avoid.

> **`.env` is gitignored, so `git pull` never updates it.** A server deployed a while ago keeps
> whatever `.env` it was given — old wallets, old aliases, old thresholds — while its code updates
> normally. The startup banner lists the wallets and settings actually loaded, which is the quickest
> way to tell which config a running instance is on.

Repeated restarts collapse the banner: the first start posts the full roster, and any start within
10 minutes of the previous one posts a one-line `🔄 poly-bot restarted — N starts in the last 10m`
instead. A crash loop then reads as a crash loop rather than as a wall of identical banners.

## Copy trading

A second, independent module that mirrors trades from a subset of the tracked wallets. It starts
**off** and in **paper mode**, and is toggled from Telegram.

### Why it doesn't use the alert path

The alert path takes ~11s: Polymarket indexes a trade ~4.5s after it happens, serves it through a
CDN, and the bot polls. For copying that is far too slow, so this module reads **Polygon directly**
and never touches the REST feed. Detection is block time, ~2s.

Two facts about that, both learned the hard way and both load-bearing:

**The exchange address in `@polymarket/clob-client` is stale.** `getContractConfig(137)` returns
`0x4bFb41d5…`; live trades never touch it. The real venue is `0xe111180000d2663c0091e4f400237545b87b996b`,
taken from the `tx.to` of an actual fill. Building against the documented address would have
produced a watcher that saw nothing, forever, with no error.

**`OrderFilled.side` describes the maker, not your target.** A wallet crossing the spread appears as
the *taker* across many logs, each carrying the maker's side. Copying without inverting that would
mirror every taker fill **backwards**. `toSignal()` handles it and the selftest pins it with values
decoded from a real trade.

### Gates

Every signal passes through these before an order exists. A blocked signal is recorded with its
reason, so a quiet module can always be explained.

| Gate | Effect |
| --- | --- |
| `COPY_EXIT_MODE=manual` | ignore sells |
| `MAX_BUY_PRICE` | skip if their fill was above it |
| esports filter | same tag check as the alerts |
| **entered before** | **one entry per outcome, ever — re-entry is never allowed** |
| `COPY_MAX_OPEN_POSITIONS` | cap concurrent positions |
| `COPY_DAILY_SPEND_LIMIT_USD` | hard daily stop |
| `COPY_MAX_SLIPPAGE_CENTS` | skip if the book moved past their price |

The "entered before" check is an **append-only ledger**, not a set of open positions — closing a
position does not make its outcome eligible again. The claim is an atomic insert, so two signals
racing in the same block cannot both open a position in one market.

Orders are **market FAK** (fill-and-kill) with a price cap of `their price + slippage allowance` —
never the raw book price, or a thin market fills you far above the signal you were copying. On a
market BUY the amount is in **dollars**, which is why `COPY_SIZE_USD=1` is valid despite the
5-share minimum on limit orders.

### Slippage is structural

You cannot get their price. Their order is *why* the price moved. Speed reduces the gap; it never
closes it. Paper mode records both their price and the price you would actually have paid, so
after a few days you can measure whether copying these particular wallets survives the spread —
that measurement is the point of running it.

### Paper mode

`COPY_PAPER=true` runs the full decision path and places nothing. It is not a dry run that
pretends — it keeps a real bankroll:

- `PAPER_START_BALANCE` (default $100) is debited by every entry and credited by every exit
- The balance persists across restarts, so a drawdown stays a drawdown
- When it runs out, copies stop: `paper balance exhausted ($0.50 left, need $1)`

**Open positions are marked at the best bid**, never the ask or the mid. A long can only be
realised by selling into a bid, so anything higher flatters the result. On a market with a 20¢ ask
and no bid, a fresh position shows −$1.05 the instant it opens — that is the spread, and it is real
the moment you need out. Marking at the ask would hide it.

### Trade log

`logs/paper.log` and `logs/real.log`. Separate files, never interleaved, so virtual results can
never be mistaken for real ones. Every balance-changing line carries the state *after* the action:

```
02:37 GMT-3 BUY  LGD Gaming  @ 68.0¢ $  1.00  1.47sh slip +0.0¢
  | bal $99.00 equity $99.99 real +$0.00 unreal -$0.01 pnl -$0.01 | Dota 2: LGD vs Xtreme (BO3)
02:53 GMT-3 SELL LGD Gaming  @ 79.0¢ $  0.99  1.25sh slip -1.0¢
  | bal $99.99 equity $99.99 real -$0.01 unreal +$0.00 pnl -$0.01 | EXIT 80.0¢ → 79.0¢ -$0.01
02:37 GMT-3 SKIP Ultra Kill? |  | paper balance exhausted ($0.50 left, need $1)
02:37 GMT-3 MARK | bal $97.00 equity $98.95 … pnl -$1.05 · 3 open · mark-to-market
```

Skips record their reason but no balance, so `grep BUY` gives a clean trade history. An hourly
`MARK` line records drift even when nothing trades.

### Settlement

Every 15 minutes the bot checks whether any held market has resolved, and books it: a winning
outcome pays **$1.00 a share**, a loser **$0.00**, a split whatever it settled at. That runs through
the same credit path as a normal exit, so realised P&L stays in one place.

Without this, a finished position sits marked at whatever the last bid was, forever — and the paper
run never produces the only number it exists to produce.

One API detail worth knowing, because it silently breaks this: gamma's `/markets` filter **defaults
to open markets** and returns zero rows for a settled one. `fetchResolution` passes `closed=true`
explicitly. Without it, every resolved position reads as unresolved and nothing is ever booked.
`outcomePrices` is also only meaningful once resolved — on a live market it holds current prices, so
it is read behind a `closed` + `umaResolutionStatus === 'resolved'` check.

> **Live mode:** settlement here is *accounting*. Real winnings must still be claimed on Polymarket —
> the USDC does not arrive until the position is redeemed. The Telegram alert says so.

### Exits (`COPY_EXIT_MODE=auto`)

When a copied wallet sells an outcome you hold, the position is closed **in full** — not
proportionally. At these sizes proportional is unachievable: a $1 entry is a few shares, and a
fraction of that lands under the exchange minimum, leaving dust that can never be closed. "They
started getting out" is the signal.

**Slippage does not block an exit.** On the way in, a worse price means a worse trade and skipping
costs nothing; on the way out, refusing to sell leaves you holding something you decided to leave.
Only a completely empty bid side stops it, because then there is nothing to sell into.

Exits free the position slot for `COPY_MAX_OPEN_POSITIONS`, but **never re-open the market for
entry** — `copy_entered` is append-only, so a completed round trip cannot be re-entered.

Note two accounting rules that follow from sells sharing a table with buys: the daily spend cap
counts `BUY` rows only (or a round trip would burn the budget twice), and the open-position count
excludes anything with a matching sell.

### Telegram control

Commands are restricted to `TELEGRAM_ADMIN_IDS` and the listener **refuses to run if that is
empty** — `/copy on` spends real money, and channel membership is a weaker claim than identity.

```
/copy on|off      mirror trades
/alerts on|off    notifications
/status           modules, spend today, open positions, fill stats
/kill             stop copy trading immediately
```

Both switches persist, so `/copy off` before a reboot stays off. Turning alerts off still records
activity, so consensus history stays intact and turning them back on is seamless.

## Notification latency

Where the delay between a trade and your Telegram message comes from:

| Stage | Typical | Notes |
| --- | --- | --- |
| Polymarket indexes the trade | ~4.5s | measured 1.5–7.5s. Hard floor for the REST API. |
| CDN cache | ≤5s | see below |
| Waiting for the next poll | ~5s | half of `POLL_INTERVAL_MS` |
| Fill merge debounce | 0s | skipped for the first alert — see `FAST_ALERTS` |
| Send | ~1.5s | Telegram |

Roughly **~11s** to the first notification.

### FAST_ALERTS — speed without extra messages

The merge debounce exists so one order does not become forty messages, but waiting it out delays
every alert by `AGGREGATION_WINDOW_MS`. Rather than trading one against the other, the alert is
posted as soon as a qualifying fill is seen and then **edited in place** as the rest of the order
arrives. Telegram edits do not re-notify, so the channel buzzes once.

The first version carries the fills seen so far and a `⏳ still filling…` marker. As more land, the
same message is rewritten with the growing size and blended price. When the order finally settles,
a last edit replaces it with the complete alert — order history, totals, consensus — and the marker
disappears.

Details that make it safe:

- **Filters run before the fast alert too**, so nothing below `MIN_TRADE_USD` or above
  `MAX_BUY_PRICE` reaches the channel early. A group under the threshold is simply announced later,
  if it grows past it.
- **Edits only fire when the numbers change**, so a quiet group costs no API calls.
- **A failed edit falls back to a new message** — a duplicate is better than a lost alert.
- Order history and consensus need the trade committed to the database, which only happens once it
  stops filling. That is why they appear in the final edit rather than the first post.

Set `FAST_ALERTS=false` to go back to a single message sent only when the order is complete.

**The CDN cache used to dominate everything else.** `data-api.polymarket.com/trades` is served
through Cloudflare with `Cache-Control: public, max-age=300`. Because the bot polled a fixed URL
per wallet, every request inside that window returned the same cached page — observed at
`age: 227`, i.e. nearly four minutes stale. Polling every 10s against a 5-minute cache learns
nothing 29 times out of 30.

`fetchTrades` now appends a cache-buster bucketed to 5s (`_=<Date.now()/5000>`), which turns those
requests into `cf-cache-status: MISS`. Bucketing rather than a raw timestamp means retries and
overlapping polls inside the same 5s window still share a cache key, so the origin is not hammered.
Measured side by side at the same instant: bucketed `MISS`, fixed URL `age=161s`.

Only `/trades` needs this. `/positions` is already `max-age=5`, and gamma `/events` is `max-age=300`
but caches event tags that never change — leave both alone.

Net effect: average detection went from roughly **3 minutes to ~45 seconds**, with the merge
debounce now the largest remaining term.

To go faster, lower `AGGREGATION_WINDOW_MS` — at the cost of one order sometimes arriving as two
alerts. Below about 5s of polling there is nothing left to win against a ~4.5s indexing lag; at that
point the only real improvement is reading `OrderFilled` events off Polygon directly, which trades a
large amount of complexity for another few seconds.

A long steady accumulation keeps resetting the debounce, so a group is force-released after
`AGGREGATION_WINDOW_MS × 3` regardless; later fills become the next alert.

## Limitations

- **Polling, not streaming.** Detection lags a trade by up to `POLL_INTERVAL_MS` plus the merge
  window. Polymarket's user WebSocket only authenticates for your *own* account, so third-party
  tracking is either polling or reading `OrderFilled` events off Polygon directly. If you need
  sub-second latency, the on-chain route is the upgrade path.
- **Position events, not net positions.** The bot reports what changed. It does not reconcile
  against `/positions`, so it will not tell you a wallet's current total exposure.
- **A `SELL` is a reduction, not a short.** On Polymarket, shorting an outcome means buying the
  opposing one, which shows up as its own `BUY`.
