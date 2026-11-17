'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/**
 * An automatic paper bot's own max buy price (set_max_price), in cents; blank
 * = the shared COPY_MAX_BUY_PRICE / MAX_BUY_PRICE. Added 2026-11-17 so E-1026
 * could run the 49c cap of its live portfolio (d37d on 101): d37d's 49c buys
 * on markets settling 50/50 were copied at 50-51c and each lost the fee.
 * Paper only, applied by the bot within seconds; a live target's cap goes
 * through live_set and Telegram (live-target-form.tsx).
 */
export function MaxPriceForm({ bot, own, shared }: { bot: number; own: number | null; shared: number | null }) {
  const router = useRouter();
  const start = own === null ? '' : String(Math.round(own * 100));
  const [value, setValue] = useState(start);
  const [state, setState] = useState<{ busy: boolean; note: string | null; error: boolean }>({ busy: false, note: null, error: false });
  const blank = value.trim() === '';
  const cents = blank ? null : Number(value);

  async function send() {
    if (cents !== null && (!Number.isFinite(cents) || cents < 1 || cents > 100)) {
      setState({ busy: false, note: 'max price must be 1-100¢, or blank for the shared one', error: true });
      return;
    }
    setState({ busy: true, note: null, error: false });
    try {
      const res = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'set_max_price', bot, maxBuyPrice: cents === null ? null : Math.round(cents) / 100 }),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: number; error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setState({ busy: false, note: `queued #${json.id} - the bot applies it within seconds`, error: false });
      router.refresh();
    } catch (e) {
      setState({ busy: false, note: e instanceof Error ? e.message : String(e), error: true });
    }
  }

  const sharedText = shared === null ? 'shared' : `shared ${Math.round(shared * 100)}`;
  return (
    <span className="cmd">
      <label className="gate-field" title="This bot's own max buy price; blank = the shared MAX_BUY_PRICE">
        <span className="gate-name">Max price</span>
        <span className="gate-box">
          <input
            inputMode="decimal"
            value={value}
            placeholder={sharedText}
            onChange={(e) => setValue(e.target.value)}
            aria-label="max buy price in cents, blank for the shared one"
          />
          <span className="gate-unit">¢</span>
        </span>
      </label>
      <button type="button" className="btn" disabled={state.busy || value.trim() === start} onClick={send}>
        {state.busy ? '…' : blank ? 'Use shared' : 'Set'}
      </button>
      {state.note ? <span className={state.error ? 'cmd-note down' : 'cmd-note faint'}>{state.note}</span> : null}
    </span>
  );
}
