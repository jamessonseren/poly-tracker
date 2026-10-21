# Saved / unused bots & wallets

Parked **2026-09-23** and **2026-10-11**. These are **not** loaded by the bot.

**Restore a bot:** copy its `COPYN_*` block into `.env` (use a free slot number), add its wallet to `TARGET_WALLETS` + `WALLET_ALIASES`, then `pm2 restart poly-bot --update-env`.

**Active slots in `.env`:** 9, 10, 11, 15, 18, 19, 20

---

## Unused wallets (removed from TARGET_WALLETS)

Only needed if you restore the matching bot below.

| Alias | Address | Was bot |
|---|---|---|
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
