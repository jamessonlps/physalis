import { createServer as createHttpServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import type { Server, Socket } from 'node:net';

export interface RunningFaultServer {
  endpoint: string;
  stop: () => Promise<void>;
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the server did not open a TCP port');
  return address.port;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
}

function serving(server: Server, port: number, sockets: Set<Socket>): RunningFaultServer {
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  return {
    endpoint: `http://127.0.0.1:${String(port)}`,
    stop: async () => {
      for (const socket of sockets) socket.destroy();
      await close(server);
    },
  };
}

export async function closedPortEndpoint(): Promise<string> {
  const server = createTcpServer();
  const port = await listen(server);
  await close(server);
  return `http://127.0.0.1:${String(port)}`;
}

export async function startSilentServer(): Promise<RunningFaultServer> {
  const sockets = new Set<Socket>();
  const server = createTcpServer();
  return serving(server, await listen(server), sockets);
}

export async function startBogusS3Server(): Promise<RunningFaultServer> {
  const sockets = new Set<Socket>();
  const server = createHttpServer((request, response) => {
    request.resume();
    const url = request.url ?? '';
    if (url.includes('empty')) {
      response.writeHead(204).end();
    } else if (url.includes('slow')) {
      response.writeHead(200, { 'content-length': '1048576' });
      response.write(Buffer.alloc(1024));
    } else {
      response.writeHead(200, { 'content-type': 'text/html' }).end('<html>this is not an S3</html>');
    }
  });
  return serving(server, await listen(server), sockets);
}

export type MultipartFault = 'part_without_etag' | 'complete_error_in_200' | 'wrong_size_after_complete';

export interface RunningMultipartFaultServer extends RunningFaultServer {
  readonly requests: readonly string[];
}

export async function startMultipartFaultServer(fault: MultipartFault): Promise<RunningMultipartFaultServer> {
  const sockets = new Set<Socket>();
  const requests: string[] = [];
  const server = createHttpServer((request, response) => {
    request.resume();
    const url = request.url ?? '';
    const method = request.method ?? '';
    requests.push(`${method} ${url}`);
    const query = new URL(url, 'http://127.0.0.1').searchParams;
    request.on('end', () => {
      if (method === 'POST' && query.has('uploads')) {
        response.writeHead(200, { 'content-type': 'application/xml' }).end('<?xml version="1.0"?><InitiateMultipartUploadResult><UploadId>test-upload</UploadId></InitiateMultipartUploadResult>');
      } else if (method === 'PUT' && query.has('partNumber')) {
        response.writeHead(200, fault === 'part_without_etag' ? {} : { etag: `"part-${query.get('partNumber') ?? ''}"` }).end();
      } else if (method === 'POST' && query.has('uploadId')) {
        const body =
          fault === 'complete_error_in_200'
            ? '<?xml version="1.0"?><Error><Code>InternalError</Code><Message>failed to assemble</Message></Error>'
            : '<?xml version="1.0"?><CompleteMultipartUploadResult><ETag>"assembled-2"</ETag></CompleteMultipartUploadResult>';
        response.writeHead(200, { 'content-type': 'application/xml' }).end(body);
      } else if (method === 'HEAD') {
        response.writeHead(200, { 'content-length': '1' }).end();
      } else {
        response.writeHead(204).end();
      }
    });
  });
  const port = await listen(server);
  return { ...serving(server, port, sockets), requests };
}
