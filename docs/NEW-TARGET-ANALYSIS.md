# New target screening — 10 candidates

> **Superseded 2026-10-11 — see `WALLET-RANKING.md`.** These figures grade in-play entries the bot
> no longer takes (`COPY_PREGAME_ONLY=true`); re-graded under the current bot there.

Generated from `npx tsx src/scripts/analyze-targets.ts --days=90`, graded the way
this bot actually trades: **flat $1 stake, slipped, held to resolution**, with the
copier's real gates applied in order (`MAX_BUY_PRICE` → `MIN_COPY_USD` summed over
a 15-minute window → one entry per token, ever).

Full machine-readable output: `docs/new-targets.json`.

---

## The number everything hinges on: slippage

The screening script defaults to a 2¢ slippage assumption. That assumption is not a
guess any more — this bot has 56 real live fills on the books, and the actual
distribution is:

| | median | mean | p75 | p90 | max |
|---|---|---|---|---|---|
| **live** (56 fills) | **1.00¢** | 0.70¢ | 1.24¢ | 2.84¢ | 4.08¢ |
| paper (42 fills) | 1.00¢ | 0.67¢ | 1.00¢ | 1.52¢ | 4.00¢ |

So real slippage is about **half** what the model assumed. That is good news, but it
also means the headline number swings violently with the assumption:

| assumption | portfolio $/month (8 usable targets) |
|---|---|
| 1¢ (measured median) | **+$174.94** |
| 2¢ (script default) | **+$35.74** |

A 1¢ change in slippage costs ~80% of the projected profit. **Breakeven slippage
(`BE¢`) is therefore the most important column in the table below** — it is how much
slippage each edge can absorb before it dies. A target whose BE sits below 2.84¢ (our
measured p90) will lose money on its worst 10% of fills.

---

## Ranked results

Sorted by projected $/month at the measured 1¢ slippage, at each wallet's best
`MIN_COPY_USD`.

| # | wallet | mix | span | `MIN_COPY_USD` | entries/mo | win | ROI@1¢ | ROI@2¢ | $/mo@1¢ | **BE¢** | 95% CI | 1st→2nd half |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `0x6e2c0e94` | cs2 94% | 33d | 0 | 2257 | 50% | +4.9% | +1.1% | +$111.67 | 2.3 | −4.7…+7.7% | +1.5→+0.6% |
| 2 | `0xf23c5bc7` | lol 86% | **14d** | 100 | 486 | 61% | +9.7% | +7.6% | +$47.26 | 6.0 | −4.6…+20.6% | +4.6→+10.7% |
| 3 | `0x2c335066` | atp 23% mlb 21% | 50d | 500 | 2088 | 53% | +2.2% | −1.5% | +$46.54 | 1.5 | −6.2…+3.4% | +2.8→−5.7% |
| 4 | `0x8c0b024c` | lol 48% dota2 19% | 89d | 0 | 480 | 45% | +7.7% | +4.5% | +$36.73 | 3.6 | −2.7…+11.6% | +1.8→+7.2% |
| 5 | `0xd3b034d7` | lol 56% dota2 39% | 90d | 250 | 384 | 58% | +5.8% | +3.7% | +$22.39 | 3.9 | −2.1…+9.8% | +3.4→+4.1% |
| 6 | `0x01e6e3c5` | lol 42% other 25% | 81d | 500 | 371 | 59% | +4.5% | +2.3% | +$16.53 | 3.2 | −4.0…+8.6% | +2.3→+2.4% |
| 7 | `0x6b97ebe9` | lol 30% cs2 28% | 90d | 0 | 734 | 51% | +2.2% | −0.2% | +$16.34 | 1.9 | −5.3…+4.9% | −6.3→+5.8% |
| 8 | `0x65c18d74` | other 76% | 90d | 0 | 118 | 55% | +13.4% | +10.4% | +$15.79 | 6.3 | −1.9…+25.0% | +7.9→+12.9% |
| 9 | `0xf3ce7f04` | dota2 100% | 90d | 1000 | 169 | 61% | +7.3% | +5.3% | +$12.40 | 4.9 | −2.6…+13.7% | +1.6→+9.1% |
| 10 | `0xcd30f469` | lol 40% cs2 20% | 71d | 500 | 270 | 50% | +3.0% | +0.7% | +$8.22 | 2.3 | −7.9…+9.7% | −3.5→+5.0% |

### Risk shape at the chosen filter

| wallet | fills | resolved | drawdown | worst streak | top trade | taker% | in-play% | med price | sells early | hold |
|---|---|---|---|---|---|---|---|---|---|---|
| `0x6e2c0e94` | 198,071 | 2,388 | −$62 | 4 | 3% | 53% | 87% | 49¢ | 11% | 0.7h |
| `0xf23c5bc7` | 3,179 | 226 | −$10 | 4 | 3% | 61% | 96% | 57¢ | 5% | 0.3h |
| `0x8c0b024c` | 34,161 | 1,409 | −$29 | 9 | 1% | 34% | 85% | 45¢ | 19% | 0.2h |
| `0xd3b034d7` | 16,638 | 1,135 | −$20 | 6 | 1% | 77% | 98% | 55¢ | 4% | 0.3h |
| `0x01e6e3c5` | 14,551 | 954 | −$24 | **12** | 1% | 49% | 71% | 58¢ | 11% | 0.6h |
| `0x6b97ebe9` | 24,032 | 1,478 | −$90 | 10 | 1% | 54% | 42% | 50¢ | 11% | 2.3h |
| `0x65c18d74` | 5,852 | 348 | −$18 | 7 | 7% | 50% | 29% | 48¢ | 0% | 0.0h |
| `0xf3ce7f04` | 1,474 | 500 | −$17 | 7 | 1% | 100% | 100% | 57¢ | 1% | 0.2h |
| `0xcd30f469` | 39,724 | 583 | −$38 | 9 | 2% | 62% | 63% | 48¢ | 13% | 1.2h |
| `0x2c335066` | 199,920 | — | −$135 | 7 | — | 52% | 71% | 51¢ | 0% | — |

---

## Verdict by tier

### ✅ Adopt — 4 targets

Full 90-day history, breakeven slippage comfortably above the measured median, and
stable or improving across the window.

| wallet | why | `MIN_COPY_USD` |
|---|---|---|
| `0x8c0b024c` | 89d, BE 3.6¢, +$36.73/mo, improving (+1.8→+7.2%), top trade only 1% of gross | 0 |
| `0xd3b034d7` | 90d, BE 3.9¢, **most stable of all ten** (+3.4→+4.1%), 58% win, smallest drawdown at −$20 | 250 |
| `0xf3ce7f04` | 90d, BE 4.9¢, pure dota2, **100% taker** (no maker-fill problem at all), 61% win | 1000 |
| `0x65c18d74` | 90d, **best BE at 6.3¢** and best ROI (+13.4%), only 29% in-play | 0 |

Combined: **~1,151 entries/month · +$87/mo at 1¢ · +$57/mo at 2¢**.

### ⏸ Paper first — 3 targets

Real edges, but the evidence isn't there yet. Run these as paper bots for 2–4 weeks.

| wallet | blocker |
|---|---|
| `0x6e2c0e94` | Biggest projected earner (+$111/mo) but **BE is only 2.3¢ — below our p90 of 2.84¢**, so the worst 10% of fills lose money. Only 33 days of history. Also 2,257 entries/mo = ~74/day, which alone exceeds the current `COPY_DAILY_SPEND_LIMIT_USD=100`. |
| `0xf23c5bc7` | Best risk-adjusted profile on paper (BE 6.0¢, +9.7% ROI) but **only 14 days of history**. 226 resolved trades is not enough to separate skill from a hot fortnight. |
| `0x01e6e3c5` | Solid and flat (+2.3→+2.4%) but a **12-trade losing streak** is the worst in the set, and BE 3.2¢ leaves little room. |

### ❌ Reject — 3 targets

| wallet | reason |
|---|---|
| `0x2c335066` | **Negative at realistic slippage** (−1.5% @2¢) and deteriorating hard (+2.8% → −5.7%). BE 1.5¢ is below our median fill. Worst drawdown of the set at −$135. |
| `0x6b97ebe9` | BE 1.9¢ — dies inside our own slippage distribution. Unstable (−6.3% → +5.8%), −$90 drawdown. Marginal at best. |
| `0xcd30f469` | 50% win rate, BE 2.3¢, CI spans −7.9% to +9.7% — statistically indistinguishable from noise despite 71 days of data. |

---

## Recommended `.env`

Slot these into the bays freed by removing `solo-a9c` (bot 5, −$3.53 realised over
15 closed). Keep `solo-b58` (bot 3, LIVE, +$15.22) exactly as it is.

```ini
# ── adopt tier: paper first, promote individually on 2 weeks of live-feed data ──

COPY5_LABEL=lol-8c0b
COPY5_WALLETS=0x8c0b024c17831a0dde038547b7e791ae6a0d7aa5
COPY5_MODE=mirror
COPY5_PAPER=true
COPY5_MIN_COPY_USD=0            # its edge is in ALL its trades; filtering only loses volume
COPY5_MAX_SLIPPAGE_CENTS=2      # BE 3.6c — cap well under it
COPY5_MAX_OPEN_POSITIONS=8
COPY5_PAPER_START_BALANCE=100
COPY5_ENABLED=true

COPY6_LABEL=lol-dota-d3b0
COPY6_WALLETS=0xd3b034d7bfb2473fb252d0414646d9786bac329e
COPY6_MODE=mirror
COPY6_PAPER=true
COPY6_MIN_COPY_USD=250
COPY6_MAX_SLIPPAGE_CENTS=2      # BE 3.9c
COPY6_MAX_OPEN_POSITIONS=8
COPY6_PAPER_START_BALANCE=100
COPY6_ENABLED=true

COPY7_LABEL=dota-f3ce
COPY7_WALLETS=0xf3ce7f04dde4f8c5aed19a20e5ecd8520e5ca57a
COPY7_MODE=mirror
COPY7_PAPER=true
COPY7_MIN_COPY_USD=1000         # big-size wallet: median trade is $1,032
COPY7_MAX_SLIPPAGE_CENTS=3      # BE 4.9c affords a little more room
COPY7_MAX_OPEN_POSITIONS=6
COPY7_PAPER_START_BALANCE=100
COPY7_ENABLED=true

COPY8_LABEL=mixed-65c1
COPY8_WALLETS=0x65c18d740c8246af3353741c0b32e4b6da552988
COPY8_MODE=mirror
COPY8_PAPER=true
COPY8_MIN_COPY_USD=0
COPY8_MAX_SLIPPAGE_CENTS=3      # BE 6.3c — the widest margin in the set
COPY8_MAX_OPEN_POSITIONS=5
COPY8_PAPER_START_BALANCE=100
COPY8_ENABLED=true

# ── probation: paper only, review after 2-4 weeks ──

COPY9_LABEL=cs2-6e2c
COPY9_WALLETS=0x6e2c0e9474af7d720e5aba2a5b0bb6f723b7787c
COPY9_MODE=mirror
COPY9_PAPER=true
COPY9_MIN_COPY_USD=0
COPY9_MAX_SLIPPAGE_CENTS=1      # BE only 2.3c — must be strict or the edge is spent
COPY9_MAX_OPEN_POSITIONS=12     # 2257 entries/mo = ~74/day
COPY9_DAILY_SPEND_LIMIT_USD=80  # this one alone would blow the shared 100
COPY9_PAPER_START_BALANCE=100
COPY9_ENABLED=true
```

### Settings that should NOT change

| setting | value | reason |
|---|---|---|
| `COPY_EXIT_MODE` | `manual` | Confirmed by the exit-mode study: mirroring these targets' exits caps winners and barely rescues losers. These candidates sell early only 0–19% of the time anyway. |
| `COPY*_PREGAME_ONLY` | `false` | **Critical.** These wallets are 85–100% in-play. Turning this on would eliminate almost all their volume. |
| `COPY*_TAKER_ONLY` | `false` | `0x8c0b024c` is only 34% taker — the filter would cut two-thirds of its entries. `0xf3ce7f04` is 100% taker so the flag is a no-op there. |
| `COPY_SIZE_USD` | `1` | Median entry prices are 45–58¢, so a $1 market order clears the $1 market minimum. Keep flat — the screening assumes it. |
| `MAX_BUY_PRICE` | `0.9` | Current value is right. The ≥90¢ band is tiny (0–1% of entries) and mildly positive; the losing bands are 80–90¢, which `0.9` already excludes. |

---

## Caveats — read before funding anything

1. **Every 95% confidence interval includes zero or worse.** Not one of these ten
   targets is statistically proven profitable. The best (`0x65c18d74`) spans
   −1.9% to +25.0%. These are *promising*, not *established*.

2. **Profit is slippage-dominated.** The portfolio swings from +$175/mo to +$36/mo on
   a 1¢ change in assumption. Our measured median is 1¢ — but these candidates run
   85–100% in-play, versus a much calmer book for the current live target. In-play
   prices move on the game, so their real slippage may be worse than our 1¢ history
   suggests. **This is the single biggest risk to the projections.**

3. **The binding constraint is capital, not edge.** All ten together fire ~4,613
   entries/month = ~152/day = **$152/day of working capital at $1 flat**. The funder
   holds $24.88. The adopt tier alone needs ~$38/day. Fast turnover (0.2–0.7h median
   hold) helps recycle it, but expect real fill counts well below the projections
   until the account is larger.

4. **`0x65c18d74` is 76% "other" league.** The screening couldn't classify its markets
   by slug. If those events aren't tagged `esports` or `sports` in Gamma, the bot's
   `MARKET_SCOPE=both` gate will reject them and this bot will sit idle. Verify with
   a week of paper before counting on it.

5. **Two targets have thin history.** `0xf23c5bc7` has 14 days, `0x6e2c0e94` has 33.
   Their numbers are the most attractive in the set and the least trustworthy — that
   correlation is not a coincidence.

6. **Run every one of these on paper first.** The screening models the copier's gates
   but not book depth, `MAX_OPEN_POSITIONS`, or the daily limit, so entry counts are
   an upper bound. Paper mode measures what the projections cannot.
