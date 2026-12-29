import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { z } from 'zod';
import { PROVE_ORIGIN, PROVE_SERVICE_NAME, REPO_ROOT, type StackConfig } from './stack.ts';
import { describeError, ProveError, waitUntil } from './wait.ts';

const API_DIR = resolve(REPO_ROOT, 'apps/api');
const OUTPUT_LINES_KEPT = 40;

export const MemorySample = z.object({ rss: z.number(), heapUsed: z.number(), heapTotal: z.number(), peakRss: z.number() });
export type MemorySample = z.infer<typeof MemorySample>;

export const API_NODE_FLAGS = ['--max-semi-space-size=8', '--memory-saver-mode'] as const;

export function apiNodeArgs(probe: boolean): string[] {
  return [
    ...API_NODE_FLAGS,
    ...(probe ? ['--expose-gc'] : []),
    '--import',
    './scripts/register-instrumentation.ts',
    ...(probe ? ['--import', './prove/heap-probe.ts'] : []),
    'src/main.ts',
  ];
}

export interface StartApiOptions {
  readonly probe?: boolean;
}

export class ApiProcess {
  readonly #child: ChildProcess;
  readonly #output: string[] = [];
  #exit: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | undefined;

  private constructor(child: ChildProcess) {
    this.#child = child;
    const keep = (chunk: Buffer): void => {
      this.#output.push(...chunk.toString('utf8').split('\n').filter((line) => line !== ''));
      this.#output.splice(0, Math.max(0, this.#output.length - OUTPUT_LINES_KEPT));
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    child.once('exit', (code, signal) => {
      this.#exit = { code, signal };
    });
  }

  static start(config: StackConfig, options: StartApiOptions = {}): ApiProcess {
    const probe = options.probe === true;
    const child = spawn(process.execPath, apiNodeArgs(probe), {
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
      },
      stdio: probe ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
    });
    return new ApiProcess(child);
  }

  get pid(): number {
    const { pid } = this.#child;
    if (pid === undefined) throw new ProveError('the API never started');
    return pid;
  }

  get exited(): boolean {
    return this.#exit !== undefined;
  }

  recentOutput(): string {
    return this.#output.join('\n');
  }

  async waitHealthy(config: StackConfig): Promise<void> {
    try {
      await waitUntil('the API to answer 200 on /health', async () => {
        if (this.#exit !== undefined) {
          throw new ProveError(`the API exited (code ${String(this.#exit.code)}) before coming up`);
        }
        const response = await fetch(`${config.apiUrl}/health`, { signal: AbortSignal.timeout(3000) });
        return response.status === 200;
      });
    } catch (error) {
      throw new ProveError(`${describeError(error)}\n--- API output ---\n${this.recentOutput()}`);
    }
  }

  memory(): Promise<MemorySample> {
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        this.#child.off('message', onMessage);
        fail(new ProveError('the API did not answer the memory reading in 10 s'));
      }, 10_000);
      const onMessage = (message: unknown): void => {
        const sample = MemorySample.safeParse(message);
        if (!sample.success) return;
        clearTimeout(timer);
        this.#child.off('message', onMessage);
        done(sample.data);
      };
      this.#child.on('message', onMessage);
      if (!this.#child.send({ type: 'memory' })) fail(new ProveError('the API IPC channel is not open'));
    });
  }

  async stop(): Promise<void> {
    if (this.#exit !== undefined) return;
    const exited = new Promise<void>((done) => {
      this.#child.once('exit', () => {
        done();
      });
    });
    this.#child.kill('SIGTERM');
    const timer = setTimeout(() => {
      this.#child.kill('SIGKILL');
    }, 15_000);
    await exited;
    clearTimeout(timer);
  }
}
