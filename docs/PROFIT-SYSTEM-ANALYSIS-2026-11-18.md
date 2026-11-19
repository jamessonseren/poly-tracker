# Profit system analysis — trades, portfolios, review

**Date:** 2026-11-18  
**Scope:** Live slots 100–102, paper fleet, weekly review / grading, copy path  
**Data:** `apps/bot/data/poly-bot.db` (read-only snapshot), reviews `2026-11-17_2333` (esports) and `2026-11-18_0042_sports`, plus code paths under `apps/bot/src`

---

## Executive verdict

You are right: **expected profit on the dashboard is much higher than what the books actually make.**

| Book | Realized P&L | Staked (buy) | Approx ROI |
|---|---:|---:|---:|
| Live **100** (enabled=false; historical book) | **+$254.52** | $852 | +29.9% |
| Live **101** (active) | **−$115.89** | $3,117 | −3.7% |
| Live **102** (new) | **+$2.65** | $47 | early |
| Paper fleet (146 bots) | **−$109.12** | $7,033 | −1.6% |
| Paper bots with ≥$20 stake (86) | −$90.30 | $6,477 | −1.4% (32 win / 47 lose / 7 flat) |

Against that, the latest reviews imply **thousands of dollars per month** of “Expected profit” on slot 101 once `size:` is applied:

| Review | Live rows on 101 | Σ $/mo at $1 | Σ $/mo × live `size` |
|---|---:|---:|---:|
| 2026-11-17 esports | 16 | ~$352 | **~$2,908** |
| 2026-11-18 sports | 10 | ~$219 | **~$1,794** |

Those two category totals are not simply additive in the UI (a target appears in its category’s run), but the operator experience is the same: the panel reads like a multi-thousand-dollar monthly machine while the live book is slightly down and the paper fleet as a whole is underwater.

**This is mostly an economics / selection / sizing problem, not a single missing fee line.** The copy stack already encodes many past incidents (fees, scope, market-end, stale snipes for sports, promotion bar). The remaining gap is: grades overstate copyable edge, capital is concentrated on large `size` while many targets are B / below-bar / paper-mismatched, and safety rails that would cut losers (`MAX_LOSS_USD`, `BELOW_BAR_ACTION`) are effectively off.

Operator guidance that still applies: [`docs/RAISE-PROFIT.md`](./RAISE-PROFIT.md). This document is the diagnostic behind why “do those levers” has not yet produced large live profit.

---

## 1. How the profit stack is supposed to work

```text
Leaderboard / discovery
        ↓
analyze-targets --copy-slip (3s & 6s, fees, gates sweep)
        ↓
Weekly review → ADD / REGATE / RETIRE / DROP / PROMOTE
        ↓
Paper twin ($1) → promotion bar → live_set (Telegram Confirm)
        ↓
Live copy (size, mode, exit) → settle → guards
```

**Expected monthly profit (grade):**

\[
\text{monthlyProfit} = \text{mean ROI on resolved gated fills} \times \left(\frac{\text{filled}}{\text{spanDays}} \times 30.44\right)
\]

at **flat $1**, measured copy-slip, hold-to-resolution. Dashboard Expected profit then does roughly `monthlyProfit × sizeUsd` when gates match a graded row (`apps/dashboard/lib/expected.ts`).

**Assumptions baked into that number:**

1. Unresolved gated entries settle like the resolved sample.  
2. Every gated fill is copyable (no thin book, no cash/daily/open skip, no failed/delayed miss).  
3. Hold-to-resolution (not the wallet’s early sells).  
4. Linear scaling with `size` (no adverse selection at $20–$40).  
5. Esports grades still **credit unmeasured in-play fills** (sports drops them via `--drop-stale-snipes`).

---

## 2. Live portfolios — one by one

### 2.1 Slot 100 — proof the system can work (now off)

- `.env`: `COPY100_ENABLED=false`; book still shows **+$254.52** on ~$852 buy, 289 closed / 6 open.  
- Historically carried real size on strong names (e.g. 8c0b, pepeludo, soccer 7d3b).  
- Slot 102 reuses the same funder while 100 stays off (by design).  
- **Lesson:** positive live P&L is achievable; current pain is concentrated on **101’s mix + sizing + bar discipline**, not “copy trading is impossible.”

### 2.2 Slot 101 — the active problem book

- Realized **−$115.89** on **$3,116.58** buy (355 closed, 14 open, ~$151 open cost).  
- Decision funnel (all time in DB): **6,182 skipped** / 750 deferred / **395 filled** / 17 pending / 2 failed.  
- Fill rate among non-deferred decisions is low; most signals never become a dollar of edge.

#### Attribution by source wallet (BUY fills; realized when token flat)

Worst → best on 101:

| Target | Live size | Entries | Staked | Realized | ROI |
|---|---:|---:|---:|---:|---:|
| 8th-lol-pepeludo-061c | **20** | 5 | $102 | **−$67.13** | −66% |
| 10th-soccer-anon-7d3b | **20** | 31 | $711 | **−$55.36** | −8% |
| m04-nba-wudi900-84fe | **25** | 19 | $405 | **−$37.01** | −9% |
| 4th-lol-8c0b | **20** | 8 | $154 | **−$33.46** | −22% |
| a01-dota-lam9-0472 | 2 | 30 | $163 | −$19.26 | −12% |
| m06-dota-f550 | 1 | 51 | $52 | −$11.64 | −22% |
| … | | | | | |
| m08-nba-luckycat8888-0b5e | 10 | 23 | $199 | +$21.81 | +11% |
| m05-dota-dotabotrebor-3231 | **40** | 19 | $433 | **+$116.18** | +27% |

**Without dotabotrebor, slot 101 would be about −$232.** One large winner is masking several large-size losers.

#### Expected profit vs paper vs live (same reviews)

Esports live rows (11-17), sized:

| Target | Grade | $/mo@$1 | Size | Sized $/mo | Paper ROI | Gaps |
|---|---|---:|---:|---:|---:|---|
| dotabotrebor | A | 18.17 | 40 | **727** | +30% | — |
| gooooooollll | A | 33.76 | 15 | 506 | +56% | 14 closed |
| pepeludo | B | 22.36 | 20 | **447** | +29% (7d −$3) | **below bar** |
| 8c0b | B | 18.39 | 20 | 368 | +11% | — |
| d37d | WATCH | 14.04 | 15 | 211 | +24% | thin / 7d red |

Sports live rows (11-18), sized:

| Target | Grade | $/mo@$1 | Size | Sized $/mo | Paper ROI | Action |
|---|---|---:|---:|---:|---:|---|
| wudi900 | A | 31.47 | 25 | **787** | +27% | KEEP |
| 7d3b | A | 13.26 | 20 | 265 | +11% | KEEP |
| txwd9991 | A | 26.02 | 10 | 260 | +72% | below bar (8 closed) |
| luckycat8888 | B | 20.34 | 10 | 203 | +13% | below bar (5d) |
| lightotunnel | A | 36.24 | 1 | 36 | **+1.1%** | **DROP** (paper ≪ grade) |

**Pattern:** capital (`size` 15–40) sits on targets whose **point-estimate $/mo** is high, including **B / WATCH / below-bar** names. Live results on pepeludo / 7d3b / wudi900 / 8c0b are already deeply negative at those sizes, while the dashboard still capitalizes the grade.

#### Skip buckets on 101 (why many graded entries never hit)

| Bucket | Count | Meaning for profit |
|---|---:|---|
| Re-entry disabled | 2,527 | Second add on same outcome never copied (grade also one-entry; OK, but volume feel differs from wallet) |
| Sell ignored (manual) | 1,260 | Hold-to-resolution; early-exit wallets mis-graded if they sell |
| Target paused | 964 | Dead signal traffic; capital not redeployed |
| Below MIN_COPY_USD | 643 | Gate working; also means grade’s low-min cells are fantasy for that target |
| Target / market scope | 397 | Correct filters; noise if wallets trade cross-category |
| MAX_BUY_PRICE 90¢ | 232 | Cuts late favourites the wallet still takes |
| Slip too wide | 74 | Protective |
| Cash exhausted | 42 | **Missed copies while losers already on the book** |
| MAX_DAYS_TO_END | 38 | Outrights skipped (correct vs grade) |

Paused examples still in DB: `thatsabing0`, `someonesfavu` on 101; `swiftfoxx` on 100.

### 2.3 Slot 102 — too early to judge

- +$2.65 on $47; 22 closed / 24 open.  
- Fresh m11/m12 targets at ~$1 size.  
- Same structural risks apply once size is raised.

### 2.4 Config rails that are not protecting profit today

From `apps/bot/.env` (live):

| Setting | 101 / 102 | Effect |
|---|---|---|
| `SIZE_USD` default | 1 | Fine for paper parity; live uses per-target `size` instead |
| `MAX_LOSS_USD` | **0 (off)** | Loss breaker will never stop a melting week |
| `BELOW_BAR_ACTION` | **alert** | Telegram only; below-bar targets keep buying |
| `EXIT_MODE` | manual | Hold to resolution (intentional; see §5) |
| `POLYNODE_MODE` | **primary** | Latency lever already on (good) |
| `MAX_OPEN` | 100 | Loose vs early slot-100 caps |

---

## 3. Paper fleet — the calibration truth

Paper is the strategy at $1 with almost no bankroll bind. If paper is not profitable in aggregate, **live size cannot invent edge**.

Findings:

- **146** paper bots in `copy_book`; aggregate **−$109** on **$7,033** stake.  
- Among 86 bots with ≥$20 stake: **32 winners / 47 losers / 7 flat**.  
- Reviews keep retiring clear mismatches (e.g. rocko −6.5% paper vs grade CI; jcasino; 6a5c; 4572 −35%), but **many KEEP rows are already “paper below the grade’s range — watch”** (lightotunnel +1.1% vs +16.5% grade; lonniehawkin; anjun-class history).  
- Best paper twins do exist (8c0b ~+$30, dotabotrebor ~+$19, pepeludo ~+$16, asd22222 ~+$12, wudi900 ~+$11) — the funnel can work, but **the median automatic bot is not printing the grade.**

**Implication:** treat grade `$/mo` as an **upper bound**, then haircut by (paper ROI / grade ROI) once ≥30 closed. Do not size from grade alone.

---

## 4. Review system — pros, cons, bugs

### 4.1 Pros (keep these)

1. **Measured copy-slip** calibrated to real bot fills (far better than flat 2¢).  
2. **Fees in the grade** (sports `--fee=market`); fee-free history would overstate ROI by ~`rate×(1−p)`.  
3. **Bootstrap CI + dual latency (3s/6s)**; letter **A** needs CI>0 at both.  
4. **Sports `--drop-stale-snipes`** — fixed false A on wallets like 0xb595 (measured −3.3% vs headline +9.3%).  
5. **History cache expiry** (fixed 2026-11-03 stale-history disaster).  
6. **Category-scoped portfolios** (E vs S) after scope-leak incident (8c0b on NFL).  
7. **Paper-vs-grade RETIRE / live DROP** when enough closed trades miss the CI.  
8. **ADD minHistoryDays=21** blocks ultra-short A projections.  
9. Pure `review.ts` + selftests pin letters / gates / propose logic.

### 4.2 Cons / overstatement mechanisms

| Issue | Why $/mo inflates | Evidence |
|---|---|---|
| Unresolved × resolved ROI | Open gated volume counted at resolved mean | `analyze-targets` monthlyProfit formula |
| No book-depth / cash / open model | Entry count is an upper bound | 101: 6k skips vs 395 fills; cash exhausted |
| Esports still grades stale snipes | Unmeasured in-play → median slip, counted filled | Sports-only `--drop-stale-snipes` in `weekly-review.ts` |
| Volume mirages | eFMBS **$224/mo** at **2058 entries/mo** | 2026-11-18 sports ADD |
| REGATE on B / wide CI | Point $/mo drives action | thatsabing0 $9→$18 on B; CI −5.5…+20.9% |
| Gate collapse | 90% rule can pick thin high-ROI cell | d37d after REGATE → 9/mo WATCH |
| Halves for letter from flat-slip path | A/B stability not always on copy-slip cell | `review.ts` `halvesAt` vs copy-slip sweeps |
| Hold grade vs early sellers | `soldShare` not blocking ADD | RAISE-PROFIT §11 |
| Flip bots graded as hold | Mis-ranks flip portfolios | RAISE-PROFIT §9 |
| Linear size scaling | $20–$40 treated as 20–40× $1 EV | pepeludo/wudi/7d3b live losses |
| Concentration ignored | apebet top trade **29%** of gross still ADD | 11-18 sports candidates |

### 4.3 Promotion bar weaknesses

`promotion.ts` checks: ≥7 days, ≥30 closed, whole-run PnL>0, last 7d PnL>0.

- **Warn-only** — below-bar live still runs (by design after whatyouknow).  
- **Does not include grade CI** (that lives in review / Pipeline).  
- On 11-17 esports, **9 of 16** live 101 rows had promotion gaps; many still KEEP with large size.  
- “Propose anyway” is allowed; several historical adds were explicitly below bar.

### 4.4 Concrete review bugs / design defects

1. **Esports stale-snipe credit** — same failure mode sports already fixed (`stale-snipe.ts`).  
2. **REGATE may promote B cells** and widen slip (thatsabing0 1¢→8¢) chasing point $/mo.  
3. **Attribution / optics bug:** `targetBreakdown` only realizes P&L when the **whole token** is flat; flip/`sell999` partials under-report until everyone is out; resolution sells book as `source_wallet='resolution'` (`store.ts` ~1345–1388, runner settlement). Operators can keep losers that look “flat” on the card.  
4. **Expected profit panel** shows grade×size with no paper haircut and no fill-rate haircut — systematically optimistic capital map.  
5. **Live cash gate ignores fee + pending** in places → rare over-order / cash thrash (small $ but real on busy days).

---

## 5. Copy path — pros, cons, performance

### 5.1 Pros

- Gate order matches measured failure modes (max buy → min size → scope → days-to-end → defer → cash/daily/open → book slip → place).  
- Book-walked slippage, not top-of-book fantasy.  
- Defer hardened (kickoff recheck, drop cap, restore grace).  
- Feed race + durable fill claim; **polynode already `primary`**.  
- Fee booking fixed (paper out of shares; live USDC via `feeOn`) after slot-100 understatement.  
- Exit modes intentional: mirroring every sell lost money (2026-10-17); `flip` / `sell999` are deliberate exceptions.  
- Live sorted ahead of paper on the queue; delayed FAK confirm off-queue.

### 5.2 Profit leaks (not all “bugs”)

1. **Adverse selection** — you buy after they moved the book; grade assumes a measured later print, live still fat-tails.  
2. **Fill attrition** — grade ignores thin books / failed accepts / cash skips.  
3. **Large size on uncalibrated targets** — dominant live P&L driver on 101.  
4. **Hold-to-resolution cash lock** — calendar profit lags per-trade EV; winners sit until redeem.  
5. **`sell999` mostly dead on `$1` / `usd` lots** — lots under ~5 shares never rest 99.9¢ (user rule); need `mode:share` + larger share count.  
6. **Share-mode `buyLimit` can block the serial queue ~30s** — live latency spike when share portfolios trade.  
7. **One-entry-forever** — correct for risk/attribution; wallets that scale winners look better on their own book than as copies.

### 5.3 Performance

- Global serial queue: correctness for spend caps; multi-bot fan-out adds latency.  
- Cold Gamma / book GETs still on path.  
- Settlement concurrency capped (protects against 429 storms).  
- Polynode primary already removes the biggest “free” latency gap vs shadow mode.

---

## 6. Why expected ≫ real (ranked)

1. **Dashboard Expected = grade × size**, with grade already optimistic (fillability, unresolved, esports snipes).  
2. **Capital piled on a few large sizes** (20–40) including B / below-bar / recent losers (pepeludo, 7d3b, wudi, 8c0b).  
3. **Paper fleet net negative** — strategy-at-$1 is not currently a money printer in aggregate; sizing multiplies noise.  
4. **Paper ≪ grade on many “A” names** (lightotunnel +1% vs +16% grade) — simulation still too kind.  
5. **Safety rails off** — no loss breaker; below-bar only alerts.  
6. **Cash exhaustion / pauses** — miss subsequent good fills after bad ones are on.  
7. **Exit / grade mismatch** on early sellers and flip-heavy wallets.  
8. **Attribution lag** — can delay cutting a bad portfolio.

Slot 100’s +$254 shows the upside when the mix and path align; 101’s −$116 shows what happens when sized expectations outrun calibrated twins.

---

## 7. Improvements — by expected impact

### Tier 0 — operator actions this week (no code)

1. **Cut or shrink size on live losers / below-bar**  
   - pepeludo (size 20, below bar, −$67)  
   - 7d3b (size 20, −$55)  
   - wudi900 (size 25, −$37 despite A/paper+) — at least pause new size until live ROI stabilizes  
   - 8c0b (size 20, −$33)  
2. **Confirm open live DROP/REGATE** from 11-17 / 11-18 (lightotunnel DROP; telepathone / thatsabing0 / dotabotrebor REGATEs).  
3. **Set `COPY101_MAX_LOSS_USD` / `COPY102_MAX_LOSS_USD`** to a real weekly pain limit (not 0).  
4. **Set `BELOW_BAR_ACTION=pause`** (or remove) so faded twins stop buying between Mondays.  
5. **Do not raise size** on any target until paper clears the bar **and** paper ROI sits inside grade CI for ≥30 closed.  
6. **Keep size 1–2** on B / WATCH; reserve 10+ for A + bar-clear + live not deep red.

### Tier 1 — code / review fidelity (highest EV)

1. **`--drop-stale-snipes` for esports** (or when measured-slip coverage is low).  
2. **Haircut Expected profit** by paper calibration and/or empirical fill rate; show `ci[0] × size` as the conservative column.  
3. **Forbid REGATE/ADD on B** unless lower CI > 0 and `perMonth` stays usable; rank by `ci[0] × min(perMonth, liveCap)`.  
4. **Cap graded `perMonth`** at a live-realistic throughput (open-position / hold-time model) — kills eFMBS-style $224 mirages.  
5. **Fix `targetBreakdown`** to lot-level / per-source closed P&L (don’t wait for whole-token flat; don’t dump all settles into `resolution`).  
6. **Move share-mode confirm off the serial queue** (same pattern as FAK delayed confirm).

### Tier 2 — product / strategy

1. Grade **flip** the way the bot flips; only promote early-exit wallets with matching exit mode.  
2. Pair live **`mode:share` + `exit:sell999`** on proven targets to recycle cash.  
3. Sweep **defer** windows in the grade (capital efficiency).  
4. Auto-weight size from conservative expected $/mo + CI width, capped by daily spend and loss breaker.  
5. Publish a weekly **paper-vs-grade calibration table** and apply a global haircut until the gap closes.

### Tier 3 — avoid

- Re-enabling default sell mirroring (`EXIT_MODE=auto`).  
- Skipping signals because another target already holds the outcome.  
- Promoting from leaderboard $ P&L alone.  
- Treating Helsinki→Dublin / micro-latency as the main profit plan (polynode primary already on).  
- Flipping `PAPER=false` on a paper slot to “go live.”

---

## 8. Pros / cons summary

### Pros

- Incident-hardened copy path (fees, scope, market-end, defer, race).  
- Honest-ish simulation stack vs industry flat-slip fantasy.  
- Review loop that can ADD/RETIRE/REGATE automatically for paper.  
- Slot 100 historical **+$255** proves live edge is possible.  
- Polynode primary already enabled.  
- Clear promotion / below-bar / loss-breaker tools exist.

### Cons

- Expected profit UI is a **capital mirage** at current sizes.  
- Paper fleet **net negative**; more losers than winners.  
- Live 101 **−$116** with capital on below-bar / large-size names.  
- Esports grades still softer than sports (stale snipes).  
- Rails that stop bleed are configured off (`MAX_LOSS_USD=0`, below-bar=alert).  
- Attribution understates partial exits; decisions lag.  
- High-volume ADD candidates dominate headlines without throughput caps.

### Bugs / defects to treat as real

| ID | Severity | Item |
|---|---|---|
| B1 | High (model) | Esports grades count unmeasured in-play fills |
| B2 | High (ops/UI) | Expected profit = grade×size with no fill/paper haircut |
| B3 | Medium | `targetBreakdown` / resolution attribution understates per-target live P&L |
| B4 | Medium | REGATE/ADD optimize point $/mo into B/wide-CI / thin cells |
| B5 | Medium | Letter halves not always from copy-slip cell |
| B6 | Low–Med | Live cash/pending/fee gate edge cases; share-mode queue stall |
| B7 | Config | Loss breaker off; below-bar alert-only — behavioral, not code bugs |

---

## 9. Suggested scoreboard (watch weekly)

After each review, record for slot 101/102:

1. Σ Expected $/mo (sized) vs **realized 7d / 30d**  
2. Paper ROI vs grade ROI for every live twin with ≥30 closed  
3. % of live stake on below-bar portfolios  
4. Fill rate: filled / (filled + skipped for slip/cash/thin)  
5. Top 3 sized contributors to realized P&L (cut or double deliberately)

---

## 10. Bottom line

The bot is **not primarily “broken” in the catastrophic sense** (fees book, scopes exist, sports snipes fixed, polynode primary). It is **over-forecasting and over-sizing**.

- Grades say: multi-thousand $/mo on 101.  
- Books say: **101 −$116**, paper **−$109**, with **one $40-size winner** carrying the live book and **several $20–$25 sizes deep red**.  
- Until Expected profit is haircut to paper+fill reality, and size follows **cleared bars + live non-red**, profit will stay “small” relative to the dashboard story.

Closest related ops doc: [`docs/RAISE-PROFIT.md`](./RAISE-PROFIT.md). This analysis is the evidence for doing those levers harder — and for the Tier‑1 code changes that make the numbers trustworthy.
