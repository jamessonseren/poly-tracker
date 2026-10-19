# Polymarket Weather Market Landscape (as of 2026-10-17)

Method note: most numbers below come straight from Polymarket's public Gamma API (`https://gamma-api.polymarket.com/events?tag_slug=weather...`), the CLOB API (`https://clob.polymarket.com/book`, `/rewards/markets/{conditionId}`) and Kalshi's public API (`https://api.elections.kalshi.com/trade-api/v2/...`), pulled on 2026-10-17 (~16:15 local). Snapshot figures (order books, rewards, 24h volume) change daily. "vol" = lifetime USDC volume of the event as reported by Gamma.

## 1. Which weather market families exist, and which were added recently (2025–2026)?

### Takeaway
On 2026-10-17 the `weather` tag held 347 open events. Daily city temperature ladders dominate activity: about 50 cities carry a daily **Highest temperature** event and about 48 carry a **Lowest temperature** event, each listed roughly 2 days ahead. Around them sit monthly precipitation, daily "where will it rain" and "tornado risk" baskets, NHC storm-intensity markets, NCEI tornado counts, NASA GISTEMP climate markets, river and lake levels, drought, and earthquake/volcano/meteor markets (the tag also carries hantavirus, measles and Ebola markets). Most cities were added between Dec-2025 and Apr-2026. Lowest-temperature series were rolled out to almost every city on 2026-08-20.

### Cited Findings
**Families currently open (Gamma `tag_slug=weather&closed=false`, 347 events, paginated 100 per page)** — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- **Daily Highest temperature (city)**, 51 cities with open events: Amsterdam, Ankara, Atlanta, Austin, Beijing, Buenos Aires, Busan, Cape Town, Chengdu, Chicago, Chongqing, Dallas, Denver, Guangzhou, Helsinki, Hong Kong, Houston, Istanbul, Jeddah, Karachi, Kuala Lumpur, London, Los Angeles, Lucknow, Madrid, Manila, Mexico City, Miami, Milan, Moscow, Munich, NYC, Panama City, Paris, Qingdao, San Francisco, Sao Paulo, Seattle, Seoul (Incheon), Shanghai, Shenzhen, Singapore, Taipei, Tel Aviv, Tokyo, Toronto, Warsaw, Wellington, Wuhan, plus stale zero-volume Jinan and Zhengzhou events dated May 20–21, 2026, which look abandoned. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- **Daily Lowest temperature (city)** covers every high-temp city except Kuala Lumpur, Manila, Panama City and Singapore. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- **Monthly precipitation**: NYC, London, Seoul, Seattle and Hong Kong (October 2026), plus "Melbourne's wettest month of 2026". The series `monthly-precipitation` was created 2026-08-24. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- **Daily "Where will it rain on <date>?"**: a basket of 14+ US cities resolved on NWS CLI ≥0.01". Series `rain-daily` was created 2026-08-18. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- **Daily "Which cities face tornado risk on <date>?"**: 25 US cities, each resolving on SPC Day-1 ≥2% tornado probability. Series `tornado-risk-daily` was created 2026-08-19. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100)
- **Tropical cyclones**: per-storm "How strong will <name> be?" markets (e.g. Trudy EP212026, Champi), "Where will <storm> make landfall", Atlantic named-storm and hurricane counts, US Cat-4 and Cat-5 landfall before 2027, Hawaii landfall, "How many tropical cyclones will make landfall in China during 2026?" ($178k), and "What will be the name of the first Atlantic hurricane" ($83k, closed). — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- **Climate / global temperature**: "Where will 2026 rank among the hottest years on record?" (vol $3.79M, liquidity $213k, the largest open pure-weather market), "October 2026 1st, 2nd, or 3rd hottest on record?" ($28k), "October 2026 Temperature Increase (ºC)" ($2.2k), "Will any month of 2026 be the hottest on record?" ($155k, closed), El Niño peak RONI ($100k), Super El Niño, and France's hottest summer. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- **Tornado counts**: "US Tornadoes in October 2026" (5 brackets, $16k) and "How many Tornadoes in the US in 2026?" ($86k). — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- **Hydrology / drought**: Rhine and Danube "return to normal levels" ($131k / $150k), lowest Mississippi level at St. Louis and Baton Rouge, Lake Powell, Lake Mead, Great Salt Lake, weekly US Drought Monitor D4 by state, weekly "Percent of <crop/livestock> in drought" (series created 2026-10-01; most under $2k per week), and Minas Gerais coffee drought. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100)
- **Novelty**: "Peak wind gust in Wellington in October" (IEM METAR archive, $4.6k), "Highest Mt. Washington wind speed in October" ($503), "Highest 24-hour rainfall in Bangkok" ($16k), "Rain during the Singapore/Bahrain Grand Prix", "First snow of the 2026 season" ($34k), "Highest sea level in San Diego this winter", "California winter 2026-27 wetter or drier?" ($183), and "How long will downtown LA's 100°F streak last?" ($15k). — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- **Geo-hazards grouped under the weather tag**: annual count of 7.0+ earthquakes ($1.48M), weekly 5.5+ and 6.5+ counts, daily "biggest earthquake" (series created 2026-09-25), monthly 6.0+ location, plus VEI≥4/VEI≥6 volcano and meteor-strike markets. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- **Snowfall**: no snowfall market was open on 2026-10-17. The family exists seasonally, though: "How many inches of snow in NYC this weekend? (Jan 24–26)" did $1.45M and "(Feb 21–23)" did $1.33M in 2026. — [Gamma API top closed by volume](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&order=volume&ascending=false&limit=60)

**When each city/series was added (Gamma `series.createdAt` on the open events)** — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- 2025-01-21: `nyc-daily-weather`, `london-daily-weather`. NYC daily-high events already existed by Mar-2025; the earliest I found resolved 2025-03-10, and Gamma shows a NYC Feb-22-2025 event with $1.16M. Seoul and Buenos Aires were listed by Dec-2025 (Dec-15-2025 top cities were NYC, London, Seoul, Buenos Aires).
- 2025-12-03 to 12-05: Denver, Chicago, Miami, Dallas, Seattle, Shanghai, Tokyo, Seoul, Toronto, Buenos Aires, Atlanta.
- 2026-01-16: Wellington, Ankara.
- 2026-02-11: Sao Paulo, Paris.
- 2026-03-02 to 03-26: Munich, Lucknow, Tel Aviv, Singapore, Hong Kong, Taipei, Warsaw, Madrid, Milan, Shenzhen, Chengdu, Wuhan, Beijing, Chongqing, San Francisco, Los Angeles, Houston, Austin, Mexico City, Istanbul, Moscow.
- 2026-04-03 to 04-27: Kuala Lumpur, Busan, Panama City, Helsinki, Amsterdam, Cape Town, Jeddah, Manila, Guangzhou, Karachi, Qingdao. First lowest-temp series (Shanghai, Tokyo, Seoul, NYC, London) arrived 2026-04-13, then Miami, Paris and Hong Kong on 04-20.
- 2026-08-20: lowest-temp series for about 40 more cities, all at once.
- Count of daily-high events resolving on a single day: 8 on 2025-12-15, 14 on 2026-02-15, 50 on 2026-04-15, 49–51 through Jun–Oct 2026. — [Gamma API day query](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&end_date_min=2026-04-15T00:00:00Z&end_date_max=2026-04-15T23:59:59Z)

### Inferences
- The city ladder grew from about 2 cities (early 2025) to about 50 (Apr-2026), and has stayed flat since April. Expansion since then has gone sideways into lows, rain and tornado baskets, precipitation, drought and earthquakes rather than into new cities.
- Seasonal families such as snowfall, hurricane season and monthly GISTEMP come and go, so a "no open market" reading for snowfall in mid-October is not evidence the family has been discontinued.
- Notable gaps in city coverage compared with Kalshi: Phoenix, Las Vegas, Boston, Philadelphia, Washington DC, New Orleans, San Antonio, Minneapolis, Oklahoma City, Dubai, Mumbai, Sydney, Berlin, Frankfurt, Brussels and Geneva.

### Gaps
- I could not get exact first-listing dates for NYC and London (2024 vs early 2025). Year-less slugs (e.g. `highest-temperature-in-nyc-on-june-1`) resolved to 2025 events, and I found no 2024 daily temperature events.
- Jinan and Zhengzhou were apparently launched in May 2026 and abandoned. I found no announcement explaining why.

## 2. How does each family resolve (source, station, rounding, brackets, timezone, finality)?

### Takeaway
Daily city temperature markets now resolve on NOAA's `weather.gov/wrh/timeseries?site=<ICAO>` hourly table, using the highest or lowest "Temp" reading for the local calendar day, in whole °F (US) or whole °C (elsewhere). Weather Underground (WU) is now only the fallback. Exceptions are Hong Kong (Hong Kong Observatory daily extract, 0.1°C precision) and Taipei/Jinan/Zhengzhou (WU). The switch from WU to NOAA happened between the Aug-22 and Aug-23-2026 NYC events. Ladders have 11 outcomes: 9 one-degree °C buckets or 9 two-degree °F buckets, plus open tails.

### Cited Findings
**Daily temperature: current rule text (NYC, Oct 18 2026)** — [Gamma event](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-october-18-2026)
- The market resolves on "the highest temperature recorded by NOAA at the LaGuardia Airport Station in degrees Fahrenheit". The resolution source is "the highest reading under the 'Temp' column for all times on this day" at `https://www.weather.gov/wrh/timeseries?site=klga`, using the "Show Hourly Data" view.
- Fallback: "If NOAA data for the observation date is unavailable by 11:59 PM ET on the day following the observation date, the Weather Underground Daily Observations table will be used". If there is no data at all, "this market will resolve to the lowest bracket".
- Precision: the source "measures temperatures to whole degrees Fahrenheit (eg, 21°F)", and that is the precision used for resolution.
- Timing and finality: the market "will resolve once the first data point for the following date has been published… or by 11:59 PM ET on the day following". Revisions count only "until the first datapoint for the following date has been published". If a print is "clearly erroneous… technical or operational error, or… unauthorized interference", the market may stay open up to 7 days awaiting a correction. This clause looks like a post-Paris-tampering addition.
- Market parameters (NYC Oct 18): 11 markets (`47°F or below; 48-49°F … 64-65°F; 66°F or higher`), tick 0.001, min order size 5, negRisk true, UMA bond $250, UMA reward $0.6, `customLiveness` 900s (15-min challenge window), endDate 12:00 UTC on the observation day. The event was created about 2 days ahead (2026-10-16 06:56 UTC for Oct 18).

**Station map for current daily temperature events** (ICAO from each event's resolution URL; station names from the rule text) — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- US (°F, 2°F buckets): NYC KLGA (LaGuardia), Chicago KORD (O'Hare), Miami KMIA, Dallas KDAL (Love Field, not DFW), Atlanta KATL, Austin KAUS, Houston KHOU (Hobby), Denver KBKF (Buckley Space Force Base, not DEN), Seattle KSEA, Los Angeles KLAX, San Francisco KSFO.
- Europe and Middle East (°C, 1°C buckets): London EGLC (London City), Paris LFPB (Le Bourget), Munich EDDM, Milan LIMC (Malpensa), Madrid LEMD, Warsaw EPWA, Amsterdam EHAM, Helsinki EFHK, Moscow UUWW (Vnukovo), Istanbul (rule says "NOAA at the Istanbul… Airport"; Kalshi's equivalent series is LTFM), Ankara LTAC, Tel Aviv LLBG, Jeddah OEJN.
- Asia and Pacific (°C): Seoul RKSI (Incheon), Busan RKPK (Gimhae), Tokyo RJTT (Haneda), Shanghai ZSPD (Pudong), Beijing ZBAA, Wuhan ZHHH, Chengdu ZUUU, Chongqing ZUCK, Shenzhen ZGSZ, Guangzhou ZGGG, Qingdao ZSQD, Singapore WSSS, Kuala Lumpur WMKK, Manila RPLL, Lucknow VILK, Karachi OPKC, Wellington NZWN. Taipei uses WU `tw/taipei/RCSS` (Songshan); Jinan uses WU ZSJN and Zhengzhou WU ZHCC.
- Americas and Africa (°C): Toronto CYYZ, Mexico City MMMX, Panama City MPMG, Sao Paulo SBGR (Guarulhos), Buenos Aires SAEZ (Ezeiza), Cape Town FACT.
- Hong Kong: "Absolute Daily Max (deg. C)" from the HKO "Daily Extract" (`weather.gov.hk/en/cis/climat.htm`). The source reports to one decimal place (e.g. 9.1°C), yet the brackets are whole-degree ("24°C or below; 25°C … 34°C or higher"). The rule allows up to 7 days for data, and revisions after HKO's initial publication are ignored. — [Gamma event](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-hong-kong-on-october-18-2026)

**History of rule changes (NYC daily high, probed by slug)** — [Gamma API slug lookups](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-august-23-2026)
- 2025-03 to 2025-06: WU KLGA, **7 outcomes**, no fees, rewards min 20 / max spread 3.5¢. — [Gamma](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-june-1)
- 2026-01-15: WU, 7 outcomes, no fees. — [Gamma](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-january-15)
- 2026-03-01 to 03-15: WU, **9 outcomes**. From 2026-03-20: **11 outcomes**. — [Gamma](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-march-20-2026)
- Last WU-sourced NYC event: 2026-08-22. First NOAA-timeseries-sourced NYC event: 2026-08-23. London had switched to NOAA EGLC by 2026-09-01. — [Gamma](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-august-23-2026)
- The custom 900s UMA liveness was present by 2026-08-15. Earlier events show liveness 0 (the default). — [Gamma](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-august-15-2026)
- Third-party checks agree: one source says "48 of 51 cities on NOAA station data… only Jinan and Taipei still settle on Wunderground" (checked 2026-09-24). — [Apify resolution checker](https://apify.com/bigdavidson/polymarket-weather-resolution). Wethr.net says Polymarket.com markets "have moved between Weather Underground and Weather.gov", currently use Weather.gov, run on a local clock (12:00 AM–11:59 PM, not LST), use hourly METAR/SPECI only (no 5-minute data, 6-hour extremes, DSM or CLI), and settle in whole degrees. — [Wethr.net](https://wethr.net/market-resolution)

**Other families' rules**
- Monthly precipitation (NYC): Central Park monthly total from NOAA (`weather.gov/wrh/climate?wfo=okx`, "Monthly summarized data"), measured to 0.01". A value exactly on a boundary resolves to the higher bracket. Brackets are `<3"; 3–4.25"; 4.25–4.75"; 4.75–5.25"; 5.25–6.25"; >6.25"` (uneven, 6 outcomes). Deadline is 2027-01-07, and revisions after finalization are ignored. — [Gamma event](https://gamma-api.polymarket.com/events?slug=precipitation-in-nyc-in-october-2026)
- Daily rain basket: each city is an independent Yes/No market, Yes if the NWS CLI "PRECIPITATION (IN)" is ≥0.01" (trace does not count). The climate day is midnight–midnight local standard time, and the last CLI published by 2:00 PM ET the next day governs. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- Tornado-risk basket: a city is Yes if its coordinates fall in an SPC Day-1 tornado probability polygon of ≥2% (point-in-polygon on WGS84 GeoJSON; the hatched SIGN area is excluded). It uses the scheduled 01:00 UTC Day-1 update on the following UTC day. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100)
- Hurricane intensity: the peak Saffir-Simpson category in any NHC Tropical Cyclone Public Advisory, with winds used exactly as published (5-mph increments). Post-storm best track and the TCR are excluded, and so are non-NHC agencies. — [Gamma event](https://gamma-api.polymarket.com/events?slug=how-strong-will-trudy-be)
- Tornado counts: the NCEI U.S. Tornadoes time-series. It uses the first count published after the scheduled release (Nov 11 2026, 11:00 ET for October), even if labeled preliminary, and later revisions are ignored. Brackets are `Under 20; 20–34; 35–59; 60–89; 90+`. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- Hottest-year rank: NASA GISS GISTEMP "Land-Ocean Temperature Index", `No_Smoothing` column (graph.txt). It resolves as soon as the data is available, regardless of later revisions, with a 2027-03-01 deadline. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- Wellington wind gust: max gust in NZWN METAR/SPECI via the Iowa Environmental Mesonet archive, converted at 1.852 km/h per knot and rounded half-up. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)

### Inferences
- **Station choice matters.** Dallas resolves on Love Field (KDAL) and Houston on Hobby (KHOU), the same as Kalshi's CLIHOU. Denver resolves on Buckley SFB (KBKF), not DEN. NYC resolves on LaGuardia, while Kalshi uses Central Park. LaGuardia vs Central Park is the biggest cross-venue station mismatch, so the venues settle on different readings for the same "NYC" question.
- **The NOAA timeseries uses hourly and special METARs only**, and US METARs report whole-°C/tenths converted to °F. A 1°F gap with the NWS CLI daily max (which also uses 5-minute and 6-hour extremes) is therefore structural. Wethr.net notes the CLI "will occasionally report a high temperature that is 1°F (or sometimes more)" above the WU/hourly figure ([Wethr.net](https://wethr.net/market-resolution)). Traders using CLI- or Kalshi-oriented models need to adjust for this.
- **Hong Kong is a structural outlier.** It uses a 0.1°C official climate value, a different agency, and a 7-day window. That may explain why it is persistently among the deepest and highest-volume cities, since there is no METAR conversion ambiguity.

### Gaps
- I could not see exactly how the Hong Kong 0.1°C value maps onto whole-degree brackets (truncation vs rounding). The rule text I extracted did not include that sentence. Check the full HK rule before trading.
- I found no official Polymarket changelog or announcement for the Aug-2026 WU→NOAA switch. The date is inferred from event rule text.

## 3. Volume and order-book depth by family and city: what is deep and what is thin?

### Takeaway
Daily-high ladders trade about **$2.0–2.2M/day in aggregate** in Sep–Oct 2026, down from about **$7.7M/day in mid-April 2026**. A typical city does $25–85k per day-event. The roughly 48 daily-low ladders combined do only about $120–140k/day, typically $1–6k each (Hong Kong low is the exception at about $25k). The displayed Gamma "liquidity" ($50–230k per event) greatly overstates usable depth: within ±5¢ of mid the favorite bracket typically shows only a few hundred dollars per side. The large climate markets ("hottest year" $3.8M) are deep but slow-moving.

### Cited Findings
**Aggregate daily-high volume over time (sum over all high-temp events resolving that day)** — [Gamma API day queries](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&end_date_min=2026-04-15T00:00:00Z&end_date_max=2026-04-15T23:59:59Z)
- 2025-12-15: 8 cities, $535k (NYC $123k, London $117k, Seoul $70k, Buenos Aires $56k)
- 2026-02-15: 14 cities, $2.94M (London $589k, NYC $353k, Atlanta $269k, Chicago $242k)
- 2026-04-15: 50 cities, **$7.69M** (Seoul $738k, Paris $591k, London $429k, Hong Kong $376k)
- 2026-06-15: 49 cities, $3.59M. 2026-07-15: 49, $3.80M. 2026-08-15: 51, $3.27M.
- 2026-09-15: 49+, $2.16M. 2026-10-15: 44+ (the query hit its 100-row cap, so this is a lower bound), $2.00M.
- Over the most recent 9 complete days (Oct 8–16, 2026), daily-high totals were $1.92M–$2.34M/day. — [Gamma API closed](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&order=endDate&ascending=false)
- NYC daily-high event volume by date: Mar-01-2026 $479k, Apr-14 $487k, Jul-01 $151k, Aug-17 $238k, Sep-15 $48k, Oct-01 $47k. Seoul May-01-2026 was $337k. — [Gamma slug lookups](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-april-14-2026)

**Per-city average final volume per daily-high event, Oct 7–16 2026 (~10 events each)** — [Gamma API closed](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&order=endDate&ascending=false)
- Deepest ($55–85k): Hong Kong $83k, Seoul $77k, Wellington $77k (median $58k), Paris $76k, London $64k, NYC $63k, Shanghai $61k, Beijing $60k, Sao Paulo $60k, Los Angeles $59k, Tokyo $55k.
- Middle ($35–50k): Helsinki $50k, Chicago $48k, Madrid $46k, Munich $45k, Miami $43k, San Francisco $42k, Toronto $42k, Milan $42k, Dallas $42k, Houston $41k, Atlanta $41k, Guangzhou $41k, Chongqing $40k, Singapore $40k, Wuhan $40k, Chengdu $39k, Austin $39k, Warsaw $39k, Amsterdam $39k, Busan $37k, Seattle $36k, Denver $35k.
- Thin ($20–33k): Buenos Aires $33k, Cape Town $33k, Taipei $33k, Shenzhen $32k, Manila $31k, Lucknow $31k, Kuala Lumpur $29k, Jeddah $29k, Tel Aviv $28k, Ankara $28k, Moscow $27k, Istanbul $26k, Qingdao $25k, Mexico City $23k, Karachi $21k, Panama City $21k.
- Lowest-temp events: Hong Kong $25k; Shanghai $8.7k; Wellington, Seoul, NYC, Tokyo, Paris, London $4–6.5k; most others $0.6–3k (Chongqing $626, Cape Town $785, Istanbul $799). In total, 432 lowest-temp events did $1.24M versus $20.8M for 491 highest-temp events over the same window.
- Past peaks for single daily events: London Mar-17-2025 $2.08M, Tel Aviv Mar-16-2026 $1.37M, NYC Feb-22-2025 $1.16M, Hong Kong Apr-24-2026 $888k, Seoul Apr-12-2026 $840k, Lowest temp Seoul May-17-2026 $814k. — [Gamma top closed](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&order=volume&ascending=false&limit=60)

**Other families' volume**
- The monthly NASA "Temperature Increase (ºC)" family was the largest weather product in 2024–25: Jan-2025 $4.93M, Feb-2025 $3.74M, Mar-2025 $2.87M, Sep-2025 $2.42M, Jan-2026 $1.05M. It has collapsed since: Sep-2026 $11k, Oct-2026 $2.2k. "Will 2025 be the hottest year" did $4.20M. — [Gamma top closed](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&order=volume&ascending=false&limit=60); [Gamma API closed](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&order=endDate&ascending=false)
- September-2026 monthly precipitation: NYC $88k, Seattle $64k, London $41k, Seoul $37k, Hong Kong $27k. — [Gamma API closed](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&order=endDate&ascending=false)
- Per-storm intensity markets: $13–42k each (Choi-wan $42k, Koguma $27k, Isaias $25k). — [Gamma API closed](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&order=endDate&ascending=false)
- Daily rain basket: $5–11k/day in volume but about $317k displayed liquidity. Daily tornado-risk basket: $2–23k/day. Weekly drought-by-crop: $30–2,000 each. Daily biggest earthquake: $100–2,000. — [Gamma API closed](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&order=endDate&ascending=false)

**Order-book depth snapshot (CLOB `/book`, Oct 17 ~16:20 local; $ notional resting within ±5¢ of each bracket's mid)** — [Polymarket CLOB book](https://clob.polymarket.com/book)
- NYC high Oct 18 (vol $16k so far): favorite 58–59°F at 0.52/0.55 with $239 bid / $12.5k ask (one large ask). Adjacent brackets have $36–276 per side.
- London high Oct 18: 14°C at 0.51/0.54, $274 bid / $3.85k ask. Neighbours $104–230.
- Taipei high Oct 18: 34°C at 0.47/0.52, $347 / $337.
- Panama City high Oct 18: about $170–270 per side on the two favorites.
- Hong Kong high Oct 18: 30°C at 0.48/0.51 with a $10.9k bid; 31°C with a $4.5k ask.
- NYC low Oct 18 (vol $90): no bids within 5¢. Spreads run up to 0/0.41.
- Chongqing low Oct 18 (vol $25): 0/1 spreads, i.e. effectively no book.
- NYC October precipitation: `<3"` at 0.50/0.71, about $30–50 per side.
- Gamma "liquidity" for the same events read $40k (NYC Oct 18), $36k (HK) and $79–137k for the London/Warsaw lows. This is clearly dominated by far-from-mid quotes, probably placed for rewards. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)

### Inferences
- **Niches with very low volume relative to rewards and displayed liquidity:** the daily **lowest-temperature** ladders (typically $1–6k/event), Asian and Latin secondary cities (Qingdao, Karachi, Panama City, Mexico City, Kuala Lumpur, Manila), monthly precipitation, and the drought, wind-gust and earthquake-daily markets. Prices there are more likely to be stale, but exits are also hard.
- **Per-city volume fell about 4–8x from spring to autumn 2026.** NYC went from about $480k to about $50–60k per event. Causes plausibly include fragmentation across about 50 cities, the seasonal end of the volatile spring period, the Mar-30 fee start, and the Aug-23 source switch. The data shows correlation only. The April 2026 peak came after fees started, so fees alone do not explain the decline.
- On any given day, a single trader likely can take only a few hundred to a few thousand dollars per city at near-mid prices without moving the market.

### Gaps
- I found no Dune dashboard with weather-category totals or per-wallet concentration. Total category volume (e.g. 30-day) is only estimated here, at about $65–70M/month for daily temperature ladders in Sep–Oct 2026, by summing Gamma event volumes.
- The order-book snapshot is a single moment on a Saturday afternoon (US time). Depth varies intraday, especially as local afternoon peaks pass.
- Third-party market-size claims (e.g. "463+ active weather markets with $1.3M+ volume"; "$300–400k 24h volume per major city") are unverified and conflict with each other. — [web search summary of laikalabs/tradetheoutcome guides](https://laikalabs.ai/prediction-markets/trade-polymarket-weather-markets)

## 4. Fees, maker rebates and liquidity rewards on weather markets

### Takeaway
Weather markets have charged taker-only fees since **2026-03-30**: fee = shares × 0.05 × p × (1−p), so at most 1.25¢ per share at p = 0.50. Makers pay nothing, and 25% of fees is rebated daily to makers per market. Daily temperature events also carry CLOB liquidity rewards of about **$100/day per event**, with Hong Kong high at $200/day. These are paid for quotes within 4.5¢ of mid with a minimum size of 20 shares (100 for Hong Kong). Rewards are the same for thin lowest-temp events, so the rewards-to-volume ratio is highest there.

### Cited Findings
- Weather markets show `feesEnabled: true`, `feeType: "weather_fees"`, and `feeSchedule: {"exponent":1,"rate":0.05,"takerOnly":true,"rebateRate":0.25}` on every current daily temperature market and on the precipitation, tornado, hurricane and climate markets sampled. — [Gamma event](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-october-18-2026)
- Polymarket docs list Weather at a 0.05 taker fee rate, 0 maker rate and 25% maker rebate. The rebate formula is fee_equivalent = C × feeRate × p × (1−p), distributed pro-rata per market and paid daily in pUSD with a $1 minimum. The rebate percentage is at Polymarket's discretion. — [Polymarket docs: Maker Rebates](https://docs.polymarket.com/programs/maker-rebates)
- Fees went live on nearly all categories, weather included, on March 30, 2026. Before then only Crypto and Sports had fees. Weather's peak effective rate is 1.25%. — [Pine Analytics: Polymarket Fee Rollout](https://pineanalytics.substack.com/p/polymarket-fee-rollout); [Polymarket fees docs](https://docs.polymarket.com/trading/fees)
- My own check agrees: NYC daily-high events through 2026-03-25 show `feesEnabled: false`, and from 2026-03-30 they show `weather_fees`. — [Gamma](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-march-30-2026)
- Liquidity rewards (CLOB `/rewards/markets/{conditionId}`, Oct 17 2026), summed across each event's rewarded brackets:
  - NYC high Oct 18: $100/day (brackets $8 + $54 + $38).
  - Wellington high Oct 19: $100/day.
  - London **low** Oct 18: $100/day (5 brackets).
  - Hong Kong high Oct 18: $200/day, with min size 100.
  - NYC October precipitation: $25/day.
  - "Where will 2026 rank" hottest-year: effectively $0.
  - All rewarded markets use a max spread of 4.5¢ and min size 20, except Hong Kong.
  - Source: [Polymarket CLOB rewards endpoint](https://clob.polymarket.com/rewards/markets/0x77fcc6cddbd5118303c7a89c796a8a65e1fa4dc9f1f82c179b78ec5c5513cc3e)
- Gamma `rewardsMinSize` on current daily events alternates between 20 and 50 by city. Earlier (2025) NYC events showed 20 / 3.5¢. — [Gamma API](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=false&limit=100)
- `holdingRewardsEnabled: false` and `rfqEnabled: false` on weather markets. — [Gamma event](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-october-18-2026)

### Inferences
- With about 100 daily temperature events (high and low) at about $100/day each, weather liquidity rewards plausibly total around $10k/day. This is extrapolated from 4 sampled events and should be verified across all events.
- A lowest-temp event doing $1–5k volume pays the same $100/day of rewards as a NYC high doing $60k. For a maker, the thin "low" ladders are the best rewards-per-competition niche, though fill and adverse-selection risk is high near the overnight minimum.
- At a typical taker entry around 0.30–0.50, the fee is about 1.05–1.25¢ per share. That is material relative to forecast edges of a few cents, so passive (maker) execution is advantaged.

### Gaps
- I could not confirm whether reward allocations per event change by city or season (only 4 events were sampled), or whether rewards were higher in spring 2026.
- No official Polymarket announcement specific to weather rewards was found.

## 5. Known resolution disputes and quirks

### Takeaway
Formal UMA disputes on weather markets are rare: 5 of about 1,000 events that closed Oct 7–17 2026 (~0.5%), all within the last week. The big integrity event was the **April 2026 Paris Charles de Gaulle sensor tampering**, which led Polymarket to move Paris to Le Bourget and appears to have prompted the new "clearly erroneous data / 7-day hold" clause. Structural quirks are: the WU→NOAA switch (Aug 2026), local-clock day vs CLI standard-time day, METAR-only maxima, HKO's 7-day finalisation, a "lowest bracket" default on missing data, and abandoned listings (Jinan, Zhengzhou).

### Cited Findings
- UMA status counts on markets in the 1,000 most recently closed weather events: 10,944 markets show `["proposed","proposed"]`, a normal two-step pattern on the current negRisk setup; 8 show a single proposal; 11 markets show one or more `disputed` entries. — [Gamma API closed](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&order=endDate&ascending=false)
- The disputed events were Highest Helsinki Oct 15 (resolved 11°C), Highest London Oct 15 (resolved 22°C; final update Oct 17), Lowest Helsinki Oct 15 (9°C), Highest Los Angeles Oct 10 (76–77°F), and the "tornado risk Oct 9" basket. The cause was not visible in the API. Two simultaneous Oct-15 disputes on NOAA-sourced European stations (EFHK, EGLC) suggest a data or timing issue that day. — [Gamma API closed](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&limit=100&order=endDate&ascending=false)
- Paris tampering: on 6 April 2026 the Météo-France sensor near Charles de Gaulle jumped 4°C in 12 minutes to above 22°C, and a second anomaly followed on 19 April. A user who bet on >21°C against an 18°C consensus profited about €25–30k. Météo-France filed a complaint with the Roissy air-transport gendarmerie. Polymarket stopped using the CDG sensor and switched Paris to Paris-Le Bourget, without cancelling or refunding bets. A hair-dryer rumour is unverified. — [Euronews, 2026-04-23](https://www.euronews.com/business/2026/04/23/hair-dryer-trick-behind-25000-win-france-probes-potential-weather-data-scam-linked-to-poly); [NPR, 2026-04-23](https://www.npr.org/2026/04/23/nx-s1-5797876/polymarket-paris-weather-bet). Paris high Apr-6-2026 did $778k of volume. — [Gamma top closed](https://gamma-api.polymarket.com/events?tag_slug=weather&closed=true&order=volume&ascending=false&limit=60)
- In Aug 2026 Météo-France said the investigation was ongoing. — [Insurance Journal, 2026-08-28](https://www.insurancejournal.com/news/international/2026/08/28/883211.htm)
- One viral weather-bot wallet reportedly made about $88k profit on about $3.3M volume, "anchored by a massive 30,000-dollar win in Paris". This is the same episode, from an unverified third-party analysis. — [Medium/Mountain Movers](https://medium.com/mountain-movers/inside-the-data-behind-polymarkets-viral-88k-weather-prediction-trading-strategy-and-results-2e65a8389f37)
- WU and NOAA/CLI discrepancies:
  - The CLI includes 5-minute and 6-hour max data and can read 1°F or more above WU or hourly METAR.
  - Weather.gov and WU use local clock midnight, while the CLI uses local standard time, so the day runs 1:00 AM–12:59 AM during DST.
  - DST transition days "create unusual edge cases".
  - Source: [Wethr.net](https://wethr.net/market-resolution)
- Missing data resolves to the **lowest bracket** after the 11:59 PM ET next-day deadline (7 days for HKO). — [Gamma event](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-nyc-on-october-18-2026)
- Revision cutoff: revisions count only until the first data point for the following date is published. HKO revisions after the initial publication are ignored. — [Gamma event](https://gamma-api.polymarket.com/events?slug=highest-temperature-in-hong-kong-on-october-18-2026)

### Inferences
- The "lowest bracket" default makes the lower tail slightly over-valuable whenever there is outage risk (e.g. NOAA timeseries downtime, foreign METAR gaps at stations like OPKC or VILK). This is small, but more relevant for thin international stations.
- Because Polymarket.com resolves on hourly METARs while Kalshi and Polymarket US use the CLI, a "same city, same day" pair across venues can legitimately settle differently even at the same station.

### Gaps
- I could not find the specific dispute rationales (UMA forum or Discord) for London/Helsinki Oct 15 or LA Oct 10.
- I found no documented case of NOAA timeseries outages forcing the WU fallback or the lowest-bracket default.

## 6. Comparable markets on Kalshi (for cross-venue work)

### Takeaway
Kalshi lists 104 daily high/low temperature series (US-heavy, with new international ones not yet live) and dozens of rain, snow and hurricane series. Its daily ladders have **6 outcomes** (4 two-degree buckets plus tails) against Polymarket's 11. Kalshi's API and current rule text name **The Weather Company** as the settlement source, which conflicts with its help-center statement that the NWS Daily Climate Report (CLI) is the only source. Station choices differ from Polymarket, most importantly NYC (Kalshi Central Park vs Polymarket LaGuardia) and Chicago (Midway vs O'Hare).

### Cited Findings
- Kalshi's "Climate and Weather" category returned 444 series, of which 104 are KXHIGH* or KXLOW* daily temperature series. — [Kalshi API series](https://api.elections.kalshi.com/trade-api/v2/series?category=Climate%20and%20Weather)
  - US cities: NYC, Chicago, Miami, Austin, LA, Denver, Philadelphia, Houston, DC, SF, Seattle, Boston, Atlanta, Dallas, Phoenix, Las Vegas, San Diego, New Orleans, San Antonio, Minneapolis, Oklahoma City, Newark, Trenton, plus Louisville under a mislabeled title.
  - International: London EGLL, Paris LFPG, Berlin, Frankfurt, Brussels, Geneva, Amsterdam, Istanbul LTFM, Seoul, Tokyo, Shanghai, Beijing, Hong Kong VHHH, Singapore, Mumbai, Dubai, Sydney, Toronto, Mexico City and Sao Paulo.
  - Other weather series include monthly rain (NYC, Miami, Chicago, Seattle, etc.), monthly snowfall (NYC, Chicago, Denver, Detroit, Dallas, SLC, Houston, LA), hourly directional temperature, average weekly temperature, hurricane landfall and category, named storms, tornado counts, Arctic sea ice, Lake Mead, ski-resort openings, global-heat/hottest-year, and earthquakes.
- The international series (e.g. KXHIGHTEGLL London, KXHIGHTRKSI Seoul, KXHIGHTLFPG Paris, KXHIGHTVHHH HK) returned **no settled events**. They appear listed but not yet live. Note that Kalshi's London series is EGLL (Heathrow) and Paris is LFPG (CDG), while Polymarket uses EGLC and LFPB. — [Kalshi API events](https://api.elections.kalshi.com/trade-api/v2/events?series_ticker=KXHIGHTEGLL&with_nested_markets=true&limit=3)
- KXHIGHNY rule (Oct 16 2026): "If the maximum temperature recorded at New York City (CLINYC) for Oct 16, 2026, is less than 75° fahrenheit according to The Weather Company, then the market resolves to Yes." Secondary rules say the official value is "the maximum/minimum temperature as reported by the Weather Company" and that preliminary values may differ through rounding and conversion. Series metadata: `settlement_sources: The Weather Company (weather.com/kalshi)`, `fee_type: quadratic`, `fee_multiplier: 1`. — [Kalshi API](https://api.elections.kalshi.com/trade-api/v2/series?category=Climate%20and%20Weather)
- Kalshi's help center still says daily temperature markets settle on the final NWS Daily Climate Report, typically released the next morning. It uses LST, so the DST day runs 1:00 AM–12:59 AM. Determination may be delayed if the CLI is inconsistent with METAR 6-hour or 24-hour highs, or if the final figure is below the preliminary one. The Weather Company is named only for hourly markets. — [Kalshi Help: Weather Markets](https://help.kalshi.com/en/articles/13823837-weather-markets). This **conflicts** with the live API rule text above.
- Kalshi and The Weather Company announced a partnership around Aug 27–28 2026 to "strengthen the data it uses to settle" weather contracts. TWC quality-controls observations against nearby stations and model analysis, using government observations and more than 400k personal weather stations. Kalshi said weather and climate volume was up about 500% year on year and tracking about $1.1B annualized. — [Insurance Journal, 2026-08-28](https://www.insurancejournal.com/news/international/2026/08/28/883211.htm); [Claims Journal, 2026-08-31](https://www.claimsjournal.com/news/national/2026/08/31/339851.htm)
- Kalshi stations parsed from rule text: Chicago CLIMDW (Midway), LA CLILAX, Houston CLIHOU (Hobby; a separate IAH series exists), NYC CLINYC (Central Park). Series KXHIGHTSDF is titled "HIGHEST Temperature SATX" but settles on Louisville (CLISDF). — [DEV Community](https://dev.to/nikita_iakovlev_415524c19/kalshis-market-titled-highest-temperature-satx-settles-in-louisville-22eh)
- Kalshi ladder structure is 6 outcomes, e.g. NYC Oct 16: `74° or below; 75–76°; 77–78°; 79–80°; 81–82°; 83° or above`. — [Kalshi API events](https://api.elections.kalshi.com/trade-api/v2/events?series_ticker=KXHIGHNY&status=settled&with_nested_markets=true&limit=7)
- Kalshi settled-event volume over the last 7 days, in contracts summed across brackets (notional is below $1 per contract):
  - LA: 95k–962k
  - NYC: 66k–329k
  - Chicago: 54k–284k
  - Miami: 80k–190k
  - Austin: 46k–219k
  - Philadelphia: 39k–130k
  - SF: 23k–106k
  - Phoenix: 47k–100k
  - Denver: 29k–73k
  - Boston: 19k–63k
  - Atlanta: 21k–66k
  - Dallas: 18k–73k
  - Seattle: 18k–47k
  - DC: 28k–87k
  - NYC monthly rain (KXRAINNYCM, Oct): "Above 1/2/3 inches" strikes with 15k–113k contracts each.
  - Source: [Kalshi API events](https://api.elections.kalshi.com/trade-api/v2/events?series_ticker=KXHIGHNY&status=settled&with_nested_markets=true&limit=7)
- Polymarket US (the CFTC-regulated venue) uses the NWS CLI like Kalshi, according to Wethr.net. Robinhood and IBKR weather contracts use the WU History tab on a local-clock day. — [Wethr.net](https://wethr.net/market-resolution)

### Inferences
- Kalshi's US daily temperature volume per city (in contracts) appears comparable to or larger than Polymarket's per-city dollar volume. Kalshi is the deeper venue for US cities, while Polymarket is the only liquid venue for most Asian, European and southern-hemisphere cities.
- Clean cross-venue arbitrage is rare because of station mismatches (NYC KLGA vs Central Park, Chicago O'Hare vs Midway, London City vs Heathrow, Paris Le Bourget vs CDG), source mismatches (hourly METAR maximum vs CLI/TWC QC'd daily max), day-window mismatches (local clock vs LST during DST), and different bucket edges (Polymarket even-start pairs such as 58–59 vs Kalshi odd-start pairs such as 75–76). Same-station pairs with aligned windows (LA KLAX, Miami KMIA, Houston KHOU in winter after DST ends on 2026-11-01) are the cleanest candidates for relative-value comparison.

### Gaps
- I could not confirm whether Kalshi's daily settlement truly moved from NWS CLI to TWC (API and rule text say TWC; the help center says CLI), or the exact effective date.
- I did not convert Kalshi contract volume to dollar notional, and did not check Kalshi's weather-specific fee multiplier against its fee schedule.
- Kalshi's international temperature series appear listed but not live. I found no announced launch date.
