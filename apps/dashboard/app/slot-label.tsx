import { CATEGORY_SHORT, categoryOf } from '@/lib/category';

/**
 * A bot as the pages name it: a slot badge, its category badge, then its label.
 * Telegram uses keycap emoji instead.
 */
export function SlotLabel({ slot, label }: { slot: number; label: string }) {
  const category = categoryOf(slot);
  return (
    <>
      <span className="slot-badge" title={`slot ${slot}`}>
        {slot}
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
