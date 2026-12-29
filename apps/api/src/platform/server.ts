import { getRequestListener } from '@hono/node-server';
import { createServer } from 'node:http';
import { z } from 'zod';

const Address = z.object({ port: z.number() });

export interface RunningServer {
  readonly port: number;
  close(): Promise<void>;
}

export function listen(
  app: { fetch: (request: Request) => Response | Promise<Response> },
  options: { readonly port: number; readonly host?: string },
): Promise<RunningServer> {
  const listener = getRequestListener(app.fetch);
  const server = createServer((request, response) => {
    void listener(request, response);
  });
  return new Promise((resolve) => {
    server.listen(options.port, options.host ?? '127.0.0.1', () => {
      resolve({
        port: Address.parse(server.address()).port,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => {
              done();
            });
            server.closeIdleConnections();
          }),
      });
    });
  });
}
