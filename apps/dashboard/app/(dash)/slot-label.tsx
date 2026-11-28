import { CATEGORY_SHORT, categoryOf, slotCode } from '@/lib/category';
import { asPortfolioCategory, PORTFOLIO_SHORT } from '@/lib/portfolio-key';

/**
 * A live portfolio's category (ES / SP / WE / CR), in the bots' badge style. One
 * wallet can be an esports and a sports portfolio of the same live bot; without
 * this the two rows read the same. Nothing for a legacy portfolio (no category).
 */
export function PortfolioCat({ category }: { category?: string | null }) {
  const c = asPortfolioCategory(category);
  if (!c) return null;
  return (
    <span className={`cat-badge cat-${c}`} title={`${c} portfolio: copies this wallet's ${c} trades only`}>
      {PORTFOLIO_SHORT[c]}
    </span>
  );
}

/**
 * A bot as the pages name it: a slot badge, its category badge, then its label.
 * Telegram uses keycap emoji instead.
 */
export function SlotLabel({ slot, label }: { slot: number; label: string }) {
  const category = categoryOf(slot);
  return (
    <>
      <span className="slot-badge" title={`slot ${slot}`}>
        {slotCode(slot)}
      </span>
      {category && (
        <span className={`cat-badge cat-${category}`} title={category}>
          {CATEGORY_SHORT[category]}
        </span>
      )}
      {label}
    </>
  );
}
