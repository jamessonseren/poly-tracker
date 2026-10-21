# Top 500 esports wallets — who suits the copy bot (2026-10-20)

Data: Polymarket leaderboard, category ESPORTS, top 500 by 30-day P&L, pulled 2026-10-20.
Per-wallet metrics over the last 90 days. Copy simulation over 90 days of fills, $1 flat stake,
held to resolution, 1¢ slippage, `MAX_BUY_PRICE` 0.9, 15-minute pre-match defer, **5% taker fee
charged**.

Files:
- `esports-top500-2026-10-20.csv` — all 500 wallets with the metrics below
- `esports-top500-2026-10-20-shortlist.csv` — the 40 shortlisted wallets with copy-simulation results
- `screening-2026-10-20-esports-top500.json` — full simulation output (every filter level and price band)

Regenerate with `npx tsx src/scripts/esports-leaderboard.ts` (from `apps/bot`), then
`analyze-targets.ts` on the shortlist.

## Metric definitions

| Metric | Definition |
|---|---|
| Total / 30d / 7d PnL | Polymarket leaderboard P&L in the ESPORTS category |
| CLV (¢) | Last market price before kickoff − the wallet's average pre-kickoff buy price, averaged per outcome, from its last 1,000 fills. Positive = bought cheaper than the market's final pre-match estimate. `n` = outcomes measured. |
| Win rate | Settled esports positions with a profit, early sells included |
| Held to resolution | Settled positions kept until the market settled (realised P&L ≈ shares × (settlement − entry)). The sample for the next two metrics. |
| Resolution win rate | Of those, the share that settled at $1 |
| Prediction score | Mean of (settlement − entry price) × 100 over held positions. Range −100..100. 0 = no better than the market price; +10 = bought outcomes worth 10¢ a share more than paid. Unweighted by size. |
| Copy ROI @1¢ | Simulated return per $1 the bot would have staked, after 1¢ slippage and the 5% fee, at the wallet's best `MIN_COPY_USD` |
| Breakeven ¢ | Slippage the copy edge survives |

Losing positions are counted from the wallet's settled-but-unredeemed holdings: Polymarket's closed-positions
list only shows a position after it is redeemed or sold, so reading it alone hides most losses
(one top wallet read 96% wins with 195 losing positions missing).

## What the 500 look like

| Metric | 10th pct | Median | 90th pct |
|---|---|---|---|
| Prediction score | −6.0 | **+2.6** | +14.9 |
| CLV (¢) | −2.4 | **+0.2** | +3.5 |
| Win rate | 43% | 54% | 75% |
| Resolution win rate | 41% | 56% | 84% |
| Held to resolution | 42% | **92%** | 100% |

- **Most profit on the board is not prediction.** The median prediction score is only +2.6¢ and several of the biggest earners
  are negative: Diabolical-Prize (#1, +$1.79M in 30 days) scores −1.7, omnibus −19.5. They make money from position sizing,
  hedging or market making — none of which a $1 copy bot reproduces.
- **CLV is near zero for most.** Few wallets consistently buy before the price moves their way.
- **Most hold to resolution** (median 92%), which suits a hold-to-settlement bot.

## Shortlist filters

Active in the last 3 days · ≥40 positions held to resolution · held ≥70% · prediction score >3¢ (above fee + slippage) ·
≥50% of positions in esports · positive 30-day and all-time P&L · CLV ≥0 where measured.
**47 of 500 pass**; the top 40 by prediction score × √sample were simulated.

## Results — grade A (edge survives fees and the 95% range stays above zero)

| Wallet | Now copied by | Copies/mo | Copy win | **Copy ROI** | 95% range | BE ¢ | Halves | $/mo at $1 | In-play | CLV (n) | Pred. score | Res. win | Held | Note |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **web3Boss** `0x149a…49d0` | — | 129 | 79% | **+15.5%** | +9…+22% | 11.5 | +16→+15% | $20.0 | 100% | — | 8.9 | 80% | 91% | Most consistent; buys 60–80¢ favourites in-play |
| **whatyouknowboutlove** `0x8d9f…787a` | — | 79 | 50% | **+24.6%** | +6…+44% | 9.5 | +10→+39% | $19.4 | 59% | 0.4 (48) | 10.3 | 51% | 92% | Edge across 20–60¢ |
| **pepeludo** `0x061c…2df8` | — | 86 | 55% | **+22.1%** | +6…+40% | 10.4 | +24→+20% | $19.0 | 84% | 0.6 (30) | 10.1 | 55% | 93% | Steady both halves |
| **0xE1d3…b8de** | — | 144 | 65% | **+13.1%** | +5…+22% | 8.1 | +15→+11% | $19.0 | 61% | 0.5 (104) | 11.4 | 59% | 91% | Best at `MIN_COPY_USD=100` |
| dsasdaas `0x1e52…eb43` | **slot 1 (live) / 4** | 142 | 61% | +10.7% | +1…+21% | 6.4 | +8→+13% | $15.2 | 48% | 0.0 (28) | 5.7 | 61% | 94% | Confirms the live pick (`MIN_COPY_USD=100`) |
| THEHIGHLIFE `0x8c0b…7aa5` | **slot 9** | 473 | 48% | +7.5% | +1…+15% | 3.9 | +7→+8% | $35.6 | 87% | 1.8 (9) | 5.1 | 50% | 71% | Thin per-trade edge, high volume |
| swiftFoxx `0xaaad…29e0` | — | 40 | 68% | +33.8% | +11…+56% | 17.4 | +44→+24% | $13.4 | 87% | **7.0** (15) | 14.8 | 68% | 94% | Best CLV and prediction score; low volume |
| diceking `0x3db4…d69b` | — | 140 | 56% | +9.4% | +0…+19% | 5.8 | +10→+9% | $13.2 | 82% | 2.3 (25) | 6.5 | 57% | 90% | 356 trades at 40–60¢, +11% |
| jizzbucket57 `0xc49f…9e05` | **slot 13** | 33 | 68% | +20.0% | +2…+37% | 12.0 | +31→+9% | $6.6 | 8% | 0.7 (92) | 11.8 | 64% | 100% | Only at `MIN_COPY_USD=1000`; slot 13 copies at 0 |
| drhouz `0xb0ae…9e66` | — | 30 | 90% | +12.3% | +4…+19% | 11.4 | +14→+11% | $3.7 | 93% | — | 3.7 | 99% | 99% | Buys 80–90¢ favourites; low volume |
| ~~coockroach1~~ `0xd6f2…e013` | — | 236 | 45% | +190% | +2…+456% | 13.1 | +75→+302% | — | 10% | 0.5 (11) | 10.4 | 58% | 80% | **Not reliable:** 44% of profit from one longshot |

## Grade B (positive, both halves positive, but the range reaches below zero)

| Wallet | Copies/mo | Copy ROI | 95% range | BE ¢ | $/mo at $1 | History | Note |
|---|---|---|---|---|---|---|---|
| maAarek `0x3e0b…253c` | 463 | +16.6% | −1…+34% | 8.0 | **$76.9** | **13 days** | Highest expected profit, but very new |
| 0x446884 `0x4468…b165` | 219 | +16.1% | −2…+36% | 8.7 | $35.3 | **17 days** | #9 on the board; new |
| AnibalAugustoSardinha `0x9609…a48d` | 150 | +19.8% | −9…+50% | 9.7 | $29.8 | 90 days | `MIN_COPY_USD=250` |
| Stickman22 `0xb9ab…f282` | 388 | +5.3% | −1…+13% | 3.4 | $20.5 | 90 days | Fading: +9% → +1% |
| Gooooooollllllllll `0xda3a…381f` | 258 | +5.4% | −2…+13% | 3.6 | $14.0 | 90 days | Fading: +11% → 0% |
| pupupu12 `0x8c8b…7a07` | 105 | +8.8% | −1…+18% | 6.2 | $9.3 | 90 days | CLV +5.3; fading +16% → +2% |
| JohnnyWins `0xda34…01a8` | 42 | +22.6% | −9…+58% | 7.1 | $9.4 | 90 days | Pre-match (6% in-play) |
| fidelis1 `0xe1f3…5402` | 65 | +12.8% | −4…+28% | 7.3 | $8.3 | 90 days | `MIN_COPY_USD=1000` |
| …and 9 more | | | | | | | See the shortlist CSV |

## Bots copying wallets on this board

| Slot | Wallet | Grade here | Paper so far | Verdict |
|---|---|---|---|---|
| 1 (live) / 4 | dsasdaas | **A** · +10.7% | +8.5% (36 trades) | Keep. The simulation agrees with the paper result. |
| 9 | THEHIGHLIFE | **A** · +7.5% | +5.0% (109) | Keep |
| 13 | jizzbucket57 | **A**, but only at `MIN_COPY_USD=1000` | −21.6% (12) | Raise slot 13's `MIN_COPY_USD` from 0 to 1000 |
| 11 | Sisyphus- | watch · +5.4%, fading +13% → −2% | −2.6% (51) | Candidate for retirement |
| 10 / 20 | Sunshine.Smile (d3b0) | Did not pass the filters (prediction score 1.7) | +10.5% (87) | Keep while paper holds up, but its predictive edge is thin |

## Recommendation for the bot

Add as **paper bots** first, in this order:

1. **web3Boss** — the most reliable edge on the board: +15.5% after fees, 95% range +9…+22%, identical in both halves,
   profit spread across trades (top trade 2%), 129 copies a month. Risk: 100% in-play, where prices move fastest —
   watch real slippage against the 1¢ assumption.
2. **pepeludo** — +22.1%, steady halves (+24% / +20%), 86 copies a month.
3. **whatyouknowboutlove** — +24.6%, 79 copies a month, edge across all price bands below 60¢.
4. **0xE1d3…b8de** — +13.1% with `MIN_COPY_USD=100`, 144 copies a month, steady halves.
5. **diceking** — +9.4%, very consistent at 40–60¢, 140 copies a month.

Watch list: **maAarek** and **0x446884** (strong but under 3 weeks of history — re-screen in 2 weeks), **swiftFoxx**
(best CLV and prediction score, but only 40 copies a month).

## Caveats

- The simulation assumes 1¢ slippage, measured on the bots' own esports fills. Most of the new candidates trade
  **in-play** (59–100%), where prices move faster; real slippage may be higher. Paper-test before going live.
- Prediction score and win rates weight every position equally; a wallet that profits by sizing up its best bets
  scores lower here than its P&L suggests — which is the point for a flat $1 copier.
- CLV uses each wallet's last 1,000 fills and pre-kickoff buys only; wallets that trade only in-play show no CLV.
- Esports positions are matched by market slug prefix (cs2-, lol-, dota2-, val-, …); a few unusual slugs may be missed.
- Leaderboard and metrics are a 2026-10-20 snapshot.
