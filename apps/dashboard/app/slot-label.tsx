/** A bot as the pages name it: a slot badge, then its label. Telegram uses keycap emoji instead. */
export function SlotLabel({ slot, label }: { slot: number; label: string }) {
  return (
    <>
      <span className="slot-badge" title={`slot ${slot}`}>
        {slot}
      </span>
      {label}
    </>
  );
}
