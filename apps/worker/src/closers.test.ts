import { describe, expect, it } from 'vitest';
import { workerClosers } from './closers.ts';
import { installShutdown, type SignalSource } from './shutdown.ts';

function parts(order: string[], failing: ReadonlySet<string> = new Set(), heartbeat = true) {
  const step = (name: string) => async () => {
    await Promise.resolve();
    order.push(name);
    if (failing.has(name)) throw new Error('message with a secret');
  };
  return {
    heartbeat: heartbeat ? { stop: step('heartbeat') } : undefined,
    runtime: {
      stop: async (options?: { readonly timeoutMs?: number }) => {
        await step('runtime')();
        order.push(`deadline:${String(options?.timeoutMs)}`);
      },
    },
    bindings: { close: step('database') },
    telemetry: { shutdown: step('telemetry') },
    stopTimeoutMs: 20_000,
  };
}

function shutdown(closers: ReturnType<typeof workerClosers>) {
  let emit: () => void = () => undefined;
  const source: SignalSource = {
    once: (_signal, listener) => {
      emit = listener;
    },
  };
  const errors: Record<string, unknown>[] = [];
  const exited = new Promise<number>((resolve) => {
    installShutdown(source, closers, { error: (fields) => errors.push(fields) }, resolve);
  });
  emit();
  return { exited, errors };
}

describe('[worker:shutdown-closes-database] shutdown closes the handlers connection', () => {
  it('[worker:shutdown-closes-database] closes the heartbeat and the runtime (with the timeout), then the handlers connection, then the telemetry', async () => {
    const order: string[] = [];

    const { exited } = shutdown(workerClosers(parts(order)));

    expect(await exited).toBe(0);
    expect(order).toEqual(['heartbeat', 'runtime', 'deadline:20000', 'database', 'telemetry']);
  });

  it('[worker:shutdown-closes-database] without a heartbeat, the closers start at the runtime', async () => {
    const order: string[] = [];

    const { exited } = shutdown(workerClosers(parts(order, new Set(), false)));

    expect(await exited).toBe(0);
    expect(order).toEqual(['runtime', 'deadline:20000', 'database', 'telemetry']);
  });

  it('[worker:shutdown-closes-database] a runtime that fails to stop does not skip the database or the telemetry, and the exit code is 1', async () => {
    const order: string[] = [];

    const { exited, errors } = shutdown(workerClosers(parts(order, new Set(['runtime']))));

    expect(await exited).toBe(1);
    expect(order).toEqual(['heartbeat', 'runtime', 'database', 'telemetry']);
    expect(errors).toEqual([{ step: 'runtime' }]);
  });

  it('[worker:shutdown-closes-database] a database that fails to close does not skip the telemetry', async () => {
    const order: string[] = [];

    const { exited, errors } = shutdown(workerClosers(parts(order, new Set(['database']))));

    expect(await exited).toBe(1);
    expect(order).toEqual(['heartbeat', 'runtime', 'deadline:20000', 'database', 'telemetry']);
    expect(errors).toEqual([{ step: 'database' }]);
  });
});
