# Saved / unused bots & wallets

Parked **2026-09-23** and **2026-10-11**. These are **not** loaded by the bot.

**Restore a bot:** copy its `COPYN_*` block into `.env` (use a free slot number), add its wallet to `TARGET_WALLETS` + `WALLET_ALIASES`, then `pm2 restart poly-bot --update-env`.

**Active slots in `.env`:** live 101 only. Slots 100 and 102 removed from `.env` on 2026-11-20. Manual paper bots were migrated into
`auto_bots` on 2026-11-12 (see `docs/SLOT-HISTORY.md`).

---

## Unused wallets (removed from TARGET_WALLETS)

Only needed if you restore the matching bot below.

| Alias | Address | Was bot |
|---|---|---|
| 10th-nfl-kchtemp-9243 | `0x924379a79c64b77ad5816ad362122a5f6228658e` | COPY74 · retired 2026-11-04 · paper −$7.46 / 71 (35W) |
| 10th-multi-hi774c-21f3 | `0x21f333307ac6d2e65ac82f014b3dd2b64cbc35e3` | COPY75 · retired 2026-11-04 · paper −$9.35 / 67 (33W) |
| 9th-cs2-maaarek-3e0b | `0x3e0ba8c4853c66a049cb548932d3aac3fe84253c` | COPY6 · retired 2026-11-02 · paper −$8.36 / 54 (25W) |
| 7th-dota-excen-23cb | `0x23cb737291afa36d7e8e1a23e3fd37b667da80d0` | COPY12 · retired 2026-11-02 · paper −$1.89 / 58 (38W) |
| 8th-cs2-diceking-3db4 | `0x3db4c677e267cba4982c8d286c5544c72220d69b` | COPY17 · retired 2026-11-02 · paper −$3.87 / 64 (31W) |
| 7th-cs2-dsasd-1e52 | `0x1e52bbdf389526f57abc62641d518868f4c5eb43` | COPY4 · retired 2026-11-02 · paper −$0.88 / 55 (30W); live −$3.33 / 15 in slot 100 |
| 5th-lol-geiye-cae6 | `0xcae693bcf9696a2ebf0a62de767719b45f354f85` | COPY19 · retired 2026-11-02 · paper +$0.36 / 87 (45W) |
| 8th-lol-whatyouknow-8d9f | `0x8d9f8127677a6c64219b1ba5ecd126043551787a` | COPY3 · retired 2026-10-29 · paper −$6.05 / 8 (1W); live −$2.83 / 5 in slot 100 |
| 7th-lol-momij-1c01 | `0x1c0180ddfa25ce792b1efb724215cd7cd012e7d0` | COPY7 · retired 2026-10-29 · paper −$7.23 / 29 (10W) |
| 10th-soccer-sisioc-1e49 | `0x1e49f16ab8c96836fbc3a5b8b0c233e99f125166` | COPY72 · retired 2026-10-29 · paper −$6.74 / 25 (11W) |
| 8th-dota-anon-e1d3 | `0xe1d3e9a9a5f95c537b44fdd44f2c461f9e69b8de` | COPY14 · retired 2026-10-26 · paper −$14.87 / 25 (7W) |
| 1st-hold-c65 | `0xc65ca4755436f82d8eb461e65781584b8cadea39` | COPY1 solo-c65 |
| 3rd-hold-mlbufc-823 | `0x82398835fe16616214d928ba87127e28fc1cd9a3` | COPY6 |
| 3rd-hold-tennis-e30 | `0xe30e74595517de48f1fb19f4553dd3d9f1e96b87` | COPY7 |
| 4th-mixed-65c1 | `0x65c18d740c8246af3353741c0b32e4b6da552988` | COPY12 |
| 4th-lol-f23c | `0xf23c5bc7b547867eb6532920144562718aa49f81` | COPY14 |
| 5th-lol-tarot-10ef | `0x10ef48324b3ebc06d9137794c70285e8e37a7d7b` | COPY16 |
| 5th-lol-johnb-3186 | `0x31864feb9d25dee93728c6225ba891530967e9ca` | COPY17 |
| 1st-292 | `0x292f242d62653d674ffbb5a0782f035069067fc2` | COPY2 consensus3-fast |
| 1st-hold-258 | `0x258c8a3ab3f9dd5c1e3bb05f54a9187247b77c23` | COPY2 consensus3-fast (and COPY8) |
| 2nd-hold-b58 | `0xb589734f08a5b12a7b6f30b782a5deeace3f91e3` | COPY2 consensus3-fast (and COPY3) |
| 3rd-hold-soccer-c72 | `0xc72d7dcdb23597d143a83536fb97b1d7db7efc21` | COPY4 |
| 3rd-hold-soccer-04d | `0x04d5524a0a5af2eca6e39e03defc261d42fe66d8` | COPY5 |

---

## Why paused (live paper / live PnL at pause)

| Slot | Label | Reason |
|---|---|---|
| 1 | solo-c65 | Flat / idle |
| 3 | solo-b58 LIVE | −$9.81, cash exhausted ($0.18) |
| 6 | 3rd-hold-mlbufc-823 | −$5.05 |
| 7 | 3rd-hold-tennis-e30 | ~flat, idle |
| 8 | solo-258 | Flat (still a consensus vote via COPY2) |
| 12 | 4th-mixed-65c1 | −$1.81 |
| 14 | 4th-lol-f23c | −$9.28 |
| 16 | 5th-lol-tarot-10ef | −$27 worst paper |
| 17 | 5th-lol-johnb-3186 | −$7.43 |
| 13 | cs2-6e2c | Never enabled (probation; BE below our fill p90) |
| 2 | consensus3-fast | 2026-10-11 · no entries since 09-24; voter `0x292f` stopped trading 09-06, the other two graded reject |
| 4 | 3rd-hold-soccer-c72 | 2026-10-11 · source stopped trading 2026-09-15, no entries since |
| 5 | 3rd-hold-soccer-04d | 2026-10-11 · source stopped trading 2026-09-07, no entries since |

---

## COPY74 — 10th-nfl-kchtemp-9243 (retired 2026-11-04)

Paper −$7.46 on 71 closed (35W), −10.5%, below its grade's range (−10.4…+30.3%) in the 2026-11-03 review. Slot cleaned.

```env
# 74 — Kch-Temp: NFL, CFB, pre-match only · its >=$500 bets · 58/mo · +16.2% at 6s (+1..+32) · #9 on the board
COPY74_LABEL=10th-nfl-kchtemp-9243
COPY74_WALLETS=0x924379a79c64b77ad5816ad362122a5f6228658e
COPY74_MODE=mirror
COPY74_PAPER=true
COPY74_MIN_COPY_USD=500   # 2026-10-23 measured copy slip, 6s
COPY74_MAX_SLIPPAGE_CENTS=3   # 2026-10-23 measured copy slip, 6s
COPY74_MAX_OPEN_POSITIONS=1000   # paper: no position cap, bankroll is the limit
COPY74_DAILY_SPEND_LIMIT_USD=1000   # paper: not a constraint
COPY74_DEFER_MAX_PENDING=100   # paper: not a constraint
COPY74_PAPER_START_BALANCE=1000
COPY74_ENABLED=true
```

## COPY75 — 10th-multi-hi774c-21f3 (retired 2026-11-04)

Paper −$9.35 on 67 closed (33W), −14.0%, below its grade's range (−8.2…+18.1%) in the 2026-11-03 review. Slot cleaned.

```env
# 75 — hi774c: MLB, CFB, WNBA · its >=$5,000 bets · 43/mo · +18.1% at 6s (+1..+34)
COPY75_LABEL=10th-multi-hi774c-21f3
COPY75_WALLETS=0x21f333307ac6d2e65ac82f014b3dd2b64cbc35e3
COPY75_MODE=mirror
COPY75_PAPER=true
COPY75_MIN_COPY_USD=2000   # 2026-11-02 weekly review: $0.55 → $11.10/mo, grade B (was 5000)
COPY75_MAX_SLIPPAGE_CENTS=1   # 2026-10-23 measured copy slip, 6s
COPY75_MAX_OPEN_POSITIONS=1000   # paper: no position cap, bankroll is the limit
COPY75_DAILY_SPEND_LIMIT_USD=1000   # paper: not a constraint
COPY75_DEFER_MAX_PENDING=100   # paper: not a constraint
COPY75_PAPER_START_BALANCE=1000
COPY75_ENABLED=true
```

## COPY6 — 9th-cs2-maaarek-3e0b (retired 2026-11-02)

Paper −$8.36 on 54 closed (25W), −15.5%, below its grade's range (−4.6…+22.3%) in the 2026-11-02 review. Slot cleaned.

```env
# grade B - steady halves, profit spread out, but under 3 weeks of history and the 95% range dips below 0.
# 6 — maAarek · cs2 100% · 99% pre-match · +13.1% (−1..+29) at min 0 / 5c · ~500 copies/mo · halves +11/+13%
COPY6_LABEL=9th-cs2-maaarek-3e0b
COPY6_WALLETS=0x3e0ba8c4853c66a049cb548932d3aac3fe84253c
COPY6_MODE=mirror
COPY6_PAPER=true
COPY6_MIN_COPY_USD=0   # 2026-10-24 measured copy slip
COPY6_MAX_SLIPPAGE_CENTS=5   # 2026-10-24 measured copy slip
COPY6_MAX_OPEN_POSITIONS=1000   # paper: no position cap, bankroll is the limit
COPY6_PAPER_START_BALANCE=100
COPY6_ENABLED=true
COPY6_MAX_DAYS_TO_END=3   # as live slot 100 and the grade: no season outrights or undated markets (2026-10-28)
```

## COPY12 — 7th-dota-excen-23cb (retired 2026-11-02)

Paper −$1.89 on 58 closed (38W), −3.3%, below its grade's range (+3.6…+43.9%) in the 2026-11-02 review. Slot cleaned.

```env
# LB #38 Excentrico | dota2 94% · ufc 6% | 11.8c breakeven | 55 entries/mo | +19.6% @1c
COPY12_LABEL=7th-dota-excen-23cb
COPY12_WALLETS=0x23cb737291afa36d7e8e1a23e3fd37b667da80d0
COPY12_MODE=mirror
COPY12_PAPER=true
COPY12_MIN_COPY_USD=2000   # 2026-10-21 measured copy slip
COPY12_MAX_SLIPPAGE_CENTS=1   # 2026-10-21 measured copy slip
COPY12_MAX_OPEN_POSITIONS=1000   # paper: no position cap, bankroll is the limit
COPY12_PAPER_START_BALANCE=100
COPY12_ENABLED=true
COPY12_MAX_DAYS_TO_END=3   # as live slot 100 and the grade: no season outrights or undated markets (2026-10-28)
```

## COPY17 — 8th-cs2-diceking-3db4 (retired 2026-11-02)

Paper −$3.87 on 64 closed (31W), −6.0%, below its grade's range (−3.6…+29.9%) in the 2026-11-02 review. Slot cleaned.

```env
# 17 — diceking · cs2 · +9.4% (+0..+19) · 140/mo
COPY17_LABEL=8th-cs2-diceking-3db4
COPY17_WALLETS=0x3db4c677e267cba4982c8d286c5544c72220d69b
COPY17_MODE=mirror
COPY17_PAPER=true
COPY17_MIN_COPY_USD=0   # 2026-10-25 re-grade (was 500)
COPY17_MAX_SLIPPAGE_CENTS=2   # 2026-10-25 re-grade: keeps 98% of the best (was 1)
COPY17_MAX_OPEN_POSITIONS=1000   # paper: no position cap, bankroll is the limit
COPY17_PAPER_START_BALANCE=100
COPY17_ENABLED=true
COPY17_MAX_DAYS_TO_END=3   # as live slot 100 and the grade: no season outrights or undated markets (2026-10-28)
```

## COPY4 — 7th-cs2-dsasd-1e52 (retired 2026-11-02)

Paper −$0.88 on 55 closed (30W), −1.6%; paused by the 2026-10-28 review, below its grade's range. Dropped from live slot 100 on 2026-10-28 (−$3.33 on 15). Slot cleaned.

```env
# LB #4 dsasdaas | cs2 76% · other 17% | 8.2c breakeven | 128 entries/mo | +14.7% @1c
COPY4_LABEL=7th-cs2-dsasd-1e52
COPY4_WALLETS=0x1e52bbdf389526f57abc62641d518868f4c5eb43
COPY4_MODE=mirror
COPY4_PAPER=true
COPY4_MIN_COPY_USD=100   # 2026-10-21 measured copy slip
COPY4_MAX_SLIPPAGE_CENTS=1   # 2026-10-21 measured copy slip
COPY4_MAX_OPEN_POSITIONS=1000   # paper: no position cap, bankroll is the limit
COPY4_PAPER_START_BALANCE=100
COPY4_ENABLED=false   # paused weekly review 2026-10-28: paper -1.6% on 55 closed, below its grade's 95% range (+8..+42%); book kept
COPY4_MAX_DAYS_TO_END=3   # as live slot 100 and the grade: no season outrights or undated markets (2026-10-28)
```

## COPY19 — 5th-lol-geiye-cae6 (retired 2026-11-02)

Paper +$0.36 on 87 closed (45W), +0.4%; paused by the 2026-10-28 review: no profitable gate at 6 s (flip exits not modelled). Slot cleaned.

```env
# 19 — lol
COPY19_LABEL=5th-lol-geiye-cae6
COPY19_WALLETS=0xcae693bcf9696a2ebf0a62de767719b45f354f85
COPY19_MODE=mirror
COPY19_PAPER=true
COPY19_MIN_COPY_USD=0   # 2026-10-25 re-grade (was 100)
COPY19_MAX_SLIPPAGE_CENTS=2   # 2026-10-21 measured copy slip
COPY19_MAX_OPEN_POSITIONS=1000   # paper: no position cap, bankroll is the limit
COPY19_DAILY_SPEND_LIMIT_USD=1000   # paper: not a constraint (2026-10-25, was 20)
COPY19_PAPER_START_BALANCE=100
COPY19_EXIT_MODE=flip   # 2026-10-23: sell the old side when this target flips (28 settled flips: ~$7-10 better than holding both)
COPY19_ENABLED=false   # paused weekly review 2026-10-28: no profitable gate at 6s (flip exits not modelled); paper +0.4% on 87; book kept
COPY19_MAX_DAYS_TO_END=3   # as live slot 100 and the grade: no season outrights or undated markets (2026-10-28)
```

## COPY3 — 8th-lol-whatyouknow-8d9f (retired 2026-10-29)

Paper −$6.05 on 8 closed (1W), −75.6%, against a grade of +22% (B). Lost −$2.83 live in slot 100 earlier. Slot cleaned.

```env
# 3 — whatyouknowboutlove · lol · +24.6% (+6..+44) · 79/mo
COPY3_LABEL=8th-lol-whatyouknow-8d9f
COPY3_WALLETS=0x8d9f8127677a6c64219b1ba5ecd126043551787a
COPY3_MODE=mirror
COPY3_PAPER=true
COPY3_MIN_COPY_USD=0   # 2026-10-21 measured copy slip
COPY3_MAX_SLIPPAGE_CENTS=6   # 2026-10-21 measured copy slip
COPY3_MAX_OPEN_POSITIONS=1000   # paper: no position cap, bankroll is the limit
COPY3_PAPER_START_BALANCE=100
COPY3_ENABLED=true
COPY3_MAX_DAYS_TO_END=3   # as live slot 100 and the grade: no season outrights or undated markets (2026-10-28)
```

## COPY7 — 7th-lol-momij-1c01 (retired 2026-10-29)

Paper −$7.23 on 29 closed (10W), −24.9%, against a grade of +2.6% (B, 95% −39…+48). Slot cleaned.

```env
# LB #34 momijidan | lol 77% · dota2 23% | 11.9c breakeven | 53 entries/mo | +23.8% @1c
COPY7_LABEL=7th-lol-momij-1c01
COPY7_WALLETS=0x1c0180ddfa25ce792b1efb724215cd7cd012e7d0
COPY7_MODE=mirror
COPY7_PAPER=true
COPY7_MIN_COPY_USD=2000   # 2026-10-21 measured copy slip
COPY7_MAX_SLIPPAGE_CENTS=2   # 2026-10-25 re-grade (was 4)
COPY7_MAX_OPEN_POSITIONS=1000   # paper: no position cap, bankroll is the limit
COPY7_PAPER_START_BALANCE=100
COPY7_ENABLED=true
COPY7_MAX_DAYS_TO_END=3   # as live slot 100 and the grade: no season outrights or undated markets (2026-10-28)
```

## COPY72 — 10th-soccer-sisioc-1e49 (retired 2026-10-29)

Paper −$6.74 on 25 closed (11W), −27.0%; graded REJECT at these gates in the 2026-10-28 review. Slot cleaned.

```env
# 72 — sisioc-74: in-play soccer · 205/mo · +9.3% at 6s (+0..+19) · slip median 8.6c: the one whose edge depends on speed
COPY72_LABEL=10th-soccer-sisioc-1e49
COPY72_WALLETS=0x1e49f16ab8c96836fbc3a5b8b0c233e99f125166
COPY72_MODE=mirror
COPY72_PAPER=true
COPY72_MIN_COPY_USD=0   # 2026-10-23 measured copy slip, 6s
COPY72_MAX_SLIPPAGE_CENTS=10   # 2026-10-23 measured copy slip, 6s
COPY72_MAX_OPEN_POSITIONS=1000   # paper: no position cap, bankroll is the limit
COPY72_DAILY_SPEND_LIMIT_USD=1000   # paper: not a constraint
COPY72_DEFER_MAX_PENDING=100   # paper: not a constraint
COPY72_PAPER_START_BALANCE=1000
COPY72_ENABLED=true
```

## COPY14 — 8th-dota-anon-e1d3 (retired 2026-10-26)

Paper −$14.87 on 25 closed (7W), −59.5% after the 10-25 re-gate to min 250 / 1¢. Slot cleaned.

```env
COPY14_LABEL=8th-dota-anon-e1d3
COPY14_WALLETS=0xe1d3e9a9a5f95c537b44fdd44f2c461f9e69b8de
COPY14_MODE=mirror
COPY14_PAPER=true
COPY14_MIN_COPY_USD=250
COPY14_MAX_SLIPPAGE_CENTS=1
COPY14_MAX_OPEN_POSITIONS=1000
COPY14_PAPER_START_BALANCE=100
COPY14_ENABLED=true
```

---

## COPY1 — solo-c65

Mirror strongest solo wallet. Backtest: 137 entries · 64% · +25.0%.

```env
COPY1_LABEL=solo-c65
COPY1_WALLETS=0xc65ca4755436f82d8eb461e65781584b8cadea39
COPY1_MODE=mirror
COPY1_PAPER=true
COPY1_PAPER_START_BALANCE=100
COPY1_ENABLED=true
```

---

## COPY3 — solo-b58 (was LIVE)

Keystone of the consensus group. Dedicated funder — does not use shared `COPY_*` wallet.

```env
COPY3_LABEL=solo-b58
COPY3_WALLETS=0xb589734f08a5b12a7b6f30b782a5deeace3f91e3
COPY3_MODE=mirror
COPY3_PAPER=false
COPY3_PAPER_START_BALANCE=100
COPY3_ENABLED=true
COPY3_SIZE_MODE=usd
COPY3_SIZE_USD=1
COPY3_PRIVATE_KEY=<removed 2026-10-21 - same account as COPY1, key lives only in .env>
COPY3_FUNDER=0xB2b6d840Cb4f0EA9d61395F09361356e644a8e17
COPY3_SIGNATURE_TYPE=3
```

---

## COPY6 — 3rd-hold-mlbufc-823

MLB + UFC. 40 entries · 75% · +19.7% · BE 14.0c. Soccer legs lose; MLB/UFC carry it.

```env
COPY6_LABEL=3rd-hold-mlbufc-823
COPY6_WALLETS=0x82398835fe16616214d928ba87127e28fc1cd9a3
COPY6_MODE=mirror
COPY6_PAPER=true
COPY6_MIN_COPY_USD=5000
COPY6_MAX_OPEN_POSITIONS=10
COPY6_MAX_SLIPPAGE_CENTS=4
COPY6_PAPER_START_BALANCE=100
COPY6_ENABLED=true
```

---

## COPY7 — 3rd-hold-tennis-e30

ATP tennis. 55 entries · 56% · +24.7% · BE 9.8c. Thin alone; was basket ballast.

```env
COPY7_LABEL=3rd-hold-tennis-e30
COPY7_WALLETS=0xe30e74595517de48f1fb19f4553dd3d9f1e96b87
COPY7_MODE=mirror
COPY7_PAPER=true
COPY7_MIN_COPY_USD=0
COPY7_MAX_OPEN_POSITIONS=10
COPY7_MAX_SLIPPAGE_CENTS=5
COPY7_PAPER_START_BALANCE=100
COPY7_ENABLED=true
```

---

## COPY8 — solo-258

Earliest mover in the 292/b58 group (~15 min earlier). Weak alone; still used as a **consensus vote** in COPY2.

```env
COPY8_LABEL=solo-258
COPY8_WALLETS=0x258c8a3ab3f9dd5c1e3bb05f54a9187247b77c23
COPY8_MODE=mirror
COPY8_PAPER=true
COPY8_MIN_COPY_USD=2000
COPY8_PAPER_START_BALANCE=100
COPY8_ENABLED=true
```

---

## COPY12 — 4th-mixed-65c1

Screened 2026-08-26: mixed · BE 6.3c · +10.4% @2c · ~118 entries/mo.

```env
COPY12_LABEL=4th-mixed-65c1
COPY12_WALLETS=0x65c18d740c8246af3353741c0b32e4b6da552988
COPY12_MODE=mirror
COPY12_PAPER=true
COPY12_MIN_COPY_USD=0
COPY12_MAX_SLIPPAGE_CENTS=4
COPY12_MAX_OPEN_POSITIONS=10
COPY12_PAPER_START_BALANCE=100
COPY12_ENABLED=true
```

---

## COPY13 — cs2-6e2c (never enabled)

Probation: only 33d history; BE 2.3c below our 2.84c p90 fill.

```env
# COPY13_LABEL=cs2-6e2c
# COPY13_WALLETS=0x6e2c0e9474af7d720e5aba2a5b0bb6f723b7787c
# COPY13_MODE=mirror
# COPY13_PAPER=true
# COPY13_MIN_COPY_USD=0
# COPY13_MAX_SLIPPAGE_CENTS=1
# COPY13_MAX_OPEN_POSITIONS=12
# COPY13_DAILY_SPEND_LIMIT_USD=80
# COPY13_PAPER_START_BALANCE=100
# COPY13_ENABLED=true
```

---

## COPY14 — 4th-lol-f23c

Probation: only 14d history · BE 6.0c.

```env
COPY14_LABEL=4th-lol-f23c
COPY14_WALLETS=0xf23c5bc7b547867eb6532920144562718aa49f81
COPY14_MODE=mirror
COPY14_PAPER=true
COPY14_MIN_COPY_USD=100
COPY14_MAX_SLIPPAGE_CENTS=4
COPY14_MAX_OPEN_POSITIONS=25
COPY14_PAPER_START_BALANCE=100
COPY14_ENABLED=true
```

---

## COPY16 — 5th-lol-tarot-10ef

TIER A screen 2026-08-31: lol 99% · BE 4.4c · +8.2% @2c. High volume; sells 73% early.

```env
COPY16_LABEL=5th-lol-tarot-10ef
COPY16_WALLETS=0x10ef48324b3ebc06d9137794c70285e8e37a7d7b
COPY16_MODE=mirror
COPY16_PAPER=true
COPY16_MIN_COPY_USD=0
COPY16_MAX_SLIPPAGE_CENTS=3
COPY16_MAX_OPEN_POSITIONS=70
COPY16_DAILY_SPEND_LIMIT_USD=60
COPY16_PAPER_START_BALANCE=100
COPY16_ENABLED=true
```

---

## COPY17 — 5th-lol-johnb-3186

TIER A: lol 100% · BE 5.5c · +9.5% @2c · ~17 entries/day.

```env
COPY17_LABEL=5th-lol-johnb-3186
COPY17_WALLETS=0x31864feb9d25dee93728c6225ba891530967e9ca
COPY17_MODE=mirror
COPY17_PAPER=true
COPY17_MIN_COPY_USD=0
COPY17_MAX_SLIPPAGE_CENTS=3
COPY17_MAX_OPEN_POSITIONS=30
COPY17_DAILY_SPEND_LIMIT_USD=30
COPY17_PAPER_START_BALANCE=100
COPY17_ENABLED=true
```

---

## Screening notes (active bots — detail lived in old .env comments)

See also `docs/NEW-TARGET-ANALYSIS.md` and `docs/futurenews-top30-report.md`.

| Slot | Label | Screen note |
|---|---|---|
| 2 | consensus3-fast | 3-wallet event consensus, 15m window · 34 · 73% · +60.8% |
| 4 | soccer-c72 | Global soccer · 155 · 69% · +29.2% · BE 16.8c · CI clears zero |
| 5 | soccer-04d | Short history from mid-Jul · MIN 10k · +15.2% · BE 9.4c |
| 9 | lol-8c0b | lol/dota · BE 3.6c · +4.5% @2c |
| 10 | loldota-d3b0 LIVE | Steadiest · BE 3.9c · +3.7% @2c |
| 11 | dota-f3ce | 100% dota · BE 4.9c · +5.3% @2c |
| 15 | lol-01e6 | Probation · BE 3.2c · flat |
| 18 | cs2-29b5 | TIER A cs2 · BE 3.8c · +3.7% @2c · never sells early |
| 19 | geiye-cae6 | TIER A lol · BE 8.3c · +14.8% @2c · sells 100% early |

---

## COPY2 — consensus3-fast

Parked 2026-10-11. Voter 0x292f stopped trading 2026-09-06; 0x258c and 0xb589 graded reject (unstable) on 2026-10-11.

```env
COPY2_LABEL=consensus3-fast
COPY2_WALLETS=0x292f242d62653d674ffbb5a0782f035069067fc2,0x258c8a3ab3f9dd5c1e3bb05f54a9187247b77c23,0xb589734f08a5b12a7b6f30b782a5deeace3f91e3
COPY2_MODE=consensus
COPY2_PAPER=true
COPY2_CONSENSUS_COUNT=3
COPY2_CONSENSUS_SCOPE=event
COPY2_CONSENSUS_WINDOW_MS=900000
COPY2_MIN_COPY_USD=0
COPY2_PAPER_START_BALANCE=100
COPY2_ENABLED=true
```

---

## COPY4 — 3rd-hold-soccer-c72

Parked 2026-10-11. Source wallet silent since 2026-09-15. Its record was strong (+18.9% @1c) — restore if it starts trading again.

```env
COPY4_LABEL=3rd-hold-soccer-c72
COPY4_WALLETS=0xc72d7dcdb23597d143a83536fb97b1d7db7efc21
COPY4_MODE=mirror
COPY4_PAPER=true
COPY4_MIN_COPY_USD=0
COPY4_MAX_OPEN_POSITIONS=25
COPY4_MAX_SLIPPAGE_CENTS=6
COPY4_PAPER_START_BALANCE=100
COPY4_ENABLED=true
```

---

## COPY5 — 3rd-hold-soccer-04d

Parked 2026-10-11. Source wallet silent since 2026-09-07.

```env
COPY5_LABEL=3rd-hold-soccer-04d
COPY5_WALLETS=0x04d5524a0a5af2eca6e39e03defc261d42fe66d8
COPY5_MODE=mirror
COPY5_PAPER=true
COPY5_MIN_COPY_USD=10000
COPY5_MAX_OPEN_POSITIONS=15
COPY5_MAX_SLIPPAGE_CENTS=4
COPY5_PAPER_START_BALANCE=100
COPY5_ENABLED=true
```

---

## COPY100 / COPY102 — removed from live 2026-11-20

Stopped buying; every portfolio in `live_targets` marked removed. Then taken out
of `.env` entirely (off the bot / dashboard list). Bot DB books kept; dashboard
trades for these slots are pruned on the next ingest. Funder now used by **COPY103** (weekend-bot) as of 2026-11-20. Do not put 100/102 back in .env while 103 runs. Do not re-enable 100/102 beside 103 on funder `0xB2b6…8e17`.

### Slot 100 (live-esports-portfolio) — last .env gates before removal

```env
COPY100_LABEL=live-esports-portfolio
COPY100_WALLETS=0x6918ea182d963b1fb7888860b8a8b8bcfba5782b,0xaaad37f3bbb45af95818e20e554f8b21371f29e0,0x061c6b3bc0e58928b6280087ab064e39fa982df8,0xc49fe658479db29e1a2fefebf0735f657dca9e05,0x7d3b7ff761d046f5dc1d972e8a755dc1eccf55b8
COPY100_MODE=mirror
COPY100_PAPER=false
COPY100_SIZE_USD=1
COPY100_MIN_COPY_USD=100
COPY100_MAX_SLIPPAGE_CENTS=1
COPY100_TARGET_0x6918ea182d963b1fb7888860b8a8b8bcfba5782b=min:250,slip:5
COPY100_TARGET_0xaaad37f3bbb45af95818e20e554f8b21371f29e0=min:0,slip:10
COPY100_TARGET_0x061c6b3bc0e58928b6280087ab064e39fa982df8=min:100,slip:2,size:5
COPY100_TARGET_0xc49fe658479db29e1a2fefebf0735f657dca9e05=min:1000,slip:2
COPY100_TARGET_0x7d3b7ff761d046f5dc1d972e8a755dc1eccf55b8=min:250,slip:1
COPY100_MAX_OPEN_POSITIONS=30
COPY100_DAILY_SPEND_LIMIT_USD=400
COPY100_MAX_DAYS_TO_END=3
COPY100_MAX_LOSS_USD=0
COPY100_BELOW_BAR_ACTION=alert
COPY100_EXIT_MODE=manual
COPY100_ENABLED=false
COPY100_PRIVATE_KEY=0x1fbadd48dd7f0da8a38ee03324f231e41d9b5a34b891c7d9d61984cf533dc07d
COPY100_FUNDER=0xB2b6d840Cb4f0EA9d61395F09361356e644a8e17
COPY100_SIGNATURE_TYPE=3
```

DB also held approved overlays (sizes larger than .env) that were marked removed
the same day — see `live_targets` history / dashboard Pipeline.

### Slot 102 (live-portfolio-102) — last .env shell before removal

```env
COPY102_LABEL=live-portfolio-102
COPY102_WALLETS=
COPY102_MODE=mirror
COPY102_PAPER=false
COPY102_SIZE_USD=1
COPY102_SIZE_MODE=usd
COPY102_MIN_COPY_USD=100
COPY102_MAX_SLIPPAGE_CENTS=1
COPY102_MAX_OPEN_POSITIONS=100
COPY102_DAILY_SPEND_LIMIT_USD=1000
COPY102_MAX_DAYS_TO_END=3
COPY102_MAX_LOSS_USD=0
COPY102_BELOW_BAR_ACTION=alert
COPY102_EXIT_MODE=manual
COPY102_ENABLED=true
COPY102_PRIVATE_KEY=0x1fbadd48dd7f0da8a38ee03324f231e41d9b5a34b891c7d9d61984cf533dc07d
COPY102_FUNDER=0xB2b6d840Cb4f0EA9d61395F09361356e644a8e17
COPY102_SIGNATURE_TYPE=3
# Same funder as slot 100. Targets were DB-only (m11/m12 wallets).
```
