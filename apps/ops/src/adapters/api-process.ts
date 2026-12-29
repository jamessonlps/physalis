import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { stopApi, waitForApiReady } from '../restore/api-lifecycle.ts';

export const API_NODE_ARGS: readonly string[] = ['--max-semi-space-size=8', '--memory-saver-mode', '--import', './scripts/register-instrumentation.ts', 'src/main.ts'];

const HOST = '127.0.0.1';
const READY_REQUEST_TIMEOUT_MS = 2_000;

const ListeningAddress = z.object({ port: z.number().int().positive() });

async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, HOST);
  await once(server, 'listening');
  const { port } = ListeningAddress.parse(server.address());
  server.close();
  await once(server, 'close');
  return port;
}

export interface TemporaryApi {
  readonly baseUrl: string;
  stop(): Promise<void>;
}

export async function startTemporaryApi(input: { readonly apiDir: string; readonly databaseUrl: string; readonly signal: AbortSignal }): Promise<TemporaryApi> {
  const port = await freePort();
  const baseUrl = `http://${HOST}:${String(port)}`;
  const child = spawn(process.execPath, [...API_NODE_ARGS], {
    cwd: input.apiDir,
    env: {
      PATH: process.env['PATH'],
      DATABASE_URL: input.databaseUrl,
      API_HOST: HOST,
      API_PORT: String(port),
      TELEMETRY_ENABLED: 'false',
      API_VALIDATE_RESPONSES: 'true',
    },
    stdio: 'ignore',
  });
  let exited = false;
  const exit = new Promise<void>((resolve) => {
    const markExited = (): void => {
      exited = true;
      resolve();
    };
    child.once('exit', markExited);
    child.once('error', markExited);
  });
  const stop = () =>
    stopApi({
      exited: () => exited,
      exit,
      kill: (signal) => child.kill(signal),
      sleep: (ms) => sleep(ms, undefined, { ref: false }),
    });
  try {
    await waitForApiReady({
      ready: () =>
        fetch(`${baseUrl}/health/ready`, { signal: AbortSignal.timeout(READY_REQUEST_TIMEOUT_MS) }).then(
          (response) => response.status === 200,
          () => false,
        ),
      exited: () => exited,
      now: () => Date.now(),
      sleep: (ms) => sleep(ms),
      signal: input.signal,
    });
  } catch (error) {
    await stop();
    throw error;
  }
  return { baseUrl, stop };
}
