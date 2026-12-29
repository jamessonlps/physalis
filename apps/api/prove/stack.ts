import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { GrafanaClient } from './grafana.ts';
import { run } from './run.ts';
import { ProveError, waitUntil } from './wait.ts';

export const PROJECT = 'physalis-prove';
export const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const COMPOSE_FILE = resolve(REPO_ROOT, 'infra/compose.yml');

export const SEED_EMAIL = 'dev@physalis.local';
export const PROVE_ORIGIN = 'http://127.0.0.1:5173';
export const PROVE_SERVICE_NAME = 'physalis-api-prove';

export interface StackConfig {
  readonly ports: {
    readonly postgres: number;
    readonly grafana: number;
    readonly otlpGrpc: number;
    readonly otlpHttp: number;
    readonly api: number;
  };
  readonly postgresPassword: string;
  readonly grafanaPassword: string;
  readonly seedPassword: string;
  readonly databaseUrl: string;
  readonly grafanaUrl: string;
  readonly otlpEndpoint: string;
  readonly apiUrl: string;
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
              if (address === null || typeof address === 'string') fail(new ProveError('free port unavailable'));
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

export async function createStackConfig(): Promise<StackConfig> {
  const [postgres, grafana, otlpGrpc, otlpHttp, api] = await freePorts(5);
  if (postgres === undefined || grafana === undefined || otlpGrpc === undefined || otlpHttp === undefined || api === undefined) {
    throw new ProveError('could not reserve free ports');
  }
  const postgresPassword = randomBytes(12).toString('hex');
  return {
    ports: { postgres, grafana, otlpGrpc, otlpHttp, api },
    postgresPassword,
    grafanaPassword: randomBytes(12).toString('hex'),
    seedPassword: `prove-${randomBytes(9).toString('hex')}`,
    databaseUrl: `postgres://prove:${postgresPassword}@127.0.0.1:${String(postgres)}/prove`,
    grafanaUrl: `http://127.0.0.1:${String(grafana)}`,
    otlpEndpoint: `http://127.0.0.1:${String(otlpHttp)}`,
    apiUrl: `http://127.0.0.1:${String(api)}`,
  };
}

function composeEnv(config: StackConfig): NodeJS.ProcessEnv {
  return {
    ...process.env,
    POSTGRES_USER: 'prove',
    POSTGRES_PASSWORD: config.postgresPassword,
    POSTGRES_DB: 'prove',
    POSTGRES_PORT: String(config.ports.postgres),
    GRAFANA_PORT: String(config.ports.grafana),
    OTLP_GRPC_PORT: String(config.ports.otlpGrpc),
    OTLP_HTTP_PORT: String(config.ports.otlpHttp),
    GRAFANA_ADMIN_USER: 'admin',
    GRAFANA_ADMIN_PASSWORD: config.grafanaPassword,
  };
}

function compose(config: StackConfig, args: readonly string[], timeoutMs = 180_000) {
  return run('docker', ['compose', '-p', PROJECT, '-f', COMPOSE_FILE, ...args], {
    cwd: REPO_ROOT,
    env: composeEnv(config),
    timeoutMs,
  });
}

export function grafanaClient(config: StackConfig): GrafanaClient {
  return new GrafanaClient(config.grafanaUrl, 'admin', config.grafanaPassword);
}

async function ensureImages(config: StackConfig): Promise<void> {
  const { stdout } = await compose(config, ['config', '--images']);
  for (const image of stdout.split('\n').filter((line) => line !== '')) {
    try {
      await run('docker', ['image', 'inspect', image], { cwd: REPO_ROOT });
    } catch {
      console.log(`[prove] pulling image ${image}`);
      await run('docker', ['pull', '--quiet', image], { cwd: REPO_ROOT, timeoutMs: 900_000 });
    }
  }
}

export async function teardownStack(config: StackConfig): Promise<void> {
  await compose(config, ['down', '--volumes', '--remove-orphans', '--timeout', '10']);
  const filter = `label=com.docker.compose.project=${PROJECT}`;
  const containers = await run('docker', ['ps', '-aq', '--filter', filter], { cwd: REPO_ROOT });
  const volumes = await run('docker', ['volume', 'ls', '-q', '--filter', filter], { cwd: REPO_ROOT });
  if (containers.stdout.trim() !== '' || volumes.stdout.trim() !== '') {
    throw new ProveError(`containers or volumes of project ${PROJECT} were left after down`);
  }
}

export async function startStack(config: StackConfig): Promise<void> {
  await run('docker', ['info', '--format', '{{.ServerVersion}}'], { cwd: REPO_ROOT });
  await compose(config, ['down', '--volumes', '--remove-orphans', '--timeout', '10']);
  await ensureImages(config);
  console.log(`[prove] starting postgres and lgtm of project ${PROJECT}`);
  await compose(config, ['up', '-d', '--wait', '--wait-timeout', '60']);

  const grafana = grafanaClient(config);
  await waitUntil('Grafana to answer on /api/health', () => grafana.isHealthy());
  await waitUntil('Tempo to be ready', () => grafana.isReady('tempo'));
  await waitUntil('Loki to be ready', () => grafana.isReady('loki'));
  await waitUntil('the OTLP collector to accept traces', () => acceptsOtlp(config));
}

async function acceptsOtlp(config: StackConfig): Promise<boolean> {
  const response = await fetch(`${config.otlpEndpoint}/v1/traces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resourceSpans: [] }),
    signal: AbortSignal.timeout(5000),
  });
  return response.ok;
}

export async function stopLgtm(config: StackConfig): Promise<void> {
  await compose(config, ['stop', '--timeout', '10', 'lgtm']);
  const grafana = grafanaClient(config);
  const stillUp = await grafana.isHealthy().catch(() => false);
  const collectorUp = await acceptsOtlp(config).catch(() => false);
  if (stillUp || collectorUp) throw new ProveError('the LGTM keeps answering after being stopped');
}

export async function runRepoScript(config: StackConfig, script: string, extraEnv: NodeJS.ProcessEnv = {}): Promise<void> {
  await run(process.execPath, [script], {
    cwd: REPO_ROOT,
    env: { PATH: process.env['PATH'] ?? '', DATABASE_URL: config.databaseUrl, ...extraEnv },
  });
}

export async function migrateAndSeed(config: StackConfig): Promise<void> {
  console.log('[prove] applying migrations and seed');
  await runRepoScript(config, 'packages/db/src/main.ts');
  await runRepoScript(config, 'packages/testing/src/seed-main.ts', { SEED_USER_PASSWORD: config.seedPassword });
}
