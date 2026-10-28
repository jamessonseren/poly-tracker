'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** Change your own dashboard password (POST /api/auth/password). */
export function PasswordForm() {
  const router = useRouter();
  const [form, setForm] = useState({ current: '', next: '', again: '' });
  const [state, setState] = useState<{ busy: boolean; note: string | null; error: boolean }>({ busy: false, note: null, error: false });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (form.next !== form.again) {
      setState({ busy: false, note: 'the two new passwords differ', error: true });
      return;
    }
    setState({ busy: true, note: null, error: false });
    try {
      const res = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ current: form.current, next: form.next }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setForm({ current: '', next: '', again: '' });
      setState({ busy: false, note: 'password changed', error: false });
      router.refresh();
    } catch (err) {
      setState({ busy: false, note: err instanceof Error ? err.message : String(err), error: true });
    }
  }

  return (
    <form className="controls pw-form" onSubmit={submit}>
      <input type="password" autoComplete="current-password" placeholder="current password" value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} />
      <input type="password" autoComplete="new-password" placeholder="new password (12+)" value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })} />
      <input type="password" autoComplete="new-password" placeholder="new password again" value={form.again} onChange={(e) => setForm({ ...form, again: e.target.value })} />
      <button type="submit" className="btn" disabled={state.busy || !form.current || !form.next}>
        {state.busy ? '…' : 'Change password'}
      </button>
      {state.note ? <span className={state.error ? 'cmd-note down' : 'cmd-note faint'}>{state.note}</span> : null}
    </form>
  );
}
