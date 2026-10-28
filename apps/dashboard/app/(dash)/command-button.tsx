'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/**
 * One button that queues a command for the bot (POST /api/commands). The bot
 * picks it up with its next command poll (seconds), so the result shows in
 * the command list shortly after - this only says it was queued.
 */
export function CommandButton({
  label,
  body,
  confirm,
  tone,
  queued = 'the bot applies it within seconds',
}: {
  label: string;
  body: Record<string, unknown>;
  /** Asked before sending; omit for harmless commands. */
  confirm?: string;
  tone?: 'danger';
  /** Said once it is queued, after "queued #id - ". */
  queued?: string;
}) {
  const router = useRouter();
  const [state, setState] = useState<{ busy: boolean; note: string | null; error: boolean }>({ busy: false, note: null, error: false });

  async function send() {
    if (confirm && !window.confirm(confirm)) return;
    setState({ busy: true, note: null, error: false });
    try {
      const res = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: number; error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setState({ busy: false, note: `queued #${json.id} - ${queued}`, error: false });
      router.refresh();
    } catch (e) {
      setState({ busy: false, note: e instanceof Error ? e.message : String(e), error: true });
    }
  }

  return (
    <span className="cmd">
      <button type="button" className={`btn${tone === 'danger' ? ' btn-danger' : ''}`} disabled={state.busy} onClick={send}>
        {state.busy ? '…' : label}
      </button>
      {state.note ? <span className={state.error ? 'cmd-note down' : 'cmd-note faint'}>{state.note}</span> : null}
    </span>
  );
}
