# Polymarket Esports Copy-Trading Wallet Scanner — Strategy Specification

**Status:** Draft baseline for implementation  
**Purpose:** Define wallet discovery, ranking, backtesting, and evaluation rules for an esports-focused Polymarket copy-trading bot.

## 1. Objective

Find Polymarket wallets whose trading behavior is suitable for this bot, evaluate them using the bot's actual execution rules, and select promising wallets for paper trading and possible live copying.

The goal is to **maximize ROI**, even if that means earning less total dollar profit. Avoid strategies that tie up capital for extended periods.

The target market type is **standalone esports matches**, which commonly conclude within a few hours. Avoid long-term markets such as predicting the winner of an entire league.

## 2. Overall workflow

1. Discover candidate wallets active in esports.
2. Filter inactive and unsuitable wallets, then create an initial list of up to 1,000 candidates.
3. Backtest each candidate using the bot's actual strategy and execution assumptions.
4. Evaluate backtest performance and classify candidates.
5. Forward-paper-trade promising candidates before promoting them to live trading.
6. Review performance regularly and manually retain, promote, downgrade, pause, or reject wallets.

Keep **candidate discovery** separate from **strategy-performance evaluation**. Do not rank the initial candidate list by historical ROI and then treat the same ROI as an independent evaluation result.

## 3. Step 1 — Discover esports wallets

### 3.1 Data sources

Use Polymarket's public Data API and relevant market/event metadata.

Build the candidate universe from multiple sources where possible:

- Esports leaderboard rankings, including PnL and volume lists, as discovery sources.
- Trade history for identified esports markets, extracting wallet addresses (for example, `proxyWallet` where returned by the API).
- Additional esports-market activity records available through the API, if useful.

Deduplicate candidates by wallet address.

**Important limitation:** Do not assume a single leaderboard or API endpoint returns every wallet that has traded esports. Record the sources used and the scan timestamp. Check current API documentation for endpoint limits, pagination, and category support.

### 3.2 Identify esports markets

Use market/event metadata to classify markets as esports. Do not assume that a general wallet trade feed alone reliably identifies the category.

The target is standalone esports matches, not long-term league-winner or tournament-outright markets.

### 3.3 Activity window

**Proposed starting rule:** a wallet is active for the scanner if it has at least one actual esports BUY or SELL execution during the previous **14 days**.

Use the timestamp of the wallet's most recent esports trade, not its most recent trade in any Polymarket category.

Suggested labels:

- **0–7 days since last esports trade:** active/recent.
- **8–14 days:** active, but less recent.
- **15–30 days:** inactive for the main scan; may be retained for monitoring.
- **More than 30 days:** exclude from the active candidate pool.

Views, open positions, or general profile activity do not count as a trade execution.

### 3.4 Candidate sample requirements

Proposed initial eligibility filters:

- At least one esports trade in the last 14 days.
- Activity in standalone esports match markets.
- At least **20 distinct esports match markets traded** in the previous 90 days.
- Sufficient historical data to reconstruct the wallet's activity for backtesting.

These thresholds are starting assumptions, not proven optimal values. Measure how many wallets remain and adjust deliberately if necessary.

## 4. Step 2 — Build the initial candidate list of up to 1,000 wallets

### 4.1 Ranking approach

Do **not** rank the initial candidates primarily by BUY notional, total volume, or original-wallet ROI.

Whale wallets can have high trading volume but be unsuitable for this bot. Their entry timing, capital deployment, and market choices may not translate to the bot's fixed-size, delayed-entry strategy.

Recommended process:

1. Apply the eligibility filters in Section 3.
2. Rank eligible candidates by **number of distinct standalone esports match markets traded in the previous 90 days**.
3. Use the number of qualifying esports BUY executions as a tie-breaker.
4. Use the timestamp of the most recent esports trade as a further tie-breaker.
5. Select up to 1,000 candidates. If fewer than 1,000 qualify, keep the smaller list rather than silently relaxing the rules.

BUY notional may be stored as a descriptive metric, but it is not a primary ranking criterion.

### 4.2 Keep discovery and evaluation separate

The initial ranking exists to produce a useful candidate set. It is not the final assessment of wallet quality.

Final suitability is determined by backtesting the wallet against the bot's own rules, not by assuming the wallet's original returns can be replicated.

## 5. Bot execution rules to model in backtesting

Backtesting should match live behavior as closely as historical data permits.

- **Order direction:** Copy qualifying BUY activity only. Do not copy SELLs.
- **Order size:** Each copied BUY uses a fixed dollar amount.
- **Repeated BUYs:** Treat each qualifying BUY independently, including repeated BUYs for the same market/outcome.
- **Entry timing before a match:** If a target wallet's qualifying BUY is detected before kickoff, the bot waits and executes its own BUY within the **15 minutes before kickoff**, subject to the slippage limit.
- **In-play activity:** Continue executing qualifying copied BUYs during the event, subject to the same execution constraints.
- **Delayed entry:** The bot's entry price is its own simulated execution price, not the target wallet's original BUY price.
- **Slippage:** Apply the configured slippage limit. Orders that cannot satisfy it should be skipped according to live bot behavior.
- **Holding:** Hold copied positions until resolution; do not copy target-wallet sells.
- **Market duration:** Remove the former rule that excluded markets merely because their scheduled end time was more than three days away. Instead, target standalone esports matches and use the pre-kickoff/in-play execution policy to limit idle capital.
- **Resolution:** Use actual market resolution/outcome when available. Keep unresolved positions separate from closed positions.

### 5.1 Entry timing requires precise implementation

The strategy is not limited to target wallets whose original BUY happened within 15 minutes of kickoff. The bot may observe a target BUY much earlier and execute later according to its own timing policy.

For backtesting, specify exactly how the bot handles multiple target BUYs before kickoff, including whether each signal is queued for the 15-minute window, deduplicated, or independently eligible. This detail must match the live implementation. Do not invent a behavior if the existing bot has not defined it.

For in-play BUYs, define the acceptable execution delay and use realistic prices. Last-traded price is not necessarily an executable BUY price. If historical order-book data is unavailable, test conservative slippage assumptions and document the limitation.

## 6. Step 4/5 — Backtest and evaluate candidates

### 6.1 Primary metric: realized ROI

Calculate ROI on **resolved/closed positions only**.

\[
\text{Realized ROI (\%)} =
\frac{\text{Net realized profit from resolved positions}}
{\text{Total copied BUY cost for those resolved positions}}
\times 100
\]

Rules:

- The denominator includes all copied BUY dollars associated with the resolved positions, including repeated BUYs.
- Deduct applicable fees and execution costs from net profit.
- Do not include unrealized PnL in realized ROI.
- Report unresolved positions and their invested capital separately.
- Always show the number of resolved positions alongside ROI.
- Compare wallets using consistent windows and the same strategy assumptions.

### 6.2 Supporting metrics

Use these metrics to assess reliability and suitability:

1. **Net realized profit:** actual simulated dollar profit after applicable costs.
2. **Resolved position count:** sample-size context for ROI.
3. **Maximum drawdown (MDD):** downside/risk behavior.
4. **ROI consistency:** whether returns persist across multiple time periods rather than relying on one exceptional period.
5. **Average and distribution of holding duration:** how long capital remains committed.
6. **Capital utilization:** amount and duration of committed capital, including unresolved exposure.
7. **Slippage and execution rate:** how often signals can be executed within the bot's limits.
8. **Match and timing compatibility:** whether the wallet's signals are useful under the 15-minute pre-kickoff and in-play rules.
9. **Sensitivity to execution assumptions:** whether performance collapses under modestly worse prices or delays.

BUY notional and the target wallet's own reported PnL can be recorded for context, but neither substitutes for the bot-specific backtest.

### 6.3 Provisional evaluation guidance

- Prefer positive realized ROI after costs.
- Treat small samples as uncertain. **30 or more resolved positions** is a preferred initial evaluation sample, not a guarantee of reliability.
- A wallet with very high ROI on a handful of positions should not automatically outrank a wallet with lower ROI across a much larger sample.
- Compare MDD, consistency, holding duration, and execution feasibility before promotion.
- Set an explicit acceptable drawdown threshold before applying it. No numeric MDD cutoff has been finalized yet.
- Do not use a single metric as an unconditional promotion rule.

These are proposed screening guidelines; thresholds should be revisited based on observed candidate counts and forward results.

## 7. Forward paper trading and ongoing review

Historical selection can produce winner's-curse/overfitting effects, particularly when scanning many wallets.

- Use forward paper trading as an independent validation stage.
- A seven-day paper-trading period may be used as a **review checkpoint**, not an automatic promotion deadline.
- Evaluate the number of resolved positions and quality of execution, not just elapsed days.
- Compare paper results with backtest expectations.
- Review candidates regularly and manually retain, promote, downgrade, pause, or reject them.
- Continue discovering new candidates and reassessing existing wallets as market conditions change.

Do not use the same 90-day results both to select the winners and to claim independent proof that the strategy will continue to work. Forward results provide additional out-of-sample evidence.

## 8. Decisions still to finalize

The following implementation details are not fully defined yet:

1. Exact API endpoints, supported esports category identifiers, pagination behavior, and practical coverage of the candidate universe.
2. Exact esports market-classification rules and how to exclude tournament outrights/league-winner markets.
3. How to process multiple target BUY signals for the same market before kickoff.
4. The exact delay and price source for pre-match and in-play simulated execution.
5. How to model fees, slippage, liquidity, partial fills, and skipped orders.
6. A numeric MDD limit and any minimum ROI threshold.
7. Whether the 20-match eligibility threshold and 30-resolved-position evaluation preference should be adjusted after measuring candidate counts.
8. The exact wallet classification thresholds for A, B, Watch, and Reject.
9. Redemption/settlement handling and how resolved funds become available for subsequent simulated investments.
10. How to calculate and compare capital utilization and concurrent exposure across multiple wallets.

## 9. Core principles

- Focus on standalone esports matches.
- Discover candidates through broad activity sources; do not assume one endpoint lists every esports wallet.
- Exclude wallets with no esports trading activity in the last 14 days for the main scan.
- Use distinct match-market activity for initial ranking, **not whale-sized BUY volume**.
- Evaluate candidates using the bot's own delayed-entry, fixed-dollar, BUY-only strategy.
- Use realized ROI as the primary performance metric, supported by sample size, MDD, consistency, slippage, holding duration, and capital utilization.
- Keep unresolved exposure visible but separate from realized ROI.
- Validate candidates with forward paper trading before live promotion.
