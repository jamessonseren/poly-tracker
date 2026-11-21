'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatMarketsText,
  MARKET_TYPE_GROUPS,
  type MarketSidePick,
  marketsSummary,
  parseMarketsText,
} from '@/lib/markets';

/**
 * A market filter chosen from a list instead of typed (user, 2026-11-20): one
 * checkbox per Gamma market type, grouped, with Both / Under / Over on the
 * over-under types. The value stays the bot's `markets:` spelling
 * (`spreads+totals.under`), so the forms and the API are unchanged; '' = none
 * chosen, which means the bot's filter (live) or every market (paper).
 *
 * A type the catalogue does not list but the filter already holds is kept and
 * shown under "Other", so opening and saving the picker never drops a rule.
 */
export function MarketsPicker({
  value,
  onChange,
  emptyLabel,
  ariaLabel,
}: {
  value: string;
  onChange: (next: string) => void;
  /** What no choice means here: "bot (spreads)", "all markets". */
  emptyLabel: string;
  ariaLabel: string;
}) {
  const picks = useMemo(() => parseMarketsText(value), [value]);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // Close on a click outside or Escape, like a select.
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const set = (type: string, side: MarketSidePick | null) => {
    const next = new Map(picks);
    if (side === null) next.delete(type);
    else next.set(type, side);
    onChange(formatMarketsText(next));
  };

  const known = new Set(MARKET_TYPE_GROUPS.flatMap((g) => g.types.map((t) => t.type)));
  const other = [...picks.keys()].filter((t) => !known.has(t)).map((type) => ({ type, label: type, ou: true }));
  const groups = other.length ? [...MARKET_TYPE_GROUPS, { group: 'Other', types: other }] : MARKET_TYPE_GROUPS;
  const summary = value ? marketsSummary(value) : '';

  return (
    <div className="mkt-picker" ref={box}>
      <button
        type="button"
        className="gate-box mkt-picker-button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={summary || emptyLabel}
        onClick={() => setOpen((o) => !o)}
      >
        <span className={summary ? 'mkt-picker-value' : 'mkt-picker-value faint'}>
          {picks.size === 0 ? emptyLabel : picks.size <= 2 ? summary : `${picks.size} market types`}
        </span>
        <span className="mkt-picker-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open ? (
        <div className="mkt-picker-panel" role="group" aria-label={ariaLabel}>
          <div className="mkt-picker-head">
            <span className="faint">
              {picks.size === 0 ? `None ticked = ${emptyLabel}` : `${picks.size} ticked - only these are copied`}
            </span>
            <button type="button" className="btn" disabled={picks.size === 0} onClick={() => onChange('')}>
              Clear
            </button>
          </div>
          {groups.map((g) => (
            <fieldset key={g.group} className="mkt-picker-group">
              <legend>{g.group}</legend>
              {g.types.map((t) => {
                const on = picks.has(t.type);
                const side = picks.get(t.type) ?? '';
                return (
                  <div key={t.type} className="mkt-picker-row">
                    <label className="mkt-picker-check" title={t.type}>
                      <input type="checkbox" checked={on} onChange={(e) => set(t.type, e.target.checked ? '' : null)} />
                      <span>{t.label}</span>
                    </label>
                    {t.ou && on ? (
                      <span className="mkt-picker-sides" role="radiogroup" aria-label={`${t.label} side`}>
                        {(['', 'under', 'over'] as const).map((s) => (
                          <button
                            key={s || 'both'}
                            type="button"
                            role="radio"
                            className="gate-cat"
                            aria-checked={side === s}
                            aria-pressed={side === s}
                            onClick={() => set(t.type, s)}
                          >
                            {s === '' ? 'Both' : s === 'under' ? 'Under' : 'Over'}
                          </button>
                        ))}
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </fieldset>
          ))}
          <p className="mkt-picker-note faint">
            Once any type is ticked, markets with no type (season outrights) are skipped too. Sells and flips still follow the
            target.
          </p>
        </div>
      ) : null}
    </div>
  );
}
