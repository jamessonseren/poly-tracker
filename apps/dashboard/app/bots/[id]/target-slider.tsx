'use client';

import { useState, type ReactNode } from 'react';

/**
 * A portfolio bot's target cards, one at a time. Six targets stacked as six
 * full cards pushed the trade history off the page; this keeps one card in
 * view with a tab per target and arrows to step through them.
 */
export function TargetSlider({ names, slides }: { names: string[]; slides: ReactNode[] }) {
  const [index, setIndex] = useState(0);
  const n = slides.length;
  const go = (to: number) => setIndex(((to % n) + n) % n);
  return (
    <div className="target-slider">
      <div className="slider-bar">
        <button type="button" className="slider-arrow" onClick={() => go(index - 1)} aria-label="Previous target">
          ‹
        </button>
        <div className="mode-filter slider-tabs" role="tablist" aria-label="Targets">
          {names.map((name, k) => (
            <button
              key={name + k}
              type="button"
              role="tab"
              className="mode-filter-btn"
              aria-selected={k === index}
              data-active={k === index ? 'true' : undefined}
              onClick={() => go(k)}
            >
              {name}
            </button>
          ))}
        </div>
        <span className="stamp">
          {index + 1} / {n}
        </span>
        <button type="button" className="slider-arrow" onClick={() => go(index + 1)} aria-label="Next target">
          ›
        </button>
      </div>
      {slides.map((slide, k) => (
        <div key={k} hidden={k !== index}>
          {slide}
        </div>
      ))}
    </div>
  );
}
