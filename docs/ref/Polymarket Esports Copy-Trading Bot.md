# Polymarket Esports Copy-Trading Bot
## Full Strategy, Workflow, Wallet Grading, and Live Portfolio Rules

**Document type:** Implementation specification for a coding agent  
**Strategy:** Esports wallet discovery and BUY-only copy trading  
**Primary objective:** Identify wallets whose trading decisions are profitable and realistically reproducible, validate them, and manage approved wallets systematically.

---

# 1. Core Principles

The system must distinguish three separate concepts:

1. **Wallet grade:** How strong the wallet's historical trading performance is under this bot's strategy.
2. **Trading eligibility:** Whether the wallet has passed historical evaluation and forward validation.
3. **Portfolio status:** Whether the live bot should copy, monitor, pause, or retire the wallet.

A high historical score does not automatically authorize live copying.

The system must be reproducible, configurable, auditable, and conservative when data is insufficient.

Historical performance does not guarantee future profitability.

# 2. Strategy Configuration

Use the following initial configuration.

| Parameter | Default |
|---|---|
| Market category | Esports |
| Wallet discovery activity window | Last 7 days |
| Maximum candidate wallets | 1,000 |
| Historical evaluation window | 90 days, where available |
| Copied order direction | BUY only |
| Order sizing | Fixed-dollar amount per copied BUY |
| Maximum market time remaining | 3 days |
| Position exit | Hold until market resolution |
| Routine review interval | Every 7 days |
| Minimum historical sample | 20 distinct resolved markets |
| Preferred historical sample | 30 or more resolved markets |
| Minimum paper-testing duration | 7 days |
| Historical grades | A, B, WATCH, REJECT |
| Live portfolio statuses | CORE, WATCH, PAUSE, RETIRE |

All configurable values must live in a centralized configuration file or database, not be scattered across the codebase.

The 20-market sample threshold and 7-day testing period are initial heuristics. They do not guarantee statistical confidence.

## 2.1 Fixed-dollar BUY strategy

Whenever a qualifying source-wallet BUY is detected:

1. Verify the wallet is currently eligible for live copying.
2. Confirm the transaction or trade is a BUY.
3. Verify the relevant market belongs to the configured Esports category.
4. Check the market's end time.
5. Skip the trade if the market is scheduled to end more than 3 days after the decision time.
6. Validate market and execution data.
7. Submit the configured fixed-dollar BUY according to the existing execution logic.
8. Record the source trade, copy decision, execution result, and resulting position.

Do not copy SELL orders or redemptions.

Repeated qualifying BUYs are processed independently under the existing strategy.

Do not add global investment caps, per-wallet caps, duplicate-position handling, or exposure aggregation as part of this specification.

## 2.2 Market end-time filter

Evaluate the market's end time at the time the bot decides whether to copy the trade.

```text
time_remaining = market_end_time - decision_time

if time_remaining > 3 days:
    skip trade
else:
    continue validation
```

If the end time is missing or cannot be validated, do not assume the market qualifies. Reject the trade from copying and record the reason.

Do not use information that became available only after the simulated or real decision time.

## 2.3 Position management

Copied positions are held until market resolution.

- Do not automatically sell because the source wallet sells.
- Do not automatically redeem because the source wallet redeems.
- Do not liquidate positions when a source wallet changes to PAUSE or RETIRE.
- Keep unresolved positions separate from settled results.
- Follow the platform's actual settlement and resolution information when recording realized outcomes.

# 3. End-to-End System Workflow

The overall pipeline is:

```text
Esports Market and Wallet Data
              |
              v
Discover Wallets Active in Last 7 Days
              |
              v
Deduplicate and Select Up to 1,000 Wallets
              |
              v
Collect Historical Trading Data
              |
              v
Run 90-Day Strategy-Specific Backtest
              |
              v
Calculate Metrics and Score
              |
              v
Assign Historical Grade
       /       |        \
      A        B       WATCH / REJECT
      |        |             |
      v        v             v
  Paper Test  Paper Test   Monitor or Exclude
      |        |
      v        v
Forward Validation
              |
              v
Promote Qualified A-Grade Wallets
              |
              v
Live CORE Portfolio
              |
              v
Monitor Every 7 Days and on Risk Alerts
              |
              v
CORE / WATCH / PAUSE / RETIRE
```

# 4. Stage One: Wallet Discovery

## 4.1 Discovery requirements

Discover wallet addresses associated with at least one qualifying Esports-related transaction during the previous 7 days.

Use the relevant Polymarket data sources to retrieve available trade and market information.

Validate that the transaction is genuinely related to Esports. Do not assume every trade made by an esports-active wallet belongs to that category.

## 4.2 Candidate selection

1. Collect qualifying wallet addresses.
2. Normalize addresses consistently.
3. Deduplicate them.
4. Verify that the activity falls within the requested time window.
5. Exclude invalid addresses and wallets with unusable data.
6. Select up to 1,000 unique candidates.

Do not rank wallets solely by transaction volume, trade count, or recent profit.

If more than 1,000 candidates qualify, use a documented deterministic selection or preliminary ranking procedure. Preserve the selection method and relevant metrics.

If fewer than 1,000 wallets qualify, use the available valid candidates rather than fabricating entries.

## 4.3 Discovery output

For each candidate, record:

- Wallet address.
- Last qualifying activity timestamp.
- Number of qualifying trades in the discovery window.
- Number of distinct markets traded.
- Available historical coverage.
- Data-quality flags.
- Discovery timestamp.

# 5. Stage Two: Historical Data Collection

Collect the data necessary to simulate the bot's actual strategy.

Where available, retrieve:

- Source wallet trades and transaction identifiers.
- Market identifiers and outcome identifiers.
- BUY or SELL direction.
- Trade timestamp.
- Trade price and quantity.
- Market category.
- Market end time.
- Resolution status and outcome.
- Applicable fees.
- Historical prices and liquidity information.
- Data needed to estimate copying delay and execution price.

Validate market identifiers, timestamps, trade directions, and resolutions.

If information is unavailable, mark it as missing. Do not silently substitute zero, infer a successful outcome, or invent historical execution prices.

Record the actual historical coverage window for each wallet. A wallet with only 20 days of usable history must not be represented as having 90 days of history.

# 6. Stage Three: Strategy-Specific Backtesting

## 6.1 Objective

Estimate how the wallet would have performed if the bot had copied its qualifying BUY signals using the configured strategy.

Do not rely solely on the wallet's reported PnL or overall portfolio performance.

## 6.2 Simulation procedure

For each source trade in chronological order:

1. Determine what information was available at the decision time.
2. Confirm that the source trade qualifies under the strategy rules.
3. Confirm the market category and end-time filter.
4. Simulate the configured fixed-dollar BUY.
5. Apply realistic copying delay and execution-price assumptions.
6. Include applicable fees and estimated execution costs.
7. Track the resulting position through resolution.
8. Record realized PnL when the position settles.
9. Keep unresolved positions separate.
10. Update the simulated equity curve and drawdown calculations.

Use the same strategy logic in backtest, paper, and live modes.

## 6.3 Execution assumptions

The simulation must not assume that the bot always receives the source wallet's exact execution price.

Where data permits, account for:

- Delay between the source trade and the bot's decision.
- Price movement during that delay.
- Bid-ask spread.
- Available liquidity.
- Fees.
- Failed or unavailable executions.

If realistic execution cannot be estimated, flag the result as uncertain and reduce confidence in the wallet's grade.

## 6.4 Backtest output

For every wallet, calculate and store:

- Realized net PnL.
- Realized ROI.
- Resolved-market count.
- Weekly performance.
- Maximum drawdown.
- Execution-quality metrics.
- Unresolved invested capital.
- Unrealized PnL, where it can be estimated reliably.
- Data coverage and quality warnings.

Never classify unresolved positions as settled wins or losses.

# 7. Stage Four: Wallet Scoring

Calculate a score from 0 to 100.

| Metric | Weight | Evaluation |
|---|---:|---|
| Strategy-specific realized ROI | 25 | Net return under the simulated copy strategy |
| Consistency | 25 | Stability across weeks and markets |
| Maximum drawdown | 20 | Peak-to-trough equity decline |
| Sample size | 15 | Number and adequacy of resolved markets |
| Execution feasibility | 15 | Ability to reproduce trades after realistic costs |
| **Total** | **100** | |

Each component must produce a normalized subscore from 0 to 100.

```text
total_score =
    roi_subscore          * 0.25
  + consistency_subscore  * 0.25
  + drawdown_subscore     * 0.20
  + sample_size_subscore  * 0.15
  + execution_subscore    * 0.15
```

Store the raw metrics and component subscores, not just the final score.

The component thresholds must be configurable and documented. Version the scoring configuration so evaluations can be reproduced.

## 7.1 Realized ROI

Calculate:

```text
realized_roi =
    net_realized_pnl / capital_invested_in_resolved_positions
```

Use the simulated fixed-dollar BUY strategy.

Document the treatment of fees, partial resolutions, and any exceptional settlement outcomes.

If the denominator is zero or unavailable, ROI is undefined. Do not treat it as zero or as a profitable result.

## 7.2 Consistency

Evaluate:

- Weekly ROI.
- Proportion of positive weeks.
- Variation in weekly results.
- Performance across distinct markets.
- Dependence on a small number of unusually profitable markets.

Do not give a wallet a strong consistency score merely because its cumulative ROI is high.

## 7.3 Maximum drawdown

Calculate the largest decline from a previous peak in the simulated equity curve.

Use a consistent equity and valuation convention across all wallets. Document how unresolved positions are valued and how missing valuations affect the calculation.

A wallet with severe drawdown must not qualify for live copying merely because its final return is positive.

## 7.4 Sample size

Count distinct resolved markets, not just individual transactions.

Initial screening guidance:

- Fewer than 20 resolved markets: insufficient evidence for routine approval.
- 20–29 resolved markets: preliminary evidence; evaluate uncertainty carefully.
- 30 or more resolved markets: preferable, but not automatically sufficient.

A high transaction count in a small number of markets does not equal a large independent sample.

## 7.5 Execution feasibility

Evaluate whether the bot can realistically reproduce the wallet's BUY signals.

Consider:

- Price changes after the source trade.
- Copying delay.
- Spread.
- Liquidity.
- Fees.
- Failed executions.
- Availability of historical price data.

A strategy that appears profitable only when entering at the source wallet's exact price should not receive a strong execution score.

# 8. Stage Five: Historical Grade Assignment

Use the following initial grade bands.

| Grade | Score | Interpretation |
|---|---:|---|
| A | 80–100 | Strong candidate |
| B | 65–79 | Promising candidate |
| WATCH | 40–64 | Insufficient evidence or unstable performance |
| REJECT | Below 40 | Poor or impractical candidate |

## 8.1 Grade safeguards

- A high score must never override a critical risk failure.
- A wallet with negative strategy-specific net returns after realistic costs must not be approved for live copying simply because its sample is large.
- Insufficient data should normally result in WATCH rather than REJECT.
- A grade is not live trading permission.
- All grade decisions must include reason codes and an evaluation timestamp.

If a wallet has insufficient data, assign WATCH even if a provisional numerical score appears high.

## 8.2 A-grade wallets

Actions:

1. Approve for paper testing.
2. Validate realistic execution and forward performance.
3. Promote to CORE only after all live-entry criteria pass.
4. Continue weekly monitoring.

## 8.3 B-grade wallets

Actions:

1. Approve for paper testing.
2. Identify the factors preventing an A grade.
3. Collect additional evidence.
4. Promote only after the wallet qualifies as A and passes forward validation.

## 8.4 WATCH wallets

Actions:

1. Do not copy live.
2. Continue collecting data where useful.
3. Wait for more resolved-market evidence.
4. Recalculate the grade when sufficient new information is available.

## 8.5 REJECT wallets

Actions:

1. Do not copy live.
2. Stop routine paper testing unless there is a documented reason to reassess.
3. Reevaluate only after meaningful new evidence or a material change.
4. Preserve the rejection reason and historical evaluation.

# 9. Stage Six: Paper Trading

Paper trading tests whether the historical strategy remains reproducible prospectively.

Use the same:

- BUY-only rule.
- Fixed-dollar order size.
- Esports market filter.
- Three-day market end-time filter.
- Hold-to-resolution rule.
- Execution-delay assumptions.

Simulate orders using prices and liquidity available at the paper decision time.

Record each qualifying signal, simulated order, assumed execution price, costs, skipped signal, and resulting position.

## 9.1 Paper review

Review paper performance after at least 7 calendar days.

Seven days is a minimum review checkpoint, not sufficient evidence by itself.

Require a configurable minimum number of qualifying paper trades or resolved markets. If too few observations are available, continue testing.

## 9.2 Live-entry criteria

A wallet can enter CORE only if every condition is met:

1. Historical grade is A.
2. No critical risk flags are active.
3. Paper testing has run for at least 7 days.
4. The sample is large enough to evaluate.
5. Paper results remain acceptable after realistic execution costs.
6. No material unexplained behavior or strategy change is detected.
7. The promotion decision and supporting metrics are recorded.

Do not promote a wallet solely because it passed 7 calendar days.

# 10. Stage Seven: Live Portfolio Management

Historical grades and live portfolio statuses must be stored separately.

Use these live statuses:

| Status | Meaning | Copy new BUYs? |
|---|---|---|
| CORE | Validated and approved | Yes, if the signal meets all strategy rules |
| WATCH | Not currently approved | No |
| PAUSE | Temporarily suspended pending review | No |
| RETIRE | Excluded from routine copying | No |

## 10.1 CORE

Requirements:

- Current historical grade A.
- Successful paper validation.
- No critical risk flags.
- Valid market and execution checks.

Actions:

- Copy eligible BUY signals.
- Monitor execution quality and performance.
- Review at least every 7 days.

## 10.2 WATCH

Use when the wallet requires more evidence or is no longer approved for live copying but remains worth monitoring.

Actions:

- Stop copying new BUY signals.
- Continue monitoring.
- Reevaluate when sufficient evidence becomes available.

## 10.3 PAUSE

Use when a wallet requires temporary suspension due to risk or operational concerns.

Potential triggers:

- Material deterioration in performance.
- Drawdown exceeding a configured threshold.
- Suspicious or unexplained changes in trading behavior.
- Persistent execution failures.
- Serious data-quality or market-resolution issues.

Actions:

- Stop copying new BUY signals immediately.
- Record the reason and triggering evidence.
- Review before reactivation.
- Do not automatically liquidate existing positions.

## 10.4 RETIRE

Use for persistent strategy failure, unacceptable risk, or decisive negative evidence.

Actions:

- Exclude the wallet from routine copying.
- Preserve the historical record.
- Require an explicit audited decision for reinstatement.
- Do not automatically liquidate existing positions.

# 11. Stage Eight: Monitoring and Status Transitions

Review active wallets every 7 days and after material risk alerts.

Monitor:

- Realized ROI after costs.
- Weekly consistency.
- Maximum drawdown.
- Number of additional resolved markets.
- Execution quality.
- Changes in trading behavior.
- Data quality.
- Resolution accuracy.

Do not pause or retire a wallet solely because of one bad day. Use predefined thresholds and enough observations where possible. Severe operational or integrity failures may justify an immediate pause.

## 11.1 Suggested transitions

- WATCH → CORE: Current grade A, paper validation passed, no critical risk flags.
- CORE → PAUSE: Risk or execution alert requires review.
- PAUSE → CORE: Explicit approval after review; grade and validation remain acceptable.
- CORE or PAUSE → RETIRE: Persistent failure or decisive negative evidence.
- Any active status → WATCH: No longer approved for copying but still worth monitoring.
- RETIRE → another status: Never automatic; require explicit, audited reinstatement.

Every transition must record:

- Previous status.
- New status.
- Timestamp.
- Reason codes.
- Supporting metrics.
- Whether the transition was automatic or manually approved.

# 12. Database and Evaluation History

Maintain a current wallet record and append-only evaluation snapshots.

## 12.1 Current wallet record

Suggested fields:

- `wallet_address`
- `discovery_category`
- `last_qualifying_activity_at`
- `historical_score`
- `historical_grade`
- `live_portfolio_status`
- `backtest_roi`
- `max_drawdown`
- `resolved_market_count`
- `weekly_consistency`
- `execution_quality`
- `paper_started_at`
- `paper_last_evaluated_at`
- `paper_validation_passed`
- `last_evaluated_at`
- `grade_reason_codes`
- `status_reason_codes`
- `scoring_config_version`
- `strategy_config_version`
- `created_at`
- `updated_at`

Use nullable fields for missing or unavailable values.

## 12.2 Evaluation snapshots

Store each evaluation as an immutable record containing:

- Wallet address.
- Evaluation timestamp.
- Evaluation-window start and end.
- Raw metrics.
- Component subscores.
- Total score and grade.
- Resolved-market count.
- Data coverage and quality flags.
- Paper metrics, if available.
- Proposed and final portfolio statuses.
- Reason codes and explanation.
- Scoring and strategy configuration versions.

Never overwrite earlier snapshots when updating the current wallet record.

# 13. Implementation and Testing Requirements

The coding agent must:

1. Keep configuration and scoring thresholds centralized.
2. Version the scoring and strategy configurations.
3. Make evaluations deterministic and reproducible.
4. Centralize live eligibility checks.
5. Add unit tests for grade boundaries.
6. Test missing data and insufficient samples.
7. Test unresolved-position handling.
8. Test critical-risk overrides.
9. Test every portfolio-status transition.
10. Verify that backtest, paper, and live modes use the same strategy filters.
11. Log every inclusion, exclusion, promotion, pause, and retirement.
12. Handle API failures, stale data, and uncertain resolutions explicitly.
13. Fail safely when essential validation cannot be completed.
14. Never treat a high score as a guarantee of future profitability.

# 14. Out of Scope

This specification does not define:

- Global investment caps.
- Per-wallet investment caps.
- Duplicate-position handling.
- Exposure aggregation.
- Automatic selling or redemption.
- Guaranteed profit targets.

These require separate specifications.

# 15. Final Operating Rules

The complete operating policy is:

1. Discover up to 1,000 esports wallets active within the last 7 days.
2. Backtest the intended BUY-only fixed-dollar strategy using up to 90 days of usable history.
3. Grade wallets using ROI, consistency, drawdown, sample size, and execution feasibility.
4. Assign A, B, WATCH, or REJECT.
5. Paper-test eligible A and B candidates.
6. Promote only validated A-grade wallets to CORE.
7. Manage live wallets using CORE, WATCH, PAUSE, and RETIRE.
8. Review every 7 days and after significant alerts.
9. Preserve immutable evaluation history.
10. Keep unresolved positions open until resolution under the defined strategy.
11. Never let historical scores override critical risk checks.
12. Never assume historical or paper results guarantee future profitability.