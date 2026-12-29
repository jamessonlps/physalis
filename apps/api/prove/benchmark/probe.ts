import v8 from 'node:v8';

process.on('message', (message: unknown) => {
  if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== 'probe' || !('id' in message)) return;
  if ('gc' in message && message.gc === true) globalThis.gc?.();
  const heap = v8.getHeapStatistics();
  const spaces = Object.fromEntries(
    v8.getHeapSpaceStatistics().map((space) => [space.space_name, { size: space.space_size, used: space.space_used_size, physical: space.physical_space_size }]),
  );
  process.send?.({
    type: 'probe',
    id: message.id,
    ...process.memoryUsage(),
    peakRss: process.resourceUsage().maxRSS * 1024,
    totalPhysical: heap.total_physical_size,
    malloced: heap.malloced_memory,
    spaces,
  });
});
