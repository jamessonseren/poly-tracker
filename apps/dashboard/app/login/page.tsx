'use client';

import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

type Step = 'credentials' | 'code';

function LoginForm() {
  const router = useRouter();
  const search = useSearchParams();
  const nextPath = useMemo(() => {
    const n = search.get('next');
    return n && n.startsWith('/') && !n.startsWith('//') ? n : '/';
  }, [search]);

  const [step, setStep] = useState<Step>('credentials');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [pendingId, setPendingId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sentHint, setSentHint] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const verifyingRef = useRef(false);

  useEffect(() => {
    if (!expiresAt) {
      setSecondsLeft(null);
      return;
    }
    const tick = () => setSecondsLeft(Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [expiresAt]);

  async function onCredentials(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = (await res.json()) as { error?: string; pendingId?: string; expiresAt?: string };
      if (!res.ok) {
        setError(data.error ?? 'Login failed');
        return;
      }
      setPendingId(data.pendingId ?? '');
      setExpiresAt(data.expiresAt ? Date.parse(data.expiresAt) : Date.now() + 10 * 60_000);
      setSentHint('Code sent to Telegram — includes your IP and device for verification.');
      setStep('code');
      setCode('');
    } catch {
      setError('Network error — try again');
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(raw: string) {
    if (verifyingRef.current) return;
    const trimmed = raw.trim().toUpperCase();
    if (trimmed.length !== 8 || !pendingId) return;
    verifyingRef.current = true;
    setError(null);
    setBusy(true);
    try {
      const res = await fetch('/api/auth/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pendingId, code: trimmed }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? 'Verification failed');
        setCode('');
        return;
      }
      router.replace(nextPath);
      router.refresh();
    } catch {
      setError('Network error — try again');
    } finally {
      setBusy(false);
      verifyingRef.current = false;
    }
  }

  async function onCode(e: FormEvent) {
    e.preventDefault();
    await verifyCode(code);
  }

  return (
    <div className="login-shell">
      <div className="login-aura" aria-hidden />
      <div className="login-card">
        <div className="login-brand">
          <svg width="28" height="28" viewBox="0 0 64 64" aria-hidden="true">
            <rect width="64" height="64" rx="14" fill="currentColor" opacity=".14" />
            <path
              d="M12 44 L24 30 L34 38 L52 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="52" cy="16" r="5" fill="currentColor" />
          </svg>
          <div>
            <h1>poly-bot</h1>
            <p>Secure dashboard access</p>
          </div>
        </div>

        <div className="login-steps" aria-hidden>
          <span data-on={step === 'credentials' ? 'true' : undefined}>1 · Account</span>
          <span className="login-steps-rule" />
          <span data-on={step === 'code' ? 'true' : undefined}>2 · Telegram</span>
        </div>

        {step === 'credentials' ? (
          <form className="login-form" onSubmit={onCredentials}>
            <label>
              Username
              <input
                autoComplete="username"
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="username"
                required
              />
            </label>
            <label>
              Password
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
              />
            </label>
            {error ? <p className="login-error">{error}</p> : null}
            <button type="submit" className="login-submit" disabled={busy}>
              {busy ? 'Checking…' : 'Continue'}
            </button>
            <p className="login-foot">
              No public registration. After password check, a one-time code is sent to Telegram with your IP and device.
            </p>
          </form>
        ) : (
          <form className="login-form" onSubmit={onCode}>
            {sentHint ? <p className="login-hint">{sentHint}</p> : null}
            <label>
              8-letter code
              <input
                autoFocus
                autoComplete="one-time-code"
                inputMode="text"
                value={code}
                onChange={(e) => {
                  const next = e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 8);
                  setCode(next);
                  if (next.length === 8) void verifyCode(next);
                }}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 8);
                  if (pasted.length === 8) {
                    e.preventDefault();
                    setCode(pasted);
                    void verifyCode(pasted);
                  }
                }}
                placeholder="ABCD EFGH"
                className="login-code"
                spellCheck={false}
                required
                minLength={8}
                maxLength={8}
              />
            </label>
            {secondsLeft != null ? (
              <p className={`login-foot${secondsLeft === 0 ? ' login-error' : ''}`}>
                {secondsLeft === 0
                  ? 'Code expired — go back and request a new one.'
                  : `Code expires in ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`}
              </p>
            ) : null}
            {error ? <p className="login-error">{error}</p> : null}
            <button type="submit" className="login-submit" disabled={busy || code.length !== 8 || secondsLeft === 0}>
              {busy ? 'Verifying…' : 'Sign in'}
            </button>
            <button
              type="button"
              className="login-back"
              disabled={busy}
              onClick={() => {
                setStep('credentials');
                setError(null);
                setPendingId('');
                setSentHint(null);
                setExpiresAt(null);
                setCode('');
              }}
            >
              ← Back
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="login-shell"><div className="login-card">Loading…</div></div>}>
      <LoginForm />
    </Suspense>
  );
}
