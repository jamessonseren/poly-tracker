'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** Gamma sportsMarketType names joined by +, each optionally .under / .over (the bot's market-filter.ts). */
export const MARKETS_RE = /^[a-z][a-z0-9_]{1,40}(?:\.(?:under|over))?(?:\+[a-z][a-z0-9_]{1,40}(?:\.(?:under|over))?)*$/;

/**
 * An automatic paper bot's own market filter (set_markets), e.g.
 * `spreads+totals.under`; blank = every market. Added 2026-11-19 so a live
 * portfolio's filter (luckycat8888's NBA spreads + Unders on 101) can be
 * measured on its paper twin. A confirmed live_set copies its filter onto the
 * twin by itself; this is for setting or clearing one by hand. Paper only,
 * applied by the bot within seconds.
 */
export function MarketsForm({ bot, own }: { bot: number; own: string | null }) {
  const router = useRouter();
  const start = own ?? '';
  const [value, setValue] = useState(start);
  const [state, setState] = useState<{ busy: boolean; note: string | null; error: boolean }>({ busy: false, note: null, error: false });
  const v = value.trim().toLowerCase();

  async function send() {
    if (v && !MARKETS_RE.test(v)) {
      setState({ busy: false, note: 'market types joined by +, e.g. spreads+totals.under - or blank for every market', error: true });
      return;
    }
    setState({ busy: true, note: null, error: false });
    try {
      const res = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'set_markets', bot, markets: v || null }),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: number; error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setState({ busy: false, note: `queued #${json.id} - the bot applies it within seconds`, error: false });
      router.refresh();
    } catch (e) {
      setState({ busy: false, note: e instanceof Error ? e.message : String(e), error: true });
    }
  }

  return (
    <span className="cmd">
      <label className="gate-field" title="Market types this bot copies (Gamma sportsMarketType, + between, .under/.over for one side); blank = every market">
        <span className="gate-name">Markets</span>
        <span className="gate-box">
          <input value={value} placeholder="all" onChange={(e) => setValue(e.target.value)} aria-label="market filter, blank for every market" />
        </span>
      </label>
      <button type="button" className="btn" disabled={state.busy || v === start} onClick={send}>
        {state.busy ? '…' : v ? 'Set' : 'All markets'}
      </button>
      {state.note ? <span className={state.error ? 'cmd-note down' : 'cmd-note faint'}>{state.note}</span> : null}
    </span>
  );
}
