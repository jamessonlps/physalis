import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const PROJECT = 'physalis-e2e';
export const REPO_ROOT = resolve(import.meta.dirname, '../../..');
export const WEB_DIR = resolve(REPO_ROOT, 'apps/web');
const API_DIR = resolve(REPO_ROOT, 'apps/api');
const WORKER_DIR = resolve(REPO_ROOT, 'apps/worker');
const COLLAB_DIR = resolve(REPO_ROOT, 'apps/collab');
const COMPOSE_FILE = resolve(REPO_ROOT, 'infra/compose.yml');
const WAIT_LIMIT_MS = 60_000;
const OUTPUT_LINES_KEPT = 40;

export const SEED_EMAIL = 'dev@physalis.local';

export const BACKUP_ROOT_LABEL = '/home/e2e/Physalis/backups';

export const BACKUP_ROOT_FOLDERS = ['Google Drive', 'OneDrive'] as const;

export const S3_BUCKET = 'physalis-attachments';

export class E2eError extends Error {
  override readonly name = 'E2eError';
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface E2eConfig {
  readonly ports: {
    readonly postgres: number;
    readonly api: number;
    readonly web: number;
    readonly s3: number;
    readonly collab: number;
    readonly oidc: number;
    readonly github: number;
  };
  readonly postgresPassword: string;
  readonly seedPassword: string;
  readonly account: { readonly email: string; readonly password: string };
  readonly databaseUrl: string;
  readonly webOrigin: string;
  readonly apiUrl: string;
  readonly collabUrl: string;
  readonly s3: { readonly endpoint: string; readonly bucket: string; readonly accessKeyId: string; readonly secretAccessKey: string };
  readonly oidc: { readonly url: string; readonly clientId: string; readonly clientSecret: string };
  readonly githubUrl: string;
  readonly workerDir: string;
  readonly workerHeartbeatFile: string;
  readonly backupRoot: string;
}

async function freePorts(count: number): Promise<number[]> {
  const servers = Array.from({ length: count }, () => createServer());
  try {
    return await Promise.all(
      servers.map(
        (server) =>
          new Promise<number>((done, fail) => {
            server.once('error', fail);
            server.listen(0, '127.0.0.1', () => {
              const address = server.address();
              if (address === null || typeof address === 'string') fail(new E2eError('no free port available'));
              else done(address.port);
            });
          }),
      ),
    );
  } finally {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((done) => {
            server.close(() => {
              done();
            });
          }),
      ),
    );
  }
}

export async function createConfig(): Promise<E2eConfig> {
  const [postgres, api, web, s3, collab, oidc, github] = await freePorts(7);
  if (postgres === undefined || api === undefined || web === undefined || s3 === undefined || collab === undefined || oidc === undefined || github === undefined) {
    throw new E2eError('could not reserve free ports');
  }
  const postgresPassword = randomBytes(12).toString('hex');
  const workerDir = await mkdtemp(join(tmpdir(), 'physalis-e2e-worker-'));
  const backupRoot = join(workerDir, 'backup-root');
  for (const folder of BACKUP_ROOT_FOLDERS) await mkdir(join(backupRoot, folder), { recursive: true });
  return {
    ports: { postgres, api, web, s3, collab, oidc, github },
    githubUrl: `http://127.0.0.1:${String(github)}`,
    postgresPassword,
    seedPassword: `e2e-${randomBytes(9).toString('hex')}`,
    account: { email: `account-${randomBytes(4).toString('hex')}@e2e.physalis.local`, password: `account-${randomBytes(12).toString('hex')}` },
    databaseUrl: `postgres://e2e:${postgresPassword}@127.0.0.1:${String(postgres)}/e2e`,
    webOrigin: `http://127.0.0.1:${String(web)}`,
    apiUrl: `http://127.0.0.1:${String(api)}`,
    collabUrl: `http://127.0.0.1:${String(collab)}`,
    s3: {
      endpoint: `http://127.0.0.1:${String(s3)}`,
      bucket: S3_BUCKET,
      accessKeyId: `AK${randomBytes(9).toString('hex').toUpperCase()}`,
      secretAccessKey: randomBytes(20).toString('hex'),
    },
    oidc: {
      url: `http://127.0.0.1:${String(oidc)}`,
      clientId: `e2e-${randomBytes(6).toString('hex')}.apps.e2e.physalis.local`,
      clientSecret: randomBytes(24).toString('hex'),
    },
    workerDir,
    workerHeartbeatFile: join(workerDir, 'worker.heartbeat'),
    backupRoot,
  };
}

export async function removeWorkerDir(config: E2eConfig): Promise<void> {
  await rm(config.workerDir, { recursive: true, force: true });
}

interface RunOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}

function run(command: string, args: readonly string[], options: RunOptions): Promise<string> {
  const label = [command, ...args.slice(0, 3)].join(' ');
  return new Promise((done, fail) => {
    execFile(
      command,
      [...args],
      { cwd: options.cwd, env: options.env, timeout: options.timeoutMs ?? 120_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error === null) {
          done(stdout);
          return;
        }
        const tail = (stderr === '' ? stdout : stderr).trim().split('\n').slice(-15).join('\n');
        fail(new E2eError(`"${label}" failed: ${error.message.split('\n')[0] ?? ''}\n${tail}`));
      },
    );
  });
}

async function waitUntil(description: string, check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  let lastError: string | undefined;
  for (;;) {
    try {
      if (await check()) return;
      lastError = undefined;
    } catch (error) {
      lastError = describeError(error);
    }
    if (Date.now() >= deadline) {
      throw new E2eError(`Timed out after ${String(WAIT_LIMIT_MS / 1000)} s waiting for: ${description}${lastError === undefined ? '' : ` (last error: ${lastError})`}`);
    }
    await sleep(500);
  }
}

function composeEnv(config: E2eConfig): NodeJS.ProcessEnv {
  return {
    PATH: process.env['PATH'] ?? '',
    HOME: process.env['HOME'] ?? '',
    POSTGRES_USER: 'e2e',
    POSTGRES_PASSWORD: config.postgresPassword,
    POSTGRES_DB: 'e2e',
    POSTGRES_PORT: String(config.ports.postgres),
    S3_PORT: String(config.ports.s3),
    S3_ACCESS_KEY_ID: config.s3.accessKeyId,
    S3_SECRET_ACCESS_KEY: config.s3.secretAccessKey,
    GRAFANA_ADMIN_PASSWORD: randomBytes(12).toString('hex'),
  };
}

function compose(config: E2eConfig, args: readonly string[], timeoutMs = 180_000): Promise<string> {
  return run('docker', ['compose', '-p', PROJECT, '-f', COMPOSE_FILE, '--profile', 'storage', ...args], {
    cwd: REPO_ROOT,
    env: composeEnv(config),
    timeoutMs,
  });
}

async function leftovers(): Promise<string> {
  const filter = `label=com.docker.compose.project=${PROJECT}`;
  const env = { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '' };
  const containers = await run('docker', ['ps', '-aq', '--filter', filter], { cwd: REPO_ROOT, env });
  const volumes = await run('docker', ['volume', 'ls', '-q', '--filter', filter], { cwd: REPO_ROOT, env });
  return `${containers}${volumes}`.trim();
}

export async function teardownInfra(config: E2eConfig): Promise<void> {
  await compose(config, ['down', '--volumes', '--remove-orphans', '--timeout', '10']);
  if ((await leftovers()) !== '') throw new E2eError(`containers or volumes of project ${PROJECT} left over after down`);
}

export async function startInfra(config: E2eConfig): Promise<void> {
  await run('docker', ['info', '--format', '{{.ServerVersion}}'], { cwd: REPO_ROOT, env: composeEnv(config) });
  await compose(config, ['down', '--volumes', '--remove-orphans', '--timeout', '10']);
  console.log(`[e2e] starting the project's postgres and S3 ${PROJECT}`);
  await compose(config, ['up', '-d', '--wait', '--wait-timeout', '90', 'postgres', 'seaweedfs'], 900_000);
  await compose(config, ['run', '--rm', '--no-deps', 'seaweedfs-init'], 180_000);
}

export async function migrateAndSeed(config: E2eConfig): Promise<void> {
  console.log('[e2e] applying migrations, queue schema and seed');
  const env = { PATH: process.env['PATH'] ?? '', DATABASE_URL: config.databaseUrl };
  await run(process.execPath, ['packages/db/src/main.ts'], { cwd: REPO_ROOT, env });
  await run(process.execPath, ['packages/core/src/queue/install/main.ts'], { cwd: REPO_ROOT, env });
  await run(process.execPath, ['packages/testing/src/seed-main.ts'], {
    cwd: REPO_ROOT,
    env: { ...env, SEED_USER_PASSWORD: config.seedPassword },
  });
}

export async function createDisposableAccount(config: E2eConfig): Promise<void> {
  console.log('[e2e] creating the throwaway account');
  const args = ['src/create-account/main.ts', '--email', config.account.email, '--name', 'Disposable account', '--workspace', 'Disposable workspace', '--password-stdin'];
  await new Promise<void>((done, fail) => {
    const child = spawn(process.execPath, args, { cwd: API_DIR, env: { PATH: process.env['PATH'] ?? '', DATABASE_URL: config.databaseUrl }, stdio: ['pipe', 'pipe', 'pipe'] });
    const output: string[] = [];
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => output.push(chunk.toString('utf8')));
    child.once('error', fail);
    child.once('exit', (code) => {
      if (code === 0) done();
      else fail(new E2eError(`the throwaway account was not created (code ${String(code)}):\n${output.join('').trim()}`));
    });
    child.stdin.end(`${config.account.password}\n`);
  });
}

export async function setDisposableAccountLocale(config: E2eConfig): Promise<void> {
  const headers = { 'Content-Type': 'application/json', Origin: config.webOrigin };
  const login = await fetch(`${config.apiUrl}/auth/login`, { method: 'POST', headers, body: JSON.stringify(config.account), signal: AbortSignal.timeout(10_000) });
  const cookie = login.headers.getSetCookie().map((value) => value.split(';', 1)[0]).join('; ');
  if (!login.ok || cookie === '') throw new E2eError(`the throwaway account did not sign in (status ${String(login.status)})`);
  const saved = await fetch(`${config.apiUrl}/me`, {
    method: 'PATCH',
    headers: { ...headers, Cookie: cookie, 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ locale: 'en' }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!saved.ok) throw new E2eError(`the throwaway account did not take the locale (status ${String(saved.status)})`);
}

export async function buildWeb(): Promise<void> {
  console.log('[e2e] building the interface');
  await run(process.execPath, [resolve(WEB_DIR, 'node_modules/vite/bin/vite.js'), 'build'], {
    cwd: WEB_DIR,
    env: { PATH: process.env['PATH'] ?? '' },
    timeoutMs: 300_000,
  });
}

export class ChildService {
  readonly #name: string;
  readonly #child: ChildProcess;
  readonly #output: string[] = [];
  #exitCode: number | null | undefined;

  constructor(name: string, command: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
    this.#name = name;
    this.#child = spawn(command, [...args], { cwd: options.cwd, env: options.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = (chunk: Buffer): void => {
      this.#output.push(...chunk.toString('utf8').split('\n').filter((line) => line !== ''));
      this.#output.splice(0, Math.max(0, this.#output.length - OUTPUT_LINES_KEPT));
    };
    this.#child.stdout?.on('data', keep);
    this.#child.stderr?.on('data', keep);
    this.#child.once('exit', (code) => {
      this.#exitCode = code;
    });
  }

  async waitFor(description: string, check: () => boolean | Promise<boolean>): Promise<void> {
    try {
      await waitUntil(description, async () => {
        if (this.#exitCode !== undefined) throw new E2eError(`${this.#name} exited (code ${String(this.#exitCode)}) before it came up`);
        return check();
      });
    } catch (error) {
      throw new E2eError(`${describeError(error)}\n--- output of ${this.#name} ---\n${this.#output.join('\n')}`);
    }
  }

  async waitHealthy(url: string): Promise<void> {
    await this.waitFor(`${this.#name} to answer 200 at ${url}`, async () => {
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      return response.status === 200;
    });
  }

  async stop(): Promise<void> {
    if (this.#exitCode !== undefined || this.#child.signalCode !== null) return;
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

  async stopClean(limitMs = 15_000): Promise<void> {
    if (this.#exitCode === undefined && this.#child.signalCode === null) {
      const exited = new Promise<void>((done) => {
        this.#child.once('exit', () => {
          done();
        });
      });
      const state = { timedOut: false };
      const timer = setTimeout(() => {
        state.timedOut = true;
        this.#child.kill('SIGKILL');
      }, limitMs);
      this.#child.kill('SIGTERM');
      await exited;
      clearTimeout(timer);
      if (state.timedOut) throw new E2eError(`${this.#name} did not exit within ${String(limitMs / 1000)} s after SIGTERM\n--- output ---\n${this.#output.join('\n')}`);
    }
    if (this.#exitCode !== 0) {
      throw new E2eError(`${this.#name} exited with ${String(this.#exitCode ?? this.#child.signalCode)} instead of code 0\n--- output ---\n${this.#output.join('\n')}`);
    }
  }
}

function s3Env(config: E2eConfig): Record<string, string> {
  return {
    S3_ENDPOINT: config.s3.endpoint,
    S3_BUCKET: config.s3.bucket,
    S3_REGION: 'us-east-1',
    S3_ACCESS_KEY_ID: config.s3.accessKeyId,
    S3_SECRET_ACCESS_KEY: config.s3.secretAccessKey,
  };
}

const E2E_SECRETS_KEY = randomBytes(32).toString('base64');

export function startApi(config: E2eConfig): ChildService {
  return new ChildService(
    'a API',
    process.execPath,
    ['--max-semi-space-size=8', '--memory-saver-mode', '--import', './scripts/register-instrumentation.ts', 'src/main.ts'],
    {
      cwd: API_DIR,
      env: {
        PATH: process.env['PATH'] ?? '',
        DATABASE_URL: config.databaseUrl,
        API_PORT: String(config.ports.api),
        ALLOWED_ORIGINS: config.webOrigin,
        COOKIE_SECURE: 'false',
        API_VALIDATE_RESPONSES: 'true',
        MCP_RATE_LIMIT_PER_MINUTE: '1000',
        TELEMETRY_ENABLED: 'false',
        OTEL_DEPLOYMENT_ENVIRONMENT: 'e2e',
        AI_PROVIDER: 'fake',
        SECRETS_KEY: E2E_SECRETS_KEY,
        ...s3Env(config),
        GOOGLE_CLIENT_ID: config.oidc.clientId,
        GOOGLE_CLIENT_SECRET: config.oidc.clientSecret,
        GOOGLE_ISSUER: config.oidc.url,
        BACKUP_BROWSE_ROOT: config.backupRoot,
        BACKUP_BROWSE_ROOT_LABEL: BACKUP_ROOT_LABEL,
      },
    },
  );
}

export async function startFakeOidc(config: E2eConfig): Promise<ChildService> {
  const oidc = new ChildService('the fake OIDC provider', process.execPath, ['packages/testing/src/oidc-main.ts'], {
    cwd: REPO_ROOT,
    env: {
      PATH: process.env['PATH'] ?? '',
      OIDC_FAKE_PORT: String(config.ports.oidc),
      OIDC_FAKE_CLIENT_ID: config.oidc.clientId,
      OIDC_FAKE_CLIENT_SECRET: config.oidc.clientSecret,
      OIDC_FAKE_REDIRECT_URI: `${config.webOrigin}/api/auth/google/callback`,
    },
  });
  await oidc.waitHealthy(`${config.oidc.url}/.well-known/openid-configuration`);
  return oidc;
}

export async function startFakeGithub(config: E2eConfig): Promise<ChildService> {
  const github = new ChildService('the fake GitHub', process.execPath, ['packages/testing/src/github-main.ts'], {
    cwd: REPO_ROOT,
    env: { PATH: process.env['PATH'] ?? '', FAKE_GITHUB_PORT: String(config.ports.github) },
  });
  await github.waitHealthy(`${config.githubUrl}/__test/health`);
  return github;
}

export function startPreview(config: E2eConfig): ChildService {
  return new ChildService(
    'a interface',
    process.execPath,
    [resolve(WEB_DIR, 'node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(config.ports.web), '--strictPort'],
    { cwd: WEB_DIR, env: { PATH: process.env['PATH'] ?? '', API_PORT: String(config.ports.api), COLLAB_PORT: String(config.ports.collab) } },
  );
}

export async function startWorker(config: E2eConfig): Promise<ChildService> {
  const worker = new ChildService(
    'o worker',
    process.execPath,
    ['--max-semi-space-size=8', '--import', './scripts/register-instrumentation.ts', 'src/main.ts'],
    {
      cwd: WORKER_DIR,
      env: {
        PATH: process.env['PATH'] ?? '',
        DATABASE_URL: config.databaseUrl,
        WORKER_HEARTBEAT_FILE: config.workerHeartbeatFile,
        WORKER_HEARTBEAT_SECONDS: '2',
        WORKER_STOP_TIMEOUT_SECONDS: '10',
        WORKER_TICK_SECONDS: '1',
        TELEMETRY_ENABLED: 'false',
        OTEL_DEPLOYMENT_ENVIRONMENT: 'e2e',
        ...s3Env(config),
        SECRETS_KEY: E2E_SECRETS_KEY,
        GITHUB_API_URL: config.githubUrl,
      },
    },
  );
  await worker.waitFor("the worker's first heartbeat", () => stat(config.workerHeartbeatFile).then(() => true, () => false));
  return worker;
}

export async function startCollab(config: E2eConfig): Promise<ChildService> {
  const collab = new ChildService(
    'o collab',
    process.execPath,
    ['--max-semi-space-size=8', '--import', './scripts/register-instrumentation.ts', 'src/main.ts'],
    {
      cwd: COLLAB_DIR,
      env: {
        PATH: process.env['PATH'] ?? '',
        DATABASE_URL: config.databaseUrl,
        ALLOWED_ORIGINS: config.webOrigin,
        COLLAB_PORT: String(config.ports.collab),
        COLLAB_HOST: '127.0.0.1',
        COLLAB_DEBOUNCE_MS: '200',
        COLLAB_STOP_TIMEOUT_SECONDS: '5',
        TELEMETRY_ENABLED: 'false',
        OTEL_DEPLOYMENT_ENVIRONMENT: 'e2e',
      },
    },
  );
  await collab.waitHealthy(`${config.collabUrl}/health`);
  return collab;
}
