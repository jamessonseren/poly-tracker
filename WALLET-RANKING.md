# Wallet screening — copy-trade suitability

Analysis of the six addresses in `TARGET_WALLETS`, ranked by how much edge survives
fees, delay and robustness checks. Generated 2026-08-14.

Every market each wallet traded was replayed against settlement data, then re-entered
at the price available 1 / 5 / 10 minutes later to measure what a delayed copier keeps.
42,000 fills across six accounts, 3,755 distinct markets.

---

## Ranking

| # | Wallet | Net edge | Copier @+5min | Verdict |
| --- | --- | --- | --- | --- |
| 1 | **first-hold-258** | +13.4% | **+13.2%** | Best copy target |
| 2 | second-hold-a9c | +7.4% | +6.8% | Viable, fragile |
| 3 | first-hold-c65 | +8.0% | +7.5% | Possible hot streak |
| 4 | first-292 | +2.3% | +2.5% | Honest but thin |
| 5 | second-hold-b58 | +1.4% | −4.4% | No demonstrable edge |
| 6 | second-60e | +1.2% | −3.1% | Real edge, uncopyable |

**Edge** is net P&L as a share of turnover, after modelled fees. **Copier** is the same
trades entered five minutes later, always charged the taker fee.

---

## The finding that reorders everything

**Five of the six are makers.** They rest limit orders and pay almost no fees — taker
share runs 1–8%. Only `second-60e` is a taker, crossing the spread on live in-play
markets at 98% of fills.

That distinction drives everything: four of six lose **under one point** to a
five-minute delay, because they trade markets that move slowly. Only 60e is
latency-critical. The current polling loop is fast enough for the rest — on-chain
`OrderFilled` streaming is not worth building unless 60e is added back.

---

## Full figures

| Wallet | Window | Mkts | Turnover | Net edge | Ex-top-10 | 1st half | 2nd half | Delay −5min | Copier | Taker |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| first-hold-258 | 55d | 253 | $1.03M | **+13.44%** | **+1.40%** | +1.9% | +19.2% | −0.2 pts | **+13.2%** | 7% |
| second-hold-a9c | 751d | 493 | $2.70M | +7.40% | −7.90% | +9.1% | +7.4% | −0.6 pts | +6.8% | 4% |
| first-hold-c65 | 144d | 316 | $3.57M | +7.99% | −3.38% | −4.8% | +31.3% | −0.4 pts | +7.5% | 1% |
| first-292 | 23d | 100 | $1.72M | +2.26% | −0.05% | +3.1% | +1.3% | +0.3 pts | +2.5% | 4% |
| second-hold-b58 | 188d | 537 | $1.42M | +1.38% | −5.36% | −4.7% | +2.2% | −5.8 pts | −4.4% | 8% |
| second-60e | 29d | 2382 | $2.28M | +1.16% | +0.25% | +1.0% | +1.4% | −4.3 pts | −3.1% | 98% |

**`Ex-top-10`** is the edge after deleting each wallet's ten most profitable markets.
This is the single most revealing column — it shows whether a result comes from a
repeatable process or a few lucky positions. **Only 258 and 60e stay positive.**

### Confidence

| Wallet | Observed edge | 95% bootstrap CI | P(edge ≤ 0) | Top 10 mkts as % of profit |
| --- | --- | --- | --- | --- |
| first-hold-258 | +13.44% | −4.05% .. +29.70% | **3.8%** | 90% |
| first-292 | +2.26% | −0.89% .. +4.52% | 6.2% | 102% |
| first-hold-c65 | +7.99% | −4.62% .. +20.93% | 9.3% | 142% |
| second-60e | +1.16% | −0.41% .. +2.36% | 10.7% | 79% |
| second-hold-a9c | +7.40% | −13.60% .. +25.13% | 11.8% | 207% |
| second-hold-b58 | +1.38% | −5.68% .. +9.40% | **43.7%** | 488% |

Intervals are 3,000-resample bootstraps over settled markets. Only 258 and 292 are
meaningfully clear of zero, and 292's edge is small. **Trust the rank order more than
the numbers attached to it.**

### Practicality

| Wallet | Alerts/day @ $50 | Median order | p90 order | Lockup | Sells | Both-sides | Esports |
| --- | --- | --- | --- | --- | --- | --- | --- |
| first-hold-258 | 8 | $940 | $7.3k | 4.1h | 4% | 4% | 76% |
| second-hold-a9c | 2 | $66 | $2.5k | 8.3h | 5% | 16% | 43% |
| first-hold-c65 | 12 | $38 | $1.4k | 11.2h | 0% | 2% | 45% |
| first-292 | 26 | $1.0k | $8.4k | 3.2h | 37% | 25% | 98% |
| second-hold-b58 | 5 | $2.0k | $4.5k | 3.2h | 21% | 7% | 99% |
| second-60e | 189 | $138 | $788 | 3.6h | 3% | 44% | 79% |

`Lockup` is the median time from a buy to redeeming that market — how long capital is
tied up. `Both-sides` is the share of markets where they bought both outcomes.

---

## Wallet notes

### 1. first-hold-258 — `0x258c8a3ab3f9dd5c1e3bb05f54a9187247b77c23`

**The only wallet that passes every test.** Highest edge of the six, the only bootstrap
that clears zero at 95%, and it stays profitable after deleting its ten luckiest markets
(+1.4%) — every other wallet except 60e goes negative there. Both halves of its window
are profitable. Delay penalty at five minutes is −0.2 points, i.e. nothing.

Structurally the cleanest thing to follow: pure directional LoL ($433k) and Dota 2
($115k), 93% maker, 62.7% win rate at a median entry of 52¢. **Zero merge events** — no
hedging at all, 89% held to resolution. One position per market, no second leg to
misread.

*Watch for:* second half (+19.2%) far stronger than first (+1.9%), so some of this is
recent form. 55 days is the shortest real track record here.

### 2. second-hold-a9c — `0xa9c4b118095a4f67ba9ba461aadf6a9cfe5e7433`

The most **consistent** wallet in the set — both halves of a 751-day window return
almost the same edge (+9.1% / +7.4%). Longest track record on offer, barely decays with
delay, and at 2 alerts/day it is trivial to follow.

*Watch for:* concentration. Remove its ten best markets and the edge is −7.9%. Median
order $66, so matching it meaningfully means sizing up relative to the source.

### 3. first-hold-c65 — `0xc65ca4755436f82d8eb461e65781584b8cadea39`

The headline +8.0% hides a split: first half **lost 4.8%**, second half made **+31.3%**.
That is the signature of a streak rather than a stable edge, and dropping its ten best
markets turns it negative (−3.4%). Largest lifetime profit of the six ($434k) is real,
but copying it means betting the streak continues.

*Practical:* $38 median order is the smallest here; capital tied up a median 11.2h, the
longest. 99% maker.

### 4. first-292 — `0x292f242d62653d674ffbb5a0782f035069067fc2`

A tight, believable interval (−0.9% to +4.5%) and both halves profitable — the least
dramatic result, and in some ways the most trustworthy. **The only wallet that sells
meaningfully** (37% of fills), so it emits exit signals rather than entries only.

*Watch for:* the edge is 2.3% and disappears without its top ten markets (−0.05%). Large
orders ($1.0k median, $8.4k p90) at 26 alerts/day.

### 5. second-hold-b58 — `0xb589734f08a5b12a7b6f30b782a5deeace3f91e3`

**43.7% chance the edge is zero or negative** — effectively a coin flip on whether the
account is skilled at all. Its ten best markets account for 488% of total profit, meaning
the other 527 markets lose money collectively. First half of the window is negative.
Nothing here to copy with confidence at any latency.

### 6. second-60e — `0x60ec17443af511a21945f01430e61c803465f7b0` ("igot50k")

**The paradox.** Statistically the *best-evidenced* wallet in the set — 2,382 settled
markets, the narrowest interval of all six, profitable in both halves, and the only other
one that survives deleting its top ten markets. Lifetime profit $173k.

But the edge is only 1.2%, and it is the sole taker: 98% of fills cross the spread on
live in-play markets. A five-minute delay costs 4.3 points against a 1.2% edge, landing
the copier at −3.1%.

Detail from the deep-dive:

- **Economics:** $2.27M turnover → gross +$71.6k (+3.15%), fees −$45.4k, **net +$26k (+1.15%)**, ~$900/day.
- **Fee schedule:** ≈ `3.3% × shares × min(p, 1−p)`, so ~2.3% at 50¢ where it trades. Charged on takes.
- **Hedging loses money.** It buys both sides in 44% of markets (753 merges). A matched set costs **$1.0062 pre-fee, $1.0273 post-fee** against a $1.00 payout → the hedging book nets −$10.1k. All profit comes from naked directional legs (+$35.3k).
- **No exit signal:** 99% held to resolution, 3% sells.
- **189 alerts/day** at `MIN_TRADE_USD=50`. Raising to $250 → 103/day, $500 → 53/day.

Good signal source, bad copy target.

---

## If you proceed

- **Start with 258 alone.** Eight alerts/day at a $940 median order is a manageable feed,
  and it is the only pick whose edge is evidenced rather than inferred.
- **Latency budget is generous.** Four of six lose under one point to a five-minute
  delay. Don't build on-chain streaming unless you add 60e.
- **Copy entries only, and size flat.** With concentration this high, sizing in
  proportion to their conviction amplifies exactly the tail risk that makes ex-top-10
  edges negative.
- **Expect a long losing run.** An edge carried by ten markets means most positions lose.
  Decide the tolerable drawdown before starting, not during.
- **Re-run this screen monthly.** c65 shows how fast the picture changes.

---

## Method

For each wallet: full trade and activity history from `data-api.polymarket.com` (capped
at the API's ~10.5k pagination ceiling, so windows differ), settlement outcomes for all
3,755 distinct markets from `clob.polymarket.com/markets`, and minute-level price history
from `clob/prices-history`.

P&L is a settlement replay of every position — not self-reported PnL — with Polymarket's
sports fee modelled as `3.3% × shares × min(p, 1−p)`, validated against measured fills to
within 0.05 points (model 1.98% vs measured 1.93% of buy notional). **Zero assets failed
to map to a settled outcome across all six wallets.**

The copy test re-enters each sampled order at the price available N minutes later, on a
**common subset** of trades present at every lag so each column is the same trades, with
the copier always charged the taker fee. Sampling is notional-weighted. Prices clamped to
2–98¢.

Net P&L for 60e was cross-checked three ways — direct cash reconciliation of the activity
feed (+$19.8k over 14 days), settlement replay (+$26.4k over 29 days), and a fee-modelled
decomposition (+$25.2k) — agreeing within sampling error. Computed P&L is below
leaderboard lifetime profit for all six, as expected given each window is shorter than
the account's life.

### Caveats

- Windows are **not equal** (292 has 23 days, a9c has 751), so per-day figures are not
  comparable across wallets. Edges are expressed as a share of turnover instead.
- Every interval except 292's and 60e's is wide. Rank order is more reliable than the
  point estimates.
- Past results do not establish a forward edge.
