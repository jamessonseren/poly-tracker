'use client';

import { useEffect, useState } from 'react';

/**
 * Subscribe / unsubscribe this browser from push notifications.
 *
 * Renders nothing at all when push is unavailable — no VAPID key configured,
 * an unsupported browser, or an insecure origin. A dead button that explains
 * itself only on click is worse than no button.
 */
export function PushToggle() {
  const [state, setState] = useState<'unknown' | 'unsupported' | 'off' | 'on' | 'busy'>('unknown');

  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;

  useEffect(() => {
    if (!publicKey || typeof window === 'undefined') return setState('unsupported');
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return setState('unsupported');

    void (async () => {
      try {
        const reg = await navigator.serviceWorker.register('/sw.js');
        const sub = await reg.pushManager.getSubscription();
        setState(sub ? 'on' : 'off');
      } catch {
        setState('unsupported');
      }
    })();
  }, [publicKey]);

  async function toggle() {
    if (state !== 'on' && state !== 'off') return;
    setState('busy');
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();

      if (existing) {
        await fetch('/api/push/subscribe', {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint: existing.endpoint }),
        });
        await existing.unsubscribe();
        setState('off');
        return;
      }

      if ((await Notification.requestPermission()) !== 'granted') {
        setState('off');
        return;
      }
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey!),
      });
      await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(sub.toJSON()),
      });
      setState('on');
    } catch {
      setState('off');
    }
  }

  if (state === 'unknown' || state === 'unsupported') return null;

  return (
    <button className="btn" onClick={toggle} disabled={state === 'busy'}>
      {state === 'on' ? '🔔 Alerts on' : state === 'busy' ? '…' : '🔕 Alerts off'}
    </button>
  );
}

/**
 * VAPID keys travel as base64url; PushManager wants raw bytes.
 *
 * Backed by an explicit ArrayBuffer rather than `new Uint8Array(n)`, whose type
 * is `ArrayBufferLike` and so could in principle be shared memory — which
 * `BufferSource` does not accept.
 */
function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = `${base64}${'='.repeat((4 - (base64.length % 4)) % 4)}`
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
