# How to raise profit in this project

Plain guide to the levers that actually move money in poly-tracker.
Most of the gain is **using the tools you already have**. A few **code changes** can help later.
Moving the VPS (Helsinki → Dublin) is a small edge, not the main story.

Grades and dollar figures below come from recent reviews (around 2026-11-09 / 11-10). They change every review — always check the latest report on Pipeline → Review.

---

## Part A — Do these first (no big code rewrite)

These are already built. They raise profit by putting capital on good targets and cutting bad ones.

### 1. Apply open REGATE decisions from the review

**What it is**  
Each weekly review re-checks every bot’s gates:

- `MIN_COPY_USD` — only copy when the target’s fill is at least this big  
- `MAX_SLIPPAGE_CENTS` — skip if the price has already moved more than this  

Sometimes the review says: “your current gates earn less than better gates would.” That is a **REGATE**.

**Example (2026-11-10)**  
Live target `aaad` (swiftfoxx) on slot 100:

- Current: min **0** / slip **10¢** → about **$7.16/mo** expected at $1 size  
- Proposed: min **500** / slip **5¢** → about **$9.12/mo**  

Same wallet, same bot — only the filters change. You keep more of the good bets and drop more of the noisy ones.

**What you do**  
1. Open Pipeline → Review (or the review markdown under `docs/reviews/`).  
2. Find rows marked **REGATE** / “your decision”.  
3. Confirm them (live targets go through Telegram Confirm; paper can be `.env` or the registry for automatic bots).

**Why it matters**  
You already paid for the grade. Leaving old gates on the table is free money left on the table.

---

### 2. Promote paper twins into live only when they clear the bar

**What it is**  
A **paper twin** is a paper bot that copies the same wallet as a live target (or as a candidate for live).  
Before you put **real money** on that wallet, the project expects the twin to clear a **paper bar**:

| Rule | Meaning |
|---|---|
| ≥ 7 days on paper | Not a one-day lucky streak |
| ≥ 30 closed trades | Enough settled results |
| Whole run profitable (after fees) | Not just “looks good on the leaderboard” |
| Last 7 days also profitable | Edge has not died recently |
| Paper ROI inside the grade’s 95% range | Real copy results match the simulation |

**Why the bar exists**  
On 2026-10-22, `whatyouknow` went live after **one day** of paper and lost **$2.83 of $5.12**. The bar is there so that does not become the default.

**What you do**  
1. On Pipeline, look at paper bots that are **ready** (bar cleared) and grade A/B at live gates.  
2. Use **Propose for live** → confirm in Telegram.  
3. Prefer waiting for the bar. “Propose anyway” is allowed on purpose, but the DM says **BELOW THE PAPER BAR** — only use it when you mean it.

**Why it matters**  
Live profit comes from **which wallets** you fund, not from shaving 20 ms of ping. Bad early promotions erase weeks of good copying.

---

### 3. Keep the ADD / RETIRE loop moving

**What it is**  
Every review (esports and sports) does two big jobs on paper:

- **ADD** — start a new automatic paper bot for a grade-A wallet  
- **RETIRE** — stop a paper bot that is clearly worse than its grade (enough closed trades, loss below the grade’s range)

Automatic paper bots (E-/S-/W- numbers, slots 1000+) are applied by the running bot from the queue. Live changes still need your Confirm.

**Examples of the dollar side**  
New A-grades are often worth tens of dollars per month **at $1 stake** (many entries × ROI).  
Retires stop real paper bleed (e.g. bots that ran −10% to −30% while the grade said they should not).

**What you do**  
1. Let scheduled / dashboard reviews run with `--apply` for paper.  
2. For live DROP / pause / remove, decide on Pipeline when a target fades.  
3. Do not leave dead paper bots running “just in case” — they waste attention and confuse promotion.

**Why it matters**  
The system is a **funnel**: discover → paper → grade → live. If ADD/RETIRE stall, the funnel starves and live capital sits on yesterday’s wallets.

---

### 4. Raise live `size` only on targets that deserve it

**What it is**  
Paper bots usually stay at **$1 per entry** so every twin is comparable.  
Live targets can use a higher `size:` (dollars per copy) on their gate line:

```text
COPY100_TARGET_<wallet>=min:500,slip:5,size:5,...
```

Expected monthly profit on the dashboard scales roughly **with size**.  
If a target is +20% ROI at $1 and you use $5, you are aiming at about 5× the dollar P&L — and 5× the dollar loss when it is wrong.

**What you do**  
1. Only bump size on targets that: clear the paper bar, match their grade, and still look healthy on the twin.  
2. Raise size **one step at a time**; watch daily spend and the loss breaker.  
3. Do not bump size on below-bar twins to “make them worth it” — that multiplies early-loss risk.

**Why it matters**  
Among levers you already have, **size on proven live targets** moves dollars more than micro-latency or a new VPS city.

---

### 5. Turn on the live safety rails between Mondays

**What they are**  
Weekly review is slow. Between reviews, two rails protect live money (`copy/guards.ts`):

1. **Loss breaker** — `COPY100_MAX_LOSS_USD` over `COPY100_LOSS_WINDOW_DAYS` (default 7).  
   When realised loss hits the limit, the bot queues a **live stop** (you confirm resume).  
   Why: spend caps limit how much you **put in**, not how much you **lose**. Slot 100 lost about **$11–12** on 2026-10-25/26 while still inside a $60 daily spend limit.

2. **Below-bar watch** — `COPY100_BELOW_BAR_ACTION`  
   - `alert` — Telegram only when a twin falls below / clears the bar again  
   - `pause` / `remove` — also stop that target from buying  

**What you do**  
1. Set a real `MAX_LOSS_USD` you can accept for a bad week (not `0` = off, unless you truly want that).  
2. Prefer `pause` or `remove` over `alert` if you cannot watch Telegram all day.  
3. After a stop, resume only when you have looked at the twin and the grade again.

**Why it matters**  
These do not “create” edge. They **keep** edge by cutting faded or melting targets before the next Monday review.

---

### 6. Keep each live target on the right scope and max days-to-end

**Scope**  
A live bot can follow several wallets. Each wallet should only copy the **category it was graded on** (esports / sports / weather), via `scope:` on its target line.

Wrong scope example: on 2026-11-02, esports target `8c0b` was copied on **NFL** games neither the grade nor the twin had measured. That is noise, not edge.

**Max days to end**  
Live bots use `MAX_DAYS_TO_END=3`.  
Match markets usually resolve soon. Season outrights (“win Worlds 2026”, many weeks out) lock cash in bets the wallet was **never graded on**.

Days are counted from when the **copy would buy** (including defer-to-kickoff), same as in `analyze-targets`.

**What you do**  
1. When proposing a live target from Pipeline, leave the category toggles on the twin’s category (never “whatever the bot’s scope is”).  
2. Keep `MAX_DAYS_TO_END=3` on live unless you have a graded reason to change it.  
3. Weather is special: needs `DEFER_UNTIL_START_MS=0` and usually `MIN_COPY_USD=0` — do not mix weather rules into esports live by accident.

**Why it matters**  
Copying “everything the wallet touches” feels smart and often **hurts**, because the grade only proved a slice of their book.

---

### 7. Keep polynode on; stay in shadow until the race is clean

**What it is**  
Live fills can arrive from:

- **Alchemy / chain websocket** — sees the fill when the block is readable  
- **polynode** — can see the pending fill ~seconds earlier  

`FeedRace` lets whichever feed reports a `(tx, wallet)` first own it, so you copy once.

`POLYNODE_MODE`:

| Mode | Behaviour |
|---|---|
| `shadow` (default) | Act on the **chain** feed; only **log** how polynode compares |
| `primary` | Act on whichever feed wins the race (usually polynode first) |

Measured (2026-10-19…23): polynode reported fills about **1.4 s earlier** (median) than Alchemy. Live copy delay was about **2 s median / 3 s p90**.

**What you do**  
1. Keep `POLYNODE_API_KEY` set and the single `PolynodeWatcher` healthy (one socket for all live wallets — never open a second one without a clear reason).  
2. Read the hourly race log: lead time, **side mismatches**, misses.  
3. Switch to `primary` **only** when side mismatches are effectively zero. A mismatch means the two feeds disagree on buy vs sell — acting on the wrong one is worse than being a second slower.

**Why it matters**  
This is the real latency lever for **live**. It dwarfs Dublin vs Helsinki for this strategy. Do not flip to primary early just to “be faster.”

---

### 8. Use Expected profit on the dashboard as your capital map

**What it is**  
The bot/dashboard Expected profit view turns graded gates into **$/month at your size**.  
If gates do not match a graded row, the panel shows nothing useful (“—”).

**What you do**  
1. After every REGATE / live_set, make live gates match the graded suggestion (or re-grade).  
2. Compare targets by expected $/mo and by how wide the 95% range is — not only by win rate or leaderboard rank.  
3. Put more size on high expected $/mo with a range that stays mostly above zero; keep small size on wide/WATCH grades.

**Why it matters**  
You already compute the map. Capital should follow that map, not gut feel from Polymarket’s leaderboard.

---

## Part B — Code / architecture changes that can raise profit later

Build these when ops in Part A are already running smoothly.

### 9. Grade `EXIT_MODE=flip` the same way the bot trades

**Today**  
Default exit is **manual** = buy with them, **hold to resolution** (do not mirror every sell).  
Mirroring every sell lost money on **2026-10-17**.

Exception: `EXIT_MODE=flip` (used on some slots). If a target **sells out of one side and buys the other side of the same market**, the bot sells its position from that target first, then can follow the new side. On **28 settled flips**, that was about **$7–10 better** than holding both sides.

**The gap**  
`analyze-targets` / weekly review still grade many flip bots as **hold-to-resolution**. So the grade can understate (or mis-rank) wallets that flip a lot.

**What to build**  
Teach the grader the same flip rule the copier uses, then re-run reviews for flip bots.

**Why it matters**  
You may be under-funding real flip edges, or keeping hold-style gates on flip-style wallets.

---

### 10. Harden the race, then turn polynode `primary` on

**Today**  
Shadow mode is the safe default.

**What to build / prove**  
1. Keep mismatch / miss metrics easy to see (dashboard or Telegram summary).  
2. Define a clear “clean enough” rule (e.g. zero side mismatches over N days).  
3. Flip `POLYNODE_MODE=primary` behind that rule.

**Why it matters**  
Grades assume about **3 s** copy delay. Getting closer to **1–2 s** detection helps the most on **in-play** books where price moves fast. It does little for deferred pre-match entries (15 minutes before start).

---

### 11. Model early-exit wallets honestly (or allow exit mode per target)

**The problem**  
Some wallets make money by **selling early**. The bot mostly **holds to resolution**.  
If you grade them as if you held their entries to the end, the ROI on the screen is **not** the trade you will make.

**What to build**  
Either:

- grade with their actual exit times, or  
- allow per-target exit mode (`manual` / `flip` / maybe limited `auto`) and only promote wallets whose exit style you can copy.

**Why it matters**  
False “good” grades send live money to strategies you cannot reproduce.

---

### 12. Use CLV / stale-snipe filters harder in discovery

**CLV** (closing-line value) — did the price move your way after they bought?  
**Stale snipes** — tiny in-play prices (e.g. under 20¢) where **nobody else** trades after; a copier never gets that print. Sports grading already can `--drop-stale-snipes`.

**What to build**  
Rank ADD candidates with CLV / fillability, not only leaderboard P&L and raw simulated ROI.

**Why it matters**  
Leaderboard winners often win by **size or market-making**. At $1 (or small live size) those edges vanish. You want wallets whose edge **survives being copied a few seconds late**.

---

### 13. Auto-weight live size from expected $/mo and confidence

**Today**  
You set `size:` by hand per target.

**What to build**  
A small allocator: weight live size by graded expected monthly profit and how tight the 95% range is, capped by daily spend and open-position limits.

**Why it matters**  
Same idea as Part A §4, but continuous and harder to forget after each review.

---

### 14. Sweep defer windows the way you already sweep min/slip

**Today**  
`DEFER_UNTIL_START_MS` can wait until near kickoff before buying (frees cash; often better prices). Weather must stay at **0**.

**What to build**  
Like the 90% rule for min/slip: try a few defer windows in the grade and pick the one that keeps most of the best expected profit.

**Why it matters**  
Better **capital efficiency** (same edge, less cash stuck early) without changing which wallets you follow.

---

## Part C — Things that look helpful but usually are not

### 15. Do not turn `EXIT_MODE=auto` back on by default

Mirroring every sell was tried and **lost** (2026-10-17). Hold-to-resolution is the default on purpose. Use `flip` only for true side-changes.

### 16. Do not skip a signal because another target already holds the same (or opposite) outcome

That “consensus filter” drops EV the grade already counted and breaks per-target P&L. Each target keeps its own entry. Optional `MAX_USD_PER_OUTCOME` exists as a concentration rail and is **off by default**.

### 17. Do not promote from leaderboard dollar P&L alone

Huge board P&L often means huge stake or hedging you cannot copy. Always use `analyze-targets --copy-slip` with fees, then paper, then the bar.

### 18. Do not trust fee-free or flat-slippage grades

Taker fee is roughly `shares × rate × p × (1 − p)` (often 5% on esports/weather, 3% on some sports).  
Old fee-free grades overstated ROI. Flat “2¢ slip” was also too rough — measured copy slip is often nearer **~1¢ median**, and per-trade measurement matters.

### 19. Do not use tight live `MAX_OPEN` as a profit tool

Paper runs with a huge open cap so the **full** strategy is measured. Live caps are an **emergency rail**. Bind them too early and you cut the edge the grade assumed.

### 20. Do not flip `PAPER=false` on a paper slot to “go live”

Live money belongs in slots **100–110**. Graduation = new live target / live slot (or a careful `slot-admin` move), not flipping a flag in place. Also: one polynode connection only; never disable TLS checks.

### 21. Do not expect Helsinki → Dublin alone to transform P&L

Dublin is closer to Polymarket’s CLOB (London). That can shave tens of milliseconds.  
Your copy delay is still about **seconds**, mostly waiting for the target’s fill. Prefer Dublin for a new box; do not treat the move as the main profit plan.

---

## Suggested order of work

1. **This week:** apply open REGATEs; retire/pause faded live; promote only bar-clearing A/B twins; set loss breaker + below-bar action.  
2. **This month:** raise size slowly on the best live targets; keep ADD/RETIRE healthy; watch polynode race stats.  
3. **When coding time opens:** grade `flip` properly → then polynode primary when clean → then early-exit modeling / size allocator / CLV in discovery.

---

## Where to look in the project

| Topic | Place |
|---|---|
| Paper bar | `apps/bot/src/copy/promotion.ts` |
| Live stop / below-bar | `apps/bot/src/copy/guards.ts` |
| Flip exits | `apps/bot/src/copy/copier.ts` (`EXIT_MODE`) |
| Polynode race | `apps/bot/src/copy/polynode.ts`, `POLYNODE_MODE` in `.env` |
| Grading / slip | `apps/bot/src/scripts/analyze-targets.ts` (`--copy-slip`, `--latency`) |
| Weekly proposals | `docs/reviews/`, dashboard Pipeline → Review |
| Slot / live rules | `CLAUDE.md` |

---

*This file is operator guidance, not a promise of returns. Grades are simulations plus paper; live results vary.*
