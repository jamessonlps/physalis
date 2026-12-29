import { MeResponse, type TaskPriority } from '@physalis/contracts';
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { loadavg } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { SESSION_COOKIE } from '../../src/platform/deps.ts';
import type { ApiClient, PoolTask, Target, Timed } from '../api-client.ts';
import { LOAD_MIX, runLoad, type LoadClient, type LoadKind } from '../load-mix.ts';
import { PROVE_ORIGIN, PROVE_SERVICE_NAME, REPO_ROOT, type StackConfig } from '../stack.ts';
import { describeError, ProveError, waitUntil } from '../wait.ts';
import { percentile } from './statistics.ts';

export const API_DIR = resolve(REPO_ROOT, 'apps/api');

export function commandLineArgs(): string[] {
  const args = process.argv.slice(2);
  return args[0] === '--' ? args.slice(1) : args;
}
export const PROBE = resolve(import.meta.dirname, 'probe.ts');
export const MB = 1024 * 1024;

export const mb = (bytes: number): number => Math.round((bytes / MB) * 10) / 10;
export const loadavgOneMin = (): number => Math.round((loadavg()[0] ?? 0) * 100) / 100;
export const isoNow = (): string => new Date().toISOString();

export const formatDecimal = (value: number, digits = 1): string => value.toFixed(digits);

export class Jsonl {
  readonly path: string;

  constructor(folder: string, name: string) {
    mkdirSync(folder, { recursive: true });
    this.path = resolve(folder, name);
  }

  write(record: Readonly<Record<string, unknown>>): void {
    appendFileSync(this.path, `${JSON.stringify(record)}\n`);
  }
}

const HeapSpace = z.object({ size: z.number(), used: z.number(), physical: z.number() });
export const Reading = z.object({
  type: z.literal('probe'),
  id: z.number(),
  rss: z.number(),
  heapTotal: z.number(),
  heapUsed: z.number(),
  external: z.number(),
  arrayBuffers: z.number(),
  peakRss: z.number(),
  totalPhysical: z.number(),
  malloced: z.number(),
  spaces: z.record(z.string(), HeapSpace),
});
export type Reading = z.infer<typeof Reading>;

export function readingInMb(reading: Reading): Record<string, unknown> {
  return {
    rss: mb(reading.rss),
    heapUsed: mb(reading.heapUsed),
    heapTotal: mb(reading.heapTotal),
    external: mb(reading.external),
    arrayBuffers: mb(reading.arrayBuffers),
    peakRss: mb(reading.peakRss),
    totalPhysical: mb(reading.totalPhysical),
    malloced: mb(reading.malloced),
    spaces: Object.fromEntries(Object.entries(reading.spaces).map(([name, space]) => [name, { size: mb(space.size), used: mb(space.used), physical: mb(space.physical) }])),
  };
}

export class ApiChild {
  readonly #child: ChildProcess;
  readonly #output: string[] = [];
  readonly startedAt = performance.now();
  readyAt: number | undefined;
  #sequence = 0;

  constructor(config: StackConfig, args: readonly string[], environment: NodeJS.ProcessEnv = {}) {
    this.#child = spawn(process.execPath, [...args], {
      cwd: API_DIR,
      env: {
        PATH: process.env['PATH'] ?? '',
        DATABASE_URL: config.databaseUrl,
        API_PORT: String(config.ports.api),
        ALLOWED_ORIGINS: PROVE_ORIGIN,
        COOKIE_SECURE: 'false',
        API_VALIDATE_RESPONSES: 'true',
        TELEMETRY_ENABLED: 'true',
        OTEL_DEPLOYMENT_ENVIRONMENT: 'prove',
        OTEL_EXPORTER_OTLP_ENDPOINT: config.otlpEndpoint,
        OTEL_SERVICE_NAME: PROVE_SERVICE_NAME,
        ...environment,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    const keep = (chunk: Buffer): void => {
      const text = chunk.toString('utf8');
      if (this.readyAt === undefined && text.includes('"api listening"')) this.readyAt = performance.now();
      this.#output.push(...text.split('\n').filter((line) => line !== ''));
      this.#output.splice(0, Math.max(0, this.#output.length - 40));
    };
    this.#child.stdout?.on('data', keep);
    this.#child.stderr?.on('data', keep);
  }

  get exited(): boolean {
    return this.#child.exitCode !== null || this.#child.signalCode !== null;
  }

  recentOutput(): string {
    return this.#output.join('\n');
  }

  async waitHealthy(config: StackConfig, intervalMs = 500): Promise<void> {
    try {
      await waitUntil(
        'the API to answer 200 on /health',
        async () => {
          if (this.exited) throw new ProveError('the API exited before coming up');
          const response = await fetch(`${config.apiUrl}/health`, { signal: AbortSignal.timeout(3000) });
          return response.status === 200;
        },
        { intervalMs: intervalMs },
      );
    } catch (error) {
      throw new ProveError(`${describeError(error)}\n--- API output ---\n${this.recentOutput()}`);
    }
  }

  read(gc: boolean): Promise<Reading> {
    this.#sequence += 1;
    const id = this.#sequence;
    return new Promise((done, fail) => {
      const deadline = setTimeout(() => {
        this.#child.off('message', onReceive);
        fail(new ProveError('the API probe did not answer in 20 s'));
      }, 20_000);
      const onReceive = (message: unknown): void => {
        const reading = Reading.safeParse(message);
        if (!reading.success || reading.data.id !== id) return;
        clearTimeout(deadline);
        this.#child.off('message', onReceive);
        done(reading.data);
      };
      this.#child.on('message', onReceive);
      if (!this.#child.send({ type: 'probe', id, gc })) fail(new ProveError('the API IPC channel is not open'));
    });
  }

  async stop(): Promise<void> {
    if (this.exited) return;
    const exited = new Promise<void>((done) => {
      this.#child.once('exit', () => {
        done();
      });
    });
    this.#child.kill('SIGTERM');
    const deadline = setTimeout(() => {
      this.#child.kill('SIGKILL');
    }, 15_000);
    await exited;
    clearTimeout(deadline);
  }
}

export interface TimedRequest {
  readonly type: LoadKind;
  readonly status: number | null;
  readonly ms: number;
  readonly t: number;
}

export class TimedClient implements LoadClient {
  readonly requests: TimedRequest[] = [];
  readonly #api: ApiClient;
  readonly #onFinish: ((request: TimedRequest) => Promise<void>) | undefined;

  constructor(api: ApiClient, onFinish?: (request: TimedRequest) => Promise<void>) {
    this.#api = api;
    this.#onFinish = onFinish;
  }

  async #measure<T extends Timed>(type: LoadKind, call: () => Promise<T>): Promise<T> {
    const start = performance.now();
    let result: T;
    try {
      result = await call();
    } catch (error) {
      const request = { type, status: null, ms: performance.now() - start, t: performance.now() };
      this.requests.push(request);
      throw error;
    }
    const request = { type, status: result.status, ms: result.ms, t: performance.now() };
    this.requests.push(request);
    if (this.#onFinish !== undefined) await this.#onFinish(request);
    return result;
  }

  hierarchy(workspaceId: string): Promise<Timed> {
    return this.#measure('hierarchy', () => this.#api.hierarchy(workspaceId));
  }

  listTasks(workspaceId: string, listId: string, cursor?: string): Promise<Timed & { readonly tasks: readonly PoolTask[]; readonly nextCursor: string | null }> {
    return this.#measure('list', () => this.#api.listTasks(workspaceId, listId, cursor));
  }

  readTask(workspaceId: string, taskId: string, path: '' | '/subtasks' | '/activity'): Promise<Timed> {
    return this.#measure(path === '' ? 'task' : path === '/subtasks' ? 'subtasks' : 'activity', () => this.#api.readTask(workspaceId, taskId, path));
  }

  myWork(workspaceId: string, today: string): Promise<Timed> {
    return this.#measure('myWork', () => this.#api.myWork(workspaceId, today));
  }

  searchTasks(workspaceId: string, q: string): Promise<Timed> {
    return this.#measure('search', () => this.#api.searchTasks(workspaceId, q));
  }

  patchTask(workspaceId: string, task: PoolTask, priority: TaskPriority): Promise<Timed & { readonly revision: number | undefined }> {
    return this.#measure('patch', () => this.#api.patchTask(workspaceId, task, priority));
  }

  createTask(target: Target, title: string): Promise<Timed> {
    return this.#measure('create', () => this.#api.createTask(target, title));
  }
}

export interface Session {
  readonly token: string;
  readonly cookie: string;
  readonly me: MeResponse;
}

export async function signIn(baseUrl: string, origin: string, email: string, password: string): Promise<Session> {
  const response = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status !== 200) throw new ProveError(`login should return 200, got ${String(response.status)}`);
  const cookie = response.headers.getSetCookie().map((line) => line.split(';')[0] ?? '').find((line) => line.startsWith(`${SESSION_COOKIE}=`));
  if (cookie === undefined) throw new ProveError('login did not set the session cookie');
  return { token: cookie.slice(SESSION_COOKIE.length + 1), cookie, me: MeResponse.parse(await response.json()) };
}

export async function timedGet(url: string, token: string): Promise<{ status: number | null; ms: number; body: string }> {
  const start = performance.now();
  try {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
    const body = await response.text();
    return { status: response.status, ms: performance.now() - start, body };
  } catch {
    return { status: null, ms: performance.now() - start, body: '' };
  }
}

export function sampler(intervalMs: number, sample: () => Promise<void>): { stop(): Promise<void> } {
  const state = { active: true };
  const active = (): boolean => state.active;
  const loop = (async () => {
    while (active()) {
      await sample().catch(() => undefined);
      const end = Date.now() + intervalMs;
      while (active() && Date.now() < end) await sleep(Math.min(250, end - Date.now()));
    }
  })();
  return {
    stop: async () => {
      state.active = false;
      await loop;
    },
  };
}

const CYCLE = 100;

export interface Round {
  readonly requests: readonly TimedRequest[];
  readonly errors: readonly string[];
  readonly durationMs: number;
}

export async function runClients(clients: readonly { readonly api: ApiClient; readonly target: Target }[], durationMs: number): Promise<Round> {
  const start = performance.now();
  const end = start + durationMs;
  const today = new Date().toISOString().slice(0, 10);
  const errors: string[] = [];
  const timedClients = clients.map((client) => new TimedClient(client.api));
  await Promise.all(
    clients.map(async (client, index) => {
      const timed = timedClients[index];
      if (timed === undefined) return;
      while (performance.now() < end) {
        try {
          await runLoad(timed, client.target, CYCLE, today);
        } catch (error) {
          errors.push(describeError(error).slice(0, 200));
          await sleep(100);
        }
      }
    }),
  );
  return { requests: timedClients.flatMap((timed) => timed.requests), errors, durationMs: performance.now() - start };
}

export function percentilesText(ms: readonly number[]): string {
  if (ms.length === 0) return '—';
  return `${formatDecimal(percentile(ms, 50))} / ${formatDecimal(percentile(ms, 95))} / ${formatDecimal(percentile(ms, 99))}`;
}

export function rowsByType(requests: readonly TimedRequest[]): string[][] {
  return LOAD_MIX.map((entry) => {
    const ms = requests.filter((request) => request.type === entry.kind).map((request) => request.ms);
    if (ms.length === 0) return [entry.label, '0', '—', '—', '—'];
    return [entry.label, String(ms.length), formatDecimal(percentile(ms, 50), 1), formatDecimal(percentile(ms, 95), 1), formatDecimal(percentile(ms, 99), 1)];
  });
}
