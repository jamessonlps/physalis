import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { startCollaboration } from './server.ts';

export const runtimeFile = new URL('../.runtime/endpoint.json', import.meta.url);

export async function startRuntime() {
  const collaboration = await startCollaboration();
  const token = randomUUID();
  async function handleAppend(request: IncomingMessage, response: ServerResponse) {
    if (request.method !== 'POST' || request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(403).end('Access denied.');
      return;
    }
    let body = '';
    for await (const chunk of request) {
      body += String(chunk);
      if (body.length > 16_384) throw new Error('Text exceeds the proof limit.');
    }
    const input: unknown = JSON.parse(body);
    if (!input || typeof input !== 'object' || !('text' in input) || !('ref' in input)
      || typeof input.text !== 'string' || typeof input.ref !== 'string') {
      throw new Error('Provide text and ref.');
    }
    await collaboration.append(input.text, input.ref);
    response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Attached content.');
  }
  let vite: ViteDevServer | undefined;
  try {
    vite = await createServer({
      root: fileURLToPath(new URL('..', import.meta.url)),
      configFile: false,
      logLevel: 'error',
      plugins: [{
        name: 'proof-agent-append',
        configureServer(server) {
          server.middlewares.use('/agent-append', (request, response) => {
            void handleAppend(request, response).catch((error: unknown) => {
              response.writeHead(400).end(error instanceof Error ? error.message : String(error));
            });
          });
        },
      }],
      server: {
        host: '127.0.0.1', port: 0,
        proxy: { '/collaboration': { target: collaboration.websocketUrl, ws: true } },
      },
    });
    await vite.listen();
    const address = vite.httpServer?.address();
    if (!address || typeof address === 'string') throw new Error('Vite did not open a TCP port.');
    const url = `http://127.0.0.1:${String(address.port)}`;
    return {
      ...collaboration, url, token,
      async close() {
        try { await vite?.close(); }
        finally { await collaboration.close(); }
      },
    };
  } catch (error) {
    await vite?.close();
    await collaboration.close();
    throw error;
  }
}
