# Wallet ranking — graded against the bot as it runs today

Updated **2026-10-11** (second pass). 64 wallets: all 40 on the future.news 30-day
leaderboard (`docs/2026-10-11-future.new-leaderbaord.txt` → `docs/futurenews-2026-10-11-30d.csv`),
every address in `TARGET_WALLETS`, and every earlier candidate.

**`COPY_PREGAME_ONLY` was removed from the bot today**, so the bot copies in-play buys
again. This ranking is graded that way. The pregame-only grading from earlier today is
kept in `docs/screening-2026-10-11-pregame.json` for comparison;
`NEW-TARGET-ANALYSIS.md` and `futurenews-top30-report.md` are older still.

The same grades, plus each running bot's live paper result, are on the dashboard at
`/wallets`.

```
cd apps/bot
npx tsx src/scripts/parse-leaderboard.ts ../../docs/<saved page>.txt ../../docs/<out>.csv
npx tsx src/scripts/analyze-targets.ts <wallets> --days=90 --slip=1 --max-price=0.9 \
    --defer=900000 --max-slip=5 --out=../../docs/<screening>.json
# refresh the dashboard's /wallets page, then redeploy
npx tsx src/scripts/export-wallet-analysis.ts --screening=../../docs/<screening>.json \
    --leaderboard=../../docs/<newest leaderboard>.csv,../../docs/futurenews-esports-30d.csv
```

Full output: `docs/screening-2026-10-11-inplay.json`.

---

## How far the model can be trusted

Checked against the bot's own history today:

| question | answer, from our own records |
|---|---|
| How late is a copy? | **~1–2 s.** Source fill → our fill over 766 copies: median ≈ 0 s, p90 1.9 s (on-chain websocket feed) |
| How much slippage? | **1.00¢ median, 2.13¢ p90** over all 1,365 fills since 2026-08-20, pregame and in-play |
| Does the model reproduce real copies? | **Yes.** On the 294 Tarot copies the bot made within 2 min of the wallet's first buy: model **−10.7%**, real paper **−10.8%** |
| Then why did the in-play bots lose in Aug–Sep? | **A bad stretch for the wallets themselves.** Over the bots' own weeks (Aug 27 – Sep 11) the model gives Tarot +0.4%, johnbaster −2.2%, DoNotTailMe −4.0%; their good numbers come from other weeks |

So the delay needs no extra penalty. The real risk is **variance by period**: a wallet that
averages +9% over 90 days can lose for two weeks running. Judge a new bot over several
weeks, and watch the 1st→2nd half column.

Grades: **A** = edge survives the bot and the 95% CI stays above zero. **B** = positive,
both halves of the window positive, breakeven ≥3¢, CI still reaches below zero.
**Watch** = too new (<30 days), thin flow (<40/mo), or sells early ≥50% of the time.

---

## Tier A — 13 wallets

`*` = already copied by a running bot. `sold` = how often they sell ≥50% of a position
before settlement; the bot holds to settlement, so a high value means we are not making
the trade they make.

| wallet | LB # | mix | `MIN_COPY_USD` | entries/mo | win | ROI@1¢ | ROI@2¢ | $/mo | BE¢ | 95% CI | 1st→2nd half | sold |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `Future-Tarot-Trader` `0x10ef4832` | 37 | lol | 0 | 1290 | 50% | +9.4% | +5.3% | $121.12 | 3.6 | +3.4…+15.6% | +10.5→+8.3% | **71%** |
| `johnbaster` `0x31864feb` | 30 | lol | 0 | 598 | 52% | +12.2% | +8.8% | $73.11 | 5.2 | +5.2…+20.2% | +13.9→+10.5% | **55%** |
| `THEHIGHLIFE` * `0x8c0b024c` | 6 | lol · dota2 | 0 | 488 | 47% | +8.5% | +5.6% | $41.25 | 4.2 | +1.8…+15.6% | +10.3→+6.5% | 14% |
| `0xF201A19b` `0xf201a19b` | — | lol · dota2 | 1000 | 413 | 52% | +8.2% | +5.6% | $33.91 | 4.3 | +1.5…+15.3% | +13.0→+3.5% | 31% |
| `geiyecapixie` * `0xcae693bc` | — | lol | 100 | 155 | 62% | +18.4% | +15.6% | $28.54 | 9.0 | +7.8…+30.0% | +17.5→+19.4% | **100%** |
| `cruzNBA` `0x880b1fc5` | 26 | cs2 · other | 100 | 176 | 49% | +12.5% | +9.5% | $22.10 | 5.6 | +0.6…+24.4% | +14.6→+10.5% | 0% |
| `0x6918EA18` `0x6918ea18` | 22 | lol | 250 | 357 | 59% | +5.9% | +3.9% | $21.21 | 4.0 | +0.1…+11.9% | +1.8→+10.1% | 0% |
| `RandomVibecoder` `0xc9f4bec8` | 39 | dota2 | 500 | 198 | 61% | +10.6% | +8.5% | $20.99 | 6.5 | +2.8…+18.6% | +12.8→+8.4% | 0% |
| `dsasdaas` `0x1e52bbdf` | 4 | cs2 · other | 100 | 128 | 62% | +14.7% | +12.4% | $18.87 | 8.2 | +4.5…+25.4% | +13.9→+15.6% | 0% |
| `Sisyphus-` * `0xf3ce7f04` | 21 | dota2 | 1000 | 163 | 62% | +9.6% | +7.6% | $15.59 | 6.1 | +1.2…+18.0% | +7.6→+11.6% | 2% |
| `momijidan` `0x1c0180dd` | 34 | lol · dota2 | 2000 | 53 | 60% | +23.8% | +21.1% | $12.68 | 11.9 | +6.1…+41.5% | +24.4→+23.2% | 12% |
| `Excentrico` `0x23cb7372` | 38 | dota2 · ufc | 2000 | 55 | 70% | +19.6% | +17.4% | $10.85 | 11.8 | +5.7…+32.9% | +21.0→+18.2% | 25% |
| `jizzbucket57` `0xc49fe658` | 28 | cs2 · lol | 0 | 34 | 70% | +29.8% | +27.2% | $10.20 | 15.9 | +10.0…+50.5% | +43.7→+15.8% | 0% |

- **Tarot and johnbaster** top the list on volume, but both were copied before (slots 16
  and 17) and parked after losing −6.9% and −5.9% on paper during a bad stretch. Both
  also sell early most of the time. Re-test them on paper; do not fund them on this
  table alone.
- **The cleanest reads** are the ones that hold to settlement and stay steady across the
  window: `dsasdaas`, `RandomVibecoder`, `momijidan`, `Excentrico`, `0x6918EA18`, `jizzbucket57`.

## Tier B — 12 wallets

| wallet | LB # | `MIN_COPY_USD` | entries/mo | ROI@1¢ | $/mo | BE¢ | 95% CI | 1st→2nd half |
|---|---|---|---|---|---|---|---|---|
| `JohnLKellyJr` `0xddc38b82` | 24 | 0 | 555 | +7.7% | $42.61 | 3.5 | −0.1…+16.5% | +4.9→+10.5% |
| `Sunshine.Smile` * `0xd3b034d7` | 29 | 100 | 443 | +4.6% | $20.39 | 3.3 | −0.4…+10.1% | +7.1→+2.1% |
| `Medo3D` `0x15508cac` | 9 | 0 | 257 | +7.1% | $18.24 | 3.2 | −10.0…+24.3% | +11.0→+3.1% (36d) |
| `Gooooooollllllllll` `0xda3a9b7a` | — | 500 | 251 | +7.1% | $17.70 | 4.3 | −0.6…+14.8% | +13.0→+1.2% |
| `whatyouknowboutlove` `0x8d9f8127` | 35 | 0 | 79 | +18.3% | $14.47 | 7.2 | −0.9…+39.3% | +5.2→+31.2% |
| `Barbozaaa321` `0xc1de5ffb` | 23 | 0 | 164 | +8.2% | $13.48 | 4.8 | −1.2…+17.8% | +7.2→+9.2% |
| `CyberScore.live` `0x3413c803` | 19 | 0 | 173 | +7.0% | $12.11 | 3.8 | −3.8…+17.8% | +5.8→+8.2% |
| `Tokenn` `0x55d94368` | 17 | 500 | 199 | +5.6% | $11.12 | 3.5 | −3.2…+14.3% | +2.3→+8.9% |
| `JustADonk` * `0x01e6e3c5` | — | 2000 | 280 | +3.9% | $10.97 | 3.2 | −2.3…+10.0% | +5.2→+2.7% |
| `calculate10` `0xb35f674a` | — | 2000 | 231 | +4.0% | $9.19 | 3.0 | −4.3…+11.9% | +6.6→+1.4% |
| `drunkdegenerate` `0xf184bff6` | — | 2000 | 68 | +8.2% | $5.59 | 5.5 | −4.0…+21.1% | +11.8→+4.7% |
| `esportsbetter1` `0x86605613` | 10 | 500 | 69 | +7.5% | $5.13 | 4.5 | −8.1…+22.6% | +9.0→+6.0% |

## Watch — 7 wallets

| wallet | LB # | why not yet | entries/mo | ROI@1¢ | 95% CI |
|---|---|---|---|---|---|
| `0x446884aa` | 16 | 8 days of history | 135 @5000 | +40.2% | +9.5…+69.5% |
| `Thorin.CSGO` `0x676c1bb6` | 5 | 18 days; steady +10.9→+10.6% | 371 | +10.8% | −1.9…+23.7% |
| `ColdBlooded` `0xbcc321b6` | 15 | 16 days; fading +36.6→+4.4% | 191 | +20.5% | −0.9…+43.3% |
| `equalsignificance` `0x10372138` | 7 | 29 days; recent half −3.7% | 322 @2000 | +8.4% | −2.7…+20.0% |
| `yadens` `0x6e553015` | 27 | 24 days | 171 @250 | +12.0% | −3.1…+28.5% |
| `NeoBookScore2` `0xe1f313a9` | 32 | sells early 59% | 122 @100 | +12.8% | −0.2…+25.8% |
| `juice-fruit` `0x5fdd66ff` | 2 | 8 days | 86 @10000 | +17.1% | −22…+59% |

## Rejected — 23 wallets

The main reasons: an edge that dies inside our own slippage (breakeven under 3¢), or one
that turned negative in the recent half of the window.

| wallet | LB # | ROI@1¢ | BE¢ | reason |
|---|---|---|---|---|
| `fortnitethegoat667` `0x6ac5bb06` | 1 | −0.9% | 0.5 | loses when copied; profit is maker rebates and spread |
| `Nooserac` `0xf68a2819` | 3 | +4.0% | 2.8 | breakeven inside our fills |
| `Wiretransferxyz` `0x30c7ac01` | 8 | +6.1% | 3.9 | +15.0% → −2.8% |
| `NS13` `0x1610db79` | 12 | +1.7% | 1.6 | its in-play buys lose; was Tier B pregame-only |
| `TAIWANNUMBERONE` `0xe015b5a2` | 13 | −1.9% | 0.1 | loses when copied; was Tier B pregame-only |
| `iii252` `0xed446954` | 14 | +3.5% | 2.1 | breakeven inside our fills |
| `dabossrealman` `0xc0e4f49b` | 18 | +1.2% | 1.5 | breakeven inside our fills |
| `PEYZ-BIGGEST-FAN` `0xdaef2be2` | 20 | +6.7% | 3.4 | +15.3% → −1.9% |
| `aaaa298` `0x4ebc2722` | 25 | +2.3% | 1.8 | breakeven inside our fills |
| `GameGambleStakes` `0xb26fa000` | 31 | +1.9% | 1.8 | breakeven inside our fills |
| `GeorgeRe` `0x87da2f16` | 33 | +0.5% | 1.2 | breakeven inside our fills |
| `pnhkyb` `0xd2bb9459` | 36 | +0.3% | 1.1 | breakeven inside our fills |
| `vibing123` `0x6b97ebe9` | 40 | +4.7% | 3.1 | +10.6% → −1.1% |
| `5th-cs2-29b5` * `0x29b52d98` | — | +3.5% | 2.7 | breakeven inside our fills; +10.5% → −3.5% |
| `vananal0318` * `0xb589734f` | — | +14.8% | 6.5 | +30.6% → −0.9% |
| `hold-258` * `0x258c8a3a` | — | +9.3% | 5.0 | +20.1% → −1.6% |
| `black-rabbit` `0xb6ce7682` | — | +2.9% | 2.2 | in-play buys dilute it; was Tier B pregame-only |
| `sulumos`, `BrotherObama`, `djdjdjekekekfan6969`, `pauleta23`, `0x2c335066` | | | | thin or fading edge |
| `0x99a093771ad58bcfc302` `0x6e2c0e94` | 11 | | | 388k transactions in 30 days — history truncated, ungradeable |

## Stopped trading — 9 wallets

`hold-soccer-c72` * (last fill 2026-09-15), `hold-soccer-04d` * (09-07), `jackpeter888` *
(09-06), `trgparking` (09-28), `casualbet2020` (09-26), `DoNotTailMe` (09-21), `DanNgl` (09-17),
`SPCEXBUYER` (08-31), `0x7A3f9C2D` (08-29).

---

## Current bots

| slot | bot | wallet grade | model at its filter | paper since 09-24 | action |
|---|---|---|---|---|---|
| COPY4 | soccer-c72 | dormant | — | 0 entries | **disable** |
| COPY5 | soccer-04d | dormant | — | 0 entries | **disable** |
| COPY2 | consensus3-fast | 1 dormant, 2 rejected | — | 0 entries | **disable** |
| COPY9 | lol-8c0b | A | +8.5% · 488/mo | −25.3% (n=35) | keep watching — far below model, small sample |
| COPY10 / 20 | loldota-d3b0 (+defer) | B | +4.4% @250 · 441/mo | +4.1% / +5.3% | keep |
| COPY11 | dota-f3ce | A | +9.6% @1000 · 163/mo | n=2 | keep — in-play flow returns now |
| COPY15 | lol-01e6 | B | +2.7% @500 | +6.9% (n=41) | keep; `MIN_COPY_USD=2000` grades better (+3.9%) |
| COPY18 | cs2-29b5 | reject | +3.5% · BE 2.7¢ | −13.9% (n=176) | **probation** — fading, and losing on paper |
| COPY19 | lol-geiye-cae6 | A | +18.4% @100 · 155/mo | n=1 | keep — but sells early 100% of the time |

Paper results above are from the pregame-only period. With the gate removed, f3ce,
geiye, 8c0b and d3b0 will trade far more often from today.

## Suggested `.env`

Six Tier A wallets that hold to settlement. Slots 4 and 5 are reused from the dormant
soccer bots; 6, 7, 12 and 13 are parked. Copy any parked block you still want into
`saved-bots.md` first. `MAX_SLIPPAGE_CENTS` is set from each wallet's breakeven.

```ini
# LB #4 dsasdaas | cs2 76% · other 17% | 8.2c breakeven | 128 entries/mo | +14.7% @1c
COPY4_LABEL=7th-cs2-dsasd-1e52
COPY4_WALLETS=0x1e52bbdf389526f57abc62641d518868f4c5eb43
COPY4_MODE=mirror
COPY4_PAPER=true
COPY4_MIN_COPY_USD=100
COPY4_MAX_SLIPPAGE_CENTS=5
COPY4_MAX_OPEN_POSITIONS=15
COPY4_PAPER_START_BALANCE=100
COPY4_ENABLED=true

# LB #22 0x6918EA18 | lol 100% | 4.0c breakeven | 357 entries/mo | +5.9% @1c
COPY5_LABEL=7th-lol-6918
COPY5_WALLETS=0x6918ea182d963b1fb7888860b8a8b8bcfba5782b
COPY5_MODE=mirror
COPY5_PAPER=true
COPY5_MIN_COPY_USD=250
COPY5_MAX_SLIPPAGE_CENTS=3
COPY5_MAX_OPEN_POSITIONS=30
COPY5_DAILY_SPEND_LIMIT_USD=30
COPY5_PAPER_START_BALANCE=100
COPY5_ENABLED=true

# LB #39 RandomVibecoder | dota2 100% | 6.5c breakeven | 198 entries/mo | +10.6% @1c
COPY6_LABEL=7th-dota-rvibe-c9f4
COPY6_WALLETS=0xc9f4bec86118be62d973fd53004efca8fed8c1e4
COPY6_MODE=mirror
COPY6_PAPER=true
COPY6_MIN_COPY_USD=500
COPY6_MAX_SLIPPAGE_CENTS=4
COPY6_MAX_OPEN_POSITIONS=20
COPY6_PAPER_START_BALANCE=100
COPY6_ENABLED=true

# LB #34 momijidan | lol 77% · dota2 23% | 11.9c breakeven | 53 entries/mo | +23.8% @1c
COPY7_LABEL=7th-lol-momij-1c01
COPY7_WALLETS=0x1c0180ddfa25ce792b1efb724215cd7cd012e7d0
COPY7_MODE=mirror
COPY7_PAPER=true
COPY7_MIN_COPY_USD=2000
COPY7_MAX_SLIPPAGE_CENTS=5
COPY7_MAX_OPEN_POSITIONS=8
COPY7_PAPER_START_BALANCE=100
COPY7_ENABLED=true

# LB #38 Excentrico | dota2 94% · ufc 6% | 11.8c breakeven | 55 entries/mo | +19.6% @1c
COPY12_LABEL=7th-dota-excen-23cb
COPY12_WALLETS=0x23cb737291afa36d7e8e1a23e3fd37b667da80d0
COPY12_MODE=mirror
COPY12_PAPER=true
COPY12_MIN_COPY_USD=2000
COPY12_MAX_SLIPPAGE_CENTS=5
COPY12_MAX_OPEN_POSITIONS=8
COPY12_PAPER_START_BALANCE=100
COPY12_ENABLED=true

# LB #28 jizzbucket57 | cs2 51% · lol 18% | 15.9c breakeven | 34 entries/mo | +29.8% @1c
COPY13_LABEL=7th-cs2-jizz-c49f
COPY13_WALLETS=0xc49fe658479db29e1a2fefebf0735f657dca9e05
COPY13_MODE=mirror
COPY13_PAPER=true
COPY13_MIN_COPY_USD=0         # spelled out: the shared floor is 25
COPY13_MAX_SLIPPAGE_CENTS=6
COPY13_MAX_OPEN_POSITIONS=8
COPY13_PAPER_START_BALANCE=100
COPY13_ENABLED=true
```

Add the six addresses to `TARGET_WALLETS` (and `WALLET_ALIASES`), then
`npm run build` and `pm2 restart poly-bot --update-env`.

---

## Caveats

1. **Not simulated:** `MAX_OPEN_POSITIONS`, `DAILY_SPEND_LIMIT_USD`, `COPY_DEFER_MAX_PENDING`
   and book depth. Entry counts are an upper bound; the 1,290/mo for Tarot would hit every
   cap the bot has.
2. **Early sellers.** Grades assume the bot buys at their entry and holds to settlement.
   For wallets that sell early most of the time (Tarot 71%, johnbaster 55%, geiye 100%)
   that is not the trade they make.
3. **The deferred price is the last trade, not the ask.** The 1¢ slippage is added on top.
4. **Win rate on future.news ≠ win rate here.** The leaderboard counts transactions;
   this counts resolved positions the bot would have entered after its gates.
5. **A positive CI is evidence, not proof.** 64 wallets were screened, so a few clearing
   a 95% bar is partly chance. Everything goes on paper first.
6. **Display names drift.** Match on address, never name.
