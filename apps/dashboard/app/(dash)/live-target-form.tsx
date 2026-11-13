'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useMemo, useState } from 'react';
import type { Gates } from '@/lib/registry';

/**
 * The categories a target can be copied on. Never "the bot's scope": that
 * follows MARKET_SCOPE, whose `all` also copies politics and crypto, which no
 * grade measures. In the bot's order (MARKET_CATEGORIES), so a + list matches
 * what it echoes back.
 */
const CATS = [
  { value: 'esports', label: 'Esports' },
  { value: 'sports', label: 'Sports' },
  { value: 'weather', label: 'Weather' },
];
const ordered = (cats: string[]): string[] => CATS.map((c) => c.value).filter((v) => cats.includes(v));

/** One live slot Propose can send a wallet into (Pipeline / paper bot page). */
export type LiveInto = {
  bot: number;
  label: string;
  sizeUsd: number;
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
 * Ask for a live target change: add a wallet to a live bot, or change a
 * target's min / slip / copy size / scope. Nothing changes until an admin presses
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
  own,
  scope,
  botScope,
  waiting,
  action,
  belowBar,
  into,
  children,
}: {
  bot: number;
  wallet: string;
  label: string;
  min: number;
  slip: number;
  /** $ per copy as the target runs now (its own size, else the bot's). */
  size: number;
  /** The target's own gates when it is already followed; unset for a new target. */
  own?: Gates;
  /**
   * The categories to copy it on, joined by +: its own scope: when followed,
   * else what its paper twin was graded and run on. '' = start from botScope.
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
  /** More buttons for the same target (Pause, Remove), on the action row. */
  children?: ReactNode;
}) {
  const router = useRouter();
  const destinations = useMemo<LiveInto[]>(
    () =>
      into && into.length > 0
        ? into
        : [{ bot, label: `bot ${bot}`, sizeUsd: size, botScope, waiting }],
    [into, bot, size, botScope, waiting],
  );
  const [destBot, setDestBot] = useState(() =>
    destinations.some((d) => d.bot === bot) ? bot : destinations[0]!.bot,
  );
  const dest = destinations.find((d) => d.bot === destBot) ?? destinations[0]!;
  const start = ordered(scope ? scope.split('+') : dest.botScope);
  const [gate, setGate] = useState({ min: String(min), slip: String(slip), size: String(size), cats: start });
  const [state, setState] = useState<{ busy: boolean; note: string | null; error: boolean }>({ busy: false, note: null, error: false });
  const m = Number(gate.min);
  const s = Number(gate.slip);
  const z = Number(gate.size);
  const scopeOut = gate.cats.join('+');
  // The bot refuses a change to the gates a target already has; say so here
  // instead of letting the request travel to Telegram and back. A target with
  // no scope of its own can always be sent: naming one is a change.
  const unchanged = own !== undefined && own.scope !== undefined && m === min && s === slip && z === size && scopeOut === start.join('+');
  const toggle = (c: string) =>
    setGate({ ...gate, cats: ordered(gate.cats.includes(c) ? gate.cats.filter((x) => x !== c) : [...gate.cats, c]) });

  function pickDest(next: number) {
    const d = destinations.find((x) => x.bot === next);
    if (!d) return;
    setDestBot(next);
    // Fresh destination: size follows that live bot's default; keep min/slip/scope.
    setGate((g) => ({ ...g, size: String(d.sizeUsd), cats: ordered(scope ? scope.split('+') : d.botScope) }));
    setState({ busy: false, note: null, error: false });
  }

  async function send() {
    if (!Number.isFinite(m) || m < 0 || !Number.isFinite(s) || s < 0 || s > 100 || !Number.isFinite(z) || z < 0.1 || z > 100_000) {
      setState({ busy: false, note: 'min must be ≥ 0, slip 0-100 and size $0.10-100,000', error: true });
      return;
    }
    if (gate.cats.length === 0) {
      setState({ busy: false, note: 'pick at least one category to copy it on', error: true });
      return;
    }
    // The approved gates replace the target's whole COPY<N>_TARGET_ line, so
    // its other own fields ride along. Size is sent when the target has its
    // own or it changes; otherwise the target keeps following the bot's size.
    const gates: Record<string, number | string> = { min: m, slip: s };
    if (own?.sizeUsd !== undefined || z !== dest.sizeUsd) gates.size = z;
    if (own?.maxBuyPrice !== undefined) gates.maxbuy = own.maxBuyPrice;
    if (own?.dailySpendLimitUsd !== undefined) gates.daily = own.dailySpendLimitUsd;
    gates.scope = scopeOut;
    const warning = belowBar.length > 0 ? `\n\nBELOW THE PAPER BAR: ${belowBar.join(', ')}` : '';
    const ask = `${action}: bot ${dest.bot} (${dest.label}) copies ${label || wallet} with min $${m} / slip ${s}¢ / $${z} a copy on ${scopeOut} only - real money.${warning}\n\nAn admin then confirms it in Telegram. Send the request?`;
    if (!window.confirm(ask)) return;
    setState({ busy: true, note: null, error: false });
    try {
      const res = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'live_set', bot: dest.bot, wallet, label, gates }),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: number; error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setState({ busy: false, note: `request #${json.id} sent - confirm it in your Telegram DM`, error: false });
      router.refresh();
    } catch (e) {
      setState({ busy: false, note: e instanceof Error ? e.message : String(e), error: true });
    }
  }

  const field = (key: 'min' | 'slip' | 'size', name: string, unit: string, aria: string) => (
    <label className="gate-field">
      <span className="gate-name">{name}</span>
      <span className="gate-box">
        {unit === '$' ? <span className="gate-unit">$</span> : null}
        <input inputMode="decimal" value={gate[key]} onChange={(e) => setGate({ ...gate, [key]: e.target.value })} aria-label={aria} />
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
        <div
          className="gate-field"
          role="group"
          aria-label="markets copied"
          title="Markets copied from this target. A target graded on esports is best kept to esports: its sports trades were never measured."
        >
          <span className="gate-name">Scope{own && own.scope === undefined ? ' · not set' : ''}</span>
          <span className="gate-box gate-cats">
            {CATS.map((c) => {
              const off = !dest.botScope.includes(c.value);
              return (
                <button
                  key={c.value}
                  type="button"
                  className="gate-cat"
                  aria-pressed={gate.cats.includes(c.value)}
                  // Outside the bot's scope the copier never sees the market, so the bot refuses it.
                  disabled={off && !gate.cats.includes(c.value)}
                  title={off ? `bot ${dest.bot} does not copy ${c.value} - set COPY${dest.bot}_SCOPE in .env to add it` : undefined}
                  onClick={() => toggle(c.value)}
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
          disabled={state.busy || unchanged || destWaiting !== undefined || gate.cats.length === 0}
          title={
            destWaiting
              ? `request #${destWaiting.id} is still ${destWaiting.status} - confirm or reject it in Telegram first`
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
