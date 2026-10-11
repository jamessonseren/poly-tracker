# future.news esports screening — top 30 by 30-day P&L

> **Superseded 2026-10-11 — see `WALLET-RANKING.md`.** These figures grade in-play entries the bot
> no longer takes (`COPY_PREGAME_ONLY=true`); re-graded under the current bot there.

Source: `docs/futurenews-esports-30d.csv` (future.news Smart Money, esports, 30-day window).
Screened with `analyze-targets --days=90`, graded the way this bot actually trades:
**flat $1 stake, slipped, held to resolution**, with the copier's real gates applied in
order (`MAX_BUY_PRICE` → `MIN_COPY_USD` summed over 15 minutes → one entry per token, ever).

Full machine-readable output: `docs/futurenews-top30-analysis.json`.

---

## Headline: this pool is much stronger than the Polymarket-derived batch

| | Polymarket top-30 batch | **future.news top-30** |
|---|---|---|
| screened | 10 | **30** |
| profitable at 2¢ slippage | 9 | **30 (all of them)** |
| breakeven above our p90 fill (2.84¢) | 4 | **27** |
| 95% CI lower bound above zero | 0 | **5** |

Not one of the thirty is unprofitable at realistic slippage, and **5 have a
confidence interval that never crosses zero** — something no wallet in the previous batch
managed. future.news's "Smart Money" filter is doing real work that a raw P&L
leaderboard does not.

## Slippage calibration

Our own measured live fills: **1.00¢ median, 1.24¢ p75, 2.84¢ p90, 4.08¢ max** (56 fills).
So `ROI@1¢` is the realistic column and `ROI@2¢` is conservative. **Breakeven (BE)** —
the slippage at which each edge dies — is the column that decides whether a target is
copyable at all: below 2.84¢ and our worst tenth of fills lose money.

---

## Full results

Sorted by projected dollars per month at our measured 1¢ slippage.

| # | wallet | mix | span | `MIN_COPY_USD` | entries/mo | win | ROI@1¢ | ROI@2¢ | $/mo@1¢ | **BE¢** | 95% CI | 1st→2nd half |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `Future-Tarot-Trader` | lol 99% · other 1% | 58d | 0 | 1376 | 52% | +12.7% | +8.2% | $174.16 | **4.4** | +2.1%…+14.9% | +6.7%→+9.7% |
| 2 | `0x7A3f9C2D8b41E6a570F2` | lol 69% · cs2 31% | 2d | 100 | 477 | 72% | +30.1% | +27.6% | $143.68 | **16.6** | −0.9%…+56.7% | +22.0%→+33.0% |
| 3 | `0x99a093771ad58bcfc302` | cs2 91% · other 5% | 30d | 0 | 2815 | 50% | +4.3% | +0.2% | $121.83 | **2.0** | −5.4%…+6.2% | −1.7%→+2.0% |
| 4 | `johnbaster` | lol 100% | 88d | 0 | 508 | 53% | +13.0% | +9.5% | $65.78 | **5.5** | +2.4%…+16.9% | +11.4%→+7.6% |
| 5 | `0x29b52d98ac9ef9414b04` | cs2 100% | 90d | 0 | 1015 | 54% | +5.8% | +3.7% | $59.35 | **3.8** | +0.0%…+7.2% | −0.8%→+8.2% |
| 6 | `trgparking` | lol 71% · dota2 12% | 90d | 0 | 603 | 49% | +9.6% | +6.0% | $57.62 | **4.0** | −0.8%…+13.1% | +4.3%→+7.7% |
| 7 | `DanNgl` | lol 79% · dota2 21% | 18d | 1000 | 200 | 55% | +23.7% | +20.8% | $47.53 | **10.9** | −2.0%…+43.9% | +32.6%→+8.9% |
| 8 | `black-rabbit` | cs2 35% · other 26% | 90d | 0 | 795 | 52% | +5.1% | +2.5% | $40.31 | **3.1** | −2.1%…+7.3% | +4.0%→+1.0% |
| 9 | `calculate10` | lol 100% | 32d | 250 | 980 | 59% | +3.4% | +1.2% | $33.58 | **2.6** | −5.3%…+7.7% | +2.5%→−0.1% |
| 10 | `LETMEEAT` ✓ | lol 49% · dota2 18% | 90d | 0 | 481 | 46% | +6.8% | +3.8% | $32.88 | **3.4** | −3.0%…+10.8% | +0.4%→+7.2% |
| 11 | `geiyecapixie` | lol 100% | 89d | 100 | 178 | 63% | +18.0% | +14.8% | $31.96 | **8.3** | +4.5%…+26.4% | +14.0%→+15.6% |
| 12 | `vananal0318` ✓ | lol 97% · other 1% | 89d | 0 | 165 | 56% | +17.2% | +14.0% | $28.36 | **7.4** | +2.5%…+26.5% | +3.2%→+24.7% |
| 13 | `0xF201A19b43471261A3c1` | lol 72% · dota2 28% | 90d | 1000 | 364 | 53% | +7.7% | +5.1% | $27.94 | **4.2** | −1.7%…+12.8% | −1.7%→+11.9% |
| 14 | `sulumos` | lol 39% · other 35% | 89d | 250 | 173 | 43% | +14.3% | +10.2% | $24.78 | **5.0** | −4.1%…+24.8% | +4.6%→+15.8% |
| 15 | `vibing123` | cs2 30% · lol 28% | 90d | 500 | 492 | 54% | +4.7% | +2.4% | $22.93 | **3.2** | −3.0%…+7.9% | −1.9%→+6.8% |
| 16 | `pauleta23` | mlb 29% · other 26% | 90d | 500 | 575 | 65% | +3.8% | +1.9% | $21.79 | **3.0** | −2.5%…+6.2% | +0.3%→+3.4% |
| 17 | `Sunshine.Smile` ✓ | lol 55% · dota2 40% | 90d | 250 | 384 | 58% | +4.7% | +2.6% | $18.03 | **3.4** | −3.0%…+8.2% | −0.1%→+5.4% |
| 18 | `CyberScore.live` | dota2 98% · other 1% | 90d | 0 | 186 | 46% | +9.4% | +6.7% | $17.56 | **4.7** | −4.2%…+17.0% | +10.4%→+2.9% |
| 19 | `Wiretransferxyz` | cs2 75% · other 25% | 90d | 100 | 256 | 55% | +6.8% | +4.5% | $17.36 | **4.1** | −3.5%…+12.2% | +4.1%→+4.8% |
| 20 | `DoNotTailMe` ✓ | lol 89% · dota2 10% | 18d | 10000 | 127 | 66% | +13.4% | +11.4% | $17.02 | **8.6** | −7.9%…+29.5% | +3.7%→+18.9% |
| 21 | `Sisyphus-` ✓ | dota2 100% | 89d | 1000 | 169 | 62% | +9.3% | +7.3% | $15.74 | **5.9** | −0.6%…+15.1% | +3.2%→+11.3% |
| 22 | `casualbet2020` ✓ | other 76% · cs2 9% | 90d | 0 | 120 | 56% | +12.9% | +10.0% | $15.46 | **6.2** | −2.2%…+23.7% | +5.3%→+14.6% |
| 23 | `JustADonk` ✓ | lol 41% · other 26% | 85d | 2000 | 293 | 62% | +4.6% | +2.6% | $13.35 | **3.4** | −3.7%…+8.9% | +0.5%→+4.7% |
| 24 | `SPCEXBUYER` | lol 40% · cs2 20% | 76d | 500 | 262 | 51% | +4.6% | +2.2% | $12.09 | **3.0** | −6.8%…+10.7% | −3.3%→+7.7% |
| 25 | `BrotherObama` | lol 93% · other 4% | 55d | 5000 | 78 | 43% | +15.2% | +12.0% | $11.82 | **6.3** | −10.8%…+34.8% | +30.2%→−6.2% |
| 26 | `Gooooooollllllllll` | lol 65% · other 24% | 90d | 500 | 237 | 55% | +4.5% | +2.4% | $10.71 | **3.2** | −5.1%…+10.2% | −8.9%→+13.6% |
| 27 | `drunkdegenerate` | lol 93% · dota2 7% | 66d | 500 | 87 | 56% | +9.7% | +7.4% | $8.46 | **5.5** | −8.0%…+22.6% | −1.9%→+16.6% |
| 28 | `WhattDoyoumean` | other 89% · ufc 4% | 89d | 0 | 79 | 48% | +6.3% | +3.5% | $4.95 | **3.4** | −11.4%…+20.0% | +6.1%→+0.9% |
| 29 | `PEYZ-BIGGEST-FAN` | lol 65% · other 29% | 89d | 5000 | 107 | 60% | +3.9% | +2.0% | $4.18 | **3.1** | −8.0%…+12.5% | +2.2%→+1.8% |
| 30 | `djdjdjekekekfan6969` | cs2 61% · other 15% | 90d | 0 | 118 | 48% | +3.1% | +0.5% | $3.70 | **2.2** | −12.2%…+13.2% | −9.0%→+10.0% |

✓ = already in `TARGET_WALLETS`.

---

## Tier A — breakeven clears our p90 *and* the confidence interval never crosses zero

These are the only wallets in either batch where the statistics say the edge is
real rather than merely observed.

| wallet | span | `MIN_COPY_USD` | entries/mo | ROI@1¢ | BE¢ | 95% CI | why |
|---|---|---|---|---|---|---|---|
| `Future-Tarot-Trader` | 58d | 0 | 1376 | +12.7% | 4.4 | +2.1%…+14.9% | 100% taker · 97% in-play · top trade 2% of gross |
| `johnbaster` | 88d | 0 | 508 | +13.0% | 5.5 | +2.4%…+16.9% | 78% taker · 99% in-play · top trade 3% of gross |
| `0x29b52d98ac9ef9414b04` | 90d | 0 | 1015 | +5.8% | 3.8 | +0.0%…+7.2% | 98% taker · 0% in-play · top trade 0% of gross |
| `geiyecapixie` | 89d | 100 | 178 | +18.0% | 8.3 | +4.5%…+26.4% | 83% taker · 100% in-play · top trade 5% of gross |
| `vananal0318` ✓ | 89d | 0 | 165 | +17.2% | 7.4 | +2.5%…+26.5% | 52% taker · 95% in-play · top trade 3% of gross |

## Tier B — breakeven clears our p90, CI dips slightly negative

| wallet | span | `MIN_COPY_USD` | entries/mo | ROI@1¢ | BE¢ | 95% CI | drawdown |
|---|---|---|---|---|---|---|---|
| `trgparking` | 90d | 0 | 603 | +9.6% | 4.0 | −0.8%…+13.1% | −$24 |
| `black-rabbit` | 90d | 0 | 795 | +5.1% | 3.1 | −2.1%…+7.3% | −$21 |
| `LETMEEAT` ✓ | 90d | 0 | 481 | +6.8% | 3.4 | −3.0%…+10.8% | −$31 |
| `0xF201A19b43471261A3c1` | 90d | 1000 | 364 | +7.7% | 4.2 | −1.7%…+12.8% | −$24 |
| `sulumos` | 89d | 250 | 173 | +14.3% | 5.0 | −4.1%…+24.8% | −$30 |
| `vibing123` | 90d | 500 | 492 | +4.7% | 3.2 | −3.0%…+7.9% | −$35 |
| `pauleta23` | 90d | 500 | 575 | +3.8% | 3.0 | −2.5%…+6.2% | −$21 |
| `Sunshine.Smile` ✓ | 90d | 250 | 384 | +4.7% | 3.4 | −3.0%…+8.2% | −$20 |
| `CyberScore.live` | 90d | 0 | 186 | +9.4% | 4.7 | −4.2%…+17.0% | −$20 |
| `Wiretransferxyz` | 90d | 100 | 256 | +6.8% | 4.1 | −3.5%…+12.2% | −$24 |
| `Sisyphus-` ✓ | 89d | 1000 | 169 | +9.3% | 5.9 | −0.6%…+15.1% | −$17 |
| `casualbet2020` ✓ | 90d | 0 | 120 | +12.9% | 6.2 | −2.2%…+23.7% | −$18 |
| `JustADonk` ✓ | 85d | 2000 | 293 | +4.6% | 3.4 | −3.7%…+8.9% | −$24 |

## Tier C — profitable, but the edge dies inside our own slippage distribution

Breakeven below 2.84¢ means the worst tenth of our fills lose money on these.
Not worthless, but they need a tight `MAX_SLIPPAGE_CENTS` and close watching.

| wallet | span | BE¢ | ROI@1¢ | ROI@2¢ | note |
|---|---|---|---|---|---|
| `SPCEXBUYER` | 76d | 3.0 | +4.6% | +2.2% |  |
| `BrotherObama` | 55d | 6.3 | +15.2% | +12.0% |  |
| `Gooooooollllllllll` | 90d | 3.2 | +4.5% | +2.4% |  |
| `drunkdegenerate` | 66d | 5.5 | +9.7% | +7.4% |  |
| `WhattDoyoumean` | 89d | 3.4 | +6.3% | +3.5% |  |
| `PEYZ-BIGGEST-FAN` | 89d | 3.1 | +3.9% | +2.0% |  |
| `djdjdjekekekfan6969` | 90d | 2.2 | +3.1% | +0.5% | BE below our p90 fill |

## Too little history to judge

| wallet | span | entries/mo | ROI@2¢ | BE¢ | why it is excluded |
|---|---|---|---|---|---|
| `0x7A3f9C2D8b41E6a570F2` | **2d** | 477 | +27.6% | 16.6 | brand-new wallet — the numbers are noise |
| `0x99a093771ad58bcfc302` | **30d** | 2815 | +0.2% | 2.0 | under 45 days of history |
| `DanNgl` | **18d** | 200 | +20.8% | 10.9 | under 45 days of history |
| `calculate10` | **32d** | 980 | +1.2% | 2.6 | under 45 days of history |
| `DoNotTailMe` | **18d** | 127 | +11.4% | 8.6 | under 45 days of history |

---

## Recommended `.env`

Four new slots. `vananal0318` is deliberately absent — it is `0xb589734f`, the wallet
bot 3 already trades live, and its appearance in Tier A is a useful independent
confirmation of that choice rather than a new opportunity.

```ini
# lol 99% · other 1% · dota2 0% · cs2 0% | 4.4c breakeven | 1376 entries/mo
# 12.7% ROI at our 1c median fill, 8.2% at 2c
COPY16_LABEL=lol-tarot-10ef
COPY16_WALLETS=0x10ef48324b3ebc06d9137794c70285e8e37a7d7b
COPY16_MODE=mirror
COPY16_PAPER=true
COPY16_MIN_COPY_USD=0        # spelled out: the shared floor is 25
COPY16_MAX_SLIPPAGE_CENTS=3
COPY16_MAX_OPEN_POSITIONS=70
COPY16_DAILY_SPEND_LIMIT_USD=60
COPY16_PAPER_START_BALANCE=100
COPY16_ENABLED=true

# lol 100% | 5.5c breakeven | 508 entries/mo
# 13.0% ROI at our 1c median fill, 9.5% at 2c
COPY17_LABEL=lol-johnb-3186
COPY17_WALLETS=0x31864feb9d25dee93728c6225ba891530967e9ca
COPY17_MODE=mirror
COPY17_PAPER=true
COPY17_MIN_COPY_USD=0        # spelled out: the shared floor is 25
COPY17_MAX_SLIPPAGE_CENTS=3
COPY17_MAX_OPEN_POSITIONS=30
COPY17_DAILY_SPEND_LIMIT_USD=30
COPY17_PAPER_START_BALANCE=100
COPY17_ENABLED=true

# cs2 100% | 3.8c breakeven | 1015 entries/mo
# 5.8% ROI at our 1c median fill, 3.7% at 2c
COPY18_LABEL=cs2-29b5
COPY18_WALLETS=0x29b52d98ac9ef9414b04164246c95bc63d74cc6c
COPY18_MODE=mirror
COPY18_PAPER=true
COPY18_MIN_COPY_USD=0        # spelled out: the shared floor is 25
COPY18_MAX_SLIPPAGE_CENTS=2
COPY18_MAX_OPEN_POSITIONS=55
COPY18_DAILY_SPEND_LIMIT_USD=50
COPY18_PAPER_START_BALANCE=100
COPY18_ENABLED=true

# lol 100% | 8.3c breakeven | 178 entries/mo
# 18.0% ROI at our 1c median fill, 14.8% at 2c
COPY19_LABEL=lol-geiye-cae6
COPY19_WALLETS=0xcae693bcf9696a2ebf0a62de767719b45f354f85
COPY19_MODE=mirror
COPY19_PAPER=true
COPY19_MIN_COPY_USD=100
COPY19_MAX_SLIPPAGE_CENTS=5
COPY19_MAX_OPEN_POSITIONS=10
COPY19_DAILY_SPEND_LIMIT_USD=20
COPY19_PAPER_START_BALANCE=100
COPY19_ENABLED=true

```

### Capital these need

Sized on our own measured behaviour: ~4.1h median hold to resolution and a **7.4×**
evening burst over the average, both taken from this bot's production history.

| bot | entries/day | avg open | projected peak | capital at $1/entry |
|---|---|---|---|---|
| `lol-tarot-10ef` | 45.2 | 7.7 | **58** | $58 |
| `lol-johnb-3186` | 16.7 | 2.9 | **22** | $22 |
| `cs2-29b5` | 33.4 | 5.7 | **43** | $43 |
| `lol-geiye-cae6` | 5.8 | 1.0 | **8** | $8 |
| **total** | | | **131** | **$131** |

That is the number to weigh against the funder's current balance. These are
higher-frequency wallets than the previous batch — `cs2-29b5` alone fires ~33
entries a day — so they are cheap to run on paper and materially more expensive
to promote.

## Caveats — read before promoting any of these

1. **Two Tier A wallets trade out early, and the grading assumes they do not.**
   `geiyecapixie` sells ≥50% of a position **100%** of the time and
   `Future-Tarot-Trader` **73%** of the time. Every figure here grades the trade
   as *entered at their price and held to settlement*, which is what
   `COPY_EXIT_MODE=manual` actually does — but it is not the trade those two
   wallets make. The gap between the two is unmeasured, and it is largest
   exactly where the sell share is highest. `cs2-29b5` (0% sells) and
   `johnbaster` (53%) are cleaner reads.

2. **The 30-day leaderboard P&L and the 90-day screening disagree, on purpose.**
   `SPCEXBUYER` tops the board at **+$3.14M** and screens at **+2.2% ROI**, worth
   about $6/month to a flat-$1 copier. Leaderboard rank measures absolute profit,
   which rewards position sizing this bot cannot reproduce. The two columns answer
   different questions and the screening is the one that predicts your outcome.

3. **`0x7A3f9C2D` has two days of history.** It shows the best ROI in the whole
   set (+27.6% at 2¢, 16.6¢ breakeven) and it is the least trustworthy row in the
   file. That correlation between attractive numbers and thin evidence has now
   appeared in both batches.

4. **Win rate on the leaderboard is not win rate in the screening.** `johnbaster`
   shows **25.5%** on future.news and **53%** here. The leaderboard counts every
   transaction; the screening counts resolved positions this bot would have
   entered after its gates. Neither is wrong — but do not read the leaderboard
   column as a copyability signal.

5. **Everything is paper first.** The screening models the copier's gates but not
   book depth, `MAX_OPEN_POSITIONS` or the daily limit, so entry counts are an
   upper bound. Two weeks of live-feed paper measures what the projection cannot.

6. **CLV is present in the source data and unused here.** future.news reports
   closing-line value per wallet, which is the strongest known skill signal in
   betting markets and is precisely what a late-arriving copier gives up. It is
   carried in `docs/futurenews-esports-30d.csv` and is worth folding into the next
   screening pass.
