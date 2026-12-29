import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { Duplex } from 'node:stream';
import { createServer as createHttpServer, request, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, preview, type PreviewServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { webProxy } from './vite.proxy.ts';

interface Upstream {
  readonly server: Server;
  readonly port: string;
  readonly requests: string[];
  readonly heads: { host: string | undefined; origin: string | undefined }[];
  readonly upgrades: string[];
  readonly sockets: Duplex[];
}

function portOfHttp(server: Server): number {
  const address = server.address();
  return typeof address === 'object' && address !== null ? address.port : 0;
}

async function startUpstream(): Promise<Upstream> {
  const requests: string[] = [];
  const heads: { host: string | undefined; origin: string | undefined }[] = [];
  const upgrades: string[] = [];
  const sockets: Duplex[] = [];
  const server = createHttpServer((req: IncomingMessage, res) => {
    requests.push(req.url ?? '');
    heads.push({ host: req.headers.host, origin: req.headers.origin });
    res.end('ok');
  });
  server.on('upgrade', (req: IncomingMessage, socket) => {
    upgrades.push(req.url ?? '');
    sockets.push(socket);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: test\r\n\r\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, port: String(portOfHttp(server)), requests, heads, upgrades, sockets };
}

async function upgradeStatus(port: number, path: string): Promise<number> {
  const req = request({
    host: '127.0.0.1',
    port,
    path,
    headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' },
  });
  const status = new Promise<number>((resolve, reject) => {
    req.on('upgrade', (response, socket) => {
      socket.destroy();
      resolve(response.statusCode ?? 0);
    });
    req.on('error', reject);
  });
  req.end();
  return status;
}

async function getText(port: number, path: string): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${String(port)}${path}`);
  return response.text();
}

let api: Upstream;
let collab: Upstream;
let outDir: string;
let dev: ViteDevServer;
let served: PreviewServer;

const portOf = (server: ViteDevServer | PreviewServer): number => {
  const address = server.httpServer?.address();
  return typeof address === 'object' && address !== null ? address.port : 0;
};

beforeAll(async () => {
  [api, collab] = await Promise.all([startUpstream(), startUpstream()]);
  outDir = await mkdtemp(join(tmpdir(), 'physalis-proxy-'));
  await writeFile(join(outDir, 'index.html'), '<!doctype html><title>test</title>');
  const proxy = webProxy({ api: api.port, collab: collab.port });
  dev = await createServer({ configFile: false, root: outDir, logLevel: 'silent', server: { host: '127.0.0.1', port: 0, strictPort: false, proxy }, optimizeDeps: { noDiscovery: true, include: [] } });
  await dev.listen();
  served = await preview({ configFile: false, root: outDir, logLevel: 'silent', build: { outDir }, preview: { host: '127.0.0.1', port: 0, proxy } });
}, 60_000);

afterAll(async () => {
  await dev.close();
  await served.close();
  for (const upstream of [api, collab]) {
    upstream.server.closeAllConnections();
    for (const socket of upstream.sockets) socket.destroy();
    await new Promise((resolve) => upstream.server.close(resolve));
  }
  await rm(outDir, { recursive: true, force: true });
});

describe('web proxy (dev and preview)', () => {
  it.each([
    ['dev', () => portOf(dev)],
    ['preview', () => portOf(served)],
  ])('[web:proxy-collab-websocket] %s: the upgrade on /collab reaches the collaboration server with 101 and the path intact', async (_mode, port) => {
    const status = await upgradeStatus(port(), '/collab/doc-1?token=abc');

    expect(status).toBe(101);
    expect(collab.upgrades).toContain('/collab/doc-1?token=abc');
    expect(api.upgrades).not.toContain('/collab/doc-1?token=abc');
  });

  it.each([
    ['dev', () => portOf(dev)],
    ['preview', () => portOf(served)],
  ])('[web:proxy-collab-websocket] %s: /api keeps going to the API without the prefix', async (_mode, port) => {
    expect(await getText(port(), '/api/health?x=1')).toBe('ok');
    expect(await getText(port(), '/api')).toBe('ok');

    expect(api.requests).toEqual(expect.arrayContaining(['/health?x=1', '/']));
    expect(collab.requests).not.toContain('/health?x=1');
  });
});

describe('web proxy: the MCP', () => {
  it('[web-api:mcp-proxy] the configuration sends /mcp to the API, without rewriting the path and without changing the Host or the Origin', () => {
    const proxy = webProxy({ api: '8787', collab: '8788' });
    const mcp = proxy['/mcp'];
    expect(mcp?.target).toBe('http://127.0.0.1:8787');
    expect(mcp?.changeOrigin).toBe(false);
    expect(mcp?.rewrite).toBeUndefined();
    expect(mcp?.ws).toBeUndefined();
    expect(proxy['/api']?.rewrite).toBeDefined();
  });

  it.each([
    ['dev', () => portOf(dev)],
    ['preview', () => portOf(served)],
  ])('[web-api:mcp-proxy] %s: a POST to /mcp reaches the API with the path intact, the page\'s Host and no Origin', async (_mode, port) => {
    const before = api.requests.length;
    const response = await fetch(`http://127.0.0.1:${String(port())}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });

    expect(await response.text()).toBe('ok');
    expect(api.requests.slice(before)).toEqual(['/mcp']);
    expect(api.heads.at(-1)).toEqual({ host: `127.0.0.1:${String(port())}`, origin: undefined });
    expect(collab.requests).not.toContain('/mcp');
  });
});
