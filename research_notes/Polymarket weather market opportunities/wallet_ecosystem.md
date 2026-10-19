# Polymarket Weather Markets: Wallet Ecosystem, Copy-Trading Viability and Wallet Signals

Research date: 2026-10-17. Most numbers below come from live queries against Polymarket's public data API (`data-api.polymarket.com`, `gamma-api.polymarket.com`, `clob.polymarket.com`), run that day by the researcher with Node scripts (kept in the session scratchpad: `wx.mjs`, `wx2.mjs`, `wx3.mjs`). They are snapshots and will drift. Leaderboard P&L is Polymarket's own category-level figure. Style statistics such as fill size, buy-price median and hour-of-day were computed from each wallet's most recent 500–1,000 fills, filtered to weather/temperature titles. "API" in a citation means the data-api endpoint shown in the link.

## 1. Who the top weather earners are, and how they trade

### Takeaway
On Polymarket's WEATHER leaderboard, all-time P&L tops out around $317K (gopfan2). The top three legacy earners (gopfan2, aenews2, ColdMath) are no longer active in weather. Current earners are high-frequency wallets making thousands of small fills ($1–$80 median per fill) across hundreds of city/temperature markets. They follow two styles: longshot ladders that buy cheap buckets at 1–15c, and late-day "lock" harvesting that buys near-certain outcomes at 0.97–0.999. A top weather wallet makes about $10–30K a month.

### Cited Findings

**All-time WEATHER leaderboard (P&L, volume), queried 2026-10-17** — [API: /v1/leaderboard?category=WEATHER&timePeriod=ALL](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=ALL&orderBy=PNL&limit=50)
| # | User | Wallet | Weather P&L | Weather vol |
|---|---|---|---|---|
| 1 | gopfan2 (X: r_gopfan) | 0xf2f6af4f27ec2dcf4072095ab804016e14cd5817 | $317,221 | $4.62M |
| 2 | aenews2 (X: aenews) | 0x44c1dfe43260c94ed4f1d00de2e1f80fb113ebc1 | $285,676 | $10.15M |
| 3 | ColdMath | 0x594edb9112f526fa6a80b8f858a6379c8a2c1c11 | $134,264 | $11.10M |
| 4 | gopfan | 0x6af75d4e4aaf700450efbac3708cce1665810ff1 | $118,426 | $0.74M |
| 5 | Poligarch | 0xb40e89677d59665d5188541ad860450a6e2a7cc9 | $95,790 | $17.38M |
| 6 | duderr | 0x8f7a4b414417911e7e9bd738399874792cdbdb40 | $93,491 | $0.04M |
| 7 | HighTempTation | 0x6011655c4afb76f36dd1b08a137a1ba73466b31e | $92,978 | $2.54M |
| 8 | Hans323 | 0x0f37cb80dee49d55b5f6d9e595d52591d6371410 | $87,666 | $7.38M |
| 9 | bama124 | 0xe5c8026239919339b988fdb150a7ef4ea196d3e7 | $86,601 | $0.41M |
| 10 | BeefSlayer | 0x331bf91c132af9d921e1908ca0979363fc47193f | $82,530 | $2.27M |
| 11 | russell110320 | 0x118689b24aead1d6e9507b8068d056b2ec4f051b | $71,511 | $1.62M |
| 12 | Handsanitizer23 | 0x05e70727a2e2dcd079baa2ef1c0b88af06bb9641 | $71,180 | $0.95M |
| 13 | badatmath. | 0x8fbd7cf5f806f563080864694415829f7229a959 | $68,617 | $8.87M |
| 17 | automatedAItradingbot | 0xd8f8c13644ea84d62e1ec88c5d1215e436eb0f11 | $64,861 | $2.73M |
| 37 | neobrother (X: spydenuevo) | 0x6297b93ea37ff92a57fd636410f3b71ebf74517e | $37,630 | $2.50M |
Other names in the top 20: HondaCivic 0x15ce…d5fa ($68.6K), opopv. 0x7c63…93d4 ($67.5K), balthazar 0x5a21…9809318 ($65.8K), BigMike11 ($63.6K), jjavi ($60.4K), ShyGuy1 ($59.0K).

**Monthly WEATHER leaderboard (last 30 days), top P&L** — [API: timePeriod=MONTH](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=MONTH&orderBy=PNL&limit=50)
- Bilberry 0xbf13934a1fec7d3211fc15c138d84ac2a691b91a: $28,796 on $1.57M volume
- badatmath. 0x8fbd7cf5f806f563080864694415829f7229a959: $28,181 on $553K
- 0x13f995ad154da3e078ac2a1dd923bf2b265dd352: $23,601 on $157K
- 0x9c95da0c1ec3394330998296582c2739cfa752db: $17,069 on $187K
- erghr 0xe8381d4226f67bdd6fdc447c2406e4c0f5082b52: $14,341 on $29K (only 15 fills, concentrated)
- 0x9506e646497107cabf2d5b941a8e6a60d0db1c4f: $13,204 on $789K
- TunSahur 0x95d381e71dba6f1c3199fd9bc040383d6fae6eff: $12,287 on $588K
- HighTempTation: $11,376 on $370K; OutOfMemory 0x5bae7577f470244ce8e678d20693eee2b8ffed25: $10,696 on $299K
- Weekly leader: Poligarch at $24,684 on $159K — [API: timePeriod=WEEK](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=WEEK&orderBy=PNL&limit=50)

**Per-wallet style, measured from recent fills (2026-10-17)** — [API: /trades?user=](https://data-api.polymarket.com/trades?user=0x6011655c4afb76f36dd1b08a137a1ba73466b31e&limit=500)
- **HighTempTation (lock harvester):** 1,000 weather fills over 17.9 days across 453 markets. Median fill $54, p90 $428. Median buy price 0.971, with 435 of 462 buys at ≥0.85. Also sells NO at 0.99. Trades around the clock. Top cities: Mexico City, Lucknow, Wellington, Cape Town, Buenos Aires.
- **Bilberry (high-frequency, mixed):** 1,000 fills in 7.1 days across 489 markets. Median fill $10.5, median buy 0.345. Trades all 24 hours fairly evenly. Cities: London, NYC, Tokyo, Munich.
- **badatmath. (high-frequency, mid-priced):** 1,000 fills in 6.4 days across 257 markets. Median fill $9, median buy 0.40, about one-third of fills are sells (actively trades in and out).
- **Poligarch (micro-bet bot):** 1,000 buys in 1.3 days across 211 markets. Median fill $2.30, p90 $6.70. 193 of 1,000 buys at ≤0.15. Buys only, round the clock.
- **BeefSlayer (longshot ladder):** 974 fills in 13.8 days across 164 markets. Median fill $1.20, median buy 0.08, with 547 of 845 buys at ≤0.15. US cities: Atlanta, Seattle, NYC, Austin.
- **neobrother (longshot ladder):** 500 temperature fills in 65 days across 337 markets. Median fill $3.30, median buy 0.08. This matches press descriptions of "temperature laddering" — [KuCoin/Odaily repost](https://www.kucoin.com/news/flash/traders-on-polymarket-earn-millions-by-predicting-weather)
- **automatedAItradingbot:** 492 temperature fills in 25 days across 175 markets. Median fill $5.50, median buy 0.13. Last active 2026-07-14 (dormant since).
- **0x9506e6… (buy-only bot):** 1,000 buys in 11 days across 534 markets. Median fill $82, median buy 0.53.
- **0xBcAd299… (Asia-session specialist):** 967 fills across 68 markets, concentrated in Hong Kong, Tokyo, Wellington and Taipei. Activity clusters at 04:00–07:00 UTC, which is local afternoon at those stations.
- **0x13f995… (Asia longshots):** buys concentrated at 04:00–16:00 UTC in Manila, Beijing, Qingdao and Kuala Lumpur. Median buy 0.019.
- **Handsanitizer23 (concentrated):** 169 weather fills, 131 of them in Guangzhou, mostly at one UTC hour. Median buy 0.002 with a max fill of $76K. Looks like large bets on near-zero-priced tails.
- **duderr:** small weather share in recent fills. Median fill $1,344, max $81K, buying at 0.999. A whale "certainty" buyer, not a weather specialist.
- **russell110320:** mostly global-temperature-anomaly and climate markets (679 of 688 weather fills are non-city), held over months.

**Legacy leaders have left weather.** ColdMath's latest fills (2026-10-17) are soccer markets. aenews2's are politics and oil. gopfan2's are elections and Russia/Ukraine. In each wallet's last 1,000 fills there were 0–1 weather trades — [API: ColdMath trades](https://data-api.polymarket.com/trades?user=0x594edb9112f526fa6a80b8f858a6379c8a2c1c11&limit=5)
- gopfan2's weather strategy is described secondhand as "buy YES <$0.15, buy NO >$0.45, ~$1 risk per position," with ">$2M profit, mostly weather." That conflicts with the official weather P&L of $317K — [getclawkit skill page](https://getclawkit.com/skills/official-adlai88-polymarket-weather-trader). This is an unverified, inflated secondary claim.
- ColdMath is described as "joined Nov 2025, bio 'Edge Compounds', ~$104K profit on 5,470+ daily temperature bets using METAR/TAF aviation data." The source is a Grok reply on X (unverified, and the same Grok thread calls a viral backstory about the trader fabricated) — [Grok on X](https://x.com/grok/status/2041405210048741867); [Grok on X #2](https://x.com/grok/status/2041271636930793493?lang=en). Laika Labs put it at $53K realized at an earlier date — [Laika Labs](https://laikalabs.ai/prediction-markets/coldmath-polymarket-weather-strategy-breakdown) (page returned 403; title only).
- Hans323 is reported to have made "$1.11M from a $92,632 position on a London weather event priced at 8%" — [KuCoin repost of Odaily/Foresight News, 2026-02-06](https://www.kucoin.com/news/flash/traders-on-polymarket-earn-millions-by-predicting-weather). This is **contradicted** by Polymarket's WEATHER leaderboard, which shows Hans323's all-time weather P&L at $87,666 — [API](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=ALL&orderBy=PNL&limit=50&userName=Hans323). Either the bet was not tagged weather or the press figure is wrong.
- An X post claims "the most profitable weather bot… $24.88 → $12,398 on Chicago highest temperature, $143,078 P&L, 7,435 predictions." The wallet is not named in the snippet (unverified, single X post) — [@de1lymoon on X](https://x.com/de1lymoon/status/2053110330956321249)
- A Medium analysis of a viral "$88K weather" wallet found profile P&L of about $88,481. It describes many small losers offset by occasional large asymmetric wins — [Medium/Mountain Movers](https://medium.com/mountain-movers/inside-the-data-behind-polymarkets-viral-88k-weather-prediction-trading-strategy-and-results-2e65a8389f37) (403 on fetch; search snippet only). One paragraph.xyz post claims "$700 → $85,000" using WeatherBot.fi; it is vendor-adjacent and unverified — [paragraph.xyz](https://paragraph.com/@0x2e5e2abe2812f022bb1227bb2d7b5eb50568101c/how-one-trader-turned-dollar700-into-dollar85000-trading-weather-on-polymarket-using-weatherbotfinance)

### Inferences
- Weather is a small-dollar category. Rank #1 all-time is $317K, rank #50 is about $31K and rank #100 about $19K. Compare that with the overall leaderboard, where top wallets make millions.
- Two repeatable profitable styles: (a) longshot ladders, which buy many cheap adjacent buckets at 1–15c for an asymmetric payoff (BeefSlayer, neobrother, Poligarch, 0x13f995); and (b) lock harvesting, which buys 0.95–0.999 once the observed high makes the outcome nearly certain (HighTempTation, ccccq-type wallets). A third group trades mid-priced buckets two-sided and actively (Bilberry, badatmath., TunSahur), probably model-driven and partly market-making.
- Many headline figures in media are inflated or mis-attributed (gopfan2 "$2M", Hans323 "$1.11M"). Always verify against the WEATHER-category leaderboard.

### Gaps
- No Dune dashboard dedicated to weather wallets was found. polymarketanalytics.com was not fetched.
- Hold-to-resolution win rate per wallet was not computed. That would need a /positions plus /closed-positions crawl.
- The wallet behind the "$143K Chicago bot" X post was not identified.

## 2. Are the top weather wallets bots?

### Takeaway
Yes, almost certainly for the current leaders. The evidence: hundreds to thousands of fills per day, hundreds of distinct markets a week, round-the-clock activity, tiny uniform fill sizes, and activity clustered at each city's local afternoon. Several usernames say so outright (automatedAItradingbot, BrettAutomatic, OutOfMemory), and a numbered sybil family (rocky42003…rocky42015) appears together on the weekly board.

### Cited Findings
- Poligarch made 1,000 buys in 1.3 days across 211 markets at a median $2.30 per fill. Bilberry made 1,000 fills in 7.1 days across 489 markets, spread evenly over 24 UTC hours. 0x9506e6… made 1,000 buys across 534 markets in 11 days — [API /trades](https://data-api.polymarket.com/trades?user=0xb40e89677d59665d5188541ad860450a6e2a7cc9&limit=500)
- ccccq, the #1 weather wallet by monthly volume ($2.79M volume, $3,265 P&L), made 500 fills in 3.1 days across 500 distinct markets with a median buy of 0.999. That is a systematic lock sweeper — [API leaderboard VOL MONTH](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=MONTH&orderBy=VOL&limit=15)
- Region-timed activity: 0xBcAd299… trades heavily at 04–07 UTC (East Asia afternoon) in Hong Kong, Tokyo, Taipei and Wellington. 0x13f995… trades only 04–16 UTC in Manila, Beijing and Qingdao. This fits bots reacting to intraday station observations in each local afternoon — [API /trades](https://data-api.polymarket.com/trades?user=0xbcad299aa03f5d60bde26a6da6416e25bbb1d6da&limit=500)
- Bot-named wallets on the boards: automatedAItradingbot (#17 all-time, $64.9K), BrettAutomatic (#1 daily on 2026-10-17, $9.9K), qwen4.1.fund (apparently an LLM-run fund, see §6). Seven-plus "rocky420xx" wallets were in the weekly top 20 with $3.4–5.2K each — [API WEEK board](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=WEEK&orderBy=PNL&limit=50)
- Secondary analysis says neobrother's 2,373–3,000+ predictions make it "very likely a quantitative or semi-quantitative trader who uses scripts" — [KuCoin/Odaily](https://www.kucoin.com/news/flash/traders-on-polymarket-earn-millions-by-predicting-weather)
- ColdMath reportedly trades from METAR/TAF aviation data, which updates hourly and is sharper than consumer forecasts (unverified, Grok on X) — [Grok on X](https://x.com/grok/status/2041405210048741867)
- Markets resolve on Wunderground's daily high for a named airport station, in whole degrees. A market cannot resolve YES until the day's data is finalized, and later revisions are ignored — [polyguana market page](https://polyguana.com/market/2636594)
- Commercial weather bots are marketed openly: WeatherBot ("18–48% within 24h" self-reported), MeteoraBot ("71.4% win rate" self-reported), PolyWeatherBot — [weatherbot.bot](https://weatherbot.bot/); [meteorabot.org](https://meteorabot.org/); [polytraderbot](https://www.polytraderbot.com/polyweatherbot.html). There are also many open-source GFS-ensemble bots, e.g. one whose "highest profits $1.8k" — [suislanchez GitHub](https://github.com/suislanchez/polymarket-kalshi-weather-bot); [tobiasbischoff GitHub](https://github.com/tobiasbischoff/polymarket-weather-bot)

### Inferences
- Activity was not timed directly against METAR release times (usually around :50–:55 past the hour). The region/local-afternoon clustering and the round-the-clock, uniform-size patterns are strong circumstantial evidence of automation.
- Sybil families like rocky420xx mean a single operator can appear as many "independent" wallets. A consensus signal must deduplicate clusters, for example by funding source or identical timing.

### Gaps
- Fill timestamps were not cross-referenced with METAR/SYNOP issue times. That check would directly measure reaction latency.
- Funding-source clustering of the rocky wallets was not checked on-chain.

## 3. Is copy-trading weather wallets viable?

### Takeaway
Copying is marginal at best and dangerous for some styles. Prices usually move 2–6 cents against a copier within the first minute after a leader's buy and do not reverse. For lock trades bought at 0.97, that consumes most or all of the remaining 3c edge. Most leader fills are $1–$80, in books whose ask depth within 2c of best can be only $20–$40 on tail buckets. And lock-buying style, the easiest to copy, produced the largest weather losses on the board (−$909K and −$726K in a month). Longshot-ladder wallets are the least latency-sensitive to copy, but their edge comes from breadth across hundreds of tiny bets, which a copier must replicate in full.

### Cited Findings
**Post-entry price drift, measured by the researcher (2026-10-17).** For each wallet's last ~25 temperature BUYs, the price of the next trades by other wallets in the same outcome token 1 min, 5 min and 30 min later, minus the leader's fill price — [API /trades?market=](https://data-api.polymarket.com/trades?market=0x0&limit=500) (method in scratchpad `wx2.mjs`):
| Leader | +1 min median | +5 min median | +30 min median | Median gap to next other-wallet trade |
|---|---|---|---|---|
| HighTempTation (lock, buys ~0.97) | +2.4c | +3.5c | +3.6c | 37 s |
| Bilberry | +2.8c | +2.8c | +3.0c | 2 s |
| BeefSlayer (longshots ~0.08) | +2.4c | +2.4c | +3.1c | 18 s |
| badatmath. | +6.0c | +5.3c | +5.0c | 2 s |
| TunSahur | +1.4c | +2.0c | +2.0c | 10 s |
| Poligarch (micro longshots) | 0.0c | 0.0c | +0.3c (mean −3c) | 31 s |
Caveats: the samples are small (n = 12–25 per wallet), the measure uses trade prints rather than mid-prices, and it does not separate maker from taker fills.

- Liquidity is thin and skewed. Weather tag 84 had 100 active events and 664 markets in the first page of results. Median 24h volume per market was **$10** (p90 $1,349), and total 24h volume across those markets was about $391K. Median listed liquidity was $1,075 per market (p90 $17K) — [gamma /events?tag_id=84](https://gamma-api.polymarket.com/events?tag_id=84&active=true&closed=false&limit=500). The largest event, Hong Kong highest temperature on Oct 17, had $74.8K in 24h volume. On that event's books, tail buckets showed only **$23–$42** of asks within 2c of best, while the near-certain bucket (29°C at 0.997/0.999) had about $1,225 — [CLOB /book](https://clob.polymarket.com/book)
- Polymeteo is an open-source weather copy-trading bot (a fork of a2871031921/polymarket-weather-copy-trading-bot). It drops signals older than `MAX_COPY_LATENCY_MS` (default 800 ms), says typical Polymarket copy latency is about 1,000 ms, and warns that edge "decays fast" and late copies are where bots lose. Its "+478%, 68.4% win rate, Sharpe 2.41" figures are explicitly "curated showcase metrics" (demo, not live). It ranks targets by consistency, specialty cities, latency-sensitive expectancy, Sharpe and drawdown, and live execution is unfinished — [GitHub Celmaro/polymeteo](https://github.com/Celmaro/polymeteo)
- An X "copy-trading wallet list" includes ColdMath as the weather pick ("finds gaps between forecast data and market price"). ColdMath has since stopped trading weather (§1), which shows how quickly curated lists go stale — [Yarchi on X](https://x.com/undefinedKi/status/2041140895437701297); [API ColdMath trades](https://data-api.polymarket.com/trades?user=0x594edb9112f526fa6a80b8f858a6379c8a2c1c11&limit=5)
- Polymarket position records include an `entryFeesUsdc` field, so fees can apply to entries — [API /positions](https://data-api.polymarket.com/positions?user=0x6011655c4afb76f36dd1b08a137a1ba73466b31e&limit=3). The fee level in weather markets was not established.

### Inferences
- **Lock trades:** if a leader buys at 0.97 and the next prints are at 0.995 within a minute, a copier with 1–30 s latency pays about 0.99 for roughly 1c of upside. That 1c is exposed to tail risk: station-data revisions, the reading's rounding to whole degrees, or late-day spikes. The negative monthly P&L of the biggest lock sweepers (§6) shows that tail is real. Do not copy lock buys at ≥0.98.
- **Longshot ladders:** price impact is about 2–3c on a 5–10c contract, which is 25–50% of the entry price. Copying at the leader's size is impossible, because the leader's own $1–$5 fills already take the cheap asks. Expectancy for a copier is probably much lower than for the leader.
- **Mid-priced model bots** (badatmath., Bilberry): drift of 3–6c within seconds suggests their fills are informed. A copier arrives 2 s behind other bots that react to the same data (median gap 2 s). Copying them is a latency race against faster bots.
- Wallets most worth considering for following: those with the lowest post-entry drift but positive P&L (Poligarch-like: median drift about 0). Their edge comes from selection rather than speed, so the signal survives copying latency. Even then, $2 fills cap how much size a copier can deploy.
- Context from the user's own project memory: an earlier internal exit-mode study (2026-10-17) found that auto-sell beats hold only on a few fragile wallets. That is consistent with weather copy edges being thin.

### Gaps
- There is no live realized P&L for any weather copy-trading bot. All public figures are demos or vendor claims.
- Drift was not computed using best ask at copier latency (book snapshots), only subsequent trade prints.

## 4. Wallet-level signals that could work better than straight copying

### Takeaway
More promising than mirroring fills: (1) consensus or entry clustering by several deduplicated skilled weather wallets on the same city/bucket; (2) treating a skilled bot's entry into a thin market as a cue to price that bucket independently rather than to chase it; (3) fading or avoiding the outcomes swept by large lock-buyers that are losing money; (4) filtering for wallets whose fills show low post-entry drift (selection edge, not speed edge); and (5) city/time-zone specialization profiles.

### Cited Findings
- City specialization is visible and stable in the data. 0xBcAd299… concentrates in HK, Tokyo, Taipei and Wellington. 0x13f995… in Manila, Beijing and Qingdao. BeefSlayer in Atlanta, Seattle, NYC and Austin. Handsanitizer23 in Guangzhou (131 of 169 fills) — [API /trades](https://data-api.polymarket.com/trades?user=0x331bf91c132af9d921e1908ca0979363fc47193f&limit=500)
- Polymeteo's wallet analyzer already scores "specialty cities" and "latency-sensitive expectancy" and labels wallets PRIMARY or SATELLITE — [GitHub Celmaro/polymeteo](https://github.com/Celmaro/polymeteo)
- Large consistent losers exist and are identifiable. On the monthly WEATHER volume board, Lucerys (0x1387d145aaf01f6e33b66525dda6e1f51f6955f8) is at −$909,722 P&L on $1.53M volume. qwen4.1.fund (0xb0c85813a7a4428f1139ff91d3118a92c391fe7f) is at −$726,449 on $1.14M. 0x496f76bd… is at −$169,089, hfv at −$58,419, tradetosurvive1 at −$29,739 and hello.67 at −$23,146. Lucerys and qwen4.1.fund both buy at a median of 0.99, with 176–199 markets in 0.2–0.3 days — [API VOL MONTH](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=MONTH&orderBy=VOL&limit=15); [API /trades Lucerys](https://data-api.polymarket.com/trades?user=0x1387d145aaf01f6e33b66525dda6e1f51f6955f8&limit=500)

### Inferences
- **Consensus signal:** count distinct skilled wallets that are not sybils of each other and buy the same outcome token within N minutes. Weight by each wallet's city-specific historical P&L. Ignore the rocky420xx-type families, or count each family once.
- **Thin-market entry alert:** when a high-P&L wallet first enters a city/date event with less than $1K of 24h volume, flag the event for the user's own model or for a manual check. Do not market-buy.
- **Fade the losers:** the lock sweepers with large losses buy many 0.99 outcomes and appear to be hit by occasional busts. A signal could avoid buying alongside them. Fading them directly (buying the 1c side) is a lottery-ticket strategy and needs backtesting first. The −$909K figure is very large relative to $1.5M volume. Verify it with /closed-positions before relying on it.
- **Drift-based skill filter:** rank wallets by median post-entry drift computed at a copier's realistic latency, and keep only those where positive expectancy remains after drift.

### Gaps
- None of these signals were backtested here.
- The −$909K and −$726K numbers were not cross-checked against position-level history.

## 5. How the Polymarket APIs expose weather trades (for filtering a wallet tracker)

### Takeaway
There is a first-class WEATHER category on the leaderboard endpoint and a "weather" tag (id 84) on gamma events. The trade, activity and position endpoints carry `conditionId`, `eventSlug` and `title` but no category or tag field. A tracker should therefore either keep a set of weather conditionIds/eventSlugs from gamma tag 84, or match slugs and titles (`highest-temperature-in-*`, `lowest-temperature-in-*`, "temperature").

### Cited Findings
- `GET https://data-api.polymarket.com/v1/leaderboard` takes `category` (OVERALL, POLITICS, SPORTS, ESPORTS, CRYPTO, CULTURE, MENTIONS, **WEATHER**, ECONOMICS, TECH, FINANCE), `timePeriod` (DAY, WEEK, MONTH, ALL), `orderBy` (PNL, VOL), `limit` (1–50), `offset` (0–1000), `user` and `userName`. It returns rank, proxyWallet, userName, xUsername, vol, pnl and verifiedBadge. A v2 endpoint also exists — [Polymarket docs](https://docs.polymarket.com/api-reference/core/get-trader-leaderboard-rankings). The researcher confirmed that `category=WEATHER` works live and that `userName=` lookup works (e.g. neobrother → rank 37) — [API](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=ALL&orderBy=PNL&limit=1&userName=neobrother)
- Gamma tag: `GET /tags/slug/weather` returns id "84", label "Weather", created 2023-11-02 — [gamma](https://gamma-api.polymarket.com/tags/slug/weather). `GET /events?tag_id=84&active=true&closed=false` lists weather events with their markets (clobTokenIds, volume24hr, liquidity). That page returned 100 events (an apparent page cap). Event tag sets include `weather`, `weather-science`, `global-temp` and `climate-science` (and sometimes `pop-culture`) — [gamma events](https://gamma-api.polymarket.com/events?tag_id=84&active=true&closed=false&limit=500)
- Fields on `/trades?user=` and `?market=`: proxyWallet, side, asset, conditionId, size, price, timestamp, title, slug, eventSlug, outcome, outcomeIndex, name, pseudonym, transactionHash. **No tag or category field** — [API /trades](https://data-api.polymarket.com/trades?user=0x6011655c4afb76f36dd1b08a137a1ba73466b31e&limit=1)
- `/activity?user=` adds `type` (TRADE, etc.) and `usdcSize` — [API /activity](https://data-api.polymarket.com/activity?user=0x6011655c4afb76f36dd1b08a137a1ba73466b31e&limit=2)
- `/positions?user=` includes avgPrice, initialValue, entryFeesUsdc, currentValue, cashPnl, realizedPnl, curPrice, redeemable, eventId, eventSlug, endDate and negativeRisk — [API /positions](https://data-api.polymarket.com/positions?user=0x6011655c4afb76f36dd1b08a137a1ba73466b31e&limit=3)
- `/value?user=` returns current portfolio value, e.g. ColdMath about $38.2K, aenews2 about $504.7K and gopfan2 about $262.1K on 2026-10-17 — [API /value](https://data-api.polymarket.com/value?user=0x594edb9112f526fa6a80b8f858a6379c8a2c1c11)
- Order books: `GET https://clob.polymarket.com/book?token_id=` — [CLOB](https://clob.polymarket.com/book)

### Inferences
- A practical design: poll `/v1/leaderboard?category=WEATHER` (DAY/WEEK/MONTH) to discover candidate wallets, then pull each wallet's `/trades` and keep fills whose `eventSlug` is in the gamma tag-84 set or matches `/(highest|lowest)-temperature-in-/`. Climate markets (global temperature anomaly, hurricanes, "billion-dollar disasters") share the tag but behave very differently. Treat them as a separate sub-category.
- Category P&L is only available on the leaderboard (offset ≤ 1000). Per-wallet weather-only P&L for wallets outside that range must be rebuilt from positions or closed positions.

### Gaps
- The `/closed-positions` endpoint and the subgraph/Goldsky schemas were not tested here.
- Pagination limits for gamma `events` by tag (beyond 100 per page) were not confirmed.

## 6. Competition intensity and edge decay, 2025–2026

### Takeaway
Weather has become crowded with bots. More than 1,000 wallets show positive weather P&L over the last 30 days, but rank #100 made only about $1.8K and rank #1,000 about $89. The original big winners (gopfan2, aenews2, ColdMath) have moved to other categories. The highest-volume weather wallets are now often losing lock-sweepers. Vendor and blog sources describe model-vs-price gaps shrinking from about 10 points to about 3 points (2023 → 2026). That claim is unverified but consistent with the data.

### Cited Findings
- P&L by rank on the WEATHER board: MONTH #50 $3,267, #100 $1,800, #250 $720, #500 $297, #1000 $89. ALL-TIME #50 $30,831, #100 $18,840, #250 $8,590, #500 $4,472, #1000 $2,004 — [API offset queries](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=MONTH&orderBy=PNL&limit=1&offset=99)
- The top monthly weather volume wallets mostly lost money in the last 30 days. Of the top 15 by volume, 7 are negative, including Lucerys at −$909,722, qwen4.1.fund at −$726,449 and 0x496f76… at −$169,089. The #1 by volume, ccccq, made $3,265 on $2.79M (about 0.1% margin) — [API VOL MONTH](https://data-api.polymarket.com/v1/leaderboard?category=WEATHER&timePeriod=MONTH&orderBy=VOL&limit=15)
- About $391K of 24h volume across 664 active weather markets. Major European and Asian city events reach $22–75K a day — [gamma tag 84](https://gamma-api.polymarket.com/events?tag_id=84&active=true&closed=false&limit=500)
- "A gap that was ~10 points in 2023 may be ~3 points in 2026" as more bots enter — vendor/blog guide — [tradetheoutcome](https://www.tradetheoutcome.com/how-to-build-a-polymarket-weather-bot/). Another guide says that in 2024 and early 2025 even spreadsheet strategies made reliable profits — [tradetheoutcome strategy guide](https://www.tradetheoutcome.com/polymarket-weather-strategy/). A personal review reports average edge falling from 38 to 12 points over 12 weeks, with weather bots "barely" profitable (anecdotal, unverified) — [Medium review](https://prediction-market.medium.com/polymarket-ai-bot-review-2026-heres-what-actually-worked-efb8e5d75740)
- Latency edge: bots that ingest new model data quickly trade against prices stale by 30–60 minutes (vendor claim) — [Laika Labs weather bot article](https://laikalabs.ai/prediction-markets/polymarket-weather-trading-bot) (search snippet)
- Proliferation of tooling: several open-source weather bots (GFS ensemble, NOAA/Open-Meteo), copy bots (polymeteo), commercial bots (WeatherBot, MeteoraBot, PolyWeatherBot), "skills" packaging gopfan2's rules, and YouTube "bots make $10K+/month" content — [laikalabs GitHub list](https://laikalabs.ai/prediction-markets/polymarket-github-repos); [getclawkit](https://getclawkit.com/skills/official-adlai88-polymarket-weather-trader); [YouTube](https://www.youtube.com/watch?v=86xl8sINErw)

### Inferences
- Edge has moved from forecast-vs-price mispricing, which was easy in 2024 and early 2025, to speed (observation ingestion) and breadth (hundreds of micro-bets). Both favor the original bot over any copier.
- The departure of ColdMath, gopfan2 and aenews2 from weather, plus thin P&L below the top 50, suggests diminishing returns in the category. This is consistent with, but does not prove, edge compression.
- A wallet tracker's best use in weather is probably discovery and risk signalling (who is skilled where, who is bleeding) rather than mechanical copying.

### Gaps
- No time series of the number of active weather traders or bot share was found. Leaderboard snapshots do not give history.
- No independent (non-vendor) quantitative study of weather edge decay was found.
