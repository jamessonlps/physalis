import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { listen } from './server.ts';
import { apiClosers, installShutdown } from './shutdown.ts';
import { createTestApp } from '../../test-kit/fake-core.ts';

describe('HTTP server', () => {
  it('starts on 127.0.0.1 on a chosen port and answers real requests, with X-Trace-Id', async () => {
    const { app } = createTestApp();
    const server = await listen(app, { port: 0 });
    try {
      const response = await fetch(`http://127.0.0.1:${String(server.port)}/health`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: 'ok' });
      expect(response.headers.get('X-Trace-Id')).toMatch(/^[0-9a-f]{32}$/);
    } finally {
      await server.close();
    }
  });

  it('accepts the listening address and closes even with an idle connection (keep-alive) open', async () => {
    const server = await listen({ fetch: () => Response.json({ ok: true }) }, { port: 0, host: '127.0.0.1' });
    const url = `http://127.0.0.1:${String(server.port)}/`;
    expect((await fetch(url)).status).toBe(200);

    await server.close();

    await expect(fetch(url)).rejects.toThrow();
  });
});

describe('process shutdown', () => {
  function setup(closers: (() => Promise<void>)[]) {
    const source = new EventEmitter();
    const codes: number[] = [];
    const exited = new Promise<void>((resolve) => {
      installShutdown(source, closers, (code) => {
        codes.push(code);
        resolve();
      });
    });
    return { source, codes, exited };
  }

  it('SIGTERM closes in order (server, database, telemetry) and exits with 0', async () => {
    const order: string[] = [];
    const { source, codes, exited } = setup(['server', 'database', 'telemetry'].map((name) => () => {
      order.push(name);
      return Promise.resolve();
    }));

    source.emit('SIGTERM');
    await exited;

    expect(order).toEqual(['server', 'database', 'telemetry']);
    expect(codes).toEqual([0]);
  });

  it('SIGINT also shuts down', async () => {
    const { source, codes, exited } = setup([() => Promise.resolve()]);

    source.emit('SIGINT');
    await exited;

    expect(codes).toEqual([0]);
  });

  it('a close that fails does not stop the following ones, and the process exits with 1', async () => {
    const order: string[] = [];
    const { source, codes, exited } = setup([
      () => Promise.reject(new Error('database did not close')),
      () => {
        order.push('telemetry');
        return Promise.resolve();
      },
    ]);

    source.emit('SIGTERM');
    await exited;

    expect(order).toEqual(['telemetry']);
    expect(codes).toEqual([1]);
  });

  it('a second signal during the shutdown does not run the closes again', async () => {
    let closed = 0;
    const { source, codes, exited } = setup([
      () => {
        closed += 1;
        return Promise.resolve();
      },
    ]);

    source.emit('SIGINT');
    source.emit('SIGTERM');
    await exited;

    expect(closed).toBe(1);
    expect(codes).toEqual([0]);
  });
});

describe('order of the API\'s closes', () => {
  it('[api:closing-in-order] closes the hub before the server, then the core and the telemetry', async () => {
    const calls: string[] = [];
    const record = (name: string) => (): Promise<void> => {
      calls.push(name);
      return Promise.resolve();
    };
    const closers = apiClosers({
      events: { close: record('hub') },
      server: { close: record('server') },
      core: { close: record('core') },
      telemetry: { shutdown: record('telemetry') },
    });

    for (const close of closers) await close();

    expect(calls).toEqual(['hub', 'server', 'core', 'telemetry']);
  });
});
