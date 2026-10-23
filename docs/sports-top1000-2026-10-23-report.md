# Top 1,000 sports wallets: who suits the copy bot (2026-10-23)

Data: Polymarket leaderboard, category SPORTS, top 1,000 by 30-day P&L, pulled 2026-10-23.
Per-wallet metrics over the last 90 days. Copy simulation over 90 days of fills, $1 flat stake, held to
resolution, `MAX_BUY_PRICE` 0.9, 15-minute pre-match defer, **each market's own taker fee** (Gamma
`feeSchedule`: 5% on most games, 3% NFL/CFB, 0 where fees are off), sports markets only, and
**slippage measured per trade at the bot's real copy speed** (3 s and 6 s, see below).

Files:
- `sports-top1000-2026-10-23.csv`: all 1,000 wallets with the leaderboard metrics
- `sports-top1000-2026-10-23-shortlist.csv`: the 43 shortlisted wallets with their copy-simulation results
- `screening-2026-10-23-sports-copyslip.json`: the same, with every field

Regenerate (from `apps/bot`):

```
npx tsx src/scripts/esports-leaderboard.ts --category=SPORTS --top=1000
npx tsx src/scripts/analyze-targets.ts <wallets> --copy-slip --max-slip=99 --defer=900000 --max-price=0.9 \
  --scope=sports --fee=market --latency=3 --dump-entries        (and again with --latency=6)
```

## The bot's real copy speed

Measured on the running bots' own fills, 2026-10-19 to 10-23. The PC clock is within 0.04 s of NTP.
Polygon stamps a block about 0.7 s (0.4–1.3 s) ahead of the moment it can be read, which is why the bot's
log shows small negative "after block" times.

| Bot | Measure | Median | p90 |
|---|---|---|---|
| Live, slot 100 (polynode + Alchemy), 29 fills | Our trade's block time minus the target's | **2 s** | **3 s** |
| Paper (Alchemy only), 790 fills | Booked about 0.4–0.6 s later than live, so in the same terms | **≈ 2.5 s** | **≈ 3.5 s** |
| polynode vs Alchemy, 3,058 fills | polynode reports the fill earlier by | 1.4 s | 2.0 s |

Each wallet is graded at **3 s** (live p90 and paper median) and at **6 s** (a cautious margin). A trade's copy
price is the first price another taker paid for that outcome at least that many seconds after the target's fill.
The model was checked against what the bots actually paid on the same trades. At 1–2 s it matches (bias under
0.2¢). At 3–6 s it charges about 0.2–0.5¢ more than the bots really paid, so these grades err on the safe side.

Two rules beyond the plain simulation:
- **Unfillable longshots.** If a trade under 20¢ has no other buyer in the minute after, it is counted as
  not filled. These are stale 1¢ asks the target sniped, which nobody seconds later can get. Without this rule
  arman1969 grades +199%; with it, +6.5%.
- **Slippage cap per wallet.** Each wallet's `MIN_COPY_USD` and `MAX_SLIPPAGE_CENTS` are chosen at 6 s:
  the smallest cap that keeps ≥90% of the best expected monthly profit.

## What the 1,000 look like

| Metric | 10th pct | Median | 90th pct |
|---|---|---|---|
| Prediction score | −11.2 | **+1.2** | +17.2 |
| CLV (¢) | −2.7 | **−0.2** | +9.4 |
| Win rate | 36% | 56% | 94% |
| Held to resolution | 32% | 89% | 100% |

As with esports, the biggest earners mostly don't predict. BreakTheBank (#1, +$8.1M in 30 days) scores −0.6,
HomeRunHazard (#3) −21.9 and UpTheBlues (#5) −8.1. They profit from sizing, hedging or market making,
which a $1 copier can't reproduce.

## Shortlist filters

Same filters as the esports screen:

| Filter | Wallets left |
|---|---|
| Active in the last 3 days | 752 |
| ≥40 positions held to resolution | 578 |
| Held ≥70% | 433 |
| Prediction score > 3¢ | 115 |
| ≥50% of positions in sports | 84 |
| Positive 30-day and all-time P&L | 76 |
| CLV ≥ 0 where measured | **43** |

## Grade A: positive at 6 s, 95% range above zero, both halves positive, profit not carried by one trade

| # | Wallet | Sports | Copies/mo | Slip at 3 s (median/p75/p90) | `MIN_COPY_USD` | `MAX_SLIPPAGE_CENTS` | ROI at 3 s | **ROI at 6 s** | 95% range at 6 s | $/mo at 6 s | Halves | In-play | History |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `0xbedb…c818` (0x84e0… auto-name) | ATP 44%, CFB, NFL | 163 | 0.0 / 0.3 / 1.0¢ | 0 | 1 | +24.9% | **+25.4%** | +5…+57% | **$41.4** | +13 → +38% | 49% | 51 days |
| 2 | **sisioc-74** `0x1e49…5166` | soccer (in-play) | 205 | **8.6 / 16.0 / 31.0¢** | 0 | 10 | +11.8% | **+9.3%** | +0…+19% | $19.0 | +2 → +17% | 99% | 90 days |
| 3 | `0x20d6…3856` (auto-name) | CFB, NFL, MLB | 43 | 1.0 / 1.0 / 1.0¢ | 500 | 1 | +37.4% | **+31.7%** | +4…+64% | $13.5 | +31 → +33% | 44% | 90 days |
| 4 | **Kch-Temp** `0x9243…658e` | NFL, CFB (pre-match) | 58 | 1.0 / 1.0 / 1.1¢ | 500 | 3 | +16.2% | **+16.2%** | +1…+32% | $9.3 | +16 → +16% | 0% | 89 days |
| 5 | **hi774c** `0x21f3…35e3` | MLB, CFB, WNBA | 43 | 1.0 / 1.0 / 2.0¢ | 5000 | 1 | +18.4% | **+18.1%** | +1…+34% | $7.8 | +14 → +22% | 9% | 90 days |
| 6 | `0x7d3b…55b8` | soccer | 34 | 0.0 / 0.0 / 0.4¢ | 100 | 2 | +16.8% | **+16.8%** | +0…+32% | $5.8 | +17 → +16% | 30% | 61 days |

Together about **$97/month at $1 stakes** at the 6 s speed, from about 550 copies a month.

Full addresses:
1. `0xbedbfed921367b21a2fb20f9e214d1c109d1c818`: the clearest edge. Slippage is almost zero at both speeds, and it
   doesn't depend on longshots (+18.7% without trades under 20¢). Only 51 days of history.
2. `0x1e49f16ab8c96836fbc3a5b8b0c233e99f125166` (sisioc-74): **the most speed-sensitive.** Median slippage is 8.6¢,
   and it loses 2.5 points from 3 s to 6 s. Copy only if the paper bot's real slippage holds near 9¢.
3. `0x20d6436849f930584892730c7f96ebb2ac763856`: only its ≥$500 bets. +$256k on the board this month.
4. `0x924379a79c64b77ad5816ad362122a5f6228658e` (Kch-Temp): #9 on the board (+$900k in 30 days). Bets only pre-match,
   so most entries are deferred to 15 minutes before kickoff and slippage is irrelevant. Mostly 3% NFL/CFB fees.
5. `0x21f333307ac6d2e65ac82f014b3dd2b64cbc35e3` (hi774c): only its ≥$5,000 bets. Steady in both halves, top trade 3%.
6. `0x7d3b7ff761d046f5dc1d972e8a755dc1eccf55b8`: low volume (34 a month), 80% win rate at a median entry of 69¢.

## Grade B: positive at 6 s and steady, but the 95% range reaches below zero

| Wallet | Sports | Copies/mo | Slip median at 3 s | Config (min$ / cap) | ROI at 6 s | 95% range | $/mo | Note |
|---|---|---|---|---|---|---|---|---|
| coconout `0xb0f6…f6ac` | soccer, in-play | 133 | 6.0¢ | 0 / 10 | +14.3% | −3…+35% | $19.0 | 42 days old, high slippage |
| Rocky31 `0x17d8…b4a6` | soccer, in-play | 164 | 6.6¢ | 100 / 8 | +10.9% | −4…+27% | $17.9 | 37 days old; +14.5% at 3 s |
| DelidelaDele `0x95c6…1508` | soccer, MLS | 34 | 1.0¢ | 2000 / 8 | +37.6% | +4…+71% | $13.0 | 39 days old; fading +63% → +13% |
| DolphinBaller `0xf60a…80f4` | EPL, NBA, NFL | 36 | 1.0¢ | 0 / 1 | +34.3% | −3…+74% | $12.3 | Small sample |
| LSS1 `0x26d3…8a20` | soccer, in-play | 708 | 0.1¢ | 0 / 5 | +1.6% | −1…+5% | $11.4 | Thin edge, high volume |
| SadSquid54333 `0x1449…a618` | NBA, NFL | 75 | 0.0¢ | 100 / 1 | +12.1% | −2…+25% | $9.1 | |
| royalestake `0xfb68…a240` | NFL, NHL, CFB | 86 | 0.3¢ | 0 / 1 | +10.2% | −4…+24% | $8.8 | Fading +17% → +3% |
| TheComboConnoisseur `0x8314…0f1e` | mixed | 226 | 1.0¢ | 100 / 2 | +3.8% | −4…+12% | $8.5 | Thin edge |
| theowalcott `0x7ad7…42aa` | soccer, MLS | 64 | 0.0¢ | 0 / 4 | +10.5% | −5…+25% | $6.7 | |

## Notable rejections

| Wallet | Plain simulation | Real-speed grade | Why |
|---|---|---|---|
| arman1969 `0xeda6…84c5` | +199% | C · +6.5% | 14% of entries are 1¢ in-play fills of $0–13 that nobody else got; without them the edge is gone |
| fortuneking `0x86c8…c867` | +114% | C · +26.8% | Strong, but one trade is 27% of profit and the 95% range starts at −0.6%. Re-screen in a month |
| 0x241a… `0x241a…a9c8` | — | C · +31.9% | 29 days old, top trade 30% of profit |
| spyGoodLuck77, Lilybaeum, cruzzzz, Bagwell306 | | X | Negative at real slippage (in-play soccer/tennis with 2–17¢ slippage, or no edge) |

## Recommendation

Added 2026-10-23 as **paper bots** in the sports block, slots 71–76, as the 10th screening generation (`9th-` is already the esports watch list in `WALLET_ALIASES`):

```
# 10th generation: docs/sports-top1000-2026-10-23-report.md (graded at the 6 s copy speed)
COPY71_LABEL=10th-multi-anon-bedb
COPY71_WALLETS=0xbedbfed921367b21a2fb20f9e214d1c109d1c818
COPY71_MIN_COPY_USD=0
COPY71_MAX_SLIPPAGE_CENTS=1

COPY72_LABEL=10th-soccer-sisioc-1e49
COPY72_WALLETS=0x1e49f16ab8c96836fbc3a5b8b0c233e99f125166
COPY72_MIN_COPY_USD=0
COPY72_MAX_SLIPPAGE_CENTS=10

COPY73_LABEL=10th-usfb-anon-20d6
COPY73_WALLETS=0x20d6436849f930584892730c7f96ebb2ac763856
COPY73_MIN_COPY_USD=500
COPY73_MAX_SLIPPAGE_CENTS=1

COPY74_LABEL=10th-nfl-kchtemp-9243
COPY74_WALLETS=0x924379a79c64b77ad5816ad362122a5f6228658e
COPY74_MIN_COPY_USD=500
COPY74_MAX_SLIPPAGE_CENTS=3

COPY75_LABEL=10th-multi-hi774c-21f3
COPY75_WALLETS=0x21f333307ac6d2e65ac82f014b3dd2b64cbc35e3
COPY75_MIN_COPY_USD=5000
COPY75_MAX_SLIPPAGE_CENTS=1

COPY76_LABEL=10th-soccer-anon-7d3b
COPY76_WALLETS=0x7d3b7ff761d046f5dc1d972e8a755dc1eccf55b8
COPY76_MIN_COPY_USD=100
COPY76_MAX_SLIPPAGE_CENTS=2

# each, so no paper limit binds (CLAUDE.md):
COPY7x_MODE=mirror
COPY7x_PAPER=true
COPY7x_MAX_OPEN_POSITIONS=1000
COPY7x_DAILY_SPEND_LIMIT_USD=1000
COPY7x_DEFER_MAX_PENDING=100   # the shared 8 would drop pre-match entries the screen counted
COPY7x_PAPER_START_BALANCE=1000
COPY7x_ENABLED=true
```

Notes:
- Every bot sets its own `MIN_COPY_USD`: the shared `MIN_COPY_USD=25` is not the value graded here.
- The six wallets are also in `TARGET_WALLETS` and `WALLET_ALIASES` (the config requires it), unmuted like the
  8th generation, so their buys reach the alert channel too.
- The sports block reads its own feed, `POLYGON_RPC_URL_3`.
- Watch **sisioc-74**'s real slippage against the 8.6¢ median. It is the only one whose edge depends on speed.
- For a live sports bot later: use polynode (≈2 s, close to the 3 s grade) and `MAX_DAYS_TO_END=3`.

## Caveats

- Sports markets are matched by the league code that starts their slug (Gamma's 491 codes, `market-class.ts`).
  Futures and props without a league prefix are left out of both the metrics and the simulation. The bot's tag-based
  sports scope would copy them; a live bot's `MAX_DAYS_TO_END=3` drops most of them.
- The copy-speed calibration uses 4 days of esports and weather fills. No sports bot has run since the ranges
  changed, so the paper bots' first week is the real test of sports slippage.
- Wallets under 60 days old (0xbedb at 51, 0x7d3b at 61) carry the risk of a short record.
- The 95% ranges are bootstrap intervals on per-trade profit. Monthly $ figures are at $1 flat stakes.
- Leaderboard and metrics are a 2026-10-23 snapshot.
