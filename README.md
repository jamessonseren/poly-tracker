# poly-bot

Monorepo layout:

```
apps/bot/        trading bot — source, .env, data/, logs/
apps/dashboard/  read-only web dashboard (Vercel)
docs/            analysis notes and JSON exports
```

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
cp apps/bot/.env.example apps/bot/.env   # then edit apps/bot/.env
npm run check:wallets     # confirms each address has trade history + esports activity
npm run check:telegram    # confirms the bot can post, and sends a sample alert
npm run build
npm start
```

`npm run selftest` exercises fill merging, consensus matching and the banner de-duplication
offline — no network, no Telegram. Run it after changing any of that logic.

`npm run check:wallets` is worth reading closely: as well as catching a wrong address, it reports
what share of each wallet's recent activity is actually in scope, so you find out up front if a
target is going to be quiet under your `MARKET_SCOPE`.

For development: `npm run dev` (watch mode). To see alerts on the console instead of Telegram,
set `DRY_RUN=true`.

## How it works

```
poll data-api /trades?user=…      every POLL_INTERVAL_MS, per wallet
        ↓
skip trades already in SQLite     dedup by a hash of the fill
        ↓
resolve event → gamma /events     cached; keeps the sport / esport verdict
        ↓
drop out-of-scope markets         MARKET_SCOPE, matched on the event's tags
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

A traditional sport is recognised the same way, on the `sports` tag. Esports events carry `sports`
and `games` **as well as** their discipline, so the esports verdict wins outright — otherwise every
CS2 match would also count as a traditional sport and the two scopes would stop meaning anything.

`MARKET_SCOPE` picks which of those the bot acts on:

| Value | Acts on |
| --- | --- |
| `esports` | esports only — the old `ESPORTS_ONLY=true` |
| `sports` | traditional sport only |
| `both` | **default.** Sport and esports |
| `all` | every market, including politics and crypto |

Widen or narrow what counts with `ESPORTS_TAG_SLUGS` and `SPORTS_TAG_SLUGS`.

`ESPORTS_ONLY` is the old name for this setting and still works on its own (`true` → `esports`,
`false` → `all`), with a deprecation warning. Setting both it and `MARKET_SCOPE` is refused rather
than silently resolved.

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

Every value lives in `apps/bot/.env`; [apps/bot/.env.example](apps/bot/.env.example) documents each one. The ones you are most
likely to tune:

| Variable | Default | Notes |
| --- | --- | --- |
| `POLL_INTERVAL_MS` | `10000` | Detection latency. Below ~5s you are mostly polling for nothing. |
| `MIN_TRADE_USD` | `50` | Raise it if the channel is noisy. |
| `ALERT_MUTED_WALLETS` | *(empty)* | Targets whose alerts start silenced. See `/mute`. |
| `MAX_BUY_PRICE` | `0.95` | Ignore BUYs above this price. Sells are exempt. `1` disables. |
| `CONSENSUS_SCOPE` | `event` | `market` = exact market only; `event` = also match a team across the match. |
| `AGGREGATION_WINDOW_MS` | `45000` | Higher merges more aggressively but delays alerts. |
| `OVERLAP_WINDOW_MS` | `3600000` | 1h. Raise to catch slower accumulation. |
| `MARKET_SCOPE` | `both` | `esports` / `sports` / `both` / `all`. Replaces `ESPORTS_ONLY`. |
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

The bot is a **long-running process** and it is **stateful**. `apps/bot/data/poly-bot.db` holds the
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

pm2 start ecosystem.config.cjs
pm2 save
pm2 startup          # print the command that survives reboot, then run it

pm2 logs poly-bot    # follow
pm2 restart poly-bot # after changing apps/bot/.env or rebuilding
```

### VPS with systemd

`/etc/systemd/system/poly-bot.service`:

```ini
[Unit]
Description=Polymarket esports tracker
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/poly-bot/apps/bot
ExecStart=/usr/bin/node dist/index.js
Restart=always
RestartSec=10
User=poly
EnvironmentFile=/opt/poly-bot/apps/bot/.env

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now poly-bot
journalctl -u poly-bot -f
```

Either way the process handles `SIGTERM` gracefully — it flushes buffered fills and drains the
Telegram queue before exiting, so a restart does not swallow an in-progress order.

Back up `apps/bot/data/poly-bot.db` if you care about consensus history across reinstalls. Deleting it is
safe but resets the watermark to now and erases the trade history consensus needs.

### Run exactly one instance

Two bots pointed at the same Telegram channel send every alert twice, and nothing inside either
one can tell that is happening — they are separate processes with separate databases.

Against a shared database the bot now refuses to start: it keeps a heartbeat in `meta` and exits
with a clear message if another process is still refreshing it. That catches a double `pm2 start`
or a manual run alongside the service. It **cannot** catch a second deployment on another machine
with its own database, so that remains yours to avoid.

> **`apps/bot/.env` is gitignored, so `git pull` never updates it.** A server deployed a while ago keeps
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

### The feed can die quietly, so it is watched

A public RPC load-balances across nodes and `eth_getFilterChanges` filters are node-local, so
subscriptions get dropped — observed 15 times in a single session as `filter not found`. Logging that
and carrying on leaves a subscription that never recovers.

**This is the module's worst failure mode**, because a blind copy module is indistinguishable from a
quiet one: no positions, no errors, no alerts. The process looks perfectly healthy and simply stops
trading, and nothing else in the system would ever notice.

Three things address it:

- **Three errors in a row rebuild the subscription**, after a short backoff so a dead RPC is not
  hammered.
- **Liveness is proven independently**, by reading the block number every 60s. Silence is deliberately
  *not* the test — a quiet hour on a quiet market produces no logs and is perfectly healthy. What is
  tested is whether the RPC still answers at all.
- **Going blind is announced to Telegram** (`🔌 COPY FEED DOWN`) once per transition, with a matching
  notice when it recovers.
- **The endpoint is verified before it is trusted.** The exchange contract exists only on Polygon, so
  an RPC for any other chain subscribes cleanly, polls happily and returns nothing — forever, with no
  error. The watchdog cannot catch that one: the RPC *is* responding. So the chain id is checked at
  startup and a mismatch refuses the module outright, naming the chain it found. An *unreachable* RPC
  is treated differently and still starts, because that is transient and the watchdog already covers
  it. This is not hypothetical — an `eth-mainnet` URL ran for 35 minutes looking perfectly healthy.

A `wss://` endpoint avoids the filter problem entirely and is worth the upgrade; the module warns at
startup when it is polling over http.

### Logs are handled exactly once

A reorg re-emits logs and a resubscribe replays a block, so delivery is not exactly-once. Every fill
folds into the copied wallet's book, and a double-counted buy inflates the denominator an exit is
measured against — which makes a genuine exit look like noise and get ignored, the exact failure the
noise threshold exists to prevent, arriving from the other side. `(txHash, logIndex)` identifies a
fill precisely and is claimed in the database before anything else touches it.

### Several bots, side by side

The module runs **up to 9 independent copy bots**, defined as `COPY<N>_*`. A bot exists as soon as it
has `COPY<N>_WALLETS`; everything else falls back to the shared `COPY_*` value, so a bot only spells
out what differs. A config with no indexed bots but a plain `COPY_WALLETS` is read as a single bot,
so an existing setup keeps working untouched.

Each bot has **its own bankroll, positions, entry ledger, daily limit and on/off switch**. That
separation is the whole point: the question is which logic works, and a shared budget would mean one
bot spending it silently starves another — their results would stop being comparable. Two bots can
hold the same outcome at once; each one's record then reflects only its own decisions.

| | |
| --- | --- |
| `COPY<N>_MODE=mirror` | copy any qualifying fill by any of its wallets |
| `COPY<N>_MODE=consensus` | enter only when several of its wallets back the same outcome |
| `COPY<N>_PAPER=false` | trade **this** bot for real while the others stay virtual |

### Promoting one bot to live

`COPY<N>_PAPER` is per bot, so a strategy that has proved itself on paper can go to real money on
its own with the rest still running virtually beside it — which is the only way to promote one
without losing the comparison that justified promoting it.

The separation is enforced at every layer that could blur it. Positions, bankrolls and closed-trade
records are already keyed by bot, and each of those queries also carries the paper flag, so a live
book and a paper book never mix even for the same bot. Each bot writes **its own log file** with the
mode in the name. `/paper reset` refuses a live bot by name. And a live bot missing credentials is
disabled on its own rather than taking the module down — the paper bots beside it have nothing to do
with it.

`COPY_PAPER` remains the shared default, and a **missing value is always read as paper**: real money
is never the fallback for a setting someone forgot.

**Consensus** counts **distinct wallets**, not fills — one wallet filling an order across nine logs
is one opinion. It is checked *after* the size gate, so a wallet that did not commit enough to
qualify on its own does not get to be one of the votes either. `COPY<N>_CONSENSUS_WINDOW_MS` (30m by
default) keeps agreement roughly contemporaneous rather than "these two both liked it at some point
this week".

`COPY<N>_CONSENSUS_SCOPE` decides what counts as the same thing:

- **`token`** (default) — the identical market and outcome.
- **`event`** — the same named outcome anywhere in the fixture. One esports match is ~20 markets, so
  two wallets can hold the identical view and never share a token id; `token` will not see that.

The chain watcher subscribes once for the union of every bot's wallets, and each fill is claimed
once and then offered to every interested bot. The copied wallet's own book is updated **once per
fill** regardless of how many bots see it — applying it per bot would multiply the denominator that
a proportional exit is measured against.

```
/copy on|off      the whole module
/copy1 on|off     one bot, independently
/status           every bot's mode, spend, positions and bankroll
/balance 2        one bot's account statement
/paper reset 2    start that bot's run over
```

### Gates

Every signal passes through these before an order exists. A blocked signal is recorded with its
reason, so a quiet module can always be explained.

| Gate | Effect |
| --- | --- |
| `COPY_EXIT_MODE=manual` | ignore sells; settlement closes positions instead |
| `MAX_BUY_PRICE` | skip if their fill was above it |
| `MIN_COPY_USD` / `MIN_COPY_WINDOW_MS` | skip unless they committed that much within the window |
| `COPY_TAKER_ONLY` | skip fills where *they* were the maker |
| `MARKET_SCOPE` | same tag check as the alerts |
| `COPY_PREGAME_ONLY` | skip once the fixture has kicked off |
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

### Depth, not just price

The book walk returns what it can **actually fill**, and the copy is sized off that rather than off
what was asked for.

This is not a hypothetical. `fetchBookQuote` walks the asks to find the achievable price, and it used
to return that price while discarding how much liquidity backed it — so a market holding 20¢ of asks
would price a $1 order at the top-of-book price, and the copier would then book a full dollar and
five times the shares the market could have sold it. In paper mode that is a result invented out of
liquidity that was never there, in exactly the direction that flatters the run.

So an entry now spends `min(COPY_SIZE_USD, fillable)` and skips entirely below 25% of the intended
size — a fill-and-kill order really would partially fill, so taking what is there is the honest
simulation, but a quarter-sized position is not the trade being copied. Exits are the mirror: the bid
side is walked for the shares being sold, and if it cannot absorb them the rest stays open rather
than being credited at a price no bid existed for.

The same `/book` response is shared for 2.5s across the quote, exit and mark paths. Marking the
ledger reads the book once per open position and happens on every trade decision, so with a hundred
positions open a burst of signals was turning into hundreds of identical requests seconds apart.

### Conviction, not fill size (`MIN_COPY_USD`)

`MIN_COPY_USD` selects for trades the wallet actually committed to, and it is tested against a
**running total over `MIN_COPY_WINDOW_MS`** (default 15 minutes) rather than against any single fill.

That window is the whole gate. One order arrives as a burst of fills, and a position is often built
across several orders over several minutes — one observed entry was 108 fills, another was $2,270
assembled in four. Testing a single fill against a $300 floor rejects precisely the large, deliberate
orders the floor exists to select for. Summing instead means the copy fires on whichever fill pushes
the running total past the threshold, with no waiting.

Totals are tracked per wallet **and** per outcome, so unrelated positions never pool into one number.

### Only the fills they crossed on (`COPY_TAKER_ONLY`)

A fill has two sides. When the tracked wallet was the **taker** it crossed the spread — it wanted in
badly enough to pay for immediacy. When it was the **maker**, a resting order of theirs got hit:
they were *paid* the spread that you would have to pay to follow them. Those are not the same trade,
and mirroring the second one means buying the thing they just sold you the other side of, seconds
later and a spread worse.

It is measurable, and the size of it is the reason this gate exists. Splitting one tracked wallet by
role over 90 days:

| Its entries | n | Return per $1 |
| --- | --- | --- |
| taker — it crossed | 199 | **+21.4%** |
| maker — it was hit | 212 | **−10.0%** |

Same account, same window, opposite sign. The role comes off the chain for free: `OrderFilled`
carries indexed `maker` and `taker` fields, so `toSignal()` already knows which one we were.

Two deliberate limits on the gate:

- **Maker fills still count toward `MIN_COPY_USD`.** It is money they put behind the view, so it
  belongs in the conviction total — it just cannot be the fill acted on. A position built passively
  and finished with a cross is still copied, on the cross.
- **It never blocks an exit.** Refusing to sell because their sell happened to be passive leaves you
  holding something you had already decided to be out of.

### Before the whistle only (`COPY_PREGAME_ONLY`)

Once a game is under way its price moves on the game, not on the book. A bot that arrives seconds
late is not paying a spread, it is buying something the market has already repriced around a goal it
has not seen yet.

One tracked wallet makes the point: 97% of its entries are in-play, it wins **64%** of them, and it
is still uncopyable. A minute after it buys, the price has moved **3.5¢** — against an edge that
only survives 3.1¢. Its skill is reaction time, which is exactly the thing a copy bot does not have.

Kickoff comes from `gameStartTime` on the Gamma market. Markets that do not have one — futures,
season winners, anything not a scheduled fixture — are unaffected, because they cannot be in-play.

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

**One file per bot**, named `logs/<label>-paper.log` or `logs/<label>-real.log`. The mode is in the
*filename*, not just inside it: a paper result must never be readable as a real one however the file
is later opened, copied or pasted. Separate files also make two strategies directly comparable —
diffing two bots is diffing two files.

Every balance-changing line carries the state *after* the action, plus ids needed to
analyse a bot **without the SQLite database** (token, condition, source wallet, trade P&L):

```
──── session start · PAPER · 2026-08-26 04:00 GMT-3 ────
bot #1 · solo-c65 · PAPER · mirror · size $1 · exit manual · start $100.00 · wallets 0xc65c…dea39
02:37 GMT-3 BUY    LGD Gaming    68.0¢     $1.00     1.47sh  slip +0.0¢ │ bal   $99.00 eq   $99.99 pnl  -$0.01 real  +$0.00 open  -$0.01 │ Dota 2: LGD vs Xtreme │ first-hold-258 · 0ms · PAPER │ token=123… src=0xc65c… their 1200.00sh/$816.00 lat=0ms │ https://polymarket.com/event/…
02:38 GMT-3 SKIP   LGD Gaming   │ Dota 2: LGD vs Xtreme │ already entered this outcome once │ token=123… src=0xc65c…  ×108 over 3m
02:53 GMT-3 SELL   LGD Gaming    79.0¢     $0.99     1.25sh  slip -1.0¢ │ bal … │ … │ cost=$1.00 tradePnl=-$0.01 │ …
03:04 GMT-3 REDEEM LGD Gaming  100.0¢     $1.69     1.69sh             │ bal … │ WON · +$0.69 │ token=… cost=$1.00 tradePnl=+$0.69 │ …
03:04 GMT-3 MARK                                                        │ bal … │ real +$1.68 · open +$0.00 · 1 positions · mark-to-market
  OPEN   Team Liquid             1.50sh cost $   1.00 entry  55.0¢ mark  61.0¢ unreal  +$0.09 │ token=…
```

Do **not** commit `apps/bot/data/poly-bot.db` across VPS hosts — concurrent writers corrupt state.
Share `logs/<bot>-paper.log` / `logs/<bot>-real.log` for analysis instead.

Every acted-on line carries a **market link**, so a trade in the log is one click from the book it
was priced against.

Skips record their reason but no balance, so `grep BUY` gives a clean trade history. An hourly
`MARK` line records drift even when nothing trades.

**Repeated skips are collapsed.** A wallet building a position emits one fill per resting order it
crosses — a single entry produced **108** — and each one re-derives the same verdict. Written out,
that buried the eleven lines that mattered under 184 that did not. Identical consecutive skips are
counted and emitted once as `×108 over 3m`. The pending line is flushed before any real event and on
shutdown, so nothing is lost and the file stays in order.

### Settlement

Every `COPY_SETTLE_INTERVAL_MS` (default **30 minutes**) the bot checks whether any held market has
resolved, and books it by the result of the game: a winning
outcome pays **$1.00 a share**, a loser **$0.00**, a split whatever it settled at. That runs through
the same credit path as a normal exit, so realised P&L stays in one place.

Without this, a finished position sits marked at whatever the last bid was, forever — and the paper
run never produces the only number it exists to produce.

**Under `COPY_EXIT_MODE=manual` this is the only thing that ever closes a position**, which is the
intended way to run paper: mirror their entries, ignore the noise in their sells, and let the game
result decide. It matches the wallet being copied more closely than mirroring sells does — the
tracked wallet holds 89% of positions to resolution and sells on only 4% of its fills. The sweep is
paced independently of the timer that drives it, and is forced once on startup so a backlog built up
while the bot was down is booked immediately rather than waiting for the first interval.

One API detail worth knowing, because it silently breaks this: gamma's `/markets` filter **defaults
to open markets** and returns zero rows for a settled one. `fetchResolution` passes `closed=true`
explicitly. Without it, every resolved position reads as unresolved and nothing is ever booked.
`outcomePrices` is also only meaningful once resolved — on a live market it holds current prices, so
it is read behind a `closed` + `umaResolutionStatus === 'resolved'` check.

> **Live mode:** settlement here is *accounting*. Real winnings must still be claimed on Polymarket —
> the USDC does not arrive until the position is redeemed. The Telegram alert says so.

### Live fills are read back from the exchange

A live trade is recorded at the price the order response reports, not the one quoted before sending.
That distinction is invisible in paper mode — which never places an order — and becomes wrong the
moment `COPY_PAPER=false`, because realised P&L would otherwise be a restatement of our own pre-trade
estimate, biased in the flattering direction.

The response shape is not stable across client versions, so `parseFill` tries several spellings and
**invents nothing** when it recognises none, leaving the caller to fall back to the quote. One
subtlety is pinned by the selftest: amounts arrive as 6dp integers on some paths and plain decimals on
others. The *price* is a ratio and is safe either way, but the share count is not — reading `1000000`
as a million shares rather than one is a millionfold error — so a count is only reported when the
scale is unambiguous, and otherwise derived from what was actually spent.

### Exits (`COPY_EXIT_MODE=auto`)

When a copied wallet sells an outcome you hold, the position is closed **in proportion to the
fraction they sold** — sell 64% of their holding and 64% of yours goes.

This used to close in full on any sell at all, and that was wrong in a way only live data exposed.
The tracked wallet sold **1.3 shares of a 2,394-share position** — 0.06%, a rounding remainder — and
the rule read it as "they are getting out" and shut a copy of a position they still held entirely.
Re-entry is disabled, so it could never be rebuilt. It fired twice in a single afternoon.

Scaling needs a denominator, so the bot keeps its own picture of **what the copied wallet holds**, in
`copy_source_book`, accumulated from every fill it sees — including fills it does not act on, since
under `manual` it never mirrors a sell but still has to count their buys. It is persisted rather than
held in memory so a restart mid-position does not lose the denominator.

Two guards keep the result tradeable rather than merely proportional:

- a sell under **10%** of their holding is ignored outright as noise;
- a proportional exit that would strand less than **1 share** closes the rest too, because a sub-dust
  remainder cannot be sold into the book later.

A position entered before the source book knew about it has no denominator, and closes in full — the
old behaviour, kept deliberately rather than guessing a fraction.

**Slippage does not block an exit.** On the way in, a worse price means a worse trade and skipping
costs nothing; on the way out, refusing to sell leaves you holding something you decided to leave.
Only a completely empty bid side stops it, because then there is nothing to sell into.

Exits free the position slot for `COPY_MAX_OPEN_POSITIONS`, but **never re-open the market for
entry** — `copy_entered` is append-only, so a completed round trip cannot be re-entered.

Because exits can be partial, an open position is **net shares** — bought minus sold — not "a buy
with no sell row". Under the old existence test the remainder of a partly-closed position vanished:
never marked, never settled, silently dropped out of equity. Cost basis is apportioned with the
shares, so a partial exit books its own slice of P&L and the remainder keeps the rest.

One accounting rule follows from sells sharing a table with buys: the daily spend cap counts `BUY`
rows only, or a round trip would burn the budget twice.

### Telegram control

Commands are restricted to `TELEGRAM_ADMIN_IDS` and the listener **refuses to run if that is
empty** — `/copy on` spends real money, and channel membership is a weaker claim than identity.

```
/copy on|off      the whole copy module
/copy<N> on|off   one bot, independently
/alerts on|off    notifications
/mute <target>    silence alerts from ONE wallet
/unmute <target>  let them through again (/unmute all clears every mute)
/status           modules, muted targets, spend today, open positions, fill stats
/balance          full account statement (alias /paper)
/paper reset      start a new paper run (asks to confirm)
/kill             stop copy trading immediately
```

Both switches persist, so `/copy off` before a reboot stays off. Turning alerts off still records
activity, so consensus history stays intact and turning them back on is seamless.

### Muting one target (`/mute`)

With ten targets on one channel the problem is rarely `MIN_TRADE_USD` — it is that one or two
wallets trade far more than the rest and drown out the ones worth reading. `/mute` silences a single
target without touching anything else.

What a mute does **not** do is as important as what it does:

| | Muted target |
| --- | --- |
| New alerts about its trades | suppressed |
| Its trades recorded in the database | **still recorded** |
| Counting toward *other* targets consensus banners | **still counts** |
| Copy bots following it | **unaffected — they keep trading and keep reporting** |

That last row is deliberate. A mute is a volume control on the alert feed, and money actually moving
is always worth a message. If you want a copy bot quiet, turn the bot off with `/copy<N> off`.

The target can be named however it appears on screen — an alias, a full address, the
`0x1234…5678` short form the alerts print, or any unique fragment. An **ambiguous** argument
resolves to nothing rather than to a guess, because silently muting the wrong wallet looks exactly
like a wallet that stopped trading.

A provisional `FAST_ALERTS` message already in the channel is still completed by a silent edit when
its group flushes, so muting mid-fill never strands a "still filling" alert that never resolves.

`ALERT_MUTED_WALLETS` sets which targets start muted. It is only a default: `/mute` and `/unmute`
write to the database and win from then on, so unmuting in Telegram is not undone by the next
restart.

### `/balance`

Where the money is, what it did, and what is still at risk:

```
💰 PAPER ACCOUNT

Start           $100.00
Cash            $100.47
Positions         $0.00
─────────────────────
Equity          $100.47
Return           +0.47%

P&L
Realised         +$0.47
Unrealised       +$0.00
Total            +$0.47

Record — 10 closed · 6W 4L · 60% win rate
Staked $10.00 → returned +$0.47 · edge +4.70% of turnover
🏆 +$0.96 Nigma Galaxy
💀 -$1.00 BoomBoys

Open (3) — $3.00 at risk, 3% of bankroll
Ninjas in Pyjamas   76¢→ 82¢   +$0.08   +7.90%
Team Liquid         55¢→ 61¢   +$0.11  +10.90%
BoomBoys            45¢→ 44¢   -$0.02   -2.20%
```

Deliberately more than a balance. A single equity figure cannot answer the question a paper run
exists to answer, because a run can sit at break-even with one large winner hiding nine losers —
which is the shape the wallets being copied actually have. So it reports:

- **Equity split into cash and positions**, since an equity number that is mostly unrealised marks
  on open positions is a very different claim from one that is banked.
- **Realised vs unrealised**, for the same reason. The session above closed at +$0.47 realised; four
  hours earlier the same run showed +$1.14, of which $1.18 was unrealised and one position went on to
  settle at zero.
- **Edge as a share of turnover**, not of bankroll. `$10 staked → +$0.47` is +4.7% per dollar
  traded, and that figure transfers to a different account size where "+0.47% return" does not.
- **Every open position marked to the live bid**, with a `?` where the book could not be read rather
  than a flat line that is really just unpriced.

Positions are priced against the exchange when the command runs — a handful of requests, sequential
so a 100-position book does not fire 100 at once. If that fails the command says so instead of
reporting a stale number.

`/status` keeps its one-line balance summary for a quick check; `/balance` is the statement.

### `/paper reset`

Starts a new run: new bankroll, realised P&L back to zero, **and the old run's trades discarded**.

That last part is the point. Resetting the money alone is incoherent — the cash returns to the
starting figure while the positions it bought stay open, so equity reads as the new bankroll *plus*
holdings that were paid for with refunded money, and the closed-trade record still describes the run
that was just thrown away. The trades go with the money, and the outcomes they held are released so
those markets can be entered again.

It asks first, naming what would be lost, because the trade record is usually the entire product of
the run:

```
♻️ Reset the paper run?

This discards:
• 10 closed trades
• 3 open positions
• realised P&L of +$0.47

New bankroll would be $100.00.

Send /paper reset confirm to go ahead.
```

`/paper reset confirm 500` sets a different bankroll. **Live runs are refused outright** — reset only
ever clears paper results, and real positions are never touched, including by a paper reset that
happens to share an outcome with one. The append-only trade log keeps the old run either way.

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
  if it grows past it. Both paths call the *same* rule — written twice, they drift, and the symptom
  is a "still filling" message that never completes because the flush rejected what the fast alert
  had already promised.
- **Edits only fire when the numbers change**, so a quiet group costs no API calls.
- **A failed edit falls back to a new message** — a duplicate is better than a lost alert.
- **A restart finishes the message it started.** The fills behind a provisional alert are not marked
  seen until it completes, so a restart re-reads them and rebuilds the same group under the same key.
  Holding the message id only in memory meant the flush posted a *second*, complete alert and left
  the first stuck on `⏳ still filling…` permanently — during exactly the crash-loop the boot-streak
  banner exists to signal. The id is persisted, and a provisional older than an hour is forgotten
  rather than carried forever.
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
