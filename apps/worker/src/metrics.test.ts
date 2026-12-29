import { QueueRuntimeError, type QueueDepth } from '@physalis/core';
import { METRIC_NAMES } from '@physalis/telemetry';
import { installMetrics } from '@physalis/telemetry/testing';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { registerQueueDepth } from './metrics.ts';

const installed = installMetrics();
afterAll(async () => {
  await installed.dispose();
});
beforeEach(() => {
  installed.reset();
});

function memoryLog() {
  const lines: { fields: Record<string, unknown>; message: string }[] = [];
  return {
    lines,
    log: {
      info: () => undefined,
      error: () => undefined,
      warn: (fields: Record<string, unknown>, message: string) => {
        lines.push({ fields, message });
      },
    },
  };
}

describe('[worker:metric-queues] the queue depth', () => {
  it('[worker:metric-queues] one point per queue and state on each collection, with a single runtime query per collection', async () => {
    const depths: QueueDepth[] = [
      { queue: 'link', state: 'created', count: 3 },
      { queue: 'link', state: 'dead', count: 1 },
      { queue: 'reindex', state: 'active', count: 0 },
    ];
    let queries = 0;
    registerQueueDepth({ depth: () => Promise.resolve((queries += 1) > 0 ? depths : []) }, memoryLog().log);

    const snapshot = await installed.collect();

    expect(queries).toBe(1);
    expect(snapshot.points(METRIC_NAMES.queueDepth)).toEqual([
      { attributes: { 'physalis.queue': 'link', 'physalis.queue.state': 'created' }, value: 3 },
      { attributes: { 'physalis.queue': 'link', 'physalis.queue.state': 'dead' }, value: 1 },
      { attributes: { 'physalis.queue': 'reindex', 'physalis.queue.state': 'active' }, value: 0 },
    ]);
  });

  it('[worker:metric-queues] a query that fails skips the collection and writes a fixed-text line with only the error type, without bringing down the other metrics', async () => {
    const { lines, log } = memoryLog();
    registerQueueDepth({ depth: () => Promise.reject(new TypeError('connection string postgres://user:secret@host/db')) }, log);
    registerQueueDepth({ depth: () => Promise.reject(new RangeError('x')) }, log);

    const snapshot = await installed.collect();

    expect(snapshot.points(METRIC_NAMES.queueDepth)).toEqual([]);
    expect(lines).toEqual([
      { fields: { error_type: 'TypeError' }, message: 'queue depth not collected' },
      { fields: { error_type: 'RangeError' }, message: 'queue depth not collected' },
    ]);
    expect(JSON.stringify(lines)).not.toContain('secret');
  });

  it('[worker:metric-queues] a runtime that has already stopped (the last collection of the shutdown) writes no line at all; another queue error still writes', async () => {
    const { lines, log } = memoryLog();
    registerQueueDepth({ depth: () => Promise.reject(new QueueRuntimeError('not_started', 'the queue runtime has not started yet')) }, log);

    expect((await installed.collect()).points(METRIC_NAMES.queueDepth)).toEqual([]);
    expect(lines).toEqual([]);

    registerQueueDepth({ depth: () => Promise.reject(new QueueRuntimeError('not_ready', 'the queue is not ready')) }, log);
    await installed.collect();
    expect(lines).toEqual([{ fields: { error_type: 'QueueRuntimeError' }, message: 'queue depth not collected' }]);
  });
});
