# Wallet ranking — graded against the bot as it runs today

Updated **2026-10-11**. 64 wallets: all 40 on the new future.news 30-day leaderboard
(`docs/2026-10-11-future.new-leaderbaord.txt` → `docs/futurenews-2026-10-11-30d.csv`),
every address in `TARGET_WALLETS`, and every earlier candidate (`docs/top30-addrs.txt`,
`docs/new-targets.json`).

The previous version of this file (2026-08-14, six wallets) is in git history.
`NEW-TARGET-ANALYSIS.md` and `futurenews-top30-report.md` are kept for reference, but
**their numbers are superseded**. They graded in-play fills the bot no longer takes
(see below).

```
cd apps/bot
npx tsx src/scripts/parse-leaderboard.ts ../../docs/<saved page>.txt ../../docs/<out>.csv
npx tsx src/scripts/analyze-targets.ts <wallets> --days=90 --slip=1 --max-price=0.9 \
    --pregame --defer=900000 --max-slip=5 --out=../../docs/<screening>.json
# refresh the dashboard's /wallets page, then redeploy
npx tsx src/scripts/export-wallet-analysis.ts --screening=../../docs/<screening>.json \
    --leaderboard=../../docs/<newest leaderboard>.csv,../../docs/futurenews-esports-30d.csv
```

Full output: `docs/screening-2026-10-11-pregame.json`.

---

## What changed since the last screening

The bot now runs `COPY_PREGAME_ONLY=true` with `COPY_DEFER_UNTIL_START_MS=900000`.
The earlier reports graded every buy a wallet made, and for the LoL/Dota specialists
85–100% of those were **in-play**. The bot now skips those entirely. So the screening
script gained three flags that reproduce the copier exactly:

| flag | copier behaviour |
|---|---|
| `--pregame` | a buy at/after kickoff is skipped, after the size gate (an in-play fill still counts toward `MIN_COPY_USD`) |
| `--defer=900000` | an earlier entry is bought 15 min before kickoff **at the price then** (CLOB 5-min history) |
| `--max-slip=5` | that deferred entry is skipped if the price moved >5¢ past theirs, or cancelled if they already exited |

**The model matches the live paper book.** Since 2026-09-24 (pregame mode):

| bot | model entries/mo | actual (17 days) | actual paper ROI |
|---|---|---|---|
| `4th-dota-f3ce` | 0.3 | 2 | +106% (n=2) |
| `5th-lol-geiye-cae6` | 0.3 | 1 | +14% (n=1) |
| `4th-loldota-d3b0` | 14 | 11 | +4.1% |
| `4th-lol-8c0b` | 67 | 35 | **−25.3%** |
| `4th-lol-01e6` | 117 @500 | 38 | +8.9% |
| `5th-cs2-29b5` | 937 (caps bind) | 173 | **−13.4%** |

Measured paper slippage since pregame mode began: **1.00¢ median, 1.14¢ p90** over
268 fills. So `ROI@1¢` is the realistic column, and it is the one used for `$/mo` below.

---

## Short answer

**Yes, some of these can be copied profitably, but not the ones at the top of the
leaderboard.** The top 3 by 30-day P&L (fortnitethegoat667, juice-fruit, Nooserac) are
all a no. The best wallets for this bot sit at ranks 4, 22, 12 and 28.

Leaderboard P&L is a size number, not a copyability number. Those wallets got there
with $1–4k average bets, maker rebates or in-play trading, and a flat-$1 pregame copier
reproduces none of that.

---

## Tier A — the edge survives the current bot *and* the 95% CI stays above zero

Only three wallets out of 64 clear this bar. None of the earlier candidates or active
targets does.

| wallet | LB # | mix | span | `MIN_COPY_USD` | entries/mo | win | ROI@1¢ | ROI@2¢ | $/mo | BE¢ | 95% CI | 1st→2nd half |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **`dsasdaas`** `0x1e52bbdf` | 4 | cs2 74% · other 20% | 87d | 100 | 68 | 61% | **+18.2%** | +15.6% | $12.41 | **9.5** | **+2.9…+34.1%** | +17.8→+18.5% |
| **`0x6918EA18`** `0x6918ea18` | 22 | lol 100% | 90d | 250 | **355** | 59% | +5.9% | +3.8% | **$20.98** | 3.9 | **+0.2…+11.9%** | +2.2→+9.7% |
| **`jizzbucket57`** `0xc49fe658` | 28 | cs2 51% · lol 19% | 81d | 0 | 31 | 69% | **+30.4%** | +27.7% | $9.44 | **15.9** | **+8.8…+52.5%** | +42.5→+18.5% |

- **dsasdaas** is the cleanest read in the whole set. It is profitable in every price
  band from 20¢ to 90¢, the two halves of the window are identical, it never sells
  early, and its biggest trade is 6% of profit.
- **0x6918EA18** is the volume play: 355 entries a month, positive in every band from 20¢
  to 90¢, top trade 1% of profit, and improving.
- **jizzbucket57** has the strongest edge but the thinnest flow, about one entry a day.
  It is 94% maker, so its fills are quiet limit orders that a copier crosses into.

## Tier B — positive and stable, CI dips below zero

| wallet | LB # | mix | span | `MIN_COPY_USD` | entries/mo | ROI@1¢ | $/mo | BE¢ | 95% CI | 1st→2nd half |
|---|---|---|---|---|---|---|---|---|---|---|
| `NS13` `0x1610db79` | 12 | cs2 41% · mlb 35% | 88d | 100 | 105 | +11.5% | $12.07 | 5.8 | −2.4…+25.7% | +11.6→+11.4% |
| `drunkdegenerate` `0xf184bff6` | — | lol 77% · dota2 23% | 90d | 2000 | 59 | +9.9% | $5.90 | 6.4 | −3.4…+23.8% | +11.0→+8.8% |
| `esportsbetter1` `0x86605613` | 10 | other 61% · cfb · nfl | 89d | 1000 | 59 | +8.5% | $5.02 | 5.0 | −7.4…+24.9% | +9.0→+8.0% |
| `TAIWANNUMBERONE` `0xe015b5a2` | 13 | lol 81% | 88d | **5000** | 126 | +7.3% | $9.21 | 4.5 | −3.5…+18.7% | +1.6→+13.0% |
| `Gooooooollllllllll` `0xda3a9b7a` | — | lol 62% · cs2 16% | 90d | 250 | 268 | +5.7% | $15.25 | 3.7 | −2.0…+13.3% | +9.3→+2.1% |
| `black-rabbit` `0xb6ce7682` | — | cs2 40% · other 37% | 79d | 0 | 70 | +11.1% | $7.74 | 5.5 | −6.2…+30.5% | +8.6→+13.5% |

`black-rabbit`'s result leans on 6 entries under 20¢ (+238%); without them it is about
+4%. `TAIWANNUMBERONE` is **negative unfiltered** (−1.1%) and only works with
`MIN_COPY_USD=5000`.

## Watch — too new to trust

The numbers are attractive and the history is not long enough to tell them from luck.
Re-screen in 3–4 weeks.

| wallet | LB # | span | entries/mo | ROI@1¢ | 95% CI | note |
|---|---|---|---|---|---|---|
| `Thorin.CSGO` `0x676c1bb6` | 5 | **17d** | 142 | +20.5% | −3.2…+41.9% | steady halves (+20.9→+20.1%); the most promising of these |
| `ColdBlooded` `0xbcc321b6` | 15 | **15d** | 135 | +19.7% | −7.9…+49.8% | second half −4.9% |
| `0x446884aa` | 16 | **7d** | 195 @250 | +20.5% | −8.5…+49.2% | second half −6.5% |
| `juice-fruit` `0x5fdd66ff` | 2 | **8d** | 84 @10000 | +10.7% | −32…+54% | 25 markets total |
| `NeoBookScore2` `0xe1f313a9` | 32 | 66d | 38 @100 | +16.6% | −9.1…+40.8% | sells early 59% of the time |
| `whatyouknowboutlove` `0x8d9f8127` | 35 | 88d | 32 @250 | +13.7% | −12…+41% | thin flow |

---

## Rejected from the leaderboard

| wallet | LB # | why |
|---|---|---|
| `fortnitethegoat667` `0x6ac5bb06` | 1 | −3.5% ROI under the bot, negative at every filter. 88% maker: its profit is spread and rebates, which a copier pays |
| `Nooserac` `0xf68a2819` | 3 | +2.1% at best, breakeven 2.0¢; 41% of its buys are in-play |
| `THEHIGHLIFE` `0x8c0b024c` | 6 | already bot COPY9; see current bots below |
| `equalsignificance` `0x10372138` | 7 | −12.3% unfiltered, 28 days old |
| `Wiretransferxyz` `0x30c7ac01` | 8 | +7.1% @500 but second half −4.4% |
| `Medo3D` `0x15508cac` | 9 | WNBA/NBA, only 21 pregame entries/mo |
| `0x99a093771ad58bcfc302` `0x6e2c0e94` | 11 | 388k transactions in 30 days; history truncated, ungradeable |
| `iii252` `0xed446954` | 14 | −4.6% unfiltered, +0.9% at best |
| `Tokenn` `0x55d94368` | 17 | −8.9% |
| `dabossrealman` `0xc0e4f49b` | 18 | −4.1%, sells 66% of positions early |
| `CyberScore.live` `0x3413c803` | 19 | 5 pregame entries/mo, −21% |
| `PEYZ-BIGGEST-FAN` `0xdaef2be2` | 20 | +10.6% @2000 but halves swing −12.9→+34.1% |
| `JohnLKellyJr` `0xddc38b82` | 24 | breakeven 1.6¢, second half negative |
| `aaaa298` `0x4ebc2722` | 25 | breakeven 2.8¢, unfiltered negative |
| `cruzNBA` `0x880b1fc5` | 26 | +2.2%, breakeven 1.8¢ |
| `GeorgeRe` `0x87da2f16` | 33 | −19.3% |
| `pnhkyb` `0xd2bb9459` | 36 | −20.2% |
| `vibing123` `0x6b97ebe9` | 40 | +4.6% but second half −2.7% |
| in-play only: `Sisyphus-`, `Barbozaaa321`, `yadens`, `momijidan`, `Excentrico`, `RandomVibecoder`, `GameGambleStakes`, `Sunshine.Smile`, `johnbaster`, `Future-Tarot-Trader` | | 1–20 pregame entries/mo; under `PREGAME_ONLY` the bot barely sees them |

---

## Current bots

| slot | bot | under the current bot | action |
|---|---|---|---|
| COPY4 | soccer-c72 | source **stopped trading 2026-09-15** | **disable** |
| COPY5 | soccer-04d | source **stopped trading 2026-09-07** | **disable** |
| COPY11 | dota-f3ce | 0.3 pregame entries/mo | **disable**, or `COPY11_PREGAME_ONLY=false` |
| COPY19 | lol-geiye-cae6 | 0.3 pregame entries/mo | **disable**, or `COPY19_PREGAME_ONLY=false` |
| COPY10 / COPY20 | loldota-d3b0 (+defer) | 14/mo at −14.7% | **disable** |
| COPY2 | consensus3-fast | `0x292f` stopped 2026-09-06; the other two give ~7 pregame entries/mo | effectively dead |
| COPY18 | cs2-29b5 | +3.8% overall but +10.4→**−2.8%**; −$23.27 live paper since 09-24 | **probation** |
| COPY9 | lol-8c0b | +11.4% modelled (CI −7…+32%), −25% on 35 real entries, decaying | keep watching |
| COPY15 | lol-01e6 | +3.8% @500 modelled, +8.9% actual | keep |

Also stopped trading, so remove anywhere they are referenced: `SPCEXBUYER` (08-31),
`casualbet2020` (09-26), `trgparking` (09-28), `DoNotTailMe` (09-21), `DanNgl` (09-17).

---

## Suggested `.env`

Tier A plus the steadiest Tier B wallet, on paper. Slots 4 and 5 are reused from the
dormant soccer bots; 6 and 7 are parked slots. Copy any parked block you still want
into `saved-bots.md` first.

```ini
# LB #4 dsasdaas | cs2 74% · other 20% | 9.5c breakeven | 68 entries/mo
# +18.2% @1c, CI +2.9..+34.1%, halves +17.8 -> +18.5%
COPY4_LABEL=6th-cs2-dsasd-1e52
COPY4_WALLETS=0x1e52bbdf389526f57abc62641d518868f4c5eb43
COPY4_MODE=mirror
COPY4_PAPER=true
COPY4_MIN_COPY_USD=100
COPY4_MAX_SLIPPAGE_CENTS=5
COPY4_MAX_OPEN_POSITIONS=10
COPY4_PAPER_START_BALANCE=100
COPY4_ENABLED=true

# LB #22 0x6918EA18 | lol 100% | 3.9c breakeven | 355 entries/mo
# +5.9% @1c, CI +0.2..+11.9%, halves +2.2 -> +9.7%
COPY5_LABEL=6th-lol-6918
COPY5_WALLETS=0x6918ea182d963b1fb7888860b8a8b8bcfba5782b
COPY5_MODE=mirror
COPY5_PAPER=true
COPY5_MIN_COPY_USD=250
COPY5_MAX_SLIPPAGE_CENTS=3
COPY5_MAX_OPEN_POSITIONS=30
COPY5_DAILY_SPEND_LIMIT_USD=30
COPY5_PAPER_START_BALANCE=100
COPY5_ENABLED=true

# LB #28 jizzbucket57 | cs2 51% · lol 19% | 15.9c breakeven | 31 entries/mo
# +30.4% @1c, CI +8.8..+52.5%
COPY6_LABEL=6th-cs2-jizz-c49f
COPY6_WALLETS=0xc49fe658479db29e1a2fefebf0735f657dca9e05
COPY6_MODE=mirror
COPY6_PAPER=true
COPY6_MIN_COPY_USD=0         # spelled out: the shared floor is 25
COPY6_MAX_SLIPPAGE_CENTS=6
COPY6_MAX_OPEN_POSITIONS=8
COPY6_PAPER_START_BALANCE=100
COPY6_ENABLED=true

# LB #12 NS13 | cs2 41% · mlb 35% | 5.8c breakeven | 105 entries/mo
# +11.5% @1c, CI -2.4..+25.7%, halves +11.6 -> +11.4%
COPY7_LABEL=6th-cs2mlb-ns13-1610
COPY7_WALLETS=0x1610db79f753a80207e1d66716be9e91e627ae49
COPY7_MODE=mirror
COPY7_PAPER=true
COPY7_MIN_COPY_USD=100
COPY7_MAX_SLIPPAGE_CENTS=5
COPY7_MAX_OPEN_POSITIONS=12
COPY7_PAPER_START_BALANCE=100
COPY7_ENABLED=true
```

Add the four addresses to `TARGET_WALLETS` (and `WALLET_ALIASES`), then
`pm2 restart poly-bot --update-env`. Next in line, if slots free up:
`drunkdegenerate` (`0xf184bff6a9217f1a76dcba7c0c4888351ebbc2d7`, `MIN_COPY_USD=2000`) and
`esportsbetter1` (`0x866056133a70de9282a080758858d1a0c8b393ed`, `MIN_COPY_USD=1000`).

---

## Caveats

1. **Not simulated:** `MAX_OPEN_POSITIONS`, `DAILY_SPEND_LIMIT_USD`, `COPY_DEFER_MAX_PENDING`
   (drops the farthest kickoff when 8 are queued) and book depth. Entry counts are an
   upper bound. `cs2-29b5`'s 937/mo modelled vs ~300/mo actual is these caps.
   `0x6918EA18` at 355/mo will hit the same caps.
2. **The deferred price is the last trade, not the ask.** The 1¢ slippage is added on top,
   the same as for their own fill price. A token freed by a cancelled deferral can be
   re-entered by a later fill in the bot but not in the model.
3. **Win rate on future.news ≠ win rate here.** The leaderboard counts transactions;
   this counts resolved positions the bot would have entered after its gates.
4. **A positive CI is evidence, not proof.** 64 wallets were screened, so two or three
   clearing a 95% bar is partly what chance alone would produce. That is why these go
   on paper first, and why the live paper result from 09-24 onward (`8c0b`, `29b5`
   disagreeing with their model) matters.
5. **Display names drift.** future.news names are user-set: `0x8660…` was
   `WhattDoyoumean` in August and is `esportsbetter1` now, and `0x8c0b…` is now
   `THEHIGHLIFE`. Match on address, never name.
