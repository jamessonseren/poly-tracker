# Slot history

What each slot held before it was cleaned or renumbered. The database rows are deleted by
`scripts/slot-admin.ts clean`, so this file is the only record of a cleaned slot. Per-bot text trade
logs stay in `apps/bot/logs/<label>-paper.log` / `-real.log` (or `.bak`).

## Migrated to auto_bots 2026-11-12 (new VPS restore)

Manual paper slots in `.env` (1–99) moved into the registry with their books
(`apps/bot/src/scripts/migrate-env-paper-to-auto.ts --apply`). Live slots 100–101 stay in `.env`.
Auto bots only store min/slip; shared `COPY_*` supplies the rest. Slot 10’s `EXIT_MODE=flip` and
per-bot signer were not carried (autos are hold-to-resolution / no key) — that key remains in the
pre-migrate `.env` inside the backup archive.

| Old .env | New auto | Label | Status |
|---|---|---|---|
| 1 | E-1067 | 11th-dota-korandnik-309c | active |
| 2 | E-1068 | 8th-dota-web3boss-149a | active |
| 5 | E-1069 | 7th-lol-6918 | active |
| 8 | E-1070 | 8th-lol-pepeludo-061c | active |
| 9 | E-1071 | 4th-lol-8c0b | active |
| 10 | E-1072 | 4th-loldota-d3b0 | active |
| 11 | E-1073 | 9th-cs2lol-anon-4468 | active |
| 13 | E-1074 | 7th-cs2-jizz-c49f | active |
| 14 | E-1075 | 12th-dota-anon-bfab | active |
| 15 | E-1076 | 11th-loldota-alliwant-d3cd | active |
| 16 | E-1077 | 8th-cs2-swiftfoxx-aaad | active |
| 18 | E-1078 | 11th-dota-okalright-9055 | active |
| 20 | E-1079 | 11th-lol-am999-ace0 | active |
| 21 | E-1080 | 12th-dotacs2-anon-f395 | active |
| 52 | W-6000 | wx1-bilberry-b91a | paused |
| 71 | S-4039 | 10th-multi-anon-bedb | active |
| 72 | S-4040 | 13th-multi-anon-8f12 | active |
| 73 | S-4041 | 10th-usfb-anon-20d6 | active |
| 76 | S-4042 | 10th-soccer-anon-7d3b | active |
| 77 | S-4043 | 11th-soccer-coockroach1-d6f2 | paused |
| 78 | S-4044 | 13th-nba-anon-c576 | active |
| 79 | S-4045 | 13th-soccer-anon-de5d | active |

## Cleaned 2026-10-21

Results are as booked by the bot, paper books net of the taker fee (backfilled 2026-10-19).

| Slot | Label | Mode | Wallet(s) copied | Active | Positions | Wins | Staked | Realised P&L | ROI | Why retired |
|---|---|---|---|---|---|---|---|---|---|---|
| 2 | consensus3-fast | paper · consensus 3 | `0x292f242d62653d674ffbb5a0782f035069067fc2`, `0x258c8a3ab3f9dd5c1e3bb05f54a9187247b77c23`, `0xb589734f08a5b12a7b6f30b782a5deeace3f91e3` | to 2026-09-24 | 0 | — | — | $0.00 | — | Never reached agreement after 09-24; voter `0x292f` stopped trading 09-06, the other two graded reject |
| 3 | solo-b58 | **LIVE** (funder `0xB2b6…8e17`, now slot 1's account) | `0xb589734f08a5b12a7b6f30b782a5deeace3f91e3` | 2026-08-20 → 09-07 | 129 | 60 | $147.56 | **−$7.32** | −5.0% | Lost money live; account ran down to $0.18. 3 orders from 09-01 never confirmed |
| 8 | solo-258 | paper | `0x258c8a3ab3f9dd5c1e3bb05f54a9187247b77c23` (also `0x82398835fe16616214d928ba87127e28fc1cd9a3` in early rows) | 2026-08-20 → 09-11 | 36 | 18 | $36 | −$0.90 | −2.5% | Flat; wallet graded reject |
| 14 | 4th-lol-f23c | paper | `0xf23c5bc7b547867eb6532920144562718aa49f81` | 2026-08-27 → 09-11 | 152 | 79 | $152 | −$12.47 | −8.2% | Losing |
| 16 | 5th-lol-tarot-10ef | paper | `0x10ef48324b3ebc06d9137794c70285e8e37a7d7b` | 2026-08-31 → 09-11 | 394 | 197 | $394 | −$35.51 | −9.0% | Losing; model said +0.4% for its live weeks |
| 17 | 5th-lol-johnb-3186 | paper | `0x31864feb9d25dee93728c6225ba891530967e9ca` | 2026-08-31 → 09-11 | 125 | 63 | $125 | −$10.16 | −8.1% | Losing |

## Renumbered 2026-10-21

The slot ranges changed to 1–50 esports, 51–70 weather, 71–99 sports. The weather bots moved with their
books (`slot-admin.ts move`):

| Old slot | New slot | Label | Wallet |
|---|---|---|---|
| 21 | 51 | wx1-badatmath-a959 | `0x8fbd7cf5f806f563080864694415829f7229a959` |
| 22 | 52 | wx1-bilberry-b91a | `0xbf13934a1fec7d3211fc15c138d84ac2a691b91a` |
| 23 | 53 | wx1-outofmemory-ed25 | `0x5bae7577f470244ce8e678d20693eee2b8ffed25` |

## Reassigned 2026-10-21 (8th generation, from `docs/esports-top500-2026-10-20-report.md`)

Slots 2, 3, 8, 14, 16, 17 and 24 hold the seven new grade-A wallets of the top-500 esports screen.

Slots 25–27 were added the same day for the three grade-A wallets already being copied, then removed within
minutes (no trades) as duplicates. Their screened settings went to the existing bots instead:

| Removed slot | Wallet | Existing bot | Change applied to the existing bot |
|---|---|---|---|
| 25 | dsasdaas `0x1e52…eb43` | slot 4 (and live slot 1) | none - identical settings |
| 26 | THEHIGHLIFE `0x8c0b…7aa5` | slot 9 | `MAX_SLIPPAGE_CENTS` 2 → 5 |
| 27 | jizzbucket57 `0xc49f…9e05` | slot 13 | `MIN_COPY_USD` 0 → 1000, `MAX_SLIPPAGE_CENTS` 6 → 5, `MAX_OPEN_POSITIONS` 8 → 15 |

Slot 9's and slot 13's paper books mix results from before and after these changes; judge the new settings
on trades from 2026-10-21 on.

## Removed 2026-10-21 (after the measured-copy-slippage screen, `screening-2026-10-21-copyslip-esports.json`)

| Slot | Label | Wallet | Active | Positions (closed) | Wins | Realised P&L (paper, net of fees) | Why removed |
|---|---|---|---|---|---|---|---|
| 15 | 4th-lol-01e6 | `0x01e6e3c5cfe50943e7721398054cb1e22032e7e0` | 2026-09-24 → 10-21 | 128 (115) | 67 | +$4.33 | No edge at measured slippage: best +1.0% (95% −6%…+8%) |
| 20 | 4th-loldota-d3b0-defer | `0xd3b034d7bfb2473fb252d0414646d9786bac329e` | 2026-09-25 → 10-20 | 90 (90) | 57 | +$8.48 | Identical settings to slot 10 (same wallet), which keeps running |
| 24 | 8th-cs2-drhouz-b0ae | `0xb0ae4dd96ec168cdcaf8954dede7572e47569e66` | added 10-21, no trades | 0 | — | — | Not copyable: measured copy slippage median 9.2¢, p90 28¢ (buys 80–90¢ favourites in thin books); no slippage cap gives a profitable, frequent copy |

Wallets `0x01e6…` and `0xb0ae…` were also removed from `TARGET_WALLETS`.

## Retired 2026-10-23 (paper review: losing in both the whole run and its last 7 days)

Results are as booked by the bot: paper, $1 a copy, net of the taker fee. Settings at retirement are listed so the
wallet can be re-screened later with the same gates.

| Slot | Label | Mode | Wallet | Settings | Active | Positions (closed) | Wins | Staked | Realised P&L | ROI | Why retired |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 6 | 7th-dota-rvibe-c9f4 | paper | `0xc9f4bec86118be62d973fd53004efca8fed8c1e4` | MIN_COPY_USD 250, MAX_SLIPPAGE_CENTS 1 | 2026-10-12 → 10-23 | 253 (253) | 121 | $253 | **−$10.07** | −4.0% | Largest paper sample, negative overall and over the last 7 days (106 closed, −4.8%). Often holds both sides of a market on purpose, so a flat-$1 hold-to-resolution copy pays the spread and fee twice |
| 11 | 4th-dota-f3ce | paper | `0xf3ce7f04dde4f8c5aed19a20e5ecd8520e5ca57a` | MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 1 | 2026-09-25 → 10-23 | 70 (70) | 42 | $70 | **−$8.58** | −12.3% | 60% wins but losing: buys favourites (avg 61¢) and slips ~1¢; −12.1% over the last 7 days as well |

Both wallets were removed from `TARGET_WALLETS`, `WALLET_ALIASES` and (f3ce) `ALERT_MUTED_WALLETS`. Slots 6 and 11 were
cleaned with `slot-admin clean` and are free for the esports block.

## Reassigned 2026-10-24 (9th generation: the 10-20 watch list, re-graded)

Slots 6 and 11, cleaned on 2026-10-23, hold the two watch-list wallets of `esports-top500-2026-10-20-report.md`,
re-graded with `analyze-targets --copy-slip --max-slip=99 --defer=900000` on fresh history to 10-24. Both paper.

| Slot | Label | Wallet | Settings | Grade at add |
|---|---|---|---|---|
| 6 | 9th-cs2-maaarek-3e0b | `0x3e0ba8c4853c66a049cb548932d3aac3fe84253c` | MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 5 | +13.1% (95% −1…+29), ~500 copies/mo, 99% pre-match, 16 days of history |
| 11 | 9th-cs2lol-anon-4468 | `0x446884aa55e3dcf7123d9a3d6243c4e34b70b165` | MIN_COPY_USD 250, MAX_SLIPPAGE_CENTS 5 | +13.3% (95% −6…+31) at 6c, 5c keeps 93%; ~210/mo; 14% NHL; 20 days of history |

## Retired 2026-10-24 (weather review)

Results are as booked by the bot: paper, $1 a copy, net of the taker fee. Both ran as slots 21 / 23 until the
2026-10-21 renumbering.

| Slot | Label | Mode | Wallet | Settings | Active | Positions (closed) | Wins | Staked | Realised P&L | ROI | Why retired |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 51 | wx1-badatmath-a959 | paper | `0x8fbd7cf5f806f563080864694415829f7229a959` | MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 4, MAX_BUY_PRICE 0.9, DEFER 0 | 2026-10-19 → 10-24 | 0 | — | — | $0.00 | — | Never copied a trade: the wallet's last trade was 2026-10-14, before the bot started |
| 53 | wx1-outofmemory-ed25 | paper | `0x5bae7577f470244ce8e678d20693eee2b8ffed25` | MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 2, MAX_BUY_PRICE 0.9, DEFER 0 | 2026-10-19 → 10-24 | 378 (322) | 170 | $322 | **−$25.99** | −8.1% | Negative every day of the run. The wallet itself lost about $3.7k over 10-19..10-24 (daily −5% to −12% of volume), so the copy only mirrored its bad week. 56 open positions were dropped unsettled when the slot was cleaned |

Both wallets were removed from `TARGET_WALLETS` and `WALLET_ALIASES` (neither was in `ALERT_MUTED_WALLETS`). Slots 51 and
53 were cleaned with `slot-admin clean` and are free for the weather block.

**Slot 52 (wx1-bilberry-b91a, `0xbf13934a1fec7d3211fc15c138d84ac2a691b91a`) is paused, not retired:** `COPY52_ENABLED=false`
until it is re-graded. Its book stays, and its open positions keep settling. At the pause: 445 entries (271 closed),
−$11.40, −4.2%, while the wallet made about +$8.3k that week. The wallet trades out of positions (sells were 51% of its
volume over 10-21..10-24, 102 of 429 tokens sold before settlement) and makes markets (about 45% of its dollars were maker
fills), so copying its buys and holding them to settlement does not capture its edge. By entry price, the copies lost on
tickets under 30¢ (−23% at 10–30¢, −100% under 10¢) and made money at 30–90¢ (+5%, +11%). Re-grade ideas: a minimum
entry price, or mirrored exits, each as its own paper slot.

## Retired and moved 2026-10-25 (review after the fresh 30-day grade, `analyze-targets --copy-slip --latency=3`)

Results are as booked by the bot: paper, $1 a copy, net of the taker fee.

| Slot | Label | Mode | Wallet | Settings | Active | Positions (closed) | Wins | Staked | Realised P&L | ROI | Why |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 18 | 5th-cs2-29b5 | paper (live earlier in its run; that account holds $0.42) | `0x29b52d98ac9ef9414b04164246c95bc63d74cc6c` | MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 1 | 2026-09-03 → 10-25 | 259 (258) | 122 | $259 | **−$34.03** | −13.2% | Largest losing paper sample. Fresh grade: best +0.6% (95% −15…+16) at MIN 1000 / 1¢, −3% at the flat 2¢ model, worst drawdown $78. 1 open position dropped unsettled |
| 1 | 8th-esports-coockroach1-d6f2 | paper | `0xd6f2a8289a6854a5ec1c24dfa55f1efded4de013` | SCOPE esports, MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 5 | 2026-10-24 → 10-25 | 0 | — | — | $0.00 | — | Never copied: the wallet trades soccer (EPL, La Liga, UCL ≈ 64% of fills, esports 4%), so every fill was outside SCOPE=esports. Moved to sports slot 77 as a new bot with an empty book |

29b5 was removed from `TARGET_WALLETS`, `WALLET_ALIASES` and `ALERT_MUTED_WALLETS`. Slots 1 and 18 were cleaned with
`slot-admin clean`.

## Reassigned 2026-10-25 (11th generation: new wallets from the top-500 esports leaderboard of 10-25)

22 wallets never graded before (esports ≥60% of settled positions, ≥30 held to resolution, prediction score ≥3, active
in the last 4 days) were graded with `analyze-targets --copy-slip --max-slip=99 --defer=900000 --latency=3
--max-price=0.9 --max-days-to-end=3 --days=30`. The four best by confidence interval and both halves of the month went
in as paper bots. Gates follow the 90%-of-best-monthly-profit rule.

| Slot | Label | Wallet | Settings | Grade at add |
|---|---|---|---|---|
| 1 | 11th-dota-korandnik-309c | `0x309ccb4b7f963ad7757ac6ab7b62d7d8dc51e6fb` | MIN_COPY_USD 100, MAX_SLIPPAGE_CENTS 1 | +68% at 1¢ (best +64%, 95% +27…+110), 42 copies/mo, both halves positive; Dota 76%; sells half its positions early (we hold) |
| 15 | 11th-loldota-alliwant-d3cd | `0xd3cde3afa47be74bd3a8f12a94fcbda28f9a9f3e` | MIN_COPY_USD 500, MAX_SLIPPAGE_CENTS 1 | +31.6% at 1¢ (95% +11…+52 at 2¢), 54/mo; LoL 79%, Dota 18% |
| 18 | 11th-dota-okalright-9055 | `0x9055a9e36aa73274e3a92dc2dbb081bb4d9e756a` | MIN_COPY_USD 1000, MAX_SLIPPAGE_CENTS 3 | +21.1% at 3¢ (95% +18…+29 at 4¢), 39/mo; Dota 91%; 9% of its entries ≥90¢ (cut by MAX_BUY_PRICE) |
| 20 | 11th-lol-am999-ace0 | `0xace0b6b22a4df23d66cbc5535491971e900d7d43` | MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 2 | +24.4% at 2¢ (best +22.5% at 5¢, 95% −1…+51), ~200/mo; LoL 100%; first half −6%, second +26% |
| 77 | 11th-soccer-coockroach1-d6f2 | `0xd6f2a8289a6854a5ec1c24dfa55f1efded4de013` | sports scope, MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 6 | Sports grade (`--scope=sports --fee=market`, 3s and 6s alike): +2.4% (95% −40…+48), 32/mo. A measurement slot: the 10-22 esports grade's +195% came from longshots in other markets |

## Retired 2026-10-26 (paper slot 14)

| Slot | Label | Mode | Wallet | Settings | Active | Positions (closed) | Wins | Staked | Realised P&L | ROI | Why |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 14 | 8th-dota-anon-e1d3 | paper | `0xe1d3e9a9a5f95c537b44fdd44f2c461f9e69b8de` | MIN_COPY_USD 250, MAX_SLIPPAGE_CENTS 1 | 2026-10-21 → 10-26 | 25 (25) | 7 | $25 | **−$14.87** | −59.5% | Paper lost hard after the 10-25 re-gate (was min 0 / 6¢ at −63%; new gates still −59%). No open. Slot cleaned |

Wallet removed from `TARGET_WALLETS` and `WALLET_ALIASES` (not in `ALERT_MUTED_WALLETS`). Slot 14 cleaned with `slot-admin clean`. Config parked in `apps/bot/saved-bots.md`.

## Dropped from live portfolio 2026-10-26 (slot 100 targets only)

All three removed from `COPY100_WALLETS` and their `COPY100_TARGET_*` lines. Paper twins stay on. Live books kept.
Still in `TARGET_WALLETS` / `WALLET_ALIASES` for the paper bots.

| Target | Wallet | Paper twin | Live closed | Wins | Staked | Realised | Notes |
|---|---|---|---|---|---|---|---|
| 4th-lol-8c0b / THEHIGHLIFE | `0x8c0b024c…7aa5` | slot 9 | 34 | 14 | $35.19 | −$0.48 | 1 open left to settle; already in `ALERT_MUTED_WALLETS` |
| 8th-lol-whatyouknow-8d9f | `0x8d9f8127…787a` | slot 3 | 5 | 1 | $5.12 | −$2.83 | Added 2026-10-22; min 0 / slip 6¢; no open |
| 4th-loldota-d3b0 | `0xd3b034d7…329e` | slot 10 | 49 | 23 | $51.16 | −$7.26 | Live 2026-10-21 → 10-26, min 100 / slip 1¢. Biggest live loser (−14%) and about half of all live trades, on an edge near zero: paper twin +2.4% over 292 trades, fresh grade +3–7% with the second half of the month −2.5%. Dropped on the user's go-ahead after the 10-26 loss review; 1 open position left to settle |

## Re-gated 2026-10-25 (same fresh grade)

Paper books mix results from before and after these changes; judge the new settings on trades from 2026-10-25 on.

| Slot | Label | Change | Why |
|---|---|---|---|
| 100 | live-esports-portfolio | 6918 slip 2 → 5¢ · swiftfoxx slip 5 → 10¢ · **pepeludo added** (min 100, slip 2¢) · DAILY_SPEND_LIMIT_USD 40 → 60 | 6918: $37 → $42/mo expected; swiftfoxx: $12 → $14/mo (measured copy slip median 3¢, p90 11¢); pepeludo +34.5% (95% +6…+63), paper slot 8 +35%. Seven targets, and the fee on top of each $1, put a normal day near the old $40 cap |
| 5 | 7th-lol-6918 | slip 2 → 5¢ | paper twin of the live target |
| 8 | 8th-lol-pepeludo-061c | min 0 → 100, slip 3 → 2¢ | paper twin of the live target |
| 16 | 8th-cs2-swiftfoxx-aaad | slip 5 → 10¢ | paper twin of the live target |
| 7 | 7th-lol-momij-1c01 | slip 4 → 2¢ | best at 2¢ (+1.0%); kept as a watch |
| 11 | 9th-cs2lol-anon-4468 | min 250 → 0, slip 5 → 10¢ | 10¢ keeps 95% of the best ($33.5 of $35.2/mo) |
| 13 | 7th-cs2-jizz-c49f | min 0 → 2000, slip 6 → 2¢ | best +19.9% at min 2000 / 2¢; at min 0 it loses |
| 14 | 8th-dota-anon-e1d3 | min 0 → 250, slip 6 → 1¢ | paper −63% at min 0 / 6¢; grade +25.7% (95% +1…+50) at min 250 / 1¢ |
| 17 | 8th-cs2-diceking-3db4 | min 500 → 0, slip 1 → 2¢ | 2¢ at min 0 keeps 98% of the best ($30.4 of $31.1/mo) |
| 19 | 5th-lol-geiye-cae6 | min 100 → 0 | best +12.4% at min 0 / 2¢ |

## Dropped from live portfolio 2026-10-28 (slot 100, while it is disabled)

Removed from `COPY100_WALLETS` and its `COPY100_TARGET_*` line. Paper twin (slot 4) stays on as a watch. Live book kept.
Still in `TARGET_WALLETS` / `WALLET_ALIASES`.

| Target | Wallet | Paper twin | Live closed | Wins | Staked | Realised | Notes |
|---|---|---|---|---|---|---|---|
| 7th-cs2-dsasd-1e52 | `0x1e52bbdf…eb43` | slot 4 | 15 | 7 | $15.26 | −$3.33 | Min 100 / slip 1¢. First target flagged by the new promotion bar (`copy/promotion.ts`). Fresh grade (`--copy-slip --latency=3 --max-days-to-end=3 --days=30`) +24.4% (95% +8…+42) at its gates, but the model over the paper window alone (10-12 → 10-28) is +3.2% on 49 settled and the paper twin −1.6% on 55, below that range. On the 44 outcomes both took, model −$0.50 vs paper −$0.60: the copy is faithful, the wallet's edge faded (flat 2¢: first half of the month +18.3%, second −2.3%). Re-check after another week of paper |

## Weekly review 2026-10-28 (first automated review, `docs/reviews/2026-10-28.md`)

Applied on the user's go-ahead. Paused rather than cleaned: `COPY<N>_ENABLED=false`, books kept, open positions keep
settling. A paused slot is cleaned with `slot-admin clean` only when it is needed again.

| Slot | Label | Change | Why |
|---|---|---|---|
| 4 | 7th-cs2-dsasd-1e52 | paused | Paper −1.6% on 55 closed, below its grade's 95% range (+8…+42%) at min 100 / 1¢; also dropped from live slot 100 earlier today |
| 19 | 5th-lol-geiye-cae6 | paused | No gate profitable in the fresh grade (−3.7% at 6 s); paper +0.4% on 87 closed over 34 days. Its flip exits are not modelled by the grade |
| 77 | 11th-soccer-coockroach1-d6f2 | paused | Measurement slot: no profitable gate (−8.4%, 95% −46…+30) |
| 5 | 7th-lol-6918 | slip 5 → 1¢ | 90% rule: $20.4 → $27.3/mo expected, grade B → A (+20.3%, 95% +3…+38), about half the trades (134 vs 285/mo) |
| 100 | live-esports-portfolio | 6918 slip 5 → 1¢ | Same grade, so the live target matches its paper twin |
| 14 | 12th-dota-anon-bfab | **added** (paper) | `0xbfab152afa43741b41be0f355f862be2630cf067`, min 1000 / 2¢: +28.5% (95% +12…+43), 49/mo, 28.8 days of history. Dota 99%, all in-play, no snipes |
| 21 | 12th-dotacs2-anon-f395 | **added** (paper) | `0xf395a47ed88c8f18df328680ef0fbbf496e523dd`, min 100 / 4¢: +62.8% (95% +21…+107), 50/mo, 27 days of history. Dota 53% / CS2 47%; entries under 20¢ are 2 losers |

Graded A but not added: GAMBLINGISCANCER69 `0x9c56…78d1` (7.6 days of history, 20 trades projected to 80/mo) and
asd22222 `0xc607…96c3` (12.5 days). Both are re-graded by next week's review.

## Retired 2026-10-29 (paper slots 3, 7 and 72)

Applied on the user's go-ahead after the 10-29 status review. Results are as booked by the bot: paper, $1 a copy, net of
the taker fee. Grades are the 2026-10-28 review's (`docs/reviews/2026-10-28_2002.md`, 3 s latency).

| Slot | Label | Mode | Wallet | Settings | Active | Positions (closed) | Wins | Staked | Realised P&L | ROI | Why |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 3 | 8th-lol-whatyouknow-8d9f | paper | `0x8d9f8127677a6c64219b1ba5ecd126043551787a` | MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 6 | 2026-10-21 → 10-29 | 9 (8) | 1 | $8 | **−$6.05** | −75.6% | Barely trades (8 closed in 8 days) and lost on paper against a +22% (B) grade; it had already lost −$2.83 on 5 live trades in slot 100 (dropped 10-26). 1 open position dropped unsettled |
| 7 | 7th-lol-momij-1c01 | paper | `0x1c0180ddfa25ce792b1efb724215cd7cd012e7d0` | MIN_COPY_USD 2000, MAX_SLIPPAGE_CENTS 2 | 2026-10-12 → 10-29 | 29 (29) | 10 | $29 | **−$7.23** | −24.9% | Grade +2.6% (95% −39…+48): near zero even if right; paper negative overall and over the last 7 days (15 closed, −$4.21). No open |
| 72 | 10th-soccer-sisioc-1e49 | paper | `0x1e49f16ab8c96836fbc3a5b8b0c233e99f125166` | sports scope, MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 10 | 2026-10-23 → 10-29 | 31 (25) | 11 | $25 | **−$6.74** | −27.0% | Graded REJECT at its gates; the review's suggested 1¢ gate is a weak B (95% −13…+52). In-play soccer whose edge depended on copy speed (slip median 8.6¢). 6 open positions dropped unsettled |

All three wallets were removed from `TARGET_WALLETS` and `WALLET_ALIASES` (none was in `ALERT_MUTED_WALLETS`, none is a
live target). Configs parked in `apps/bot/saved-bots.md`. Slots 3, 7 and 72 were cleaned with `slot-admin clean` and are
free for their blocks.

## Retired 2026-11-02 (paper slots 4, 6, 12, 17 and 19)

Applied on the user's instruction after the 2026-11-02 review (`docs/reviews/2026-11-02.md`, 3 s latency). Results are as
booked by the bot: paper, $1 a copy, net of the taker fee.

| Slot | Label | Mode | Wallet | Settings | Active | Positions (closed) | Wins | Staked | Realised P&L | ROI | Why |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 6 | 9th-cs2-maaarek-3e0b | paper | `0x3e0ba8c4853c66a049cb548932d3aac3fe84253c` | MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 5 | 2026-10-24 → 11-02 | 56 (54) | 25 | $54 | **−$8.36** | −15.5% | Review RETIRE: below its grade's range (−4.6%…+22.3%). Negative overall and over the last 7 days. 2 open positions dropped unsettled |
| 12 | 7th-dota-excen-23cb | paper | `0x23cb737291afa36d7e8e1a23e3fd37b667da80d0` | MIN_COPY_USD 2000, MAX_SLIPPAGE_CENTS 1 | 2026-10-14 → 11-02 | 58 (58) | 38 | $58 | **−$1.89** | −3.3% | Review RETIRE: below its grade's range (+3.6%…+43.9%). Negative overall and over the last 7 days. No open |
| 17 | 8th-cs2-diceking-3db4 | paper | `0x3db4c677e267cba4982c8d286c5544c72220d69b` | MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 2 | 2026-10-21 → 11-02 | 64 (64) | 31 | $64 | **−$3.87** | −6.0% | Review RETIRE: below its grade's range (−3.6%…+29.9%). Negative overall and over the last 7 days. No open |
| 4 | 7th-cs2-dsasd-1e52 | paper | `0x1e52bbdf389526f57abc62641d518868f4c5eb43` | MIN_COPY_USD 100, MAX_SLIPPAGE_CENTS 1 | 2026-10-14 → 10-28 (paused) | 55 (55) | 30 | $55 | **−$0.88** | −1.6% | Paused since the 10-28 review, below its grade's range; dropped from live slot 100 the same day (−$3.33 on 15). No open |
| 19 | 5th-lol-geiye-cae6 | paper | `0xcae693bcf9696a2ebf0a62de767719b45f354f85` | MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 2, EXIT_MODE flip | 2026-10-03 → 10-28 (paused) | 87 (87) | 45 | $87 | +$0.36 | +0.4% | Paused since the 10-28 review: no profitable gate at 6 s (flip exits not modelled). No open |

All five wallets were removed from `TARGET_WALLETS` and `WALLET_ALIASES`, and cae6 from `ALERT_MUTED_WALLETS`. None is a
live target or has an automatic bot. Configs parked in `apps/bot/saved-bots.md`.

## Re-gated 2026-11-02 (the 2026-11-02 review's proposals)

Paper books mix results from before and after these changes; judge the new settings on trades from 2026-11-02 on.

| Slot | Label | Change | Why |
|---|---|---|---|
| 15 | 11th-loldota-alliwant-d3cd | min 500 → 0 (1¢ kept) | $10.17 → $15.21/mo expected, +12.2% (95% −3.7%…+29.9%), grade B |
| 75 | 10th-multi-hi774c-21f3 | min 5000 → 2000 (1¢ kept) | $0.55 → $11.10/mo expected, +7.1% (95% −8.6%…+21.7%), grade B |

## Added 2026-11-02 (13th generation: wallets the user sent)

Seven wallets graded with `analyze-targets --copy-slip --max-slip=99 --defer=900000 --max-price=0.9 --max-days-to-end=3
--days=30`, each in its own category (`--scope=sports --fee=market` or `--scope=esports`), at 3 s and 6 s, with gates and
letters from `review.ts` (`pickGates`, `gradeLetter`). Three went in as sports paper bots. Slot 72 was cleaned on 10-29.

| Slot | Label | Wallet | Settings | Grade at add |
|---|---|---|---|---|
| 72 | 13th-multi-anon-8f12 | `0x8f121cc492d8fef3e6ba3a51e33d6c4b5afaeeb9` | MIN_COPY_USD 100, MAX_SLIPPAGE_CENTS 8, MAX_DAYS_TO_END 3 | **A**: +43.5% (95% +7…+80) at 3 s, +43.9% at 6 s, 41/mo, halves +61/+26%. NFL 34% / CFB 26% / NBA 25% / UFC 10%. 39 settled; 11 entries had no measured copy price |
| 78 | 13th-nba-anon-c576 | `0xc576775ef9167ddc38ee6a4e537545ab73d0b9d2` | MIN_COPY_USD 0, MAX_SLIPPAGE_CENTS 1, MAX_DAYS_TO_END 3 | B: +118% (95% +28…+227), 60/mo, halves +171/−2%. NBA 68% / MLB 30%. Inflated: 4 in-play entries under 20¢ made $26 of $32 (+45% without them). 22-day-old account. Paper watch |
| 79 | 13th-soccer-anon-de5d | `0xde5d9a7dce9faf8df086c066b698375c1d2d9192` | MIN_COPY_USD 100, MAX_SLIPPAGE_CENTS 3, MAX_DAYS_TO_END 3 | B: +27.2% (95% −8…+63), 40/mo, halves +49/−3%. Soccer (La Liga, EPL, UCL, Ligue 1), no snipes. 24-day-old account. Paper watch |

Not added: Megabob44 `0x36d7…25c7ed` (B, +10.7%, second half −11%, 13 days), wangyou1288 `0x9283…4277` (B, $4.8/mo),
strker `0x5264…7eb9` (maker, copy slip median 6–8¢, no profitable cap), `0xe34b…03a3` (no copyable entries).

## Retired 2026-11-04 (paper slots 74 and 75)

The 2026-11-03 review (`docs/reviews/2026-11-03_0937.md`, 3 s latency) proposed RETIRE for both and its queued requests
(#49, #50) switched them off in the running bot; taken out of `.env` on the user's instruction on 11-04. Results are as
booked by the bot: paper, $1 a copy, net of the taker fee.

| Slot | Label | Mode | Wallet | Settings | Active | Positions (closed) | Wins | Staked | Realised P&L | ROI | Why |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 74 | 10th-nfl-kchtemp-9243 | paper | `0x924379a79c64b77ad5816ad362122a5f6228658e` | sports scope, MIN_COPY_USD 500, MAX_SLIPPAGE_CENTS 3 | 2026-10-23 → 11-03 | 71 (71) | 35 | $71 | **−$7.46** | −10.5% | Review RETIRE: below its grade's range (−10.4%…+30.3%, B +9.5%). Negative overall and over the last 7 days (41 closed, −$0.70). No open |
| 75 | 10th-multi-hi774c-21f3 | paper | `0x21f333307ac6d2e65ac82f014b3dd2b64cbc35e3` | sports scope, MIN_COPY_USD 2000 (5000 until 11-02), MAX_SLIPPAGE_CENTS 1 | 2026-10-23 → 11-03 | 67 (67) | 33 | $67 | **−$9.35** | −14.0% | Review RETIRE: below its grade's range (−8.2%…+18.1%, B +4.7%). Negative overall and over the last 7 days (52 closed, −$0.62). No open |

Both wallets were removed from `TARGET_WALLETS` and `WALLET_ALIASES` (neither was in `ALERT_MUTED_WALLETS`, neither is a
live target). Configs parked in `apps/bot/saved-bots.md`. Database backed up to `data/backup-2026-11-04-retire-74-75`,
then slots 74 and 75 were cleaned with `slot-admin clean` and are free for their block.

## Added live slot 103 2026-11-20 (weekend-bot)

Same Polymarket account as retired slots 100/102 (`funder 0xB2b6…8e17`). Empty
`COPY103_WALLETS` — targets via Pipeline / `live_targets`. Keep 100/102 out of
`.env` while 103 runs. Label `weekend-bot`.

## Removed from live 2026-11-20 (slots 100 and 102)

User asked both slots removed. Live buying stopped via `live_stop`; every `live_targets`
row for bots 100 and 102 marked `removed`; pauses cleared. Later the same day they were
taken out of `.env` entirely so they leave the bot / dashboard list (ingest prunes their
dashboard trades; SQLite books stay, not `slot-admin clean`). Slot 101 is the only live
bot in `.env`. Prior config + keys parked in `apps/bot/saved-bots.md`.

| Slot | Label | Funder | Active targets cleared | Open book (approx) | Notes |
|---|---|---|---|---|---|
| 100 | live-esports-portfolio | `0xB2b6…8e17` | 15 (esports + sports) | 6 lots · ~$10 | Already `ENABLED=false`; was the original live portfolio, then read-only while 102 used the same account |
| 102 | live-portfolio-102 | same as 100 | 7 (m11/m12 wallets) | 2 lots · ~$2 | Was `ENABLED=true`; same key/funder as 100 |

Paper twins and `TARGET_WALLETS` unchanged. Do not re-enable 100 or 102 beside each other (or beside another bot) on this funder.
