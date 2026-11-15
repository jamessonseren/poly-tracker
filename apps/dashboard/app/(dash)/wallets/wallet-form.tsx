'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';

/** A live bot the wallet can be linked to (it funds that bot). */
export interface LiveBotOption {
  bot: number;
  label: string;
}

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

/**
 * The one-wallet dialog, for adding (a small "+ Add wallet" button) or editing
 * a listed wallet (a row's "Edit"): address, optional name, and the live bot
 * the wallet funds - linked, its figures come from that bot's ledger and match
 * the bot pages. A native <dialog> gives the focus trap and Esc; a click on
 * the backdrop closes it too.
 */
export function WalletDialog({
  bots,
  edit,
}: {
  bots: LiveBotOption[];
  /** Set to edit a listed wallet; absent = add. */
  edit?: { address: string; label: string; bot: number | null; title: string };
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [address, setAddress] = useState('');
  const [label, setLabel] = useState('');
  const [bot, setBot] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function open() {
    setAddress(edit?.address ?? '');
    setLabel(edit?.label ?? '');
    setBot(edit?.bot != null ? String(edit.bot) : '');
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
      await send(edit ? 'PATCH' : 'POST', { address, label, bot: bot === '' ? null : Number(bot) });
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
              Linked bot <span className="faint">(the live bot this wallet funds)</span>
            </span>
            <select value={bot} onChange={(e) => setBot(e.target.value)}>
              <option value="">None - figures from Polymarket</option>
              {bots.map((b) => (
                <option key={b.bot} value={b.bot}>
                  {b.bot} · {b.label}
                </option>
              ))}
            </select>
          </label>
          <p className="faint ww-modal-note">
            Linked, the wallet shows that bot&apos;s own P&amp;L - the same figures as its bot page (realised by the day a
            position closes, plus open positions in All time). Use the address on the wallet&apos;s Polymarket profile.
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
