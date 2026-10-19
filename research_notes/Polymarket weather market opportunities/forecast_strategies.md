# Forecast- and Data-Driven Strategies for Polymarket/Kalshi Weather Markets (daily high-temperature brackets)

Research date: 2026-10-17. Sources are almost all 2026. Many are hobby GitHub repos or vendor/affiliate guides. Weight the two quantitative studies (Crosier arXiv preprint; Julesli0217 NYC study) and NWS documentation most heavily.

## Q1. Model-based pricing (NWP/ML ensembles -> bracket probabilities, calibration, station bias)

### Takeaway
The standard recipe is to take Open-Meteo multi-model or ensemble daily max forecasts at the exact settlement airport coordinates, calibrate the residuals per station (rolling Normal(bias, sigma), logistic recalibration or EMOS), integrate over each bracket, and trade when model minus price clears a threshold. Every rigorous test found shows liquid Kalshi temperature markets beat these free-data models. One 2026 preprint finds the market beats the NBM, the best single public forecast product.

### Cited Findings
**How bots build probabilities**
- technosheen/weatherbot (v3) covers 35 cities with a five-model ensemble and fractional Kelly sizing, with paper or live execution. It uses exact airport coordinates because every Polymarket weather market resolves on a specific airport station. — [GitHub technosheen/weatherbot](https://github.com/technosheen/weatherbot)
- wwwlqh/hightempbot pulls day-ahead forecasts from 11 models via Open-Meteo, keeping ensemble members. It calibrates each station with EMOS (retrained monthly), prices each bracket against the order book, and walks the book, cancelling if slippage erodes the edge. — [GitHub wwwlqh/hightempbot](https://github.com/wwwlqh/hightempbot)
- suislanchez/polymarket-kalshi-weather-bot trades Kalshi KXHIGH series and Polymarket using the 31-member GFS ensemble from Open-Meteo. It trades when edge exceeds 8%; its title claims "highest profits $1.8k" (self-reported). — [GitHub suislanchez](https://github.com/suislanchez/polymarket-kalshi-weather-bot)
- Signal-Probability-Engine/weather-prediction uses NWS for US cities and Open-Meteo for international ones. ventry089/weatherbot combines ECMWF, HRRR and METAR. tobiasbischoff's bot compares NOAA and Open-Meteo forecasts with prices and notes that wide buckets are easier to predict than narrow ones. — [Signal-Probability-Engine](https://github.com/Signal-Probability-Engine/weather-prediction); [ventry089](https://github.com/ventry089/weatherbot); [tobiasbischoff](https://github.com/tobiasbischoff/polymarket-weather-bot)
- myfirstcodeo/kalshi-weather-fair-value prices Kalshi brackets from the NWS forecast plus a per-city forecast-error model. In its 60-day backtest, buying YES when the model beat the ask by 8 cents returned **-38% ROI**, and buying NO under the same rule returned **-7%**. Kalshi settlement matched the NWS CLI on 1,316 of 1,317 city-days. — [GitHub myfirstcodeo](https://github.com/myfirstcodeo/kalshi-weather-fair-value) (via search snippet)

**Calibration method examples**
- MiguelTheGamer/kalshi-weather-backtest averages GFS, ECMWF IFS and ICON daily maxima over the climate day (midnight to midnight standard time). It models the residual as Normal(bias, sigma) on a rolling 60-day window and integrates over the brackets. The intraday variant takes max(observed max so far, forecast for remaining hours), using the 0.1°C METAR T-group. — [GitHub MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest)
- Julesli0217 models the high as Normal(forecast + bias, sigma) with bias and sigma from the last 30 days, then applies a monthly logistic recalibration to shrink overconfident raw probabilities. It uses the 48-hour-ahead forecast to avoid look-ahead. — [GitHub Julesli0217](https://github.com/Julesli0217/weather_prediction_markets)

**Evidence that markets beat models**
- **Crosier (arXiv 2609.23969, submitted 21 Sep 2026):** five years of Kalshi data across 7 US cities. The market-implied forecast beats the NBM, the most accurate single public product, in 6 of 7 cities, with about 10% lower pooled RMSE after the first trading hour. The lead holds overnight and into the target day. Between postings the NBM moves about 4x as far toward the market as the market moves toward the NBM. The author concludes the market leads the forecast, not the other way around. — [arXiv abs 2609.23969](https://arxiv.org/abs/2609.23969)
- **Julesli0217 (NYC Central Park, 580 reliable days, Jul 2024 to Oct 2026):** Brier scores were market 0.111, recalibrated GFS 0.131, climatology 0.197. The model adds a little information (logit coefficient 0.12, t = 2.4), but combining model and market moves the out-of-sample Brier only from 0.1099 to 0.1095. A >5-point divergence rule made +$3.01 over 16 trades (t = 1.6, thresholds chosen post hoc). The author found no strategy clearly profitable after fees. — [GitHub Julesli0217](https://github.com/Julesli0217/weather_prediction_markets)
- **MiguelTheGamer (NYC, Chicago, Miami; May to Oct 2026; about 48 days per city):** the market had lower log loss at every decision time. NYC day-before 3pm: market 0.95 vs model 1.22, simulated P&L -14%. NYC day-of 8am: 0.81 vs 1.06, P&L -9%. Geometric blends of model and market (weights 0.25/0.5/0.75) did not beat the market alone. Fills were assumed at the ask with taker fee 7% × P × (1-P) and quarter-Kelly sizing. — [GitHub MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest)
- Kalshi's own research reports its daily weather markets are near the line of perfect calibration across five horizons, using about 69.6k to 73.3k resolved markets per horizon. Brier falls from 0.115 one day out to 0.010 at close. — [Kalshi research (via search summary)](https://kalshi.com/research/insights/hedging-climate-risk); a CalibShi miscalibration analysis also exists but was not read: [Zerve CalibShi](https://www.zerve.ai/gallery/85cce830-f612-4b23-8b78-34d7da65a2c6)

**Live Polymarket evidence**
- hightempbot ran on real money from 22 May 2026. Live: 25 bets, 76% win rate, +60% return on stake, but one tail bet ($1.96 to $70.50) drove the whole result. Its core NO strategy won 18 of 22 bets yet **lost $1.94**, because winning at about 0.80 pays 20c and losing costs the full stake. Paper results: 142 bets, +3%. Lessons: backtests did not carry over, and the bets it could actually fill were disproportionately losers (adverse selection). The bot has stopped. — [GitHub wwwlqh/hightempbot](https://github.com/wwwlqh/hightempbot)
- One repo reports an 8-day February 2026 backtest with a 58.7% win rate and +15.2% ROI, and warns "cold winters = money pit" (sample far too small). — [search summary of tobiasbischoff / related repos](https://github.com/tobiasbischoff/polymarket-weather-bot)

**Data feeds**
- Open-Meteo ensembles: ECMWF IFS has 51 members and NOAA GEFS 31 (secondhand count from a GitHub project). GFS runs every 6 h (00/06/12/18 UTC). Google WeatherNext 2 (64-member ML ensemble, 12-hourly updates for the 00/12 UTC runs) is now available through Open-Meteo. — [Open-Meteo model updates](https://open-meteo.com/en/docs/model-updates); [jhrmnn/weather](https://github.com/jhrmnn/weather); [Open-Meteo WeatherNext 2 post](https://openmeteo.substack.com/p/google-weathernext-2-is-available)
- Iowa Environmental Mesonet (IEM) supplies archived METAR for backtests, and Kalshi hourly candles supply historical prices. No API keys are needed. — [GitHub MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest)

### Inferences
- Plain "Open-Meteo multi-model + Normal error" pricing is now table stakes. On liquid Kalshi cities it loses after fees. Any remaining model edge is more likely in (a) thinner Polymarket.com international cities, (b) better probabilistic inputs (ensemble + EMOS, NBM percentiles, ML ensembles like WeatherNext 2), or (c) fast reaction to new model runs. All three are unproven in the sources.
- Crosier's finding that the market leads the NBM suggests the reverse workflow: use the market price as the prior and only deviate on information the market lacks. In practice that is mainly fresh observations.
- High win-rate NO strategies are a trap without proper EV accounting (see hightempbot).

### Gaps
- No source quantified edge from HRRR/NAM/UKMO, MOS (GFS/NAM MOS), or ML models (GraphCast, Pangu, Aurora) specifically for bracket pricing.
- No first-hand check of the NBM or NOMADS access cadence; the "30 to 60 minute stale prices after a model run" claim comes from vendor guides only ([tradetheoutcome](https://www.tradetheoutcome.com/how-to-build-a-polymarket-weather-bot/)) and was not verified.
- The Crosier full text (sample size, Brier, trading implications) could not be parsed; only the abstract was read.

## Q2. Observation-latency / nowcast edge, and settlement-value quirks

### Takeaway
The resolution value is not "the highest METAR". It differs by venue (NWS CLI from 5-minute-averaged 1-minute data, versus WU/weather.gov METAR-only whole degrees) and by day definition (LST versus local clock). Rounding chains (°F to whole °C to °F) create systematic 1-2°F gaps. Markets converge by about 5pm local, so any nowcast edge sits in the late-morning to mid-afternoon window and depends on modelling these quirks exactly.

### Cited Findings
**How the NWS determines the official high (Kalshi, Polymarket US)**
- ASOS samples about every 10 s in tenths of °F and stores whole °F each minute. The official daily high/low is the max/min of a rolling 5-minute average of the 1-minute values. Example: a 1-minute reading of 82°F with a 5-minute average of 80°F gives an official high of 80°F. — [NWS Chicago obs FAQ](https://www.weather.gov/lot/weather_observations_faq)
- Hourly and special METARs carry temperature to the nearest 0.1°C (T-group). 5-minute METARs round to whole °C, which can shift the converted °F by 1-2 degrees. — [NWS LOT FAQ](https://www.weather.gov/lot/weather_observations_faq)
- NWS example: a 116°F peak (46.7°C) is reported as 47°C in 5-minute obs, which displays as 117°F. Those 117°F values "are not valid temperatures"; the high is 116°F. The internally tracked high can fall between 5-minute obs and never be publicly reported. — [NWS Phoenix HiResASOS](https://www.weather.gov/psr/HiResASOS)
- The FAA passes whole-°C values to the NWS, so the METAR T-group does not always align with 5-minute MADIS data. — [IEM news](https://mesonet.agron.iastate.edu/onsite/news.phtml?id=1290)
- METARs at 00Z, 06Z, 12Z and 18Z include the 6-hour max/min. The 06Z (midnight CST) METAR is sent a few minutes before the hour, so highs after it but before midnight are excluded from that day's 6-hourly data. — [NWS LOT FAQ](https://www.weather.gov/lot/weather_observations_faq)
- CLI timing: intermediate CLI shortly after 4:30 PM local; full-day CLI shortly after 12:30 AM CST / 1:30 AM CDT. CLI data are preliminary; official status follows NCEI QC 3+ months later. — [NWS LOT FAQ](https://www.weather.gov/lot/weather_observations_faq)
- The climate day is midnight to midnight LST. During DST it runs 1 AM to 1 AM local daylight time. — [NWS LOT FAQ](https://www.weather.gov/lot/weather_observations_faq); [Kalshi help](https://help.kalshi.com/en/articles/13823837-weather-markets)
- Across 204 station-days (NYC, Chicago, Miami), the official high equalled the highest hourly METAR only 39% of the time. It was +1°F 52% of the time and +2°F 7% of the time. — [GitHub MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest)

**Kalshi rules**
- Daily high/low markets settle the next morning on the final NWS Daily Climate Report. Settlement may be delayed if the high is inconsistent with the METAR 6-hour or 24-hour highs, or if the final CLI is lower than a preliminary report. Hourly-temperature markets settle on The Weather Company value about 25-35 min after close. — [Kalshi help, dated 22 Jul 2026](https://help.kalshi.com/en/articles/13823837-weather-markets)
- **Conflict:** MiguelTheGamer's README says Kalshi temperature markets "now settle on The Weather Company's reading, not the NWS climate report", and a search snippet dated a change to 27 Aug 2026. Kalshi's help page (22 Jul 2026), Wethr.net (updated 28 Aug 2026) and myfirstcodeo's 1,316/1,317 CLI match all say the daily markets use the CLI. Check the live contract rulebook. — [MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest) vs [Kalshi help](https://help.kalshi.com/en/articles/13823837-weather-markets), [Wethr.net](https://wethr.net/market-resolution)

**Polymarket and other venues**
- Polymarket.com settles mostly on the NOAA weather.gov/wrh/timeseries page for the station, with a few markets on the WU History tab and Hong Kong on the HKO. It uses local clock midnight to midnight and METAR/SPECI only (no 5-minute data, 6-hour extremes, DSM or CLI), in whole degrees (°F for US, °C internationally). The source "has changed before and is likely to change again". Polymarket US uses the NWS CLI like Kalshi. Robinhood and IBKR use the WU History tab (METAR/SPECI, local midnight to midnight). — [Wethr.net market resolution](https://wethr.net/market-resolution)
- Mirrored Polymarket rules (older markets) show WU daily history at named airports: NYC = LaGuardia KLGA, Houston = Hobby KHOU. Some say the "Daily Observations" table beats the "Day High & Low" summary. Resolution waits until the next date's first datapoint is published, with revisions accepted until then. Some Wellington markets use whole °C. — [polyguana mirror](https://polyguana.com/market/2344108) (not Polymarket itself; wording varies by market)
- Kalshi NYC uses Central Park (KNYC) per the Julesli0217 study, while Polymarket NYC used LaGuardia (KLGA). Same-named city markets on the two venues can therefore resolve to different values. — [Julesli0217](https://github.com/Julesli0217/weather_prediction_markets); [polyguana mirror](https://polyguana.com/market/2344108)

**Market speed**
- With live observations, the market still beat the model at every hour. NYC log loss (market/model) was 0.73/1.00 at 11am, 0.41/0.68 at 1pm, 0.33/0.82 at 3pm and 0.03/0.65 at 5pm. By about 5pm the price has converged on the answer. — [MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest)

### Inferences
- **Nowcast strategy for Polymarket.com (METAR-only, whole degrees, local clock day):** poll METAR/SPECI (aviationweather.gov or IEM) every minute. Compute the running max from the T-group converted to °F and rounded the way the source displays it. Model the remaining-hours distribution from HRRR/NBM plus the climatological time of max. Trade brackets that become impossible (below the running max) or near-certain. This is the most plausible remaining edge, but it is latency-competitive and the sources show liquid Kalshi markets already price observations well.
- **For Kalshi/Polymarket US (CLI):** add a +0-2°F adjustment from the 5-minute-average/1-minute data. Use the 6-hour max groups at 18Z/00Z and the 4:30 PM intermediate CLI as checkpoints. Remember the day ends at 1 AM local during DST, so late-evening warm advection can still set the high.
- A mismatched resolution rule (venue/station/day window/rounding) is the single biggest failure mode; it can make a model confidently wrong.

### Gaps
- No source measured WU update latency against raw METAR, or weather.gov timeseries refresh latency.
- No public data on how fast Polymarket.com books react to SPECI/METAR prints in thin international cities.
- Kalshi's current daily-high settlement source is unresolved (CLI vs The Weather Company).

## Q3. Structural/microstructure strategies (bracket-sum arb, tail selling, market making, rewards, cross-venue)

### Takeaway
Risk-free bracket-sum arb was negative after fees on Kalshi in the one test found. Longshot-selling bias exists but is smaller than fees and spread for takers. Resting maker orders and harvesting the 97-99c side looked marginally positive only for front-of-queue makers. Polymarket now charges weather takers and rebates makers, which favours maker-style bots.

### Cited Findings
- Bracket-sum arb: across 38 open Kalshi city-day events, the best risk-free combination returned -5c after fees. — [MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest)
- Longshots, Kalshi (about 11k snapshots 24h and 2h before close): buying NO on longshots at market lost 2-8% after fees in every bucket and both sample halves. Prices were well calibrated at mid. Resting orders looked profitable only under a fill-everything assumption, which is an upper bound. — [MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest)
- NYC Kalshi: contracts priced at 5c or less resolved YES 1.7% of the time vs 2.4% average price. Selling them systematically netted +$0.04 over 799 trades after fees. — [Julesli0217](https://github.com/Julesli0217/weather_prediction_markets)
- Kalshi maker study (1,500 markets, about 950k fills, all categories): makers were roughly break-even at -0.9% ± 3.1%. Selling 1-3c longshots (buying 97-99c) made +0.9% ± 0.2%, "thin" and available mainly at front of queue. — [MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest)
- Kalshi NYC median widest daily spread fell from 79c (2023) to 2c (2026), showing the market has matured. — [Julesli0217](https://github.com/Julesli0217/weather_prediction_markets)
- Polymarket fees: fee = C × feeRate × p × (1-p). Weather taker rate is 0.05 (max 1.25% of notional at p = 0.5), makers pay none, and the maker rebate is 25% of fees for weather. Fee Structure V2 is dated 30 Mar 2026 (Pine Analytics). One other source says 20% rebate. — [Polymarket fees docs](https://docs.polymarket.com/trading/fees); [Pine Analytics](https://pineanalytics.substack.com/p/polymarket-fee-rollout); [Polymarket maker rebates](https://docs.polymarket.com/market-makers/maker-rebates)
- Liquidity: a typical Polymarket city temperature market is cited at $50-200k lifetime volume. A spread above 5c can erase edge. — [tradetheoutcome guide](https://www.tradetheoutcome.com/polymarket-weather-strategy/) (affiliate/vendor; unverified)
- Adverse selection: hightempbot found its fillable orders were disproportionately losing ones. — [hightempbot](https://github.com/wwwlqh/hightempbot)
- Leaderboard: the top 30-day Polymarket weather trader showed about +$12K (copy-trading site, commercial incentive). — [polycopy](https://polycopy.app/polymarket-leaderboard/weather)

### Inferences
- **Maker-first execution:** post limit orders at model fair value minus margin. This avoids the 5% × p(1-p) taker fee, earns rebates, and is the only structural approach with a positive-looking result. Expect adverse selection from faster observation-driven traders, so pull quotes on new METARs and model runs.
- Cross-venue Polymarket vs Kalshi "arb" on the same city is often not an arb. The settlement station (KLGA vs KNYC), data scope (METAR-only vs CLI) and day window (local vs LST) differ. Treat it as a correlated spread trade with basis risk of about 0-2°F.
- Bracket-sum checks are cheap to run continuously, but expect opportunities to be rare and fee-negative on Kalshi. Polymarket.com thin cities are untested.

### Gaps
- No direct data on Polymarket.com weather bracket-sum deviations, or on liquidity-reward (non-rebate) programmes for weather markets specifically.
- No measured cross-venue price gaps for the same city/day.

## Q4. Seasonal / longer-dated markets (hurricanes, monthly precipitation, global temperature)

### Takeaway
Little strategy evidence was found. Polymarket monthly global temperature markets resolve on a single cell of NASA GISTEMP, are thinly traded, and can be priced from already-available daily reanalysis/ERA5 or other datasets before NASA publishes.

### Cited Findings
- Monthly global temperature markets resolve to the bracket containing NASA GISTEMP Land-Ocean value for the month at first publication; later revisions don't matter. If no figure exists by the deadline (e.g. 1 Aug 2026 for June 2026), the market resolves to the lowest bracket. The books were thin, e.g. a July 2026 "below 1.10°C" contract at about 4% with about $133 on the book. — [polyguana mirror](https://polyguana.com/market/2363798)
- Weather market categories on Kalshi include precipitation and hurricane contracts. — [Turbine guide](https://www.turbinefi.com/blog/how-to-trade-kalshi-weather-markets-2026) (not read in full)

### Inferences
- The GISTEMP markets have the shape of a "data-release" trade. Daily global reanalysis indicators (e.g. ERA5/Copernicus daily, also on Open-Meteo) give a near-complete estimate of the monthly anomaly weeks before NASA publishes, offset by known GISTEMP vs ERA5 baseline differences. This needs verification.

### Gaps
- No sources found on hurricane-season count markets, CPC/SEAS5 use, or monthly precipitation market efficiency.

## Q5. Evidence of realised edge and edge decay; practical pitfalls

### Takeaway
No audited evidence shows durable profit from public-forecast weather bots in 2026. Rigorous backtests are negative or insignificant, live bots are small and stopped, and market efficiency improved sharply from 2023 to 2026, consistent with bot entry. The pitfalls are mostly about resolution rules, not meteorology.

### Cited Findings
- The spread collapse (79c to 2c, 2023 to 2026) on Kalshi NYC is evidence of maturation. — [Julesli0217](https://github.com/Julesli0217/weather_prediction_markets)
- chrisjeansonne1232-jpg/weatherbot is a read-only research bot, paused as of 2026-10-03. hightempbot is no longer running. — [chrisjeansonne1232-jpg](https://github.com/chrisjeansonne1232-jpg/weatherbot); [hightempbot](https://github.com/wwwlqh/hightempbot)
- Pitfalls cited:
  - The 0-2°F CLI vs hourly-max gap. — [MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest)
  - The LST day window during DST. — [NWS LOT FAQ](https://www.weather.gov/lot/weather_observations_faq)
  - The °C double-rounding in 5-minute data. — [NWS PSR](https://www.weather.gov/psr/HiResASOS)
  - Settlement delays when the CLI conflicts with METAR 6/24-h highs or a preliminary report. — [Kalshi help](https://help.kalshi.com/en/articles/13823837-weather-markets)
  - Changing Polymarket.com sources (WU vs weather.gov). — [Wethr.net](https://wethr.net/market-resolution)
  - A Kalshi "SATX" market reportedly settled on a Louisville station (title/station mismatch; not read in full). — [DEV Community](https://dev.to/nikita_iakovlev_415524c19/kalshis-market-titled-highest-temperature-satx-settles-in-louisville-22eh)
  - Winter underperformance ("cold winters = money pit"); the MiguelTheGamer sample is May-Oct only. — [MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest)

### Inferences
- Candidate strategies, ranked by evidence-adjusted promise:
  1. **Observation nowcast on Polymarket.com thin international cities.** METAR/SPECI running max under exact whole-degree rules, traded mid-afternoon local. Most plausible; untested publicly.
  2. **Maker-only quoting around a calibrated ensemble/EMOS fair value.** Uses the fee/rebate structure; break-even to thin positive evidence.
  3. **Selling 1-3c tails as a maker.** Small, consistent, queue-dependent.
  4. **Day-ahead model trading as a taker.** Negative in every rigorous test.
  5. **Bracket-sum / cross-venue arb.** Negative or basis-risky.
- For an existing tracker, a cheap first step is to log Polymarket weather books alongside the IEM METAR running max. That measures how many minutes the price lags a decisive observation before any capital is committed.

### Gaps
- No academic paper specifically measures edge decay from bots in weather markets. No Reddit or X trader P&L threads were retrieved in this pass, and no Substack with verified P&L was found (one "AI bot guide" Substack exists but was not read: [journalbybabaji](https://journalbybabaji.substack.com/p/how-to-make-money-trading-weather)).
- UMA resolution delay and dispute frequency for Polymarket weather markets was not researched.
