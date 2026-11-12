'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useState } from 'react';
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
  /** More buttons for the same target (Pause, Remove), on the action row. */
  children?: ReactNode;
}) {
  const router = useRouter();
  const start = ordered(scope ? scope.split('+') : botScope);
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
    if (own?.sizeUsd !== undefined || z !== size) gates.size = z;
    if (own?.maxBuyPrice !== undefined) gates.maxbuy = own.maxBuyPrice;
    if (own?.dailySpendLimitUsd !== undefined) gates.daily = own.dailySpendLimitUsd;
    gates.scope = scopeOut;
    const warning = belowBar.length > 0 ? `\n\nBELOW THE PAPER BAR: ${belowBar.join(', ')}` : '';
    const ask = `${action}: bot ${bot} copies ${label || wallet} with min $${m} / slip ${s}¢ / $${z} a copy on ${scopeOut} only - real money.${warning}\n\nAn admin then confirms it in Telegram. Send the request?`;
    if (!window.confirm(ask)) return;
    setState({ busy: true, note: null, error: false });
    try {
      const res = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'live_set', bot, wallet, label, gates }),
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

  return (
    <div className="gate-form">
      <div className="gate-fields">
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
              const off = !botScope.includes(c.value);
              return (
                <button
                  key={c.value}
                  type="button"
                  className="gate-cat"
                  aria-pressed={gate.cats.includes(c.value)}
                  // Outside the bot's scope the copier never sees the market, so the bot refuses it.
                  disabled={off && !gate.cats.includes(c.value)}
                  title={off ? `bot ${bot} does not copy ${c.value} - set COPY${bot}_SCOPE in .env to add it` : undefined}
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
          disabled={state.busy || unchanged || waiting !== undefined || gate.cats.length === 0}
          title={
            waiting
              ? `request #${waiting.id} is still ${waiting.status} - confirm or reject it in Telegram first`
              : unchanged
                ? 'these are the gates it has now - change one first'
                : undefined
          }
          onClick={send}
        >
          {state.busy ? '…' : action}
        </button>
        {waiting ? (
          <span className="faint">
            #{waiting.id} {waiting.status === 'awaiting' ? 'waiting for Telegram' : 'waiting for the bot'}
          </span>
        ) : null}
        {children}
      </div>
      {state.note ? <span className={state.error ? 'cmd-note down' : 'cmd-note faint'}>{state.note}</span> : null}
    </div>
  );
}
