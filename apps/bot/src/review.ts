/**
 * The weekly review's decisions, kept pure so the selftest can pin each rule.
 *
 * Phase 1 of automating the workflow in docs/ref: the review grades, compares
 * and PROPOSES. It never edits .env, restarts the bot or moves money; a person
 * applies what they agree with. So every proposal carries its reasons.
 *
 * Grades come from analyze-targets (--copy-slip, at 3 s and 6 s), read at the
 * gates a bot actually runs. Two choices here are deliberate, against noise:
 *
 *   - a losing week alone never proposes anything - 6918's −$3.72 week on 20
 *     trades (2026-10-28) was one standard deviation. Paper is judged against
 *     the grade's 95% range, on at least MIN_JUDGED closed trades;
 *   - a re-gate needs the current gates to be clearly worse (REGATE_MARGIN),
 *     because the best cap moves between overlapping windows (6918: 5¢ on
 *     10-25, 1¢ on 10-28).
 */

/** Mirrors analyze-targets: a row is only usable with this many entries a month and resolved. */
export const MIN_PER_MONTH = 30;
export const MIN_RESOLVED = 20;

export const REVIEW_RULE = {
  version: 'review-v1',
  /** Closed paper trades before paper is judged against the grade's range. */
  minJudged: 30,
  /** Closed paper trades before a paper bot below its range is proposed for retirement. */
  minRetire: 50,
  /** Days without a fill before a wallet counts as stopped. */
  stoppedDays: 14,
  /** A live target is dropped sooner: it costs real money while it idles or drifts. */
  liveStoppedDays: 7,
  /** Paper days before a bot is re-gated: 11th-generation bots drew re-gates after 3 days (2026-10-28). */
  minRegateDays: 7,
  /** Re-gate only when the current gates earn less than this share of the suggested ones. */
  regateMargin: 0.8,
  /**
   * Days of trading history a candidate needs before it is added. 9c56 graded A on
   * 2026-10-28 from 7.6 days (20 trades projected to 80 a month); the doc warns
   * that a short history must not pass for the whole window.
   */
  minHistoryDays: 21,
  /** The 90%-of-best rule from CLAUDE.md. */
  keepShare: 0.9,
} as const;

/** One (MIN_COPY_USD, MAX_SLIPPAGE_CENTS) cell of analyze-targets' measured-slip sweep. */
export interface CapRow {
  cap: number;
  filled: number;
  perMonth: number;
  resolved: number;
  roi: number;
  ci: [number, number];
  monthlyProfit: number;
  winRate: number;
}

/** The fields of an analyze-targets wallet the review reads. */
export interface WalletGrade {
  sweeps: Record<string, CapRow[]>;
  /** Flat-slip rows per MIN_COPY_USD; only the halves are read from them. */
  rows: { minUsd: number; firstHalfRoi: number; secondHalfRoi: number; topTradeShare?: number }[];
  leagueMix: string;
  lastFillAt: number;
  /** Days between its first and last fill in the window. */
  spanDays?: number;
}

export type Letter = 'A' | 'B' | 'WATCH' | 'REJECT';

export interface Gates {
  minUsd: number;
  cap: number;
}

export const usable = (r: CapRow | undefined): r is CapRow =>
  !!r && r.perMonth >= MIN_PER_MONTH && r.resolved >= MIN_RESOLVED;

/**
 * The sweep cell for a bot's gates. Off-grid values read the nearest grid
 * point at or below them (MIN 300 reads 250), else the lowest.
 */
export function rowAt(g: WalletGrade | undefined, gates: Gates): CapRow | undefined {
  if (!g) return undefined;
  const mins = Object.keys(g.sweeps).map(Number).sort((a, b) => a - b);
  const min = [...mins].reverse().find((m) => m <= gates.minUsd) ?? mins[0];
  const rows = min === undefined ? [] : (g.sweeps[String(min)] ?? []);
  return [...rows].reverse().find((r) => r.cap <= gates.cap) ?? rows[0];
}

/**
 * CLAUDE.md's gate rule: of the usable cells, the smallest slippage cap that
 * keeps ≥90% of the best expected monthly profit (more profit breaks a tie).
 * Null when nothing usable makes money.
 */
export function pickGates(g: WalletGrade | undefined, keepShare: number = REVIEW_RULE.keepShare): (Gates & { row: CapRow }) | null {
  if (!g) return null;
  const cells: (Gates & { row: CapRow })[] = [];
  for (const [min, rows] of Object.entries(g.sweeps)) {
    for (const row of rows) if (usable(row)) cells.push({ minUsd: Number(min), cap: row.cap, row });
  }
  const best = Math.max(0, ...cells.map((c) => c.row.monthlyProfit));
  if (best <= 0) return null;
  const keep = cells.filter((c) => c.row.monthlyProfit >= keepShare * best);
  keep.sort((a, b) => a.cap - b.cap || b.row.monthlyProfit - a.row.monthlyProfit);
  return keep[0] ?? null;
}

/**
 * A: the 95% range is above zero at 3 s AND 6 s, and both halves of the month
 *    made money - the halves are what would have caught 1e52 (+18% then −2%).
 * B: profitable at both latencies, but the range reaches zero or a half lost.
 * WATCH: too few trades to say. REJECT: not profitable.
 */
export function gradeLetter(r3: CapRow | undefined, r6: CapRow | undefined, halves?: { first: number; second: number }): Letter {
  if (!usable(r3)) return 'WATCH';
  if (r3.roi <= 0 || (r6 !== undefined && r6.roi <= 0)) return 'REJECT';
  const rangeUp = r3.ci[0] > 0 && (r6 === undefined || r6.ci[0] > 0);
  const halvesUp = !halves || (halves.first > 0 && halves.second > 0);
  return rangeUp && halvesUp ? 'A' : 'B';
}

export function halvesAt(g: WalletGrade | undefined, minUsd: number): { first: number; second: number } | undefined {
  const rows = (g?.rows ?? []).filter((r) => r.minUsd <= minUsd).sort((a, b) => b.minUsd - a.minUsd);
  const r = rows[0];
  return r ? { first: r.firstHalfRoi, second: r.secondHalfRoi } : undefined;
}

export interface Paper {
  closed: number;
  staked: number;
  pnl: number;
  recentClosed: number;
  recentPnl: number;
  days: number;
}

export type Action = 'KEEP' | 'RETIRE' | 'REGATE' | 'PROMOTE' | 'DROP' | 'ADD' | 'WATCH' | 'REJECT';

export interface Proposal {
  action: Action;
  reasons: string[];
  /** For REGATE and ADD: the gates proposed. */
  gates?: Gates;
}

const pct = (x: number): string => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
const range = (r: CapRow): string => `${pct(r.ci[0])}…${pct(r.ci[1])}`;

export interface BotInput {
  gates: Gates;
  /** The grade at its own gates, 3 s and 6 s. */
  r3: CapRow | undefined;
  r6: CapRow | undefined;
  letter: Letter;
  suggested: (Gates & { row: CapRow }) | null;
  suggestedLetter: Letter | null;
  paper: Paper | undefined;
  /** Gaps against the promotion bar (promotion.ts); empty = clears it. */
  gaps: string[];
  daysSinceFill: number;
}

function regate(b: BotInput, rule = REVIEW_RULE): Proposal | null {
  const s = b.suggested;
  if (!s || (s.minUsd === b.gates.minUsd && s.cap === b.gates.cap)) return null;
  if (!b.paper || b.paper.days < rule.minRegateDays) return null;
  if (b.suggestedLetter !== 'A' && b.suggestedLetter !== 'B') return null;
  const now = usable(b.r3) ? b.r3.monthlyProfit : 0;
  if (now >= rule.regateMargin * s.row.monthlyProfit) return null;
  return {
    action: 'REGATE',
    gates: { minUsd: s.minUsd, cap: s.cap },
    reasons: [
      `min ${b.gates.minUsd} / ${b.gates.cap}¢ → ${s.minUsd} / ${s.cap}¢: $${now.toFixed(2)} → $${s.row.monthlyProfit.toFixed(2)}/mo ` +
        `(${pct(s.row.roi)}, 95% ${range(s.row)}, grade ${b.suggestedLetter})`,
    ],
  };
}

/** Paper ROI against the grade's range at its gates, once there is enough to judge. */
function belowRange(b: BotInput, minClosed: number): boolean {
  return !!b.paper && usable(b.r3) && b.paper.closed >= minClosed && b.paper.staked > 0 && b.paper.pnl / b.paper.staked < b.r3.ci[0];
}

/** A paper bot (slots 1-99): retire, re-gate, propose for live, or keep. */
export function proposePaper(b: BotInput & { isLiveTarget: boolean }, rule = REVIEW_RULE): Proposal {
  if (b.daysSinceFill >= rule.stoppedDays) {
    return { action: 'RETIRE', reasons: [`the wallet has not traded for ${Math.floor(b.daysSinceFill)} days`] };
  }
  if (b.letter === 'REJECT' && (b.suggestedLetter === null || b.suggestedLetter === 'REJECT')) {
    return { action: 'RETIRE', reasons: ['no gate is profitable in the fresh grade'] };
  }
  if (belowRange(b, rule.minRetire) && b.paper!.pnl < 0) {
    return {
      action: 'RETIRE',
      reasons: [`paper ${pct(b.paper!.pnl / b.paper!.staked)} on ${b.paper!.closed} closed, below the grade's range ${range(b.r3!)}`],
    };
  }
  const re = regate(b, rule);
  if (re) return re;
  const ok = !belowRange(b, rule.minJudged);
  if (!b.isLiveTarget && b.gaps.length === 0 && b.letter === 'A' && ok) {
    return {
      action: 'PROMOTE',
      reasons: [`clears the paper bar; grade A at its gates (${pct(b.r3!.roi)}, 95% ${range(b.r3!)})`],
    };
  }
  const notes = [`grade ${b.letter}${usable(b.r3) ? ` ${pct(b.r3.roi)} (95% ${range(b.r3)})` : ''}`];
  if (!ok) notes.push(`paper below the grade's range on ${b.paper!.closed} closed - watch`);
  return { action: 'KEEP', reasons: notes };
}

/** A target of a live bot, judged at its live gates and on its paper twin. */
export function proposeLive(b: BotInput & { hasTwin: boolean }, rule = REVIEW_RULE): Proposal {
  if (!b.hasTwin) return { action: 'DROP', reasons: ['no paper twin to measure it'] };
  if (b.daysSinceFill >= rule.liveStoppedDays) {
    return { action: 'DROP', reasons: [`the wallet has not traded for ${Math.floor(b.daysSinceFill)} days`] };
  }
  if (b.letter === 'REJECT') return { action: 'DROP', reasons: ['not profitable at its live gates in the fresh grade'] };
  if (belowRange(b, rule.minJudged)) {
    return {
      action: 'DROP',
      reasons: [`paper twin ${pct(b.paper!.pnl / b.paper!.staked)} on ${b.paper!.closed} closed, below the grade's range ${range(b.r3!)}`],
    };
  }
  const re = regate(b, rule);
  if (re) return re;
  return {
    action: 'KEEP',
    reasons: [`grade ${b.letter} at its live gates`, ...(b.gaps.length ? [`below the paper bar: ${b.gaps.join(', ')}`] : [])],
  };
}

/** A wallet found by discovery: a paper slot for an A, nothing yet for the rest. */
export function proposeCandidate(
  letter: Letter,
  suggested: (Gates & { row: CapRow }) | null,
  spanDays = Infinity,
  rule = REVIEW_RULE,
): Proposal {
  if (letter === 'A' && suggested && spanDays < rule.minHistoryDays) {
    return { action: 'WATCH', reasons: [`grade A, but on only ${spanDays.toFixed(1)} days of history (< ${rule.minHistoryDays})`] };
  }
  if (letter === 'A' && suggested) {
    return {
      action: 'ADD',
      gates: { minUsd: suggested.minUsd, cap: suggested.cap },
      reasons: [
        `grade A: ${pct(suggested.row.roi)} (95% ${range(suggested.row)}), ${Math.round(suggested.row.perMonth)}/mo, ` +
          `$${suggested.row.monthlyProfit.toFixed(2)}/mo at $1`,
      ],
    };
  }
  if (letter === 'REJECT') return { action: 'REJECT', reasons: ['not profitable after measured slippage and fees'] };
  return { action: 'WATCH', reasons: [letter === 'WATCH' ? 'too few trades to grade' : 'grade B: positive, not yet A'] };
}

// ── discovery ──────────────────────────────────────────────────────────────

export const DISCOVERY_RULE = {
  /** Settled positions held to resolution: a wallet that mostly trades out is not graded on its own exits. */
  minHeld: 30,
  /** esports-leaderboard's prediction score (CLV, win rates). */
  minPredictionScore: 3,
  /** A wallet idle this long has stopped, whatever its month was. */
  activeWithinDays: 4,
} as const;

/**
 * A leaderboard row worth grading. There is no esports-share floor (it was
 * 60%, and dropped 23 of 132 on 2026-10-28): candidates are graded on their
 * esports fills only (--scope=esports, what an E-bot copies), and the grade's
 * 30 entries a month decides whether that part is enough.
 */
export function discoverable(r: Record<string, string>, now: number, rule = DISCOVERY_RULE): boolean {
  return (
    Number(r.held_to_resolution) >= rule.minHeld &&
    Number(r.prediction_score) >= rule.minPredictionScore &&
    Date.parse(r.last_active ?? '') >= now - rule.activeWithinDays * 86_400_000
  );
}

// ── naming a new paper bot ─────────────────────────────────────────────────

/** "cs2 78% · other 20% · lol 2%" → "cs2"; "lol 79% · dota2 18%" → "loldota". */
export function disciplineTag(leagueMix: string): string {
  const parts = leagueMix
    .split('·')
    .map((p) => p.trim().match(/^(\S+)\s+(\d+)%$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => ({ name: m[1]!.replace(/^dota2$/, 'dota'), share: Number(m[2]) }))
    .filter((p) => p.name !== 'other' && p.share >= 15)
    .sort((a, b) => b.share - a.share);
  return parts.length ? parts.map((p) => p.name).join('') : 'esports';
}

/**
 * The prefix an automatic bot's label starts with: `m01` for the first review
 * run started by hand that added bots, `a01` for the first scheduled one. Every
 * bot a run adds shares it, and the count moves only when a run adds a bot, so
 * it is one past the highest in use - retired bots included, since their labels
 * stay. .env bots keep the screening generations (`7th-`, `13th-`).
 */
export function runPrefix(kind: 'manual' | 'scheduled', labels: string[]): string {
  const letter = kind === 'manual' ? 'm' : 'a';
  const re = new RegExp(`^${letter}(\\d+)-`);
  const used = labels.map((l) => Number(l.match(re)?.[1] ?? 0));
  return `${letter}${String(Math.max(0, ...used) + 1).padStart(2, '0')}`;
}

/**
 * `m01-cs2-somename-ab12`. A wallet with no Polymarket name has no name part
 * (`m01-cs2-ab12`): Polymarket shows such a wallet as `0x<address>-<ms>`.
 */
export function labelFor(prefix: string, leagueMix: string, name: string, address: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
  const named = slug && !/^0x/i.test(name) ? [slug] : [];
  return [prefix, disciplineTag(leagueMix), ...named, address.slice(2, 6).toLowerCase()].join('-');
}

/** The lowest slot in [first, last] that is neither configured nor carrying history. */
export function lowestFreeSlots(first: number, last: number, taken: Set<number>, n: number): number[] {
  const out: number[] = [];
  for (let id = first; id <= last && out.length < n; id++) if (!taken.has(id)) out.push(id);
  return out;
}

/** A minimal CSV reader: commas, double-quoted fields, "" escapes. */
export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const split = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!;
      if (q) {
        if (c === '"' && line[i + 1] === '"') (cur += '"'), i++;
        else if (c === '"') q = false;
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',') out.push(cur), (cur = '');
      else cur += c;
    }
    out.push(cur);
    return out;
  };
  const [head, ...rest] = lines;
  if (!head) return [];
  const keys = split(head);
  return rest.map((l) => Object.fromEntries(split(l).map((v, i) => [keys[i] ?? String(i), v])));
}
