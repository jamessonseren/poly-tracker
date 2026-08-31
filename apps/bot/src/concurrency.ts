/**
 * Run an async function over a list with a fixed number of calls in flight.
 *
 * A worker pool rather than `Promise.all`, because everything this is used for
 * is an HTTP request to Polymarket: firing three hundred at once is a burst the
 * API answers with rate limits, and one at a time wastes the latency budget
 * entirely. Results keep input order regardless of completion order.
 */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!);
    }
  });

  await Promise.all(workers);
  return results;
}

/**
 * Evict the oldest entries until a Map is back within `max`.
 *
 * Map iterates in insertion order, so "oldest" is free. Used for the token and
 * market caches, which are keyed by outcome id: a busy month produces tens of
 * thousands of distinct ones, and an entry that has not been touched in a long
 * time belongs to a market that has resolved.
 */
export function trimOldest(map: Map<string, unknown>, max: number): void {
  const excess = map.size - max;
  if (excess <= 0) return;
  let dropped = 0;
  for (const key of map.keys()) {
    map.delete(key);
    if (++dropped >= excess) return;
  }
}
