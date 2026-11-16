'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { FAV_MAX, favBig, favStars, formatMark } from '@/lib/portfolio-meta';

/** Highlighted portfolio mark: 001, 002, … */
export function MarkBadge({ mark }: { mark: number }) {
  return (
    <span className="mark-badge" title={`Portfolio ${formatMark(mark)}`}>
      {formatMark(mark)}
    </span>
  );
}

/** Read-only fav: five small stars (0…5), or only large ✦ icons for big★1–3. */
export function FavStars({ fav }: { fav: number }) {
  const big = favBig(fav);
  if (big > 0) {
    return (
      <span className="fav-stars fav-big" title={favLabel(fav)} aria-label={favLabel(fav)}>
        {Array.from({ length: big }, (_, i) => (
          <span key={i} className="fav-big-glyph" aria-hidden>
            ✦
          </span>
        ))}
      </span>
    );
  }
  const stars = favStars(fav);
  const full = Math.floor(stars);
  const half = stars - full >= 0.5;
  return (
    <span className="fav-stars" title={favLabel(fav)} aria-label={favLabel(fav)}>
      {Array.from({ length: 5 }, (_, i) => {
        const filled = i < full;
        const isHalf = i === full && half;
        return (
          <span key={i} className={`fav-star${filled ? ' on' : isHalf ? ' half' : ''}`} aria-hidden>
            ★
          </span>
        );
      })}
    </span>
  );
}

/**
 * Fav display, with − / + only when `edit` is on (portfolio header Edit).
 * Optimistic local update so the stars move at once; the command still queues
 * for the bot (no Telegram).
 */
export function FavControl({
  bot,
  wallet,
  category,
  fav,
  edit = false,
}: {
  bot: number;
  wallet: string;
  /** The portfolio's category; each of a wallet's portfolios has its own fav. */
  category?: string | null;
  fav: number;
  /** When false, stars only — no − / +. */
  edit?: boolean;
}) {
  const router = useRouter();
  const [display, setDisplay] = useState(fav);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setDisplay(fav);
  }, [fav]);

  async function setFav(next: number) {
    if (next < 0 || next > FAV_MAX || next === display || busy) return;
    const prev = display;
    setDisplay(next);
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(category ? { kind: 'live_fav', bot, wallet, category, fav: next } : { kind: 'live_fav', bot, wallet, fav: next }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      router.refresh();
    } catch (e) {
      setDisplay(prev);
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!edit) return <FavStars fav={display} />;

  return (
    <span className="fav-control">
      <button type="button" className="fav-step" disabled={busy || display <= 0} onClick={() => setFav(display - 1)} title="Downgrade fav" aria-label="Downgrade fav">
        −
      </button>
      <FavStars fav={display} />
      <button type="button" className="fav-step" disabled={busy || display >= FAV_MAX} onClick={() => setFav(display + 1)} title="Upgrade fav" aria-label="Upgrade fav">
        +
      </button>
      {err ? <span className="cmd-note down">{err}</span> : null}
    </span>
  );
}

function favLabel(fav: number): string {
  if (fav <= 0) return 'Fav 0 (unrated)';
  const big = favBig(fav);
  if (big > 0) return `Fav big★${big}`;
  return `Fav ${favStars(fav)}★`;
}
