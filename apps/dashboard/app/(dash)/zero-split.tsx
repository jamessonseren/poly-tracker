/**
 * A vertical gradient that turns hard at the zero line: green above, red below.
 * A P&L line coloured by its last value alone drew a run that dipped under zero
 * and recovered all green, so the losing stretch read as profit.
 *
 * userSpaceOnUse, not the default bounding box: a flat line has a zero-height
 * box, on which a bounding-box gradient paints nothing.
 */
export function ZeroSplit({
  id,
  zeroY,
  height,
  fill = false,
}: {
  id: string;
  /** The zero line's y, in the SVG's own units. */
  zeroY: number;
  /** The SVG's viewBox height. */
  height: number;
  /** An area fill: strongest at the edges, clear at zero. */
  fill?: boolean;
}) {
  const z = Math.max(0, Math.min(1, zeroY / height));
  const edge = fill ? 0.35 : 1;
  const mid = fill ? 0 : 1;
  return (
    <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={height}>
      <stop offset={0} stopColor="var(--up)" stopOpacity={edge} />
      <stop offset={z} stopColor="var(--up)" stopOpacity={mid} />
      <stop offset={z} stopColor="var(--down)" stopOpacity={mid} />
      <stop offset={1} stopColor="var(--down)" stopOpacity={edge} />
    </linearGradient>
  );
}
