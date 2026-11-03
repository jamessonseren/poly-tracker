# poly-tracker development rules

Polymarket wallet tracker, copy-trading bot (`apps/bot`) and its dashboard (`apps/dashboard`).
Follow these rules in every change. If a request conflicts with them, say so before building.

## Git workflow (mandatory)

This repo is a **single-branch** project. Agents (Claude, Cursor, Codex, etc.) must not invent branches.

- **Always work on `main`.** Check with `git branch --show-current` before editing. If you are on another branch, switch to `main` first (`git checkout main`) and bring any commits with you (`git merge --ff-only <branch>` or cherry-pick), then delete the extra branch.
- **Never create a new branch** (`git checkout -b`, `git switch -c`, GitHub "create branch", PR-from-fork flows, etc.) unless the user explicitly asks for a named branch in that message.
- **Never open a pull request** unless the user asks. Prefer committing (when asked) and pushing **`main`** directly.
- **Never leave the user on a feature branch** after a session. End on `main`, with extras deleted locally (`git branch -d <name>`). Delete remote extras only if they exist and the user wants them gone (`git push origin --delete <name>`).
- **Push only when asked.** When they say "push" / "push to main", push `origin main` — not some other branch.
- Why this exists: on 2026-10-23 an agent created `sports-screen-2026-10-23` for a screening task without being asked; work sat off `main` and looked like a "git issue". Do not repeat that.

## Bot slots

Copy bots are configured as `COPY<N>_*` in `apps/bot/.env`, slots 1–110 (`MAX_COPY_BOTS`).
Slots come in blocks, one category and one chain feed each (`SLOT_RANGES` in `apps/bot/src/config.ts`):

| Slots | Category | Chain feed | Default scope |
|---|---|---|---|
| 1–50 | esports | `POLYGON_RPC_URL` | follows `MARKET_SCOPE` (currently `both`) |
| 51–70 | weather | `POLYGON_RPC_URL_2` | `weather` |
| 71–99 | sports | `POLYGON_RPC_URL_3` | `sports` |
| 100–110 | live | polynode, with `POLYGON_RPC_URL_4` as fallback | follows `MARKET_SCOPE` |
| 1000–3999 | esports, automatic | `POLYGON_RPC_URL` | `esports` |
| 4000–5999 | sports, automatic | `POLYGON_RPC_URL_3` | `sports` |
| 6000–6999 | weather, automatic | `POLYGON_RPC_URL_2` | `weather` |

- **Automatic paper bots (1000+) live in the registry, not `.env`** (`src/registry.ts`, tables `auto_bots`, `registry_events`, `control_queue`). The weekly review (`--apply`, pm2 `poly-review`) and later the dashboard QUEUE requests; the running bot is the only writer and applies them within a minute without a restart (`CopyRunner.syncRegistry`). Their numbers are never reused (a retired bot keeps its number and book), so they never need `slot-admin`. They are always paper, never on polynode (paper uses the Alchemy feed only; polynode is for live), take the shared `COPY_*` baseline, and are shown as E-/S-/W-<number>. The queue never touches live bots (100–110): adding a live target needs the user's approval.
- The dashboard controls the bot only through that queue: its `POST /api/commands` (session + same-origin) stores a command, the ingest reply carries open commands back on the bot's own push (the bot still listens on no port), and the bot queues each once by its `ref` (`dash-<id>`) and reports the result in the registry. Allowed: `set_status` (pause / resume / retire a paper bot), `add_candidate` (Pipeline → Review, "Add to paper": a candidate the review did not add becomes an automatic paper bot; the request names only the run and the wallet, and the bot takes the gates and the run's `m01`/`a01` prefix from the report on disk) and `run_review` (starts `weekly-review --apply` detached; the `review_running` lock allows one run at a time). Every review run is kept: the scheduled one (started with `--skip-if-done`) is `docs/reviews/<date>.json`, any other run `<date>_<HHMM>.json` with `run.kind = manual`, so no run overwrites another. The bot sends each report to the dashboard (table `reviews`, one per push, the ones its ingest reply says it lacks), where Pipeline → Review shows them week by week.
- Add a new manual bot in its category's block: esports from 1, weather from 51, sports from 71, live from 100. Take the lowest free slot in the block.
- Real-money bots live in 100–110 and paper bots never do. A bot set `COPY<N>_PAPER=false` outside 100–110 runs but logs a warning; graduating a paper bot means a new live slot (or `slot-admin.ts move`), not flipping its flag in place.
- Bot labels carry a generation prefix (`7th-`, `8th-`, ...) for the screening round that produced them, then discipline, wallet name and the wallet's first 4 hex characters, e.g. `8th-cs2-web3boss-149a`.
- Automatic bots (1000+) are named by the review run that added them (`runPrefix` / `labelFor` in `src/review.ts`, since 2026-10-29): `m01`, `m02`, ... for a run started by hand (dashboard or console), `a01`, `a02`, ... for the scheduled Monday run, counted apart and shared by every bot one run adds; then discipline, the wallet's Polymarket name, and the first 4 hex characters, e.g. `m01-dota-yadens-6e55`. A wallet with no Polymarket name gets no name part (`m01-cs2lol-e32a`, not `anon`). Rename an automatic bot with `scripts/slot-admin.ts relabel <id:label>` (bot stopped); its book follows the number, so nothing else moves.
- The slot number is the bot's key in the database: its paper book follows the number, not the label. A slot with history is reused only after it is archived in `docs/SLOT-HISTORY.md` and cleared with `scripts/slot-admin.ts clean`; a bot changes number only with `scripts/slot-admin.ts move`, which carries its book. Both need the bot stopped and the database backed up, and both make the dashboard re-receive its trade history.
- The block sets defaults only. `COPY<N>_SCOPE` and `COPY<N>_RPC_URL` override it. A scope outside the block's category logs a warning but runs.
- A block whose URL is unset runs on `POLYGON_RPC_URL`, with a startup warning.
- A new category gets its own block (carved from 71–99 or beyond `MAX_COPY_BOTS`) with its own `POLYGON_RPC_URL_<n>`. Extend `SLOT_RANGES`, `MAX_COPY_BOTS`, this table, `.env.example` and the dashboard's `apps/dashboard/lib/category.ts` together.
- The dashboard derives a bot's ES / SP / WE / LV badge and its `?cat=` filter from the slot number alone (`lib/category.ts`), not from the bot's scope. A bot outside its category's block is mislabelled there, which is another reason to keep to the blocks.

## Configuration

- Every per-bot setting is read through `pick()` in `readBot`: `COPY<N>_KEY`, then the shared `COPY_KEY`, then (for keys in `LEGACY_SHARED_KEYS`) the bare name.
- Every new setting is documented in `apps/bot/.env.example` in the same change.
- A wallet removed from `TARGET_WALLETS` must also leave `ALERT_MUTED_WALLETS` (otherwise the bot refuses to start) and `WALLET_ALIASES`. After any `.env` edit, load the config (`loadConfig()` via tsx) before restarting, so a config error never becomes a crash loop.
- Paper is the default. A missing or malformed value must never turn a bot live.
- `MARKET_SCOPE` and `MAX_BUY_PRICE` without a prefix still govern the alert channel. A bot's own scope or price cap does not change alerts.
- Never print an RPC URL unredacted. Alchemy URLs carry the key in the path, so use `redactRpc` in logs and Telegram.
- Never switch TLS verification off (`NODE_TLS_REJECT_UNAUTHORIZED=0`): it covered every request, order placement included, until 2026-10-28. pm2 runs node with `--use-system-ca`, which trusts the Windows store (where antivirus SSL inspection puts its root) as well as Node's bundle.
- Telegram commands come from admins' DMs (`TELEGRAM_ADMIN_IDS`). `TELEGRAM_ALLOW_CHANNEL_COMMANDS` is off by default (a channel post names no user); `/kill`, `/stoplive`, `/status` and `/help` are taken from the configured channel regardless, since they only stop or read.

## Market categories

- Categories are decided by Gamma event tags: `ESPORTS_TAG_SLUGS`, `SPORTS_TAG_SLUGS` and `WEATHER_TAG_SLUGS` (default `daily-temperature`, the daily high/low city ladders only). They are mutually exclusive, with esports winning over sports.
- Weather markets carry a Gamma `gameStartTime` equal to local midnight of the measured day. Every weather bot must set `COPY<N>_DEFER_UNTIL_START_MS=0`; otherwise the shared defer holds day-ahead entries until just before midnight.
- Weather fills are $1–5, so weather bots set `COPY<N>_MIN_COPY_USD=0` rather than inherit the shared floor.
- Adding a field to `EventInfo` needs an `event_cache` migration (see `migrateEventWeather` in `store.ts`) that expires cached rows, because the cache does not store the tags.

## Live portfolio bots

- A wallet joins a live bot's `WALLETS` only after its paper twin (a paper mirror bot on the same wallet) has run ≥7 days with ≥30 closed trades, is profitable net of fees over the whole run AND the last 7 days, and its paper ROI sits inside the 95% range of a current grade (`--latency=3 --max-days-to-end=3`). `copy/promotion.ts` checks all but the grade on every start and in `preflight.ts`, and warns (it does not block). Why: whatyouknow (8d9f) went live on 2026-10-22, one day into paper, and lost $2.83 of $5.12.
- One live bot (one funder) follows several targets. Each target's gates are set on its own line, `COPY<N>_TARGET_<wallet>=min:100,slip:1,size:1,daily:10,maxbuy:0.9` (any subset); unset fields use the bot's values. Read through `gatesFor()`; the wallet must be in the bot's `WALLETS`.
- Live targets also change without editing `.env`, through the approval flow (`src/registry.ts`): the dashboard's Pipeline page queues `live_set` (add a target or change its min/slip), and the bot DMs every admin a Confirm / Reject with the paper twin's record; only an admin's press in a private chat applies it (nonce-checked, 30 min expiry). `live_resume` works the same way. `live_stop` (also Telegram `/stoplive`), `live_remove` and `live_pause` (one target stops buying, its gates kept; stored in `live_paused`, not `live_targets`, so a paused `.env` target keeps its `.env` gates) only reduce exposure and apply at once; resuming a paused target is a `live_resume` with its wallet, confirmed in Telegram. Confirmed changes are stored in `live_targets` and laid over `COPY<N>_WALLETS` / `COPY<N>_TARGET_*` at boot (`applyLiveOverlay`), so the Pipeline page, not `.env`, is where an approved target's settings are read. A new target joins the live chain feed and the single polynode socket, which resubscribes by reconnecting itself (`PolynodeWatcher.setWallets`), never by opening a second one. The weekly review never queues live changes, and a dashboard session opened with the leaked default password cannot ask for them.
- Two rails act on live bots between weekly reviews (`copy/guards.ts`, run after every settlement sweep), and both only reduce exposure. The loss breaker (`COPY<N>_MAX_LOSS_USD` over `COPY<N>_LOSS_WINDOW_DAYS`, default 7; 0 = off) queues a `live_stop` when realised P&L over the window reaches the limit; a confirmed resume restarts the window. The target watch (`COPY<N>_BELOW_BAR_ACTION=alert|remove`) tells the admins when a target's paper twin falls below the promotion bar or clears it again (transitions only), and with `pause` / `remove` pauses it or takes it off. Why: the spend limits cap what goes in, not what is lost - slot 100 lost $11.40 and $12.28 on 2026-10-25/26, each inside its $60 daily limit.
- Copy every target's signals. Never skip a signal because another target holds the same outcome or the opposite side: that drops expected value the paper grade counted and breaks per-target attribution. Each target gets its own entry per outcome (`copy_entered.source_wallet`) and its own P&L (`targetBreakdown`). `COPY<N>_MAX_USD_PER_OUTCOME` is an optional concentration rail, off (0) by default.
- Live bots set `COPY<N>_MAX_DAYS_TO_END=3`: graded match markets end within 0.3 days of entry, while season outrights (e.g. "win Worlds 2026", 38.7 days) lock cash for weeks on a kind of bet the target was never graded on.
- Consensus bots keep one bot-wide entry per outcome (`source_wallet = ''`). A legacy '' row blocks every target on that outcome.
- Exits stay `manual` (hold to resolution): mirroring every sell lost on 2026-10-17. The exception is `COPY<N>_EXIT_MODE=flip` (slots 100, 10, 19): when a target sells out of an outcome and buys the other side of the same market, the bot sells what it holds from that target first. On 28 settled flips that was about $7–10 better than holding both. A target that holds both sides on purpose (a hedge, a weather ladder) is no flip and is held.
- Live slots take fills from polynode (pending, ~3 s before the block) when `POLYNODE_API_KEY` is set, and always from the chain feed too. `FeedRace` lets whichever feed reports a (tx, wallet) first own it, so a fill is copied once. `POLYNODE_MODE=shadow` (default) acts on the chain only and logs the hourly race (lead, side mismatches, misses); switch to `primary` only after the race shows zero side mismatches. Both feeds report the wallet's own order (the chain feed drops counterparty logs), so a mismatch is a real disagreement.

- The project uses exactly ONE polynode connection: the bot's single `PolynodeWatcher`, which subscribes every live-block wallet on one socket. A new live bot adds its wallets to that subscription, never a second socket. Anything that would open another connection - a second watcher, a script or probe run while the bot is up, another process - needs the user's explicit OK first, with the reason.

## Fees and simulation

- Polymarket charges takers `shares × rate × p × (1 − p)`. The rate comes from the market's Gamma `feeSchedule`: 5% on esports match, weather and most sports markets as of 2026-10.
- Paper fills pay this fee out of the shares bought (`takerFee` in `polymarket.ts`). Any new simulation, screener or backtest must charge it too. A fee-free result overstates ROI by `rate × (1 − p)` of stake.
- Live fills pay it in USDC instead: on top of a buy, out of a sell's proceeds, with whole shares. A live row books `usd` = price × shares + fee (buy) or − fee (sell) via `feeOn`; booking price × shares alone overstated slot 100 by $2.08 over its first 80 fills (fixed 2026-10-25, restated by `scripts/backfill-live-fees.ts`).
- `analyze-targets.ts` charges a 5% taker fee by default (`--fee=0.03` for NFL/CFB, `--fee=0` reproduces grades from before 2026-10-20, which were pre-fee).
- Grade targets and set their gates on MEASURED copy slippage, never a flat assumption: `analyze-targets.ts <wallets> --copy-slip --max-slip=99 --defer=900000` prices each entry at the first buy-equivalent taker trade ≥2 s after the target's fill (calibrated against the bots' real paper fills: medians within ~0.5¢) and sweeps `MAX_SLIPPAGE_CENTS`. Set each bot's `MIN_COPY_USD` and `MAX_SLIPPAGE_CENTS` to the smallest cap keeping ≥90% of the best expected monthly profit.
- Paper bots run with `MAX_OPEN_POSITIONS=1000` (no cap) and a bankroll/daily limit that never binds, so the paper result measures the whole strategy. Live bots keep a cap at about 2× the target's normal peak of open positions, as an emergency rail.
- Grade at the bot's measured copy speed: `--latency=3` (live p90, paper median) and `--latency=6` (cautious), measured 2026-10-23 as live 2 s / paper ≈2.5 s median from target block to our trade. For sports add `--scope=sports --fee=market` (each market's own fee: 3% NFL/CFB, 0 where off), and `--dump-entries` to audit trades: an in-play entry under 20¢ that no one else traded after is a stale snipe a copier never gets.
- Wallet discovery: `scripts/esports-leaderboard.ts` (`--category=SPORTS` for sports) reads the Polymarket leaderboard to any depth (future.news shows only 100) and adds CLV, win rate, held-to-resolution, resolution win rate and prediction score. A wallet's losses must come from its settled-but-unredeemed positions (`/v2/positions?status=REDEEMABLE`, or `REDEEMABLE_LOST`) as well as its closed ones (`status=CLOSED`) - the closed list hides unredeemed losers.
- `analyze-targets` keeps ONE trade history per wallet and side (`apps/bot/.analyze-cache/hist-<wallet>-<all|taker>.json`, rules in `src/history-cache.ts`): used as it stands when read in the last 6 h, else topped up from an hour before its newest trade; only a new wallet or a longer window is read in full; trimmed at 120 days. Reads about a past moment (kickoff price, copy-slip window, drift) are cached only once that moment is 10 min over. Never cache a growing history without an expiry: until 2026-11-03 every review after the first graded most wallets on the history its first run fetched (217 of 231 on 11-02, 4.2 days stale).
- Polymarket's Data API is v2 only: v1 (bare arrays, `offset` paging) was retired 2026-11-02 and answers `410 Gone`. Use `src/dataapi.ts` (row mappers onto the v1-shaped `RawTrade` / `RawPosition`, and `v2Walk` for the cursor). v2 rejects `offset` with 400, ignores `start`/`end` on a market-anchored `/v2/trades` read, needs `taker_only=false` to include a wallet's resting fills, and reports leaderboard volume in shares, not USD.
- Paper fills from before 2026-10-19 08:30 UTC were simulated fee-free, then restated with each market's fee by `scripts/backfill-fees.ts` (backfilled rows say "fee $x (backfilled)"). The whole paper ledger is now net of fees. Text trade logs in `apps/bot/logs/` were not rewritten.
- A one-off rewrite of the ledger must stop the bot, back up `data/poly-bot.db*`, run in one transaction, clear `copy_book` (rebuilt on the next start) and set `dashboard_resync_before` so the dashboard re-receives the whole history.

## Before calling a change done

- `npm run typecheck` and `npm run selftest` (from the repo root) both pass.
- New behaviour gets a self-test check in `apps/bot/src/scripts/selftest.ts`.
- The running bot is pm2 `poly-bot` on `apps/bot/dist`. A change takes effect only after `npm run build` and `npx pm2 restart poly-bot`. Never restart it without the user's go-ahead.
- Match the existing code style: comments explain why, often citing the measured incident behind a rule.
