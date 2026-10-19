# Polymarket weather rewards makers, punishes copiers

As of October 2026, the best openings in Polymarket weather are not in copying weather wallets or in trading forecast models. The evidence shows both are crowded and lose money after fees. The openings are in two under-served corners. The first is the roughly **48 daily lowest-temperature ladders** and the thin secondary-city highs, where liquidity rewards of about **$100/day per event** sit against only $1–6k of daily volume and books that are often empty. The second is an intraday observation edge that Polymarket's settlement rule (hourly METAR only, whole degrees) makes unusually easy to compute. For poly-tracker, the first step should cost no capital. Build a weather measurement layer that tags weather fills, scores weather wallets by how far price moves against you at your real copy latency, and flags losing "lock" sweepers and sybil clusters. Lock sweepers buy near-certain buckets at 0.97–0.999, and sybil clusters are groups of wallets run by one operator. The same layer should log order books against live METAR running maxima, to measure how long thin-city prices lag a decisive observation. That data decides whether to fund the second step, a small maker-only quoting pilot in the low-temperature ladders. The backdrop makes this sequencing important. Daily-high volume has fallen from about $7.7M/day in April to about $2M/day, the legacy weather winners have left the category, rank #100 on the 30-day weather board made only $1,800, and copied entries give up 2–6 cents within a minute. Your own finding, that auto-sell beats holding only on a few fragile wallets, fits this picture. Weather copy edges are too thin for exit tuning to rescue them, and these markets resolve within about a day anyway. The leverage is in what you enter and whether you enter as a maker or a taker, not in how you exit.

## Daily ladders shrank fourfold while the product list kept growing

Polymarket's `weather` tag held **347 open events** on 17 October 2026. Daily city temperature ladders dominate: about **51 cities carry a daily-high event and about 48 a daily-low event**, each listed roughly two days ahead ([Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)). The city list grew from about 2 cities in early 2025 to about 50 by April 2026, then stopped growing. Since then Polymarket has expanded sideways into new products:

- low-temperature ladders for about 40 more cities, all added on 20 August
- a daily "where will it rain" basket (18 August)
- a daily tornado-risk basket (19 August)
- monthly precipitation (24 August)
- a daily "biggest earthquake" market (25 September)
- weekly crop-drought markets (1 October)

([Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)). Most of these newer families have barely been discovered by traders, and they are where the niches are.

Volume has moved the other way. Summed daily-high volume peaked at **$7.69M on 15 April 2026** and has run at **$1.92–2.34M/day through 8–16 October** ([Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&end_date_min=2026-04-15T00:00:00Z&end_date_max=2026-04-15T23:59:59Z)). A typical NYC event fell from about $480k in March–April to about $47k in October ([Gamma](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-april-14-2026)). The low-temperature ladders are an order of magnitude thinner: over the same window, 432 lowest-temperature events did **$1.24M against $20.8M for 491 highest-temperature events** ([Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&order=endDate&ascending=false)). Gamma's "liquidity" field badly overstates usable depth. Within ±5¢ of mid, even the NYC and London favourites showed only **a few hundred dollars per side** on the bid, while the NYC daily-low book had no bids within 5¢ and Chongqing's low traded on 0/1 spreads ([Polymarket CLOB book](https://clob.polymarket.com/book)).

| Niche | Typical volume | Liquidity rewards | Book state (17 Oct snapshot) | Read |
|---|---|---|---|---|
| Daily high, deep cities (Hong Kong, Seoul, Wellington, Paris, London, NYC) | $55–85k per event | $100/day; Hong Kong $200/day, min size 100 | $200–350 within 5¢ on the bid; occasional $4–12k single quotes | Bot-saturated |
| Daily high, thin cities (Qingdao, Karachi, Panama City, Mexico City, Kuala Lumpur, Manila) | $20–33k per event | Not sampled; probably the same as other ladders | Panama City favourites $170–270 per side | Candidate for nowcast/maker work |
| Daily low, ~48 cities | $0.6–6k per event (Hong Kong $25k) | $100/day (London low sampled) | NYC low: no bids within 5¢; Chongqing 0/1 | Highest rewards-to-volume ratio |
| Monthly precipitation (NYC, London, Seoul, Seattle, HK) | Sep: NYC $88k, Seattle $64k | $25/day (NYC) | $30–50 per side | Thin, slow, untested |
| Rain and tornado-risk baskets | $5–11k and $2–23k per day | Not sampled | Rain basket shows ~$317k displayed liquidity | Rule-driven, untested |
| NASA GISTEMP monthly anomaly | $4.93M (Jan 2025) → $2.2k (Oct 2026) | ~$0 on the hottest-year market | Thin | Liquidity collapsed; skip |
| Snowfall (seasonal) | NYC weekend snow: $1.45M (Jan 2026), $1.33M (Feb 2026) | n/a | None open now | Prepare for winter |

Sources for the table: [Gamma API closed events](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&order=endDate&ascending=false), [Gamma top closed by volume](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&order=volume&ascending=false&limit=60), [CLOB rewards endpoint](https://clob.polymarket.com/rewards/markets/0x77fcc6cddbd5118303c7a89c796a8a65e1fa4dc9f1f82c179b78ec5c5513cc3e), [CLOB book](https://clob.polymarket.com/book).

The resolution rules changed in August, and that changes which strategies are possible. Between the 22 and 23 August NYC events, Polymarket moved daily settlement from Weather Underground to NOAA's `weather.gov/wrh/timeseries` hourly table. The market now takes the highest "Temp" reading for the local calendar day, in whole °F in the US and whole °C elsewhere ([Gamma event](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-october-18-2026)). This uses hourly and special METARs only, with no 5-minute data, 6-hour extremes or NWS climate report (CLI) ([Wethr.net](https://wethr.net/market-resolution)).

Station choices are traps for anyone carrying a model over from Kalshi or from intuition. NYC resolves at LaGuardia, Dallas at Love Field, Houston at Hobby, Denver at Buckley Space Force Base, Paris at Le Bourget and London at London City airport. Hong Kong is the outlier: it settles on the Hong Kong Observatory's 0.1°C daily value and allows up to 7 days for data ([Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100); [Gamma HK event](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-hong-kong-on-october-18-2026)). If data is missing past the deadline, the market resolves to the **lowest bracket**. That default slightly favours lower tails at thin international stations prone to outages.

Formal disputes are rare, at about **5 of ~1,000 events** closed 7–17 October ([Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&order=endDate&ascending=false)). The one integrity scandal was the April 2026 tampering with the Paris Charles de Gaulle sensor. Polymarket responded by moving Paris to Le Bourget and adding a 7-day hold for "clearly erroneous" prints ([Euronews](https://www.euronews.com/business/2026/04/23/hair-dryer-trick-behind-25000-win-france-probes-potential-weather-data-scam-linked-to-poly); [NPR](https://www.npr.org/2026/04/23/nx-s1-5797876/polymarket-paris-weather-bet)).

## Forecast-model bots lose to the market in every rigorous test

The standard weather bot uses an Open-Meteo multi-model ensemble at the settlement airport, a per-station error model, and taker entries when model minus price clears a threshold. That recipe is now table stakes, and on liquid markets it loses money. Crosier's September 2026 preprint used five years of Kalshi data across 7 US cities. It found the market-implied forecast beat the National Blend of Models (the best single public product) in **6 of 7 cities with ~10% lower RMSE**, and that the NBM moves about 4x further toward the market than the market moves toward it ([arXiv 2609.23969](https://arxiv.org/abs/2609.23969)).

The independent backtests agree:

- **Julesli0217 (NYC, 580 days):** Brier scores were **market 0.111 vs recalibrated GFS 0.131**, and blending model with market barely helped. No strategy was clearly profitable after fees ([GitHub Julesli0217](https://github.com/Julesli0217/weather_prediction_markets)).
- **MiguelTheGamer (May–October):** the market had lower log loss at every decision time, and simulated P&L was **−14%** day-before and **−9%** day-of ([GitHub MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest)).
- **myfirstcodeo (NWS-based fair-value model):** buying YES on an 8¢ edge returned **−38% ROI** ([GitHub myfirstcodeo](https://github.com/myfirstcodeo/kalshi-weather-fair-value)).

The one public bot that ran real money on Polymarket was hightempbot. Its headline +60% return came from a single tail bet. Its core NO strategy won 18 of 22 trades yet still **lost $1.94**, the orders it could actually fill were disproportionately losers, and it has stopped trading ([GitHub hightempbot](https://github.com/wwwlqh/hightempbot)). The practical lesson from Crosier is to treat the market price as the prior and deviate only on information the market lacks. Intraday, that mostly means fresh observations.

Polymarket's settlement rule makes observations unusually valuable. On Kalshi, the official CLI high matched the highest hourly METAR only **39% of the time**. It was 1°F higher 52% of the time, because the CLI uses 5-minute averages of 1-minute data ([GitHub MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest); [NWS Chicago FAQ](https://www.weather.gov/lot/weather_observations_faq)). Polymarket.com removes that gap. Its resolving number is the running maximum of published METARs, so the settlement value can be observed as the day unfolds. The only real uncertainty left is how much warmer the remaining hours will get. Any bracket below the running maximum is already dead.

That observability cuts both ways. The near-certain end of the nowcast is fully exposed and already swept by bots. The wallet with the most monthly weather volume, ccccq, filled 500 markets in 3.1 days at a median price of 0.999 and earned **$3,265 on $2.79M**, a 0.1% margin. Two other 0.99-buyers, Lucerys and qwen4.1.fund, show **−$909,722 and −$726,449** over 30 days ([API VOL MONTH](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=MONTH&orderBy=VOL&limit=15)). Those loss figures still need checking against position history, but they show a very real tail risk on "certain" buckets.

What remains plausible, and untested in public, is the probabilistic middle of the afternoon in thin cities. On Kalshi, prices converge by about 5 pm local ([GitHub MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest)), but nobody has measured how quickly a Panama City or Karachi book reprices after a decisive METAR. That number decides whether the nowcast is worth building, and poly-tracker can measure it cheaply.

## Copying weather wallets pays 2–6 cents for edges of a few cents

The weather leaderboard is a small-dollar, bot-dominated arena. The all-time top earner, gopfan2, is at **$317k**. The 30-day board drops to **$1,800 at rank #100 and $89 at rank #1,000** ([API leaderboard](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=MONTH&orderBy=PNL&limit=1&offset=99)). The three legacy leaders (gopfan2, aenews2, ColdMath) now trade politics, oil and soccer, with 0–1 weather fills in their last 1,000 trades ([API ColdMath trades](https://data-api.polymarket.com/trades?user=0x594edb9112f526fa6a80b8f858a6379c8a2c1c11&limit=5)). Curated copy lists that still name ColdMath as the weather pick are therefore stale ([Yarchi on X](https://x.com/undefinedKi/status/2041140895437701297)). Press figures are also unreliable. Hans323's reported "$1.11M London win" conflicts with its **$87,666** all-time weather P&L on Polymarket's own board ([KuCoin/Odaily](https://www.kucoin.com/news/flash/traders-on-polymarket-earn-millions-by-predicting-weather); [API](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=ALL&orderBy=PNL&limit=50&userName=Hans323)).

The current earners trade in three styles:

- **Longshot ladders:** BeefSlayer, neobrother and Poligarch buy at a median of about 0.08 or less, in $1–5 fills.
- **Lock harvesters:** HighTempTation buys at a median of 0.971 across 453 markets in 18 days.
- **High-frequency two-sided bots:** Bilberry and badatmath. trade at mid prices, around the clock.

([API /trades](https://data-api.polymarket.com/trades?user=0x6011655c4afb76f36dd1b08a137a1ba73466b31e&limit=500)). All three styles defeat a copier. The research measured how far price moved after each leader's buy:

| Leader | Style | Move against a copier |
|---|---|---|
| HighTempTation | Lock harvester | +2.4¢ at one minute, +3.5¢ at five minutes |
| badatmath. | High-frequency, mid-priced | +6¢ within a minute; the next other-wallet trade arrives a median 2 seconds later |
| BeefSlayer | Longshot ladder | About +2.4¢ on contracts priced near 8¢, i.e. 25–50% of the entry price |

([API /trades?market=](https://data-api.polymarket.com/trades?market=0x0&limit=500)). These samples are small (12–25 buys per wallet), but they point the same way. For a lock bought at 0.97, a few cents of drift consumes most or all of the remaining 3¢ of edge. For a longshot at 8¢, it takes a quarter to a half of the entry price.

Depth makes copying worse. Tail buckets on the busiest event of the day showed only **$23–42 of asks within 2¢ of best**, and the median weather market traded **$10 in 24 hours** ([CLOB book](https://clob.polymarket.com/book); [Gamma tag 84](https://gamma-api.polymarket.com/events?tag_id=84&active=true&closed=false&limit=500)). The open-source weather copy bot Polymeteo drops any signal older than 800 ms. It notes that typical copy latency is about 1,000 ms, and that its own impressive figures are "curated showcase metrics" ([GitHub polymeteo](https://github.com/Celmaro/polymeteo)).

This is where your exit-mode result matters. Weather markets end within roughly 36 hours, so holding to resolution is close to free. When auto-sell rarely beats holding, the cause is that copied entries start with too little edge, not that exits are badly tuned. Keeping exits manual is the right call for weather, and the work belongs on the entry side.

That entry work should use the tracker as a surveillance tool rather than a mirror. Four signals stand out:

- **Drift filter.** Keep only wallets whose median post-entry drift, measured at your actual latency, leaves positive expectancy. Poligarch showed about **0.0¢ median drift**, which means its edge comes from choosing what to buy rather than from speed, although its $2 fills cap how much a copier can deploy.
- **Consensus signal.** Count distinct skilled wallets that buy the same bucket within a short window. Collapse sybil families first: seven or more "rocky420xx" wallets sat together in the weekly top 20 ([API WEEK board](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=WEEK&orderBy=PNL&limit=50)).
- **Thin-market entry alert.** When a skilled wallet first enters a city-date event with less than $1k of 24-hour volume, send the event to your own pricing check rather than buying.
- **Loser list.** Keep the losing 0.99-sweepers on a list, so you never buy alongside them.

City specialisation is stable and easy to profile. One wallet trades Hong Kong, Tokyo, Taipei and Wellington at 04–07 UTC, and another trades Manila, Beijing and Qingdao at 04–16 UTC ([API /trades](https://data-api.polymarket.com/trades?user=0xbcad299aa03f5d60bde26a6da6416e25bbb1d6da&limit=500)).

Building any of these needs one plumbing fix. Polymarket's `/trades` and `/positions` endpoints carry no category field, so poly-tracker has to keep a set of weather conditionIds from Gamma tag 84 or match slugs against `(highest|lowest)-temperature-in-`. Weather P&L by category exists only on `/v1/leaderboard?category=WEATHER`, and only down to offset 1,000 ([API /trades](https://data-api.polymarket.com/trades?user=0x6011655c4afb76f36dd1b08a137a1ba73466b31e&limit=1); [Polymarket docs](https://docs.polymarket.com/api-reference/core/get-trader-leaderboard-rankings)).

## Makers collect fees, rebates and about $100 a day per event

Since **30 March 2026**, weather takers have paid a fee of shares × 0.05 × p × (1−p), which tops out at 1.25¢ per share at p = 0.50. Makers pay nothing and split a **25% rebate** of fees, paid daily ([Polymarket maker rebates](https://docs.polymarket.com/programs/maker-rebates); [Pine Analytics](https://pineanalytics.substack.com/p/polymarket-fee-rollout)). On top of that, daily temperature events carry CLOB liquidity rewards for quotes within 4.5¢ of mid with a minimum size of 20 shares:

- NYC high: **$100/day**
- Wellington high: **$100/day**
- London low: **$100/day**
- Hong Kong high: **$200/day**, with minimum size 100

([CLOB rewards endpoint](https://clob.polymarket.com/rewards/markets/0x77fcc6cddbd5118303c7a89c796a8a65e1fa4dc9f1f82c179b78ec5c5513cc3e)).

The structural asymmetry is that **a low-temperature ladder doing $1–5k of volume pays the same $100/day as an NYC high doing $60k**. At the 17 October snapshot, at least one low-temperature book (NYC) had nothing resting inside the 5¢ band. Rewards are paid only for quotes inside 4.5¢ of mid, so on that book the qualifying zone was empty. The minimum size is small, too: 20 shares at 0.30 is $6 of capital per quote.

Across roughly 100 daily events, total weather rewards plausibly come to around **$10k/day**. That is an extrapolation from four sampled events and should be verified per event before you size anything ([Gamma event](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-october-18-2026)). The payout rate is also at Polymarket's discretion and can change.

The counter-evidence is adverse selection. In a study of about 950k Kalshi fills, makers overall were roughly break-even at **−0.9% ± 3.1%**. The only thin positive came from resting 97–99¢ orders at the front of the queue, at **+0.9% ± 0.2%** ([GitHub MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest)). Hightempbot's experience, where the orders that filled were the losers, is the same warning in Polymarket form.

A maker pilot therefore has to be built differently from the copy engine:

- Quote around the market mid, not around a model, which is the practical version of Crosier's result.
- Pull quotes automatically on each new METAR and each model run.
- Treat rewards and rebates as the profit source and directional P&L as a cost to minimise.

The quote-pulling logic is necessarily automated. That does not conflict with your manual-exit policy, which concerns copied positions, but it is a new component in poly-tracker, not a setting on the existing one.

## Start with a measurement layer, then a small maker pilot

The ranking below follows from the evidence: spend nothing until the tracker has measured the two numbers that decide everything. Those are how long thin-city books lag decisive observations, and how much drift each weather wallet leaves at your latency.

| Priority | Opportunity | Capital | Go / kill test |
|---|---|---|---|
| 1 | **Weather measurement layer in poly-tracker:** tag-84/slug filter, WEATHER leaderboard discovery, per-wallet drift at real latency, sybil dedupe, loser flags, city profiles, plus a logger of books against the IEM/aviationweather METAR running max for ~10 thin cities and ~10 low ladders | None | Produces lag and drift distributions after 2–3 weeks |
| 2 | **Maker-only reward pilot** on low-temperature ladders and thin-city highs, quoting around mid with automatic pulls on new METARs | Small (tens to low hundreds of dollars per event) | Continue if rewards + rebates exceed adverse-selection losses over 3–4 weeks |
| 3 | **Thin-city afternoon nowcast**, taker or aggressive maker, sized to the few hundred dollars of near-mid depth | Small | Build only if step 1 shows prices lag decisive METARs by minutes, not seconds |
| 4 | **Seasonal watchlist:** winter NYC snowfall (a $1.3–1.5M family in 2026); same-station Kalshi comparisons at LAX, Miami and Hobby after DST ends on 1 November | None until listed | Relative-value monitoring, not arbitrage |
| Avoid | Day-ahead model taking, copying lock buys at ≥0.98, bracket-sum arb (−5¢ after fees on Kalshi), GISTEMP markets, NYC cross-venue "arb" (LaGuardia vs Central Park) | — | Negative or basis-risky in the evidence |

The table draws on [Gamma top closed](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&order=volume&ascending=false&limit=60) and [GitHub MiguelTheGamer](https://github.com/MiguelTheGamer/kalshi-weather-backtest).

Cross-venue work needs particular caution, because Kalshi's own settlement source is unclear. Its live API rule text names The Weather Company, its help centre still says the NWS climate report ([Kalshi API](https://api.elections.kalshi.com/trade-api/v2/series?category=Climate%20and%20Weather); [Kalshi Help](https://help.kalshi.com/en/articles/13823837-weather-markets)), and its bucket edges are offset from Polymarket's. Even same-station pairs are spread trades with 0–2°F of basis risk, not arbitrage.

The strongest argument against putting the maker pilot first is that the reward pool may already be farmed. Displayed liquidity of $79–137k on the London and Warsaw lows suggests someone is quoting there. Step 1 resolves that question too: log who rests inside 4.5¢ on those books, and for how long.

## Conclusion

The weather edge has moved from information to plumbing. In 2024 and early 2025 a spreadsheet forecast beat the price. In late 2026 the measurable advantages are structural: who pays the taker fee, who collects a fixed reward pool that does not shrink as volume falls, and who reads a METAR first under Polymarket's exact rounding and station rules. Falling volume therefore helps a patient maker on the low-temperature ladders, because rewards stay fixed per event while competition for them thins.

For poly-tracker, the main insight is that its comparative advantage in weather is surveillance, not mirroring. It can measure which bots are fast, which are skilled at choosing, which are sybils and which are quietly losing. That turns the tracker into a tool for deciding where your own quotes and nowcasts are safe. The main unknowns are the ones the measurement layer is built to answer: how fast thin-city books actually reprice, whether the low-ladder reward pool is already contested, and how long Polymarket keeps paying $100/day for events that trade a few thousand dollars.
