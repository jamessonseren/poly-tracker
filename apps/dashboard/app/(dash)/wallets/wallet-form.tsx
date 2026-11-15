'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

type Note = { text: string; error: boolean } | null;

async function send(method: 'POST' | 'DELETE', body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch('/api/wallets', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof json.error === 'string' ? json.error : `HTTP ${res.status}`);
  return json;
}

/** Paste one address per line, a name after it if wanted. */
export function AddWalletsForm() {
  const router = useRouter();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setNote(null);
    try {
      const r = await send('POST', { text });
      const added = Number(r.added ?? 0);
      const updated = Number(r.updated ?? 0);
      const parts = [`${added} added`];
      if (updated) parts.push(`${updated} already on the list`);
      setNote({ text: parts.join(', '), error: false });
      setText('');
      router.refresh();
    } catch (err) {
      setNote({ text: err instanceof Error ? err.message : String(err), error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="ww-form" onSubmit={submit}>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        spellCheck={false}
        placeholder={'0x1234…abcd  optional name\n0x5678…ef01'}
        aria-label="Wallet addresses, one per line, optionally followed by a name"
      />
      <div className="ww-form-row">
        <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>
          {busy ? 'Adding…' : 'Add wallets'}
        </button>
        <span className="faint ww-hint">
          Use the address on the wallet&apos;s Polymarket profile. A name typed after it renames a wallet already on the list.
        </span>
        {note ? <span className={note.error ? 'cmd-note down' : 'cmd-note faint'}>{note.text}</span> : null}
      </div>
    </form>
  );
}

export function RemoveWalletButton({ address, name }: { address: string; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function remove() {
    if (!window.confirm(`Stop watching ${name}?`)) return;
    setBusy(true);
    try {
      await send('DELETE', { address });
      router.refresh();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <button type="button" className="btn btn-danger ww-remove" disabled={busy} onClick={remove} aria-label={`Remove ${name}`}>
      {busy ? '…' : 'Remove'}
    </button>
  );
}
