'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatMark } from '@/lib/portfolio-meta';
import { PortfolioCat } from '../../slot-label';

export type TargetSliderItem = {
  /** Display name without the mark prefix. */
  name: string;
  /** Live portfolio mark (001…), when set. */
  mark?: number;
  /** The portfolio's category: a wallet that is two portfolios has two tabs of the same name. */
  category?: string | null;
};

/**
 * A portfolio bot's target cards, one at a time. Many targets as stacked cards
 * pushed trade history off the page; this keeps one card in view with a
 * scrollable chip strip and arrows to step through them.
 */
export function TargetSlider({ items, slides }: { items: TargetSliderItem[]; slides: ReactNode[] }) {
  const [index, setIndex] = useState(0);
  const n = slides.length;
  const goTo = (to: number) => setIndex(((to % n) + n) % n);
  const step = (delta: number) => setIndex((i) => ((i + delta) % n + n) % n);
  const tabsRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    tabRefs.current[index]?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
  }, [index]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement) {
        const tag = e.target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target.isContentEditable) return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        step(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        step(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [n]);

  const current = items[index];

  return (
    <div className="target-slider">
      <div className="slider-bar">
        <div className="slider-rail" ref={tabsRef}>
          <div className="slider-tabs" role="tablist" aria-label="Targets">
            {items.map((item, k) => (
              <button
                key={`${item.mark ?? 'x'}-${item.name}-${k}`}
                ref={(el) => {
                  tabRefs.current[k] = el;
                }}
                type="button"
                role="tab"
                className="slider-tab"
                aria-selected={k === index}
                data-active={k === index ? 'true' : undefined}
                title={item.mark != null && item.mark > 0 ? `${formatMark(item.mark)} ${item.name}` : item.name}
                onClick={() => goTo(k)}
              >
                {item.mark != null && item.mark > 0 ? (
                  <span className="slider-tab-mark">{formatMark(item.mark)}</span>
                ) : null}
                <span className="slider-tab-name">{item.name}</span>
                {item.category ? (
                  <>
                    {' '}
                    <PortfolioCat category={item.category} />
                  </>
                ) : null}
              </button>
            ))}
          </div>
        </div>
        <div className="slider-controls">
          <button type="button" className="slider-arrow" onClick={() => step(-1)} aria-label="Previous target">
            ‹
          </button>
          <span className="slider-count" title={current ? current.name : undefined}>
            {index + 1}
            <span className="faint"> / {n}</span>
          </span>
          <button type="button" className="slider-arrow" onClick={() => step(1)} aria-label="Next target">
            ›
          </button>
        </div>
      </div>
      {slides.map((slide, k) => (
        <div key={k} hidden={k !== index}>
          {slide}
        </div>
      ))}
    </div>
  );
}
