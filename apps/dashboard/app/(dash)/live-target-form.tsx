'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/**
 * Ask for a live target change: add a wallet to a live bot, or change a
 * target's min / slip. Nothing changes until an admin presses Confirm on the
 * Telegram DM the bot sends - this only queues the request.
 */
export function LiveTargetForm({
  bot,
  wallet,
  label,
  min,
  slip,
  action,
  belowBar,
}: {
  bot: number;
  wallet: string;
  label: string;
  min: number;
  slip: number;
  /** Button text: "Propose for live" or "Change gates". */
  action: string;
  /** The paper twin's gaps; asked about before sending. */
  belowBar: string[];
}) {
  const router = useRouter();
  const [gate, setGate] = useState({ min: String(min), slip: String(slip) });
  const [state, setState] = useState<{ busy: boolean; note: string | null; error: boolean }>({ busy: false, note: null, error: false });

  async function send() {
    const m = Number(gate.min);
    const s = Number(gate.slip);
    if (!Number.isFinite(m) || m < 0 || !Number.isFinite(s) || s < 0 || s > 100) {
      setState({ busy: false, note: 'min must be ≥ 0 and slip 0-100', error: true });
      return;
    }
    const warning = belowBar.length > 0 ? `\n\nBELOW THE PAPER BAR: ${belowBar.join(', ')}` : '';
    const ask = `${action}: bot ${bot} copies ${label || wallet} with min $${m} / slip ${s}¢ - real money.${warning}\n\nAn admin then confirms it in Telegram. Send the request?`;
    if (!window.confirm(ask)) return;
    setState({ busy: true, note: null, error: false });
    try {
      const res = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'live_set', bot, wallet, label, gates: { min: m, slip: s } }),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: number; error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setState({ busy: false, note: `request #${json.id} sent - confirm it in your Telegram DM`, error: false });
      router.refresh();
    } catch (e) {
      setState({ busy: false, note: e instanceof Error ? e.message : String(e), error: true });
    }
  }

  return (
    <span className="cmd">
      <label className="gate">
        min $
        <input inputMode="decimal" value={gate.min} onChange={(e) => setGate({ ...gate, min: e.target.value })} aria-label="min copy USD" />
      </label>
      <label className="gate">
        slip
        <input inputMode="decimal" value={gate.slip} onChange={(e) => setGate({ ...gate, slip: e.target.value })} aria-label="max slippage cents" />¢
      </label>
      <button type="button" className="btn" disabled={state.busy} onClick={send}>
        {state.busy ? '…' : action}
      </button>
      {state.note ? <span className={state.error ? 'cmd-note down' : 'cmd-note faint'}>{state.note}</span> : null}
    </span>
  );
}
