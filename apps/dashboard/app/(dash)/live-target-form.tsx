'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useMemo, useState } from 'react';
import { marketsSummary, marketsText, TIMINGS, timingName } from '@/lib/markets';
import { asPortfolioCategory, PORTFOLIO_CATEGORIES, type PortfolioCategory } from '@/lib/portfolio-key';
import type { Gates } from '@/lib/registry';
import { MARKETS_RE } from './markets-form';
import { MarketsPicker } from './markets-picker';

/**
 * The category a target is copied on - exactly one. A live target is a
 * portfolio: one wallet in one category, with its own gates and paper twin, so
 * a wallet strong at esports and sports is two portfolios rather than one
 * target on both (the user's decision, 2026-11-16). Never "the bot's scope":
 * that follows MARKET_SCOPE, whose `all` also copies politics, which no grade
 * measures. Crypto is its own category (live slots 104 and 105).
 */
const CAT_LABEL: Record<PortfolioCategory, string> = {
  esports: 'Esports',
  sports: 'Sports',
  weather: 'Weather',
  crypto: 'Crypto',
};
const CATS = PORTFOLIO_CATEGORIES.map((value) => ({ value, label: CAT_LABEL[value] }));
const isCat = (v: string | null | undefined): v is PortfolioCategory => asPortfolioCategory(v) !== null;

/** A league filter (`leagues:`, the bot's league-filter.ts): event slug prefixes joined by +. */
const LEAGUES_RE = /^[a-z][a-z0-9]{1,15}(?:\+[a-z][a-z0-9]{1,15})*$/;

/**
 * A portfolio's order type (`mode:` on its line): `usd` buys Size in dollars
 * with a market order; `share` posts a limit order for at least the market's
 * minimum shares (so it can cost more than Size). '' = the bot's
 * COPY<N>_SIZE_MODE. Per portfolio since 2026-11-18 (slot 102 mixes them).
 */
const MODES = [
  { value: 'usd', label: 'USD' },
  { value: 'share', label: 'Share' },
];

/**
 * A portfolio's sell mode (`exit:` on its line). '' = the bot's
 * COPY<N>_EXIT_MODE. `sell999` rests a 99.9c limit sell on each position once
 * the market allows it (tick 0.001, past 96c), so a won market's cash comes back
 * before it resolves (2026-11-18).
 */
export const EXITS = [
  { value: 'manual', label: 'Hold (manual)' },
  { value: 'auto', label: 'Mirror sells (auto)' },
  { value: 'flip', label: 'Flip' },
  { value: 'sell999', label: 'Sell at 99.9¢' },
];
export const exitName = (v: string | undefined): string => EXITS.find((x) => x.value === v)?.label ?? (v || 'manual');

/** One live slot Propose can send a wallet into (Pipeline / paper bot page). */
export type LiveInto = {
  bot: number;
  label: string;
  sizeUsd: number;
  /** The bot's COPY<N>_SIZE_MODE; absent from bots older than 2026-11-18 (= usd). */
  sizeMode?: string;
  /** The bot's COPY<N>_EXIT_MODE; absent from bots older than 2026-11-18 (= manual). */
  exitMode?: string;
  botScope: string[];
  waiting?: { id: number; status: string };
};

/**
 * The form for a wallet whose paper twin is still short of the promotion bar,
 * folded away so it is opened on purpose. The bar only warns (bot
 * copy/promotion.ts); on 2026-11-06 the user added jizzbucket57 and 7d3b at 25
 * of 30 closed trades by editing .env, and asked for this instead. The confirm
 * here and the Telegram DM both say BELOW THE PAPER BAR with what is missing.
 */
export function ProposeAnyway(props: Parameters<typeof LiveTargetForm>[0]) {
  return (
    <details className="propose-anyway">
      <summary className="faint">Propose anyway</summary>
      <LiveTargetForm {...props} />
    </details>
  );
}

/**
 * Ask for a live target change: add a portfolio (a wallet in one category) to a
 * live bot, or change a portfolio's min / slip / copy size. Nothing changes until an admin presses
 * Confirm on the Telegram DM the bot sends - this only queues the request.
 * With two+ live bots, `into` lists them and the form picks one (default: the
 * `bot` prop, usually the enabled slot — never hard-coded to liveBots[0]).
 */
export function LiveTargetForm({
  bot,
  wallet,
  label,
  min,
  slip,
  size,
  botMode,
  botExit,
  own,
  category,
  scope,
  botScope,
  waiting,
  action,
  belowBar,
  into,
  twinMarkets,
  botMarkets,
  twinTiming,
  botTiming,
  twinLeagues,
  botLeagues,
  children,
}: {
  bot: number;
  wallet: string;
  label: string;
  min: number;
  slip: number;
  /** $ per copy as the target runs now (its own size, else the bot's). */
  size: number;
  /** The bot's order type (COPY<N>_SIZE_MODE), shown as the blank choice; unset = usd. */
  botMode?: string;
  /** The bot's sell mode (COPY<N>_EXIT_MODE), shown as the blank choice; unset = manual. */
  botExit?: string;
  /** The target's own gates when it is already followed; unset for a new target. */
  own?: Gates;
  /**
   * The portfolio's category when it is already followed with one: fixed here,
   * since another category is another portfolio (propose that one from its own
   * paper twin). Unset for a new target, or a legacy target that has none.
   */
  category?: string | null;
  /**
   * The category to start from: what its paper twin was graded and run on (or a
   * legacy target's own scope:). '' = the bot's, when it copies just one.
   */
  scope: string;
  /** The categories the live bot copies; a target's scope only narrows it. */
  botScope: string[];
  /** A request for this target still in flight (queued, or waiting for Telegram). */
  waiting?: { id: number; status: string };
  /** Button text: "Propose for live" or "Change gates". */
  action: string;
  /** The paper twin's gaps; asked about before sending. */
  belowBar: string[];
  /**
   * Live slots this wallet can be proposed into. One entry = no picker (gates
   * change on a bot that already follows it). Several = choose which live bot.
   */
  into?: LiveInto[];
  /**
   * The paper twin's own market filter, the start for a new portfolio: a
   * confirmed live_set copies the live filter onto the twin (none clears it),
   * so proposing a filtered twin without it would undo the twin's filter.
   */
  twinMarkets?: string | null;
  /** The live bot's COPY<N>_MARKETS, shown as the blank choice; '' = every market. */
  botMarkets?: string;
  /** The paper twin's entry timing (any / pregame / inplay), the start for a new portfolio. */
  twinTiming?: string;
  /** The live bot's entry timing (PREGAME_ONLY / INPLAY_ONLY, else any), shown as the blank choice. */
  botTiming?: string;
  /** The paper twin's league filter (`itf`), the start for a new portfolio; ''/unset = every league. */
  twinLeagues?: string;
  /** The live bot's COPY<N>_LEAGUES, shown as the blank choice; ''/unset = every league. */
  botLeagues?: string;
  /** More buttons for the same target (Pause, Remove), on the action row. */
  children?: ReactNode;
}) {
  const router = useRouter();
  const destinations = useMemo<LiveInto[]>(
    () =>
      into && into.length > 0
        ? into
        : [{ bot, label: `bot ${bot}`, sizeUsd: size, sizeMode: botMode, exitMode: botExit, botScope, waiting }],
    [into, bot, size, botMode, botExit, botScope, waiting],
  );
  const [destBot, setDestBot] = useState(() =>
    destinations.some((d) => d.bot === bot) ? bot : destinations[0]!.bot,
  );
  const dest = destinations.find((d) => d.bot === destBot) ?? destinations[0]!;
  const locked = isCat(category);
  const startFor = (d: LiveInto): string => {
    if (isCat(category)) return category;
    const first = scope.split('+').find(isCat);
    if (first) return first;
    return d.botScope.length === 1 && isCat(d.botScope[0]) ? d.botScope[0] : '';
  };
  const start = startFor(dest);
  // Max price in cents; blank = the bot's MAX_BUY_PRICE. Its own field since
  // 2026-11-17: d37d's 49c buys on markets that settle 50/50 were copied at
  // 50-51c plus the fee, each a small loss; a 49c cap skips them.
  const ownMaxBuy = own?.maxBuyPrice !== undefined ? String(Math.round(own.maxBuyPrice * 100)) : '';
  const ownMode = own?.sizeMode ?? '';
  const ownExit = own?.exitMode ?? '';
  // Market filter (`markets:`, e.g. spreads+totals.under); blank = the bot's, else every market (2026-11-19).
  const ownMarkets = own ? marketsText(own.markets) : (twinMarkets ?? '');
  // Entry timing (`timing:`, entry-timing.ts); blank = the bot's (2026-11-20). A new
  // portfolio starts from its twin's, as the markets do: Confirm copies it back.
  const ownTiming = own ? (own.timing ?? '') : twinTiming && twinTiming !== 'any' ? twinTiming : '';
  // League filter (`leagues:`, league-filter.ts: event slug prefixes, e.g. itf); blank = the
  // bot's, else every league (2026-11-21). A new portfolio starts from its twin's.
  const ownLeagues = own ? (own.leagues?.join('+') ?? '') : (twinLeagues ?? '');
  const [gate, setGate] = useState({
    min: String(min),
    slip: String(slip),
    size: String(size),
    maxbuy: ownMaxBuy,
    mode: ownMode,
    exit: ownExit,
    markets: ownMarkets,
    timing: ownTiming,
    leagues: ownLeagues,
    cat: start,
  });
  const mk = gate.markets.trim().toLowerCase();
  // Spaces and commas read as +, so "itf, wta" works; the bot sorts and checks it again.
  const lg = gate.leagues
    .toLowerCase()
    .split(/[\s,+]+/)
    .filter(Boolean)
    .join('+');
  const destMode = dest.sizeMode ?? 'usd';
  const destExit = dest.exitMode ?? 'manual';
  const [state, setState] = useState<{ busy: boolean; note: string | null; error: boolean }>({ busy: false, note: null, error: false });
  const m = Number(gate.min);
  const s = Number(gate.slip);
  const z = Number(gate.size);
  const mb = gate.maxbuy.trim() === '' ? null : Number(gate.maxbuy);
  // The bot refuses a change to the gates a target already has; say so here
  // instead of letting the request travel to Telegram and back. A legacy target
  // (no category) can always be sent: naming one is a change.
  const unchanged = own !== undefined && locked && m === min && s === slip && z === size && gate.maxbuy.trim() === ownMaxBuy && gate.mode === ownMode && gate.exit === ownExit && mk === marketsText(own?.markets) && gate.timing === ownTiming && lg === ownLeagues;

  function pickDest(next: number) {
    const d = destinations.find((x) => x.bot === next);
    if (!d) return;
    setDestBot(next);
    // Fresh destination: size follows that live bot's default; keep min/slip/category.
    setGate((g) => ({ ...g, size: String(d.sizeUsd), cat: g.cat && d.botScope.includes(g.cat) ? g.cat : startFor(d) }));
    setState({ busy: false, note: null, error: false });
  }

  async function send() {
    if (!Number.isFinite(m) || m < 0 || !Number.isFinite(s) || s < 0 || s > 100 || !Number.isFinite(z) || z < 0.1 || z > 100_000) {
      setState({ busy: false, note: 'min must be ≥ 0, slip 0-100 and size $0.10-100,000', error: true });
      return;
    }
    if (mb !== null && (!Number.isFinite(mb) || mb < 1 || mb > 100)) {
      setState({ busy: false, note: "max price must be 1-100¢, or blank for the bot's", error: true });
      return;
    }
    if (!isCat(gate.cat)) {
      setState({ busy: false, note: 'pick the category to copy it on', error: true });
      return;
    }
    if (mk && !MARKETS_RE.test(mk)) {
      setState({ busy: false, note: "markets: market types joined by +, e.g. spreads+totals.under - or blank for the bot's", error: true });
      return;
    }
    if (lg && !LEAGUES_RE.test(lg)) {
      setState({ busy: false, note: "leagues: event slug prefixes, e.g. itf or itf+wta - or blank for the bot's", error: true });
      return;
    }
    // The approved gates replace the target's whole COPY<N>_TARGET_ line, so
    // its other own fields ride along. Size is sent when the target has its
    // own or it changes; otherwise the target keeps following the bot's size.
    const gates: Record<string, number | string> = { min: m, slip: s };
    if (own?.sizeUsd !== undefined || z !== dest.sizeUsd) gates.size = z;
    // Blank leaves it out, so the target follows the bot's cap (and drops one it had).
    if (mb !== null) gates.maxbuy = Math.round(mb) / 100;
    if (own?.dailySpendLimitUsd !== undefined) gates.daily = own.dailySpendLimitUsd;
    // Blank leaves it out, so the portfolio follows the bot's order type.
    if (gate.mode) gates.mode = gate.mode;
    // Blank leaves it out, so the portfolio follows the bot's sell mode.
    if (gate.exit) gates.exit = gate.exit;
    // Blank leaves it out, so the portfolio copies the bot's markets (usually every one).
    if (mk) gates.markets = mk;
    // Blank leaves it out, so the portfolio follows the bot's timing (usually any time).
    if (gate.timing) gates.timing = gate.timing;
    // Blank leaves it out, so the portfolio copies the bot's leagues (usually every one).
    if (lg) gates.leagues = lg;
    // The portfolio's one category, and its scope: the bot refuses a mismatch.
    gates.scope = gate.cat;
    const warning = belowBar.length > 0 ? `\n\nBELOW THE PAPER BAR: ${belowBar.join(', ')}` : '';
    const cap = mb !== null ? ` / max price ${Math.round(mb)}¢` : '';
    const mode = gate.mode || destMode;
    const how = mode === 'share' ? `limit orders of at least the market's minimum shares (~$${z}, can be more)` : `$${z} market orders`;
    const exit = gate.exit || destExit;
    const sells =
      exit === 'sell999'
        ? ', each position offered at 99.9¢ once the market allows it'
        : exit === 'manual'
          ? ', held to resolution'
          : `, sell mode ${exit}`;
    const kinds = mk || botMarkets || '';
    const where = kinds ? `on ${gate.cat} markets of type ${marketsSummary(kinds)} only` : `on ${gate.cat} markets only`;
    const when = gate.timing || botTiming || 'any';
    const timed = when === 'inplay' ? ', in-play buys only (their fill after kickoff)' : when === 'pregame' ? ', pre-game buys only' : '';
    const leagues = lg || botLeagues || '';
    const inLeagues = leagues ? `, ${leagues.toUpperCase().split('+').join(' / ')} events only` : '';
    const ask = `${action}: bot ${dest.bot} (${dest.label}) copies ${label || wallet} as its ${gate.cat} portfolio with min $${m} / slip ${s}¢ / ${how}${cap}${sells}${timed}, ${where}${inLeagues} - real money.${warning}\n\nAn admin then confirms it in Telegram. Send the request?`;
    if (!window.confirm(ask)) return;
    setState({ busy: true, note: null, error: false });
    try {
      const res = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'live_set', bot: dest.bot, wallet, category: gate.cat, label, gates }),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: number; error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setState({ busy: false, note: `request #${json.id} sent - confirm it in your Telegram DM`, error: false });
      router.refresh();
    } catch (e) {
      setState({ busy: false, note: e instanceof Error ? e.message : String(e), error: true });
    }
  }

  const field = (key: 'min' | 'slip' | 'size' | 'maxbuy', name: string, unit: string, aria: string, placeholder?: string) => (
    <label className="gate-field">
      <span className="gate-name">{name}</span>
      <span className="gate-box">
        {unit === '$' ? <span className="gate-unit">$</span> : null}
        <input
          inputMode="decimal"
          value={gate[key]}
          placeholder={placeholder}
          onChange={(e) => setGate({ ...gate, [key]: e.target.value })}
          aria-label={aria}
        />
        {unit === '¢' ? <span className="gate-unit">¢</span> : null}
      </span>
    </label>
  );

  const destWaiting = dest.waiting;
  const pick = destinations.length > 1;

  return (
    <div className="gate-form">
      <div className="gate-fields">
        {pick ? (
          <label className="gate-field">
            <span className="gate-name">Live bot</span>
            <span className="gate-box gate-select">
              <select
                aria-label="live bot to propose into"
                value={dest.bot}
                onChange={(e) => pickDest(Number(e.target.value))}
              >
                {destinations.map((d) => (
                  <option key={d.bot} value={d.bot}>
                    {d.bot} · {d.label}
                  </option>
                ))}
              </select>
            </span>
          </label>
        ) : null}
        {field('min', 'Min copy', '$', 'min copy USD')}
        {field('slip', 'Slippage', '¢', 'max slippage cents')}
        {field('size', 'Size', '$', 'USD per copy')}
        {field('maxbuy', 'Max price', '¢', "max buy price in cents, blank for the bot's", 'bot')}
        <label
          className="gate-field"
          title="USD: buy Size in dollars with a market order. Share: a limit order for at least the market's minimum shares, so a copy can cost more than Size."
        >
          <span className="gate-name">Mode</span>
          <span className="gate-box gate-select">
            <select aria-label="order type for this portfolio" value={gate.mode} onChange={(e) => setGate({ ...gate, mode: e.target.value })}>
              <option value="">bot ({destMode})</option>
              {MODES.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.label}
                </option>
              ))}
            </select>
          </span>
        </label>
        <label
          className="gate-field"
          title="How its positions are left. Hold: to resolution. Mirror: sell when the target sells. Flip: sell the old side when the target switches sides. Sell at 99.9¢: a limit sell rests at 99.9¢ once the market's tick allows it (past 96¢), freeing a won position's cash before the market resolves. It needs at least the market's minimum shares (usually 5), so it suits Share mode."
        >
          <span className="gate-name">Sell mode</span>
          <span className="gate-box gate-select">
            <select aria-label="sell mode for this portfolio" value={gate.exit} onChange={(e) => setGate({ ...gate, exit: e.target.value })}>
              <option value="">bot ({exitName(destExit)})</option>
              {EXITS.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.label}
                </option>
              ))}
            </select>
          </span>
        </label>
        <div
          className="gate-field"
          title="Market types copied from this portfolio, ticked from the list (Under / Over picks one side of a total). None ticked = the bot's, usually every market. The paper twin takes the same filter on Confirm."
        >
          <span className="gate-name">Markets</span>
          <MarketsPicker
            value={gate.markets}
            onChange={(markets) => setGate({ ...gate, markets })}
            emptyLabel={botMarkets ? `bot (${marketsSummary(botMarkets)})` : 'All markets'}
            ariaLabel="market types copied from this portfolio"
          />
        </div>
        <label
          className="gate-field"
          title="When its buys are copied, judged by the target's fill: any time, only before kickoff, or only once the game is under way (in-play also skips markets with no kickoff). The paper twin takes the same timing on Confirm."
        >
          <span className="gate-name">Timing</span>
          <span className="gate-box gate-select">
            <select aria-label="entry timing for this portfolio" value={gate.timing} onChange={(e) => setGate({ ...gate, timing: e.target.value })}>
              <option value="">bot ({timingName(botTiming)})</option>
              {TIMINGS.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.label}
                </option>
              ))}
            </select>
          </span>
        </label>
        <label
          className="gate-field"
          title="Leagues copied from this portfolio, by the event's slug prefix: itf, atp, wta, nba, cs2, dota2, ... joined by + (e.g. itf+wta). Blank = the bot's, usually every league. The paper twin takes the same leagues on Confirm."
        >
          <span className="gate-name">Leagues</span>
          <span className="gate-box">
            <input
              value={gate.leagues}
              placeholder={botLeagues ? `bot (${botLeagues})` : 'all'}
              onChange={(e) => setGate({ ...gate, leagues: e.target.value })}
              aria-label="leagues copied from this portfolio, e.g. itf"
            />
          </span>
        </label>
        <div
          className="gate-field"
          role="radiogroup"
          aria-label="portfolio category"
          title={
            locked
              ? `This is the wallet's ${category} portfolio. Its other categories are separate portfolios, proposed from their own paper twin.`
              : 'The one category copied from this wallet. A wallet graded on esports and on sports is two portfolios, each proposed from its own paper twin.'
          }
        >
          <span className="gate-name">Portfolio{own && !locked ? ' · not set' : ''}</span>
          <span className="gate-box gate-cats">
            {CATS.map((c) => {
              const off = !dest.botScope.includes(c.value);
              const on = gate.cat === c.value;
              return (
                <button
                  key={c.value}
                  type="button"
                  role="radio"
                  className="gate-cat"
                  aria-checked={on}
                  aria-pressed={on}
                  // Outside the bot's scope the copier never sees the market, so the bot refuses it;
                  // an existing portfolio keeps its category.
                  disabled={(locked && !on) || (off && !on)}
                  title={off ? `bot ${dest.bot} does not copy ${c.value} - set COPY${dest.bot}_SCOPE in .env to add it` : undefined}
                  onClick={() => setGate({ ...gate, cat: c.value })}
                >
                  {c.label}
                </button>
              );
            })}
          </span>
        </div>
      </div>
      <div className="gate-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={state.busy || unchanged || destWaiting !== undefined || !isCat(gate.cat)}
          title={
            destWaiting
              ? `request #${destWaiting.id} is still ${destWaiting.status} - confirm or reject it in Telegram first`
              : !isCat(gate.cat)
                ? 'pick a category this bot copies'
                : unchanged
                  ? 'these are the gates it has now - change one first'
                  : undefined
          }
          onClick={send}
        >
          {state.busy ? '…' : pick ? `${action} → ${dest.label}` : action}
        </button>
        {destWaiting ? (
          <span className="faint">
            #{destWaiting.id} {destWaiting.status === 'awaiting' ? 'waiting for Telegram' : 'waiting for the bot'}
          </span>
        ) : null}
        {children}
      </div>
      {state.note ? <span className={state.error ? 'cmd-note down' : 'cmd-note faint'}>{state.note}</span> : null}
    </div>
  );
}
