/**
 * Queue a command for the bot. Nothing changes here: the command rides the
 * bot's next command poll (seconds) or push (~2 minutes), and the bot
 * validates it like every other registry request.
 *
 *   set_status   pause / resume / retire a PAPER bot (live bots are refused)
 *   set_max_price  an AUTOMATIC paper bot's own max buy price (0.01-1), or
 *                null back to the shared one; a live target's is live_set
 *   set_markets  an AUTOMATIC paper bot's own market filter
 *                (`spreads+totals.under`), or null back to every market
 *   run_review   start the weekly review now, for esports or sports (one per run)
 *   add_candidate  a review candidate becomes a PAPER bot; only the run and the
 *                wallet are sent - the bot takes gates and name from the report
 *   live_stop    every live bot (or one) stops buying - at once, no confirmation
 *   live_remove  a live bot stops copying one target - at once
 *   live_pause   one target stops buying, gates kept - at once
 *   live_set     add a live target or change its gates  } wait for an admin to
 *   live_resume  a stopped live bot (or, with a wallet,  } confirm by Telegram DM
 *                one paused target) buys again          }
 *   live_fav     set a live portfolio's favourite rate (0..13) - at once
 *
 * A live target is a portfolio: one wallet in one category (esports, sports,
 * weather or crypto), so one wallet can be two targets of the same bot. Every live_*
 * request about a target names its `category` - required on live_set, whose
 * scope is that one category; optional on the others for a legacy target that
 * has none.
 *
 * A command sent from a review proposal (Pipeline → Review) also names it in
 * `decision: { review, subject }`; it is recorded (lib/review-decisions.ts) so
 * the proposal's row shows what was done with it.
 *
 * The middleware already demands a session; this re-reads it for the name the
 * command is filed under, and refuses cross-site posts. A user still on the
 * password published in git cannot ask for live_set / live_resume.
 */
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { SESSION_COOKIE, mustChangePassword, readSessionToken } from '@/lib/auth';
import { getCommands, pendingLive, queueCommand } from '@/lib/commands';
import { asPortfolioCategory, PORTFOLIO_CATEGORIES, type PortfolioCategory } from '@/lib/portfolio-key';
import { patchLiveFav } from '@/lib/registry';
import { decisionFor, recordDecision, REVIEW_ID as DECISION_REVIEW, SUBJECT_KEY } from '@/lib/review-decisions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STATUSES = ['active', 'paused', 'retired'];
const isLive = (bot: number): boolean => bot >= 100 && bot <= 110;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const LABEL = /^[a-z0-9][a-z0-9-]{2,47}$/;
/** The COPY<N>_TARGET_ fields; the bot checks the ranges again. */
const GATES = ['min', 'slip', 'size', 'maxbuy', 'daily'];
/**
 * The one gate that is not a number: the category copied from the target. One
 * only since 2026-11-16 - a wallet strong at two categories is two portfolios,
 * each graded and gated apart (the user's decision).
 */
const SCOPE = new RegExp(`^(${PORTFOLIO_CATEGORIES.join('|')})$`);
const CATEGORY_LIST = PORTFOLIO_CATEGORIES.join(', ');
/** The portfolio's order type (`mode:`): dollars at market, or a limit order in shares. */
const MODE = /^(usd|share)$/;
/** The portfolio's sell mode (`exit:`): hold, mirror sells, flip, or rest a 99.9c sell. */
const EXIT = /^(manual|auto|flip|sell999)$/;
/**
 * The portfolio's market filter (`markets:`, the bot's market-filter.ts):
 * Gamma sportsMarketType names joined by +, each optionally .under / .over.
 * Empty = every market. The bot parses it again.
 */
const MARKETS = /^[a-z][a-z0-9_]{1,40}(?:\.(?:under|over))?(?:\+[a-z][a-z0-9_]{1,40}(?:\.(?:under|over))?)*$/;
/**
 * The portfolio's entry timing (`timing:`, the bot's entry-timing.ts): any
 * time, pre-game only, or in-play only - judged by the target's fill.
 */
const TIMING = /^(any|pregame|inplay)$/;
/**
 * The portfolio's league filter (`leagues:`, the bot's league-filter.ts): event
 * slug prefixes joined by +, e.g. itf or itf+wta. Empty = every league.
 */
const LEAGUES = /^[a-z][a-z0-9]{1,15}(?:\+[a-z][a-z0-9]{1,15})*$/;
/** What a review run grades - one category per run. */
const REVIEW_CATEGORIES = ['esports', 'sports'];
/** Open commands at once - a stuck bot should not collect an unbounded backlog. */
const MAX_OPEN = 30;

/** 2026-11-02 (scheduled) or 2026-11-02_1435 (manual), then _sports for a sports run, as the bot names its reports. */
const REVIEW_ID = /^\d{4}-\d{2}-\d{2}(?:_\d{4})?(?:_sports)?$/;

/** Operator fav: 0, 0.5…5 stars (levels 0..10) then big★1–3 (11..13). */
const FAV_MAX = 13;

type Body = {
  kind?: unknown;
  bot?: unknown;
  status?: unknown;
  wallet?: unknown;
  label?: unknown;
  gates?: unknown;
  review?: unknown;
  category?: unknown;
  fav?: unknown;
  decision?: unknown;
  maxBuyPrice?: unknown;
  markets?: unknown;
};
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** A live portfolio's category: the value, null when none was sent, false when it is not one. */
function targetCategory(v: unknown): PortfolioCategory | null | false {
  if (v === undefined || v === null || v === '') return null;
  return asPortfolioCategory(v) ?? false;
}

export async function POST(req: Request): Promise<NextResponse> {
  const jar = await cookies();
  const session = await readSessionToken(jar.get(SESSION_COOKIE)?.value);
  if (!session) return bad('not signed in', 401);

  // A form on another site cannot carry the session (sameSite=lax), but a
  // same-origin check is cheap and states the rule outright.
  const origin = req.headers.get('origin');
  const host = req.headers.get('host');
  if (origin && host && new URL(origin).host !== host) return bad('cross-site request refused', 403);

  const body = (await req.json().catch(() => null)) as Body | null;
  if (!body || typeof body.kind !== 'string') return bad('kind required');
  const reason = `from the dashboard by ${session.username}`;
  // The review proposal this answers, if any - checked before anything is queued.
  let answers: { review: string; subject: string } | null = null;
  if (body.decision !== undefined && body.decision !== null) {
    const d = body.decision as { review?: unknown; subject?: unknown };
    if (typeof d.review !== 'string' || !DECISION_REVIEW.test(d.review) || typeof d.subject !== 'string' || !SUBJECT_KEY.test(d.subject)) {
      return bad('decision must name a review run and one of its proposals');
    }
    // Paper proposals are applied by the review itself; only a live action answers one here.
    if (!decisionFor(body.kind)) return bad('only Regate, Pause and Remove answer a review proposal');
    answers = { review: d.review, subject: d.subject };
  }
  const bot = Number(body.bot);

  let payload: Record<string, unknown>;
  switch (body.kind) {
    case 'set_status':
      if (!Number.isInteger(bot) || bot < 1) return bad('bot must be a slot number');
      if (isLive(bot)) return bad('live bots change only through approval');
      if (typeof body.status !== 'string' || !STATUSES.includes(body.status)) return bad(`status must be one of ${STATUSES.join(', ')}`);
      payload = { bot, status: body.status, reason };
      break;
    case 'set_max_price': {
      // Automatic bots only (1000+): .env bots set COPY<N>_MAX_BUY_PRICE; the bot checks again.
      if (!Number.isInteger(bot) || bot < 1000) return bad('bot must be an automatic bot (1000+)');
      const price = body.maxBuyPrice;
      if (price !== null && (typeof price !== 'number' || !Number.isFinite(price) || price < 0.01 || price > 1)) {
        return bad('maxBuyPrice must be 0.01-1, or null for the shared one');
      }
      payload = { bot, maxBuyPrice: price === null ? null : Math.round(price * 100) / 100, reason };
      break;
    }
    case 'set_markets': {
      // Automatic bots only (1000+): .env bots set COPY<N>_MARKETS; the bot checks again.
      if (!Number.isInteger(bot) || bot < 1000) return bad('bot must be an automatic bot (1000+)');
      const m = body.markets === null || body.markets === undefined ? '' : body.markets;
      if (typeof m !== 'string') return bad('markets must be text such as spreads+totals.under, or null for every market');
      const v = m.trim().toLowerCase();
      if (v && !MARKETS.test(v)) return bad('markets must be market types joined by + (e.g. spreads+totals.under)');
      payload = { bot, markets: v || null, reason };
      break;
    }
    case 'run_review': {
      const category = body.category ?? 'esports';
      if (typeof category !== 'string' || !REVIEW_CATEGORIES.includes(category)) {
        return bad(`category must be one of ${REVIEW_CATEGORIES.join(', ')}`);
      }
      payload = { category, reason };
      break;
    }
    case 'add_candidate': {
      const wallet = typeof body.wallet === 'string' ? body.wallet.toLowerCase() : '';
      if (!ADDRESS.test(wallet)) return bad('wallet must be a 0x address');
      if (typeof body.review !== 'string' || !REVIEW_ID.test(body.review)) return bad('review must be a run id such as 2026-11-02_1435');
      payload = { review: body.review, wallet, reason };
      break;
    }
    case 'live_stop':
      if (body.bot !== undefined && !isLive(bot)) return bad('bot must be a live slot (100-110)');
      payload = body.bot === undefined ? { reason } : { bot, reason };
      break;
    case 'live_fav': {
      if (!isLive(bot)) return bad('bot must be a live slot (100-110)');
      const wallet = typeof body.wallet === 'string' ? body.wallet.toLowerCase() : '';
      if (!ADDRESS.test(wallet)) return bad('wallet must be a 0x address');
      const fav = Number(body.fav);
      if (!Number.isInteger(fav) || fav < 0 || fav > FAV_MAX) {
        return bad(`fav must be an integer 0-${FAV_MAX} (0…5 stars, then big★1–3)`);
      }
      const category = targetCategory(body.category);
      if (category === false) return bad(`category must be one of ${CATEGORY_LIST}`);
      payload = category ? { bot, wallet, category, fav, reason } : { bot, wallet, fav, reason };
      break;
    }
    case 'live_remove':
    case 'live_pause':
    case 'live_set':
    case 'live_resume': {
      if (!isLive(bot)) return bad('bot must be a live slot (100-110)');
      if (body.kind === 'live_resume' && (body.wallet === undefined || body.wallet === null || body.wallet === '')) {
        payload = { bot, reason };
        break;
      }
      const wallet = typeof body.wallet === 'string' ? body.wallet.toLowerCase() : '';
      if (!ADDRESS.test(wallet)) return bad('wallet must be a 0x address');
      const category = targetCategory(body.category);
      if (category === false) return bad(`category must be one of ${CATEGORY_LIST}`);
      if (body.kind === 'live_remove' || body.kind === 'live_pause' || body.kind === 'live_resume') {
        // No category = a legacy target (one per wallet); the bot refuses it where the wallet has two.
        payload = category ? { bot, wallet, category, reason } : { bot, wallet, reason };
        break;
      }
      // live_set: which portfolio it adds or changes - always named.
      if (!category) return bad(`category required: the portfolio (${CATEGORY_LIST}) this target is copied on`);
      const label = typeof body.label === 'string' ? body.label.toLowerCase() : '';
      if (label && !LABEL.test(label)) return bad('label must be 3-48 of a-z, 0-9 and -');
      const raw = body.gates && typeof body.gates === 'object' && !Array.isArray(body.gates) ? (body.gates as Record<string, unknown>) : null;
      if (!raw) return bad('gates required, e.g. {"min": 100, "slip": 2}');
      const gates: Record<string, number | string> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (k === 'scope') {
          if (typeof v !== 'string' || !SCOPE.test(v)) return bad(`scope must be one category: ${CATEGORY_LIST}`);
          gates.scope = v;
          continue;
        }
        if (k === 'mode') {
          if (typeof v !== 'string' || !MODE.test(v)) return bad('mode must be usd or share');
          gates.mode = v;
          continue;
        }
        if (k === 'exit') {
          if (typeof v !== 'string' || !EXIT.test(v)) return bad('exit must be manual, auto, flip or sell999');
          gates.exit = v;
          continue;
        }
        if (k === 'markets') {
          // Left out or empty = every market: live_set sends the whole gate set.
          if (v === null || v === '') continue;
          if (typeof v !== 'string' || !MARKETS.test(v.trim().toLowerCase())) {
            return bad('markets must be market types joined by + (e.g. spreads+totals.under)');
          }
          gates.markets = v.trim().toLowerCase();
          continue;
        }
        if (k === 'timing') {
          // Left out or empty = the bot's timing (usually any time).
          if (v === null || v === '') continue;
          if (typeof v !== 'string' || !TIMING.test(v)) return bad('timing must be any, pregame or inplay');
          gates.timing = v;
          continue;
        }
        if (k === 'leagues') {
          // Left out or empty = every league: live_set sends the whole gate set.
          if (v === null || v === '') continue;
          const lg = typeof v === 'string' ? v.replace(/\s+/g, '').toLowerCase() : '';
          if (!LEAGUES.test(lg)) return bad('leagues must be event slug prefixes joined by + (e.g. itf or itf+wta)');
          gates.leagues = lg;
          continue;
        }
        if (!GATES.includes(k)) return bad(`unknown gate "${k}"`);
        if (typeof v !== 'number' || !Number.isFinite(v)) return bad(`${k} must be a number`);
        gates[k] = v;
      }
      if (gates.min === undefined || gates.slip === undefined) return bad('gates need at least min and slip');
      // Always named: a target left on the bot's scope follows MARKET_SCOPE,
      // and `all` there also copies politics, which no grade measures. The
      // named category is the portfolio's - the bot refuses any other.
      if (gates.scope === undefined) gates.scope = category;
      if (gates.scope !== category) return bad(`scope ${String(gates.scope)} is not this portfolio's category (${category})`);
      payload = { bot, wallet, category, label, gates, reason };
      break;
    }
    default:
      return bad(`unknown command "${body.kind}"`);
  }

  // Adding real money waits for a Telegram confirmation anyway; a user still
  // on the password published in git does not get to ask.
  if ((body.kind === 'live_set' || body.kind === 'live_resume') && (await mustChangePassword(session.username))) {
    return bad('change the default password first (Account, top right) - live requests are refused until then', 403);
  }

  const open = (await getCommands(200)).filter((c) => c.status === 'queued' || c.status === 'delivered');
  if (open.length >= MAX_OPEN) return bad(`${open.length} commands are still waiting for the bot - is it running?`, 429);
  if (body.kind === 'run_review' && open.some((c) => c.kind === 'run_review')) return bad('a review request is already waiting for the bot', 409);
  if (body.kind === 'live_set' || body.kind === 'live_resume') {
    const twin = pendingLive(
      await getCommands(200),
      Number(payload.bot),
      String(payload.wallet ?? ''),
      typeof payload.category === 'string' ? payload.category : null,
    );
    if (twin) return bad(`request #${twin.id} for this ${payload.wallet ? 'target' : 'bot'} is still waiting (${twin.status}) - confirm or reject it in Telegram first`, 409);
  }

  const id = await queueCommand(session.username, body.kind, payload);
  const decided = decisionFor(body.kind);
  if (answers && decided) await recordDecision(answers.review, answers.subject, decided, session.username, id);
  // Fav is display-only: patch the cached registry so −/+ shows at once, while
  // the bot still applies the durable row on its next command poll (~15s).
  if (body.kind === 'live_fav') {
    await patchLiveFav(Number(payload.bot), String(payload.wallet), asPortfolioCategory(payload.category), Number(payload.fav));
  }
  return NextResponse.json({ ok: true, id });
}
