import { describe, expect, it } from 'vitest';
import { installShutdown } from './shutdown.ts';
import type { SignalSource } from './shutdown.ts';

function fakeSource() {
  const listeners = new Map<string, () => void>();
  const source: SignalSource = {
    once: (signal, listener) => {
      listeners.set(signal, listener);
    },
  };
  return { source, emit: (signal: 'SIGINT' | 'SIGTERM') => listeners.get(signal)?.() };
}

function run(closers: Parameters<typeof installShutdown>[1], signal: 'SIGINT' | 'SIGTERM' = 'SIGTERM') {
  const { source, emit } = fakeSource();
  const errors: Record<string, unknown>[] = [];
  const exited = new Promise<number>((resolve) => {
    installShutdown(source, closers, { error: (fields) => { errors.push(fields); } }, resolve);
  });
  emit(signal);
  return { exited, errors, emit };
}

describe('[collab:unload-and-shutdown] collab process shutdown', () => {
  it('[collab:unload-and-shutdown] SIGTERM closes the runtime, the database and the telemetry, in that order, and exits with 0', async () => {
    const order: string[] = [];
    const step = (name: string) => ({
      name,
      close: async () => {
        await Promise.resolve();
        order.push(name);
      },
    });

    const { exited } = run([step('runtime'), step('database'), step('telemetry')]);

    expect(await exited).toBe(0);
    expect(order).toEqual(['runtime', 'database', 'telemetry']);
  });

  it('[collab:unload-and-shutdown] a closer that fails does not skip the following ones, is logged by name, and the exit code is 1', async () => {
    const order: string[] = [];

    const { exited, errors } = run([
      { name: 'runtime', close: () => Promise.reject(new Error('message with a secret')) },
      { name: 'telemetry', close: () => { order.push('telemetry'); return Promise.resolve(); } },
    ]);

    expect(await exited).toBe(1);
    expect(order).toEqual(['telemetry']);
    expect(errors).toEqual([{ step: 'runtime' }]);
  });

  it('[collab:unload-and-shutdown] SIGINT also ends the process, and a second signal during shutdown does not repeat the closers', async () => {
    let closed = 0;
    const closer = {
      name: 'runtime',
      close: async () => {
        await Promise.resolve();
        closed += 1;
      },
    };

    const { exited, emit } = run([closer], 'SIGINT');
    emit('SIGINT');
    emit('SIGTERM');

    expect(await exited).toBe(0);
    expect(closed).toBe(1);
  });
});
