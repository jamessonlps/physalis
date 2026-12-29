import { describe, expect, it } from 'vitest';
import { collabClosers } from './closers.ts';

describe('[collab:unload-and-shutdown] the shutdown order', () => {
  it('[collab:unload-and-shutdown] stops the queue (with the timeout), then the server (with the timeout), then the database, and the telemetry last', async () => {
    const calls: string[] = [];
    const closers = collabClosers({
      runtime: {
        stop: (options) => {
          calls.push(`runtime:${String(options?.timeoutMs)}`);
          return Promise.resolve();
        },
      },
      server: {
        close: (timeoutMs) => {
          calls.push(`server:${String(timeoutMs)}`);
          return Promise.resolve();
        },
      },
      store: {
        close: () => {
          calls.push('database');
          return Promise.resolve();
        },
      },
      telemetry: {
        shutdown: () => {
          calls.push('telemetry');
          return Promise.resolve();
        },
      },
      stopTimeoutMs: 1500,
    });

    expect(closers.map((closer) => closer.name)).toEqual(['runtime', 'server', 'database', 'telemetry']);
    for (const closer of closers) await closer.close();
    expect(calls).toEqual(['runtime:1500', 'server:1500', 'database', 'telemetry']);
  });
});
