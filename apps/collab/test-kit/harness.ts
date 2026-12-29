import { request } from 'node:http';
import WebSocket from 'ws';
import type { CollabLog } from '../src/log.ts';
import { createCollabServer, type CollabServer, type CollabServerOptions } from '../src/server.ts';
import { FakeCollabStore } from './fake-store.ts';
import { ORIGIN } from './tabs.ts';

export interface LogLine {
  readonly level: 'info' | 'warn' | 'error';
  readonly message: string;
  readonly fields: Record<string, unknown>;
}

export function memoryLog(): CollabLog & { readonly lines: LogLine[] } {
  const lines: LogLine[] = [];
  return {
    lines,
    info: (fields, message) => lines.push({ level: 'info', message, fields }),
    warn: (fields, message) => lines.push({ level: 'warn', message, fields }),
    error: (fields, message) => lines.push({ level: 'error', message, fields }),
  };
}

export interface Running {
  readonly store: FakeCollabStore;
  readonly server: CollabServer;
  readonly port: number;
  readonly log: ReturnType<typeof memoryLog>;
}

export function harness() {
  const running: CollabServer[] = [];
  return {
    async start(options: Partial<CollabServerOptions> & { readonly store?: FakeCollabStore } = {}): Promise<Running> {
      const store = options.store ?? new FakeCollabStore();
      const log = memoryLog();
      const server = createCollabServer({
        allowedOrigins: [ORIGIN],
        debounceMs: 30,
        idleUnloadMs: 600_000,
        health: () => Promise.resolve(true),
        log,
        ...options,
        store,
      });
      running.push(server);
      const port = await server.listen(0, '127.0.0.1');
      return { store, server, port, log };
    },
    async stopAll(): Promise<void> {
      for (const server of running.splice(0)) await server.close(2000);
    },
  };
}

export function upgradeStatus(port: number, path: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${String(port)}${path}`, { headers });
    socket.on('unexpected-response', (_request, response) => {
      resolve(response.statusCode ?? 0);
      socket.terminate();
    });
    socket.on('open', () => {
      resolve(101);
      socket.terminate();
    });
    socket.on('error', reject);
  });
}

export function httpGet(port: number, path: string, method = 'GET'): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method }, (response) => {
      let body = '';
      response.on('data', (chunk: Buffer) => (body += chunk.toString()));
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, body });
      });
    });
    req.on('error', reject);
    req.end();
  });
}
