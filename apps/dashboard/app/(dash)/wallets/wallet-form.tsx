'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';

async function send(method: 'POST' | 'PATCH' | 'DELETE', body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch('/api/wallets', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof json.error === 'string' ? json.error : `HTTP ${res.status}`);
  return json;
}

/** JST is UTC+9 all year. The start field is JST wall-clock time, whatever the viewer's own zone. */
const JST_MS = 9 * 3_600_000;
/** epoch ms → "YYYY-MM-DDTHH:mm" (JST), for a datetime-local field. */
const toJstField = (ms: number | null): string => (ms === null ? '' : new Date(ms + JST_MS).toISOString().slice(0, 16));
/** "YYYY-MM-DDTHH:mm" (JST) → epoch ms; '' → null. */
const fromJstField = (v: string): number | null => (v ? Date.parse(`${v}:00+09:00`) : null);

/**
 * The one-wallet dialog, for adding (a small "+ Add wallet" button) or editing
 * a listed wallet (a row's "Edit"): address, optional name, and the optional
 * start - trades before it are ignored. A native <dialog> gives the focus trap
 * and Esc; a click on the backdrop closes it too.
 */
export function WalletDialog({
  edit,
}: {
  /** Set to edit a listed wallet; absent = add. */
  edit?: { address: string; label: string; title: string; sinceMs: number | null };
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [address, setAddress] = useState('');
  const [label, setLabel] = useState('');
  const [since, setSince] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function open() {
    setAddress(edit?.address ?? '');
    setLabel(edit?.label ?? '');
    setSince(toJstField(edit?.sinceMs ?? null));
    setError(null);
    dialog.current?.showModal();
  }

  function close() {
    dialog.current?.close();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!address.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await send(edit ? 'PATCH' : 'POST', { address, label, since: fromJstField(since) });
      close();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const titleId = edit ? `ww-edit-${edit.address}` : 'ww-add-title';

  return (
    <>
      {edit ? (
        <button type="button" className="btn ww-remove" onClick={open} aria-label={`Edit ${edit.title}`}>
          Edit
        </button>
      ) : (
        <button type="button" className="btn btn-primary ww-add" onClick={open}>
          + Add wallet
        </button>
      )}
      <dialog
        ref={dialog}
        className="ww-modal"
        aria-labelledby={titleId}
        onClick={(e) => {
          if (e.target === dialog.current) close();
        }}
      >
        <form onSubmit={submit} className="ww-modal-body">
          <h2 id={titleId}>{edit ? `Edit ${edit.title}` : 'Add wallet'}</h2>
          <label className="ww-field">
            <span>Address</span>
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="0x… or polymarket.com/profile/0x…"
              spellCheck={false}
              autoComplete="off"
              autoFocus={!edit}
              readOnly={Boolean(edit)}
              required
            />
          </label>
          <label className="ww-field">
            <span>
              Name <span className="faint">(optional)</span>
            </span>
            <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} placeholder="e.g. main wallet" autoComplete="off" />
          </label>
          <label className="ww-field">
            <span>
              Count from <span className="faint">(JST, optional)</span>
            </span>
            <input type="datetime-local" value={since} onChange={(e) => setSince(e.target.value)} step={60} />
          </label>
          <p className="faint ww-modal-note">
            Trades before this time are ignored - set it to when the wallet started trading the way you want measured.
            Empty counts from its first trade. Use the address on the wallet&apos;s Polymarket profile.
          </p>
          {error ? <p className="down ww-modal-note">{error}</p> : null}
          <div className="ww-modal-actions">
            <button type="button" className="btn" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || !address.trim()}>
              {busy ? 'Saving…' : edit ? 'Save' : 'Add'}
            </button>
          </div>
        </form>
      </dialog>
    </>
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
