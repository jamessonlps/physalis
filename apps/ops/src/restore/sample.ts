export const MAX_TASKS_OPENED = 5000;

export const MAX_OBJECTS_OPENED = 10;

export function deterministicSample<T>(items: readonly T[], limit: number): readonly T[] {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('the sample size is an integer of at least 1');
  if (items.length <= limit) return items;
  const picked = new Set<number>();
  for (let step = 0; step < limit; step += 1) picked.add(Math.floor((step * items.length) / limit));
  return items.filter((_, index) => picked.has(index));
}
