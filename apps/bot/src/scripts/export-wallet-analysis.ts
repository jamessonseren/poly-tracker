/**
 * Export a screening run to the dashboard's wallet-analysis page.
 *
 * The dashboard deploys from apps/dashboard alone, so it cannot read docs/. This
 * condenses an analyze-targets report (plus any future.news leaderboard CSVs,
 * for names and 30-day figures) into one small JSON the page bundles.
 *
 *   npx tsx src/scripts/export-wallet-analysis.ts \
 *     --screening=../../docs/screening-2026-10-11-pregame.json \
 *     --leaderboard=../../docs/futurenews-2026-10-11-30d.csv,../../docs/futurenews-esports-30d.csv
 *
 * Leaderboards are listed newest first. Only the first supplies rank and 30-day
 * figures - an older board's rank is stale - while later ones fill in names for
 * wallets that have dropped off it.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined =>
  argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const SCREENING = flag('screening');
const LEADERBOARDS = (flag('leaderboard') ?? '').split(',').filter(Boolean);
const OUT = flag('out') ?? join(process.cwd(), '..', 'dashboard', 'data', 'wallet-screening.json');
/** Mirrors analyze-targets: fewer entries than this a month is not a usable target. */
const MIN_ENTRIES_PER_MONTH = 30;

if (!SCREENING) {
  console.error('usage: npx tsx src/scripts/export-wallet-analysis.ts --screening=<report.json> [--leaderboard=a.csv,b.csv] [--out=…]');
  process.exit(1);
}

interface ReportRow {
  minUsd: number;
  entries: number;
  resolved: number;
  perMonth: number;
  winRate: number;
  roi: Record<string, number>;
  ci: [number, number];
  breakeven: number;
  medPrice: number;
  takerShare: number;
  drawdown: number;
  longestLossStreak: number;
  topTradeShare: number;
  monthlyProfit: number;
  firstHalfRoi: number;
  secondHalfRoi: number;
}

interface ReportWallet {
  rows: ReportRow[];
  exits: { soldShare: number; medHoldHours: number };
  leagueMix: string;
  truncated: boolean;
  fills: number;
  spanDays: number;
  firstFillAt?: number;
  lastFillAt?: number;
  defer?: Record<string, { deferred: number; cancelledSlip: number; meanMoveCents: number }>;
}

interface Report {
  generatedAt: string;
  days: number;
  slipCents: number;
  maxBuyPrice?: number;
  pregameOnly?: boolean;
  deferMs?: number;
  maxSlipCents?: number;
  wallets: Record<string, ReportWallet>;
}

interface Leader {
  name: string;
  rank: number;
  source: string;
  pnl30d: number;
  pnl30dPct: number;
  winRatePct: number;
  avgBet: number;
  volume30d: number;
  clv: number | null;
  ageDays: number;
}

/** Split one CSV line, honouring double quotes (names may contain commas). */
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

const leaders = new Map<string, Leader>();
const names = new Map<string, string>();
for (const [i, file] of LEADERBOARDS.entries()) {
  const [head, ...lines] = readFileSync(file, 'utf8').replace(/\r/g, '').split('\n').filter(Boolean);
  const cols = splitCsv(head ?? '');
  const at = (row: string[], name: string): string => row[cols.indexOf(name)] ?? '';
  const source = file.replace(/\\/g, '/').split('/').at(-1) ?? file;
  for (const line of lines) {
    const row = splitCsv(line);
    const address = at(row, 'address').toLowerCase();
    if (!address) continue;
    // future.news shows an unnamed wallet as "<address>-<timestamp>".
    const name = at(row, 'name').replace(/-\d{10,}$/, '');
    if (!names.has(address)) names.set(address, name);
    if (i > 0 || leaders.has(address)) continue;
    const clv = at(row, 'clv');
    leaders.set(address, {
      name,
      rank: Number(at(row, 'rank')),
      source,
      pnl30d: Number(at(row, 'pnl_30d_usd')),
      pnl30dPct: Number(at(row, 'pnl_30d_pct')),
      winRatePct: Number(at(row, 'win_rate_pct')),
      avgBet: Number(at(row, 'avg_bet_usd')),
      volume30d: Number(at(row, 'volume_30d_usd')),
      clv: clv === '' ? null : Number(clv),
      ageDays: Number(at(row, 'wallet_age_days')),
    });
  }
}

const report = JSON.parse(readFileSync(SCREENING, 'utf8')) as Report;

const round = (v: number, dp = 4): number => Number(v.toFixed(dp));

const wallets = Object.entries(report.wallets).map(([address, w]) => {
  const base = w.rows[0];
  // Same choice analyze-targets prints: the most $/month among filters that
  // still clear the entry-rate floor.
  const best = w.rows
    .filter((r) => r.perMonth >= MIN_ENTRIES_PER_MONTH && r.resolved >= 20)
    .sort((a, b) => b.monthlyProfit - a.monthlyProfit)[0];
  const lb = leaders.get(address) ?? null;
  return {
    address,
    name: names.get(address) ?? null,
    leaderboard: lb && {
      rank: lb.rank,
      source: lb.source,
      pnl30d: lb.pnl30d,
      pnl30dPct: lb.pnl30dPct,
      winRatePct: lb.winRatePct,
      avgBet: lb.avgBet,
      volume30d: lb.volume30d,
      clv: lb.clv,
      ageDays: lb.ageDays,
    },
    spanDays: round(w.spanDays, 1),
    firstFillAt: w.firstFillAt ?? 0,
    lastFillAt: w.lastFillAt ?? 0,
    fills: w.fills,
    truncated: w.truncated,
    leagueMix: w.leagueMix,
    soldShare: round(w.exits.soldShare),
    unfiltered: base
      ? {
          perMonth: round(base.perMonth, 1),
          resolved: base.resolved,
          roi1: round(base.roi['1'] ?? 0),
          takerShare: round(base.takerShare),
        }
      : null,
    best: best
      ? {
          minUsd: best.minUsd,
          perMonth: round(best.perMonth, 1),
          resolved: best.resolved,
          winRate: round(best.winRate),
          roi1: round(best.roi['1'] ?? 0),
          roi2: round(best.roi['2'] ?? 0),
          breakeven: round(best.breakeven, 2),
          ci: [round(best.ci[0]), round(best.ci[1])] as [number, number],
          firstHalf: round(best.firstHalfRoi),
          secondHalf: round(best.secondHalfRoi),
          drawdown: round(best.drawdown, 2),
          lossStreak: best.longestLossStreak,
          topTradeShare: round(best.topTradeShare),
          medPrice: round(best.medPrice, 3),
          // Expected profit a month at $1 a copy and the headline slippage.
          monthlyProfit: round((best.roi['1'] ?? 0) * best.perMonth, 2),
        }
      : null,
    // Every amount filter, so a bot can be graded at the MIN_COPY_USD it actually runs.
    rows: w.rows.map((r) => ({
      minUsd: r.minUsd,
      perMonth: round(r.perMonth, 1),
      resolved: r.resolved,
      roi1: round(r.roi['1'] ?? 0),
      ci: [round(r.ci[0]), round(r.ci[1])] as [number, number],
      breakeven: round(r.breakeven, 2),
    })),
    deferSkipShare: w.defer?.['0'] && w.defer['0'].deferred > 0 ? round(w.defer['0'].cancelledSlip / w.defer['0'].deferred) : null,
  };
});

const out = {
  generatedAt: report.generatedAt,
  source: SCREENING.replace(/\\/g, '/').split('/').at(-1),
  model: {
    days: report.days,
    slipCents: report.slipCents,
    maxBuyPrice: report.maxBuyPrice ?? null,
    pregameOnly: report.pregameOnly ?? false,
    deferMs: report.deferMs ?? 0,
    maxSlipCents: report.maxSlipCents ?? null,
  },
  wallets,
};

if (!existsSync(dirname(OUT))) mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(out, null, 1)}\n`);
console.log(`${wallets.length} wallets → ${OUT}`);
