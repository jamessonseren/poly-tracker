'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function LogoutButton({ username }: { username: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function logout() {
    setBusy(true);
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
      router.replace('/login');
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" className="logout-btn" onClick={logout} disabled={busy} title="Sign out">
      <span className="logout-user">{username}</span>
      <span>{busy ? '…' : 'Sign out'}</span>
    </button>
  );
}
