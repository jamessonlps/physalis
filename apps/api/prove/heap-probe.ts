import { readMemorySample } from './memory-sample.ts';

process.on('message', (message) => {
  if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== 'memory') return;
  globalThis.gc?.();
  process.send?.(readMemorySample());
});
