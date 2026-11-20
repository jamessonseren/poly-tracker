# Project review: why the copy bots are not profitable, and what to do

Date: 2026-11-19. Based on a read-only snapshot of the bot's database taken that day, the review reports in `docs/reviews/`, the analyzer's cache, and the source code. Nothing in the running system was changed: no code, no `.env`, no restart.

How to read the numbers:

- **ROI at their price** is what a flat $1 on each entry would return if we bought at the target wallet's own price and paid no fee. It measures the target, not us.
- **Net** is what the bot booked: our price, fee paid.
- **95% range** is the range the true value is likely to be in. It is computed by match, because several copies of one match win and lose together. A range that includes 0 means the result is not proven either way.

---

## 1. Short answer

The bot works. It is fast and its paper results match its live results. The problem is what it is able to copy.

1. **The wallets you follow do win, but mostly on trades nobody can copy.** Since 11-04 the followed wallets made +4.5% at their own prices. The trades the bot managed to copy made +1.6% at their prices. The trades it could not copy made +8.7%. Their profit comes from in-play trades where they are first to a price; by the time their fill is visible, the price has already moved.
2. **Copying costs about 3 points, more than the copyable edge.** Slippage takes 1.0 point and the taker fee 2.1 points. That turns about +1% into about -2%. This is the paper fleet's result (-1.9% on 7,191 copies) and the live result (-2.3% per entry on 800 copies).
3. **The review's grades do not predict what happens next.** The 85 bots added on a grade A were forecast at +30% and made -4.2%. A-graded wallets did no better afterwards than B-graded or rejected ones.
4. **The profitable days and the losing days were mostly stake size, not skill.** At a flat $1 the whole live run is -$18.52. One $20.86 bet at 14c made +$122 of slot 100's profit. Slot 101 then ran the same kind of bets at $10-40 and lost $175.

| Your question | Answer |
|---|---|
| Is the current strategy the right direction? | Not as it is. Copying every in-play fill with a taker order has no edge left after costs. Pre-match copying and cheaper entries are the parts worth testing (section 5). |
| Would percent mode fix it? | No. Sizing can only scale an edge, and the edge is about -2%. It is also not affordable: 10% of your live targets is about $23,000 of stakes a day. |
| Is the review system correct, and does it find every good wallet? | No to both. Its letters carry no information about the future, its ranges are far too narrow, and it only sees the top 1,000 by 30-day dollar profit. |
| Is the bot fast and exact, with no failed copies? | Fast: yes, 0.24 s from signal to accepted order. Exact on price: yes. Complete: no, and it cannot be. 41% of the wallets' outcomes are not copied (the size floor, and prices that have moved), and 6% of live orders fail. |

My recommendation: put every live target back to $1 now, turn the loss rails on, and use the paper fleet for four specific tests before any stake goes up again. Details in sections 5 and 6.

---

## 2. Where the money goes

### 2.1 Paper fleet

7,191 settled paper copies, each $1, from 2026-09-25 to 11-19.

| Step | ROI | What it means |
|---|---|---|
| At the target's own price, no fee | +1.2% | The edge of the trades we copied |
| At our price, no fee | +0.2% | Slippage of 0.29c costs 1.0 point |
| At our price, fee paid | **-1.9%** (95% -4.7% to +1.0%) | The fee costs 2.1 points. Total -$137.09 |

By category: esports -1.6% (3,867 copies), sports -1.8% (2,382), weather -3.4% (942).

### 2.2 Live bots

800 settled live copies on slots 100-102, $4,105 staked, **-$15.36**. Per entry at a flat stake: -2.3% (95% -9.1% to +5.2%).

Paper is an honest mirror of live. On the 775 outcomes both bought, live returned -1.2% and paper -0.7%; live paid 0.25c more on average and the same price at the median.

### 2.3 Why there were good days and then losses

| Period | Entries | Average stake | Flat net per entry (95%) | Actual P&L | If every entry were $1 |
|---|---|---|---|---|---|
| 10-21 to 11-12 (slot 100) | 335 | $2.61 | +5.2% (-5.9% to +17.0%) | +$191.03 | +$17.28 |
| 11-13 to 11-19 (slots 101, 102) | 465 | $6.95 | -7.7% (-16.4% to +1.5%) | -$206.39 | -$35.80 |
| Whole run | 800 | $5.13 | -2.3% (-9.1% to +5.2%) | -$15.36 | -$18.52 |

Neither period is statistically different from zero. What changed was the money on each bet:

- Slot 100's best day was 11-12, +$130. Of that, +$122 was one bet: $20.86 on FURIA at 14c. Without it the first period is +$69.
- From 11-13 the average stake went up 2.7 times. Entries of $15 or more carry 49% of all money staked ($2,030) and returned -2.2% per entry.
- There were 85 size changes on live targets in 16 days. Examples on slot 101: 7d3b went $20, $10, $20, $30, $20, $10, $5; dotabotrebor went $5 up to $40. Raising a stake after wins and cutting after losses adds variance and no return: slot 101 lost $174.92, and the same entries at one flat stake would have lost $113.81.
- Slot 102 went live on 11-18 with seven targets that had zero days of paper. It has 64 settled entries, 37.5% wins at an average price of 53.8c, -$21.70.

---

## 3. Why copying loses

### 3.1 The edge sits in the trades the bot does not get

Every outcome the followed wallets bought since 11-04 (121 wallets, 6,102 outcomes, their first price 20-90c, esports and sports), split by what the paper bot did with it:

| What the bot did | Outcomes | Their win rate / price | ROI at their price (95%) | Bot net |
|---|---|---|---|---|
| All of the wallets' outcomes | 6,102 | 58.4% / 56.3c | +4.5% (+1.9% to +7.2%) | |
| **Copied** | 3,593 (59%) | 56.4% / 55.9c | +1.6% (-2.0% to +5.3%) | -1.2% |
| **Never copied** | 2,509 (41%) | 61.1% / 56.9c | +8.7% (+4.6% to +12.8%) | |
| - skipped for slippage | 928 | 64.5% / 58.1c | +12.6% (+6.4% to +19.1%) | |
| - skipped for the `MIN_COPY_USD` floor | 1,301 | 58.3% / 55.2c | +6.7% (+0.9% to +12.7%) | |

The same split by timing shows where it happens:

| Their first fill | Copied: ROI at their price | Copied: bot net | Never copied: ROI at their price |
|---|---|---|---|
| In-play (69% of outcomes) | -0.1% (2,595) | -2.8% | +12.1% (1,619) |
| Before kickoff (31%) | +6.0% (996) | +3.1% | +2.4% (876) |

The floor does not help either: the outcomes it skipped did better at the target's price than the ones the bot copied. Whether they could have been bought is unknown, because the bot does not read the book for a signal under the floor.

In-play, the copyable trades have no edge at all, even at the target's own price. The wallets' in-play profit is entirely in fills that reprice before a copier arrives. Before kickoff the picture is the opposite: the edge is in the trades the bot does copy. The +3.1% is not proven (its range includes 0), but it is the one place where the bot captures what the target has.

### 3.2 Loosening the slippage cap would make it worse

For every signal the bot priced, copied or skipped, this is what buying at the price the bot saw would have returned, fee paid:

| Book compared to their price | Signals | Their price to seen price | Won | Net at the seen price (95%) |
|---|---|---|---|---|
| Same (within 0.5c) | 1,809 | 54.9c to 54.9c | 54.9% | -3.5% (-8.3% to +1.5%) |
| 1-2c worse | 817 | 53.2c to 54.5c | 53.0% | -5.2% (-12.0% to +2.4%) |
| 3-5c worse | 381 | 58.1c to 61.8c | 56.2% | -11.4% (-22.7% to -1.0%) |
| 10c or more worse | 385 | 43.0c to 66.2c | 51.7% | -20.2% (-29.1% to -10.9%) |

No bucket is reliably positive. The best of the buckets not shown (0.5-1c worse) is +1.0% on 411 signals, with a range of -9.0% to +11.9%. Where the book has not moved, the trade carried no information. Where it has moved, it has moved past fair value: the target swept the book and what is left is thin and expensive. The cap is doing its job. This is not a setting problem.

### 3.3 The wallets are real winners

To check that the wallets are not just lucky, I took every wallet the review ever graded (not only the ones that became bots) and measured its own results after the review first saw it. Taker fills at 20-90c, at the wallet's own price:

| | Entries | ROI at own price (95%) | In-play | Before kickoff |
|---|---|---|---|---|
| Esports | 15,695 | +4.4% (+2.6% to +6.2%) | +4.9% | +0.3% |
| Sports | 12,883 | +6.9% (+5.1% to +8.7%) | +8.1% | +4.1% |

So the review does find wallets with a real edge, and that edge continues. But 87% of esports entries and about 70% of sports entries are in-play, and that is where the edge is largest and least copyable. An in-play winner is first to react to the game. The exchange matches their order first; the fill becomes visible only afterwards. The bot posts its order 0.24 s after it sees the fill, and that is already too late for the trades that mattered. Faster code cannot fix this.

### 3.4 Cost depends on price

The fee is `rate x (1 - p)` of the stake and a cent of slippage is a bigger share of a cheap share, so cheap outcomes are expensive to copy.

| Our entry price | Copies | ROI at their price | Slippage | Fee | Net |
|---|---|---|---|---|---|
| Under 20c | 250 | -21.1% | +1.7% | -3.4% | -22.8% |
| 20-40c | 946 | -3.3% | -0.4% | -3.3% | -6.9% |
| 40-60c | 2,862 | +2.1% | -0.7% | -2.4% | -1.0% |
| 60-80c | 1,671 | +4.7% | -0.6% | -1.6% | +2.4% |
| 80-90c | 520 | +2.3% | -0.6% | -0.8% | +0.9% |

Entries under 40c lost in both halves of the period (-9.5% and -11.1%) and account for -$122.53 of the fleet's -$105.14 on esports and sports. Without them the fleet is +0.3% (95% -2.6% to +3.2%): break-even, not profit.

---

## 4. Your questions in detail

### 4.1 Is the strategy the right direction?

The idea is sound in one respect: these wallets do have skill. The execution model is the problem. "Follow a good wallet's fill with a taker order a moment later" pays the spread move and the taker fee on every trade, and receives only the uninformative share of the target's trades.

No setting I tested turns the whole fleet profitable. The candidates that look positive are all unproven (ranges include 0), and I found them after looking at the data, so each needs its own paper test:

| Rule, on the existing paper ledger | Copies | Net ROI (95%) | First half / second half |
|---|---|---|---|
| Everything, as today | 6,249 | -1.7% (-4.4% to +1.3%) | +0.0% / -3.4% |
| In-play only | 4,245 | -2.1% (-5.5% to +1.5%) | +0.1% / -4.6% |
| Before kickoff, 20-90c | 1,418 | +1.6% (-4.5% to +7.8%) | +0.8% / +2.6% |
| 60c and up | 2,191 | +2.1% (-1.3% to +5.5%) | +3.2% / +1.1% |
| Sports, 60c and up | 794 | +4.3% (-0.5% to +8.8%) | +8.5% / +2.8% |
| Under 40c | 1,196 | -10.2% (-22.2% to +2.1%) | -9.5% / -11.1% |

The direction I recommend is in section 5: copy less, copy cheaper, and prove each rule on paper first.

### 4.2 Percent mode

Percent mode (buy 10%, or another share, of what the target buys) will not help, for three reasons.

**It scales the result; it does not change its sign.** Over 8,468 bets of the followed wallets, at their own prices and before any cost, a flat stake returned +3.4% and a stake in proportion to theirs +5.3%. The difference is +1.9 points with a 95% range of -2.2 to +5.6, so it is not proven. Costs are the same either way, and the copyable part of those bets is what section 3 shows.

**Bigger bets are not reliably better bets.** Within one wallet, its largest third of bets returned +5.2% and the rest about +2.5%: a mild effect, not proven. In sports the pattern runs the other way at fill level: fills under $20 returned +9.6%, $200-2,000 returned +3.8%, and $2,000 or more +1.3%.

**It concentrates risk and does not fit the account.** Proportional stakes put the same money on 81% fewer independent bets (1,620 effective bets instead of 8,468). And the live targets bet from $4 (10th percentile) to $3,096 (90th), with a largest bet of $36,141:

| Share of their bet | Bets under the $1 minimum | Our median bet | Our 90th percentile | Our largest | Total per day |
|---|---|---|---|---|---|
| 10% | 31% | $5.70 | $309.60 | $3,614 | $23,060 |
| 5% | 37% | $2.85 | $154.80 | $1,807 | $11,530 |
| 1% | 56% | $0.57 | $30.96 | $361 | $2,306 |

The two live accounts hold about $293 together. Any share small enough to afford puts most bets under the $1 minimum, which is flat $1 with extra steps.

If a rule is ever proven profitable, the useful version of this idea is a small multiplier on the wallet's own habits: stake 0.5x to 2x of the base, by how the bet compares to that wallet's median bet, with a hard cap. Not before.

### 4.3 The review system

**Does it evaluate correctly? No.** I compared what each grade promised with what happened.

The 85 automatic bots added on a grade A:

| | Forecast by the grade | What happened |
|---|---|---|
| ROI | +30.0% (average) | -4.2% on 2,530 closed copies |
| Profit per month at $1, all bots | +$2,557 | -$191 |
| Bots with 30+ closed copies that ended positive | | 9 of 29 |
| Ended below the grade's 95% low end | 0.7 expected | 21 of 29 |
| Ended at or above the grade's forecast | 15 expected | 2 of 29 |

The forecast does not even rank bots correctly. The rank correlation between forecast ROI and realised ROI is 0.04 to 0.08. Bots in the top third by forecast (+38.6%) made -2.1%; the bottom third (+14.6%) made -6.4%; the middle third +0.1%.

The letters do not separate wallets either. Own results after first sight, taker fills at 20-90c:

| Letter at first sight | Esports ROI after (95%) | Sports ROI after (95%) |
|---|---|---|
| A | +1.2% (-3.6% to +6.0%) | +5.0% (-0.7% to +11.0%) |
| B | +4.6% (+2.7% to +6.4%) | +5.9% (+3.8% to +8.0%) |
| REJECT | +5.0% (-0.3% to +10.1%) | +11.9% (+8.2% to +15.8%) |

What does carry over is a wallet's own long record. For the 118 wallets with 100 or more entries both before and after, the rank correlation between before and after is 0.28, and the best fifth by t-statistic went from +29.4% to +15.8%, with 19 of 23 still positive. The grade's own forecast had a correlation of -0.06 on the same wallets.

The paper stage does not rescue it. Paper twins that were ahead when their wallet was approved for live (38 approvals, typically +10% to +60% at the time) made +1.4% afterwards on 1,015 copies. And 34 of the 46 live approvals were below the paper bar; the median twin was 6.2 days old with 18 closed trades.

**Why the grades fail**, in order of weight:

1. **The same 30 days are used three times.** The leaderboard picks the top 1,000 by 30-day profit, the discovery filter asks for a prediction score 1 standard error above zero on that window, and the grade measures the same window. Whatever was luck in those 30 days is counted as skill at each step. A threshold of 1 standard error lets about 16% of wallets with no skill through by chance alone.
2. **Too few trades for the claim.** One copy's return has a standard deviation of 1.05 times the stake. On 60 entries the uncertainty is about 14 points; on the 20 resolved entries a usable row needs (`MIN_RESOLVED` in `src/review.ts`), about 23 points. An A can rest on that.
3. **The ranges are too narrow.** `bootstrapCI()` in `analyze-targets.ts` resamples single entries as if they were independent. Markets of one match, and maps of one series, are not.
4. **The gates are chosen on the data they are then graded on.** `pickGates` tries 80 combinations of floor and cap and keeps the best one. The best of 80 looks good by construction.
5. **Entries the grade cannot price were counted as filled.** For 16% of signals nothing traded in the minute after the target's fill, so the grade has no copy price. Among signals where the bot saw the book 10c or more away, that share is 43%, and those are the target's best trades (+43.7% at their price). Until 11-16 (sports, above 20c) and 11-18 (esports) they were filled at the wallet's median slippage, so every esports bot added before 11-18 was graded with them counted in. In-play ones are now dropped; unpriced pre-match entries still take the median.
6. **The paper bar is too weak to tell anything.** With 30 closed trades the uncertainty is about 19 points, so the bar cannot tell +20% from zero.

One thing is fine and should be kept: the copy-price model. On the same signals and the same 3c cap, the grade's price gives -3.9% and the bot's real price -3.0%. The grade is wrong because of what it is asked, not because of how it prices a copy.

**Does it find every good wallet? No.**

- It reads only the top 1,000 by 30-day dollar profit. That list favours large stakes and a lucky month. A skilled wallet with small stakes, or one in a flat month, is never seen.
- It requires 30 positions held to resolution, which drops traders who exit early.
- It does not look at how a wallet makes its money. A typical graded wallet has 19% of its entries from resting orders, and 106 of 343 wallets have more than half. Those are market makers: their fills cannot be copied at their price at all.
- It does not ask the question that matters for a copier: is this wallet's edge before kickoff, where it can be copied, or in-play, where it cannot?

### 4.4 Code and architecture

**Speed is good and is not the bottleneck.**

| Measure | Result |
|---|---|
| Signal to accepted order, live | median 0.24 s, 90th percentile 0.33 s |
| Signal to confirmed fill, live | median 1.6 s, because the exchange holds in-play orders before matching them |
| Signal to a paper decision | median 0.21 s |
| Live signals that polynode delivered first | 8,015 of 8,344 (about 100% on every day since 11-13; 17% on 11-12) |
| Waiting behind other bots in the queue | 99th percentile under 0.5 s, worst case 3.5 s |
| Live price compared to paper, same outcome | +0.25c on average, 0 at the median |

**Failed copies.** 66 of 1,043 live buys failed (6.3%).

| Reason | Count | Note |
|---|---|---|
| Delayed order expired unmatched | 44 | The exchange holds in-play orders; the price left the cap during the hold. Those markets then won 65.9% of the time at a 58.2c target price, so the orders that fail are the better ones. This is the venue, not a bug. |
| Never confirmed | 16 | Almost all from August and September. |
| Balance or allowance | 5 | |
| Other | 1 | |

**Findings**, most important first:

| # | Finding | Where | Suggested fix |
|---|---|---|---|
| 1 | The loss breaker is off on all three live bots (`MAX_LOSS_USD=0`) and the below-bar watch only alerts. Nothing stops a losing run. | `apps/bot/.env` | Set a 7-day loss limit per live bot and `BELOW_BAR_ACTION=pause`. |
| 2 | The dashboard lets a target go live below the bar, and 34 of 46 did, 16 of them with under 3 days of paper. | Pipeline "Propose anyway" | Keep the override, but add a floor it cannot pass (for example 7 days and 100 closed trades). |
| 3 | The review shows the raw grade as expected profit. A +30% forecast that turns into -4% invites large stakes. | `src/review.ts` | Show a shrunk forecast and each past run's forecast against its result (section 6, step 2). |
| 4 | The bootstrap uses `Math.random`, so a wallet near the line can be A in one run and B in the next on the same data. | `analyze-targets.ts`, `bootstrapCI()` | Seed it, and resample by match. |
| 5 | Polynode's health is only "socket open". `lastMessageAt` is recorded and never checked, so a socket that stays open but goes silent is reported as connected while live bots run 3 s slower on the chain feed. | `src/copy/polynode.ts`, `health()` | Reconnect and notify when no frame arrives for a set time, or when the hourly race shows chain-only fills. |
| 6 | The first order on a token makes two extra requests inside the CLOB client before it signs (`_ensureMarketInfoCached`: market by token, then market info). Almost every buy is a first order on its token. | `src/copy/runner.ts`, `prewarm()` | Warm the client's market info in `prewarm()`, next to the book. Saves part of the 0.24 s. |
| 7 | One serial queue serves about 150 bots. A live signal can wait behind paper bots' book reads for an unrelated signal, and a `mode:share` limit order waits on the queue for its fill window. Rare today, but it grows with the fleet. | `src/copy/runner.ts`, `enqueue()` | Give live bots their own lane. |
| 8 | Decision timing mixes two clocks. For chain-fed signals the recorded signal time is the block's timestamp, which is a median 0.86 s later than the moment the bot decided (the server clock is correct, +23 ms). Latency statistics built on it are wrong for chain-fed signals. | `copy_decisions.at` | Store the time the bot saw the signal separately from the block time. |
| 9 | `sell999` has never posted an order (`exit_orders` is empty). It was set on one target on 11-19, so this may only be timing. | `src/copy/exit999.ts` | Check the first eligible lot by hand. |
| 10 | The analyzer cache is 917,671 files in one folder (788,752 of them `cslip-*` windows), and 1.7 GB of wallet histories, the largest 103 MB, each parsed whole. Listing the folder takes 20 to 90 s. | `apps/bot/.analyze-cache` | Split into subfolders or move to SQLite; delete windows older than the grading window. |
| 11 | The bot database grew from 63 MB to 281 MB in four days. | `copy_decisions`, `target_positions` | Add retention (for example 60 days of decisions) and a periodic `VACUUM`. |
| 12 | One live target stakes $40 on an account of about $217: 18% of cash on one bet. | Live target sizes | Cap any stake at 1-2% of the account. |

I found no bug that explains the losses. The ledger, fees and settlement agree between paper and live.

---

## 5. What to do

### Step 1. Today, no code

1. **Set every live target to $1** and stop changing sizes by recent results. With an edge of about -2%, the correct stake is the smallest one. This alone would have turned the last week's -$206 into about -$36.
2. **Turn the rails on**: a loss limit on slots 101 and 102, and `BELOW_BAR_ACTION=pause`.
3. **Take slot 102's seven targets back to paper only**, and any slot 101 target whose twin has under 7 days or under 30 closed trades. That is your own bar.
4. **Stop adding automatic bots for volume.** The fleet has 122 active bots and no evidence that the next 20 are better than the last 20.

### Step 2. Fix the measurement (review code)

5. **Hold out the last week.** Grade on days 37 to 8, then check the wallet on the last 7 days, which the selection never saw. Add only if both agree.
6. **Shrink every forecast.** As an illustration, if true edges are spread about 3 points around the fleet's -2%, a wallet showing +30% on 60 entries has a best estimate of about -0.5%. Show that number, not +30%.
7. **Print the scorecard in every review**: each past run's forecast against what its bots did (the table in 4.3). If the forecasts are wrong, you see it every week.
8. **Resample by match** in `bootstrapCI()` and seed it.
9. **Fix the gates before grading**, or choose them on the first part of the window and grade on the rest.
10. **Ask for more evidence**: an A needs at least 200 resolved entries across 60 matches, not 20 entries.
11. **Never fill an entry the grade could not price**, before kickoff included.
12. **Rank candidates by long record and by style**: t-statistic of the wallet's own edge on 200 or more entries over 90-120 days (the histories are already cached), share of entries before kickoff, share from resting orders. Prefer pre-match takers. Read wallets from the market tapes you already download, not only from the leaderboard.

### Step 3. Four paper tests

Each is one fixed rule, set before the test starts, run on paper only. The first three need small new settings; the fourth needs a paper simulation of resting orders.

| Test | Rule | Why it might work | Evidence so far |
|---|---|---|---|
| A. Pre-match only | Skip any signal after kickoff | In-play copies have zero edge at the target's price; pre-match copies keep it | +1.6% net on 1,418 copies (-4.5% to +7.8%) |
| B. Price floor | Skip entries under 40c (and a second cohort at 60c) | Cost falls as price rises | 60c and up: +2.1% on 2,191 (-1.3% to +5.5%), positive in both halves |
| C. Sports favourites to 97c | Sports only, 60c to 97c | The fee at 95c is about 0.25% of the stake. Sports signals skipped for being above 90c returned +3.2% at their price (+1.6% to +4.5%) | Not yet traded; needs a paper bot with a higher max price |
| D. Resting entry | Before kickoff, post a limit at the target's price instead of a taker order; cancel at kickoff | No taker fee and no slippage removes about 3 points, more than any other change | Not measured. The risk is that only the losing side fills. Simulate from the trade tape first |

Two more are cheap because nothing new is needed. First, a few paper bots with the floor set to 0, to see what the skipped small bets cost to buy (section 3.1). Second, a consensus bot. Outcomes that two or more followed wallets bought, with none on the other side, returned +14.0% net (318 outcomes, +2.4% to +26.4%). That figure uses hindsight on timing, since the second wallet buys later and at a different price, so only a consensus paper bot can say what is really available.

### Step 4. Only then, size

When a rule passes the standard below, run it live at $1-2 for 500 entries and check that live stays within a point of paper. After that, stake at most 1-2% of the account per bet.

---

## 6. What counts as proof

One copy's return varies by 1.05 times the stake, so small samples say almost nothing.

| True edge to detect | Independent entries needed |
|---|---|
| +10% | about 680 |
| +5% | about 2,700 |
| +3% | about 7,500 |

The current promotion bar asks for 30. A realistic standard for a rule: at least 1,500 paper copies across 500 matches, with the 95% low end (by match) above zero, judged on a rule that was fixed before the test began. At the fleet's current rate of about 330 copies a day, tests A and B reach that in two to three weeks.

This also means evidence has to be pooled by rule, not by wallet. A single wallet almost never produces enough copies to prove itself; among the 66 paper bots with 30 or more closed trades, the spread of results is what pure chance would give (2 bots stand out on the good side, 3 on the bad side, about what is expected with no skill differences at all).

---

## 7. Limits of this review

- The paper ledger covers eight weeks and the decision log starts on 11-04. Ranges are wide; I have marked what is and is not proven.
- The walk-forward test in 3.3 and 4.3 uses the histories the review cached. A wallet that fell off the leaderboard stopped being updated, which flatters the "after" numbers a little. It makes the case for the wallets' skill slightly too strong; it does not affect the comparison of A, B and REJECT.
- The rules in 4.1 and section 5 were found by looking at the same data. They are hypotheses.
- I did not read `apps/bot/.env` beyond the non-secret live settings, did not open the dashboard's database, and did not open any polynode connection.

## Appendix: how the numbers were made

All scripts are in `apps/bot/.analyze-cache/audit-2026-11-19/` (git-ignored). They read `snap.db`, a copy of the bot database made through SQLite's backup API, and the analyzer's cache. Run from `apps/bot`, for example `node .analyze-cache\audit-2026-11-19\a12-where-edge-goes.cjs`.

| Script | Section |
|---|---|
| `a1-decompose.cjs` | 2.1, 2.2, 3.4 |
| `a14-live-periods.cjs`, `a5-live.cjs`, `a7-promotion.cjs` | 2.3, 4.3 (paper bar), 4.4 (speed, failures) |
| `a12-where-edge-goes.cjs`, `a4-skips.cjs` | 3.1 |
| `a10-impact.cjs` | 3.2, 3.4, consensus |
| `a8-walkforward.cjs`, `a9-roles.cjs` | 3.3, 4.3 (letters, persistence, makers) |
| `a13-rules.cjs` | 4.1, 6 |
| `a3-size.cjs` | 4.2 |
| `a2-calibration.cjs`, `a11-slipmodel.cjs` | 4.3 (forecast against result, price model) |

The folder also holds a few `explore*` scratch files. The whole folder, including `snap.db` (281 MB) and `token-settle.json` (42 MB), can be deleted once you no longer need to rerun the scripts.
