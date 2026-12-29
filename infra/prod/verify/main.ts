import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

async function mcpToolNames(): Promise<string[]> {
  const source = await readFile(join(REPO_ROOT, 'packages/contracts/src/mcp.ts'), 'utf8');
  const block = /export const MCP_TOOL_NAMES = \[([^\]]*)\] as const;/.exec(source)?.[1];
  if (block === undefined) throw new VerifyError('MCP_TOOL_NAMES not found in packages/contracts/src/mcp.ts');
  return [...block.matchAll(/'([a-z_]+)'/g)].map((match) => match[1] ?? '');
}
async function docSchemaVersion(): Promise<number> {
  const source = await readFile(join(REPO_ROOT, 'packages/contracts/src/docs.ts'), 'utf8');
  const version = /export const DOC_EDITOR_SCHEMA_VERSION = (\d+);/.exec(source)?.[1];
  if (version === undefined) throw new VerifyError('DOC_EDITOR_SCHEMA_VERSION not found in packages/contracts/src/docs.ts');
  return Number(version);
}
const COMPOSE_FILE = join(REPO_ROOT, 'infra/prod/compose.yml');
const PROD_SH = join(REPO_ROOT, 'infra/prod/prod.sh');
const WEB_DIR = join(REPO_ROOT, 'apps/web');
const VERIFY_DIR = join(REPO_ROOT, '.evals/prod-verify');
const BACKUPS_DIR = join(VERIFY_DIR, 'backups');
const KEY_FILE = join(VERIFY_DIR, 'key', 'master-key');
const PREFIX = 'physalis-prod-verify';

const EMAIL = 'person@verify.local';
const SPACE = 'Verify space';
const LIST = 'Verify list';
const TASK = 'Verify task';

class VerifyError extends Error {
  override readonly name = 'VerifyError';
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface RunOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly input?: string;
  readonly timeoutMs?: number;
  readonly inherit?: boolean;
}

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '' };
  for (const [name, value] of Object.entries(process.env)) if (name.startsWith('DOCKER_') && value !== undefined) env[name] = value;
  return env;
}

const children = new Set<ReturnType<typeof spawn>>();

function run(command: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  return new Promise((done, fail) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd ?? REPO_ROOT,
      env: options.env ?? baseEnv(),
      stdio: [options.input === undefined ? 'ignore' : 'pipe', options.inherit === true ? 'inherit' : 'pipe', options.inherit === true ? 'inherit' : 'pipe'],
    });
    children.add(child);
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
    }, options.timeoutMs ?? 600_000);
    child.once('error', (error) => {
      clearTimeout(timer);
      children.delete(child);
      fail(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      children.delete(child);
      done({ code: code ?? (signal === null ? 1 : 128), stdout, stderr });
    });
    if (options.input !== undefined) child.stdin?.end(options.input);
  });
}

function tail(result: RunResult, lines = 25): string {
  return `${result.stdout}\n${result.stderr}`.trim().split('\n').slice(-lines).join('\n');
}

async function ok(label: string, promise: Promise<RunResult>): Promise<RunResult> {
  const result = await promise;
  if (result.code !== 0) throw new VerifyError(`${label} exited with ${String(result.code)}:\n${tail(result)}`);
  return result;
}

interface Environment {
  readonly name: 'A' | 'B' | 'C';
  readonly project: string;
  readonly envFile: string;
  readonly override?: string;
  readonly port: number;
  readonly origin: string;
  readonly grafana?: { readonly port: number };
}

async function freePorts(count: number): Promise<number[]> {
  const servers = Array.from({ length: count }, () => createServer());
  const ports = await Promise.all(
    servers.map(
      (server) =>
        new Promise<number>((done, fail) => {
          server.once('error', fail);
          server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            if (address === null || typeof address === 'string') fail(new VerifyError('no free port available'));
            else done(address.port);
          });
        }),
    ),
  );
  await Promise.all(servers.map((server) => new Promise<void>((done) => server.close(() => {
            done();
          }))));
  return ports;
}

function prod(env: Environment, args: readonly string[], options: { input?: string; timeoutMs?: number } = {}): Promise<RunResult> {
  return run('bash', [PROD_SH, ...args], {
    env: { ...baseEnv(), PROD_PROJECT: env.project, PROD_ENV_FILE: env.envFile, ...(env.override === undefined ? {} : { PROD_COMPOSE_OVERRIDE: env.override }) },
    ...(options.input === undefined ? {} : { input: options.input }),
    timeoutMs: options.timeoutMs ?? 900_000,
  });
}

function compose(env: Environment, args: readonly string[], timeoutMs = 300_000): Promise<RunResult> {
  const files = env.override === undefined ? ['-f', COMPOSE_FILE] : ['-f', COMPOSE_FILE, '-f', env.override];
  return run('docker', ['compose', ...files, '--env-file', env.envFile, '-p', env.project, ...args], { timeoutMs });
}

const VERIFY_ANTHROPIC_BASE_URL = 'http://gateway-anthropic.verify.invalid/v1';
const VERIFY_OPENAI_BASE_URL = 'http://gateway-openai.verify.invalid/v1';

async function writeEnvFile(env: Environment): Promise<void> {
  const lines = [
    `APP_PORT=${String(env.port)}`,
    `BACKUP_HOST_DIR=${BACKUPS_DIR}`,
    `BACKUP_KEY_FILE=${KEY_FILE}`,
    'MCP_RATE_LIMIT_PER_MINUTE=120',
    'MCP_RESPONSE_TOKEN_LIMIT=8000',
    'API_VALIDATE_RESPONSES=true',
    `ANTHROPIC_BASE_URL=${VERIFY_ANTHROPIC_BASE_URL}`,
    `OPENAI_BASE_URL=${VERIFY_OPENAI_BASE_URL}`,
    ...(env.grafana === undefined ? ['OBSERVABILITY_ENABLED=false'] : [`PROD_GRAFANA_PORT=${String(env.grafana.port)}`]),
  ];
  await writeFile(env.envFile, `${lines.join('\n')}\n`, { mode: 0o600 });
}

interface HttpReply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
  readonly raw: Buffer;
}

function http(env: Environment, method: string, path: string, options: { headers?: Record<string, string>; body?: unknown } = {}): Promise<HttpReply> {
  const binary = Buffer.isBuffer(options.body);
  const payload = options.body === undefined ? undefined : Buffer.isBuffer(options.body) ? options.body : JSON.stringify(options.body);
  return new Promise((done, fail) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: env.port,
        path,
        method,
        headers: {
          ...(payload === undefined ? {} : binary ? { 'Content-Length': Buffer.byteLength(payload) } : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
          ...options.headers,
        },
        timeout: 30_000,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const raw = Buffer.concat(chunks);
          done({ status: response.statusCode ?? 0, headers: response.headers, body: raw.toString('utf8'), raw });
        });
      },
    );
    req.on('timeout', () => req.destroy(new VerifyError(`${method} ${path}: no response in 30 s`)));
    req.on('error', fail);
    req.end(payload);
  });
}

interface EventStreamSession {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  text(): string;
  waitFor(test: (text: string) => boolean, limitMs: number, label: string): Promise<void>;
  close(): void;
}

function openEventStream(env: Environment, headers: Record<string, string>): Promise<EventStreamSession> {
  return new Promise((done, fail) => {
    const req = httpRequest({ host: '127.0.0.1', port: env.port, path: '/api/events', method: 'GET', headers: { 'Accept-Encoding': 'gzip', ...headers } }, (response) => {
      let received = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        received += chunk;
      });
      done({
        status: response.statusCode ?? 0,
        headers: response.headers,
        text: () => received,
        waitFor: async (test, limitMs, label) => {
          const deadline = Date.now() + limitMs;
          while (!test(received)) {
            if (Date.now() > deadline) throw new VerifyError(`${label}: nothing in ${String(limitMs)} ms; received: ${received.slice(0, 300)}`);
            await sleep(100);
          }
        },
        close: () => {
          req.destroy();
        },
      });
    });
    req.on('error', (error) => {
      if (!req.destroyed) fail(error);
    });
    req.end();
  });
}

function varString(text: string): Buffer {
  const bytes = Buffer.from(text, 'utf8');
  const size: number[] = [];
  let rest = bytes.length;
  while (rest > 0x7f) {
    size.push(0x80 | (rest & 0x7f));
    rest >>>= 7;
  }
  size.push(rest);
  return Buffer.concat([Buffer.from(size), bytes]);
}

function clientFrame(payload: Buffer): Buffer {
  if (payload.length >= 126) throw new VerifyError('frame too large for the verification');
  const mask = randomBytes(4);
  const masked = Buffer.from(payload.map((byte, index) => byte ^ (mask[index % 4] ?? 0)));
  return Buffer.concat([Buffer.from([0x82, 0x80 | payload.length]), mask, masked]);
}

interface CollabAttempt {
  readonly status: number;
  readonly reply: Buffer | null;
}

function collabAttempt(env: Environment, path: string, headers: Record<string, string>, documentName?: string): Promise<CollabAttempt> {
  return new Promise((done, fail) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port: env.port,
      path,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'), ...headers },
      timeout: 30_000,
    });
    req.on('upgrade', (response, socket) => {
      const status = response.statusCode ?? 0;
      if (documentName === undefined) {
        socket.destroy();
        done({ status, reply: null });
        return;
      }
      const timer = setTimeout(() => {
        socket.destroy();
        fail(new VerifyError('the collab did not answer the authentication in 30 s'));
      }, 30_000);
      socket.once('data', (chunk: Buffer) => {
        clearTimeout(timer);
        socket.destroy();
        done({ status, reply: chunk.subarray(2, 2 + ((chunk[1] ?? 0) & 0x7f)) });
      });
      socket.write(clientFrame(Buffer.concat([varString(documentName), Buffer.from([2, 0]), varString('cookie')])));
    });
    req.on('response', (response) => {
      response.resume();
      done({ status: response.statusCode ?? 0, reply: null });
    });
    req.on('timeout', () => req.destroy(new VerifyError(`upgrade ${path}: no response in 30 s`)));
    req.on('error', fail);
    req.end();
  });
}

function jsonOf(reply: HttpReply): unknown {
  try {
    return JSON.parse(reply.body);
  } catch {
    throw new VerifyError(`response that is not JSON (${String(reply.status)}): ${reply.body.slice(0, 200)}`);
  }
}

function field(value: unknown, ...path: (string | number)[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = Reflect.get(current, key);
  }
  return current;
}

function stringField(value: unknown, ...path: (string | number)[]): string {
  const found = field(value, ...path);
  if (typeof found !== 'string') throw new VerifyError(`field ${path.join('.')} missing in the response: ${JSON.stringify(value).slice(0, 300)}`);
  return found;
}

function expectStatus(reply: HttpReply, expected: number, label: string): void {
  if (reply.status !== expected) throw new VerifyError(`${label}: expected ${String(expected)}, got ${String(reply.status)}: ${reply.body.slice(0, 300)}`);
}

async function login(env: Environment, password: string): Promise<string> {
  const reply = await http(env, 'POST', '/api/auth/login', { headers: { Origin: env.origin }, body: { email: EMAIL, password } });
  expectStatus(reply, 200, `login in the environment \${env.name} ${env.name}`);
  const setCookie = reply.headers['set-cookie'] ?? [];
  const session = (Array.isArray(setCookie) ? setCookie : [setCookie]).map((cookie) => cookie.split(';')[0] ?? '').find((cookie) => cookie.startsWith('physalis_session='));
  if (session === undefined) throw new VerifyError('the login did not return the session cookie');
  return session;
}

interface BackupFile {
  readonly kind: string;
  readonly fileName: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

async function backupsInFolder(): Promise<BackupFile[]> {
  const names = await readdir(BACKUPS_DIR);
  const found: BackupFile[] = [];
  for (const name of names.filter((entry) => entry.endsWith('.json')).sort()) {
    const manifest: unknown = JSON.parse(await readFile(join(BACKUPS_DIR, name), 'utf8'));
    const fileName = stringField(manifest, 'fileName');
    const sizeBytes = field(manifest, 'sizeBytes');
    if (typeof sizeBytes !== 'number') throw new VerifyError(`manifest without sizeBytes: ${name}`);
    if (!names.includes(fileName)) throw new VerifyError(`manifest ${name} without the file ${fileName}`);
    const content = await readFile(join(BACKUPS_DIR, fileName));
    const sha256 = createHash('sha256').update(content).digest('hex');
    if (sha256 !== stringField(manifest, 'sha256') || content.byteLength !== sizeBytes) throw new VerifyError(`the file ${fileName} does not match the manifest`);
    found.push({ kind: stringField(manifest, 'kind'), fileName, sha256, sizeBytes });
  }
  return found;
}

async function status(env: Environment): Promise<string> {
  return (await ok(`prod:status (${env.name})`, prod(env, ['status'], { timeoutMs: 120_000 }))).stdout;
}

function lineOf(text: string, prefix: string): string {
  return text.split('\n').find((line) => line.startsWith(prefix)) ?? '';
}

async function waitForOk(env: Environment, prefix: string, limitMs: number): Promise<string> {
  const deadline = Date.now() + limitMs;
  for (;;) {
    const last = await status(env);
    const line = lineOf(last, prefix);
    if (/, ok\b/.test(line)) return line;
    if (/\bfailed\b/.test(line)) throw new VerifyError(`${prefix} failed:\n${last}`);
    if (Date.now() >= deadline) throw new VerifyError(`${prefix} did not become ok in ${String(limitMs / 1000)} s:\n${last}`);
    await sleep(5_000);
  }
}

function mebibytes(text: string): number {
  const match = /^([\d.]+)\s*(B|kB|KiB|MB|MiB|GB|GiB)$/.exec(text.trim());
  if (match === null) return 0;
  const factor: Record<string, number> = { B: 1 / 1_048_576, kB: 1 / 1024, KiB: 1 / 1024, MB: 1, MiB: 1, GB: 1024, GiB: 1024 };
  return Number(match[1]) * (factor[match[2] ?? 'MiB'] ?? 1);
}

async function memoryNow(env: Environment): Promise<Map<string, { used: number; limit: number }>> {
  const ids = (await compose(env, ['ps', '-q'])).stdout.split('\n').filter((id) => id !== '');
  const usage = new Map<string, { used: number; limit: number }>();
  if (ids.length === 0) return usage;
  const stats = await run('docker', ['stats', '--no-stream', '--format', '{{.Name}}|{{.MemUsage}}', ...ids], { timeoutMs: 30_000 });
  for (const line of stats.stdout.trim().split('\n')) {
    const [name = '', mem = ''] = line.split('|');
    const [used = '', limit = ''] = mem.split('/');
    const service = name.slice(env.project.length + 1).replace(/-\d+$/, '');
    if (service !== '') usage.set(service, { used: mebibytes(used), limit: mebibytes(limit) });
  }
  return usage;
}

const samplers = new Set<() => void>();

function startMemorySampler(env: Environment): { stop(): Promise<Map<string, { peak: number; limit: number }>> } {
  const peaks = new Map<string, { peak: number; limit: number }>();
  const state = { sampling: true };
  const halt = (): void => {
    state.sampling = false;
  };
  samplers.add(halt);
  const loop = (async () => {
    while (state.sampling) {
      const sample = await memoryNow(env).catch(() => undefined);
      for (const [service, { used, limit }] of sample ?? []) {
        peaks.set(service, { peak: Math.max(peaks.get(service)?.peak ?? 0, used), limit });
      }
      await sleep(2_000);
    }
  })();
  return {
    stop: async () => {
      halt();
      samplers.delete(halt);
      await loop;
      return peaks;
    },
  };
}

const S3_ENDPOINT = 'http://seaweedfs:8333';
const S3_BUCKET = 'physalis-attachments';

async function envValue(file: string, name: string): Promise<string> {
  const content = await readFile(file, 'utf8');
  const matches = [...content.matchAll(new RegExp(`^${name}=(.*)$`, 'gm'))];
  return (matches.at(-1)?.[1] ?? '').trim();
}

function s3Script(accessKeyId: string, secretAccessKey: string): string {
  return `
import { AwsClient } from '/app/packages/backup/node_modules/aws4fetch/dist/aws4fetch.esm.mjs';
const url = ${JSON.stringify(`${S3_ENDPOINT}/${S3_BUCKET}/proof-`)} + Date.now() + '.txt';
const app = new AwsClient({ accessKeyId: ${JSON.stringify(accessKeyId)}, secretAccessKey: ${JSON.stringify(secretAccessKey)}, service: 's3', region: 'us-east-1', retries: 0 });
const wrong = new AwsClient({ accessKeyId: ${JSON.stringify(accessKeyId)}, secretAccessKey: 'wrong-secret', service: 's3', region: 'us-east-1', retries: 0 });
const status = async (client, method, body) => {
  const response = await (client === undefined ? fetch(url, body === undefined ? { method } : { method, body }) : client.fetch(url, body === undefined ? { method } : { method, body }));
  const text = await response.text();
  return [response.status, text];
};
const body = 'verify-content';
const put = await status(app, 'PUT', body);
const get = await status(app, 'GET');
const del = await status(app, 'DELETE');
const after = await status(app, 'GET');
console.log(JSON.stringify({
  put: put[0],
  get: get[0],
  getBodyOk: get[1] === body,
  delete: del[0],
  getAfterDelete: after[0],
  putNoCredential: (await status(undefined, 'PUT', body))[0],
  getNoCredential: (await status(undefined, 'GET'))[0],
  putWrongSecret: (await status(wrong, 'PUT', body))[0],
  getWrongSecret: (await status(wrong, 'GET'))[0],
}));
`;
}

async function checkS3(env: Environment): Promise<void> {
  const accessKeyId = await envValue(env.envFile, 'S3_ACCESS_KEY_ID');
  const secretAccessKey = await envValue(env.envFile, 'S3_SECRET_ACCESS_KEY');
  if (accessKeyId === '' || secretAccessKey === '') throw new VerifyError(`the environment file of ${env.name} has no S3 credentials`);
  const files = env.override === undefined ? ['-f', COMPOSE_FILE] : ['-f', COMPOSE_FILE, '-f', env.override];
  const result = await run('docker', ['compose', ...files, '--env-file', env.envFile, '-p', env.project, 'exec', '-T', 'backup', 'node', '--input-type=module'], {
    input: s3Script(accessKeyId, secretAccessKey),
    timeoutMs: 120_000,
  });
  if (result.code !== 0) throw new VerifyError(`the S3 script in ${env.name} exited with ${String(result.code)}:\n${tail(result).replaceAll(secretAccessKey, '***')}`);
  const reply: unknown = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '');
  const expected: Record<string, unknown> = {
    put: 200,
    get: 200,
    getBodyOk: true,
    delete: 204,
    getAfterDelete: 404,
    putNoCredential: 403,
    getNoCredential: 403,
    putWrongSecret: 403,
    getWrongSecret: 403,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (field(reply, key) !== value) throw new VerifyError(`S3 in ${env.name}: ${key} should be ${String(value)}, got ${String(field(reply, key))} (${JSON.stringify(reply)})`);
  }
}

let step = 0;
async function runStep<T>(label: string, action: () => Promise<T>): Promise<T> {
  step += 1;
  const start = Date.now();
  try {
    const value = await action();
    console.log(`ok ${String(step).padStart(2, '0')}. ${label} (${String(Math.round((Date.now() - start) / 1000))} s)`);
    return value;
  } catch (error) {
    console.log(`FAILED ${String(step).padStart(2, '0')}. ${label} (${String(Math.round((Date.now() - start) / 1000))} s)`);
    throw error;
  }
}

interface Seeded {
  readonly workspaceId: string;
  readonly taskRef: string;
  readonly password: string;
  readonly attachment: { readonly fileId: string; readonly sha256: string; readonly sizeBytes: number };
}

async function keysAndS3(a: Environment, b: Environment, c: Environment): Promise<void> {
  const secrets = (): Promise<string[]> => Promise.all(['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'].map((name) => envValue(a.envFile, name)));
  const generated = ['POSTGRES_PASSWORD', 'SECRETS_KEY', 'GRAFANA_ADMIN_PASSWORD'];
  if ((await secrets()).some((value) => value !== '')) throw new VerifyError('the file of A should not have S3 credentials before prod:keys');
  for (const name of [...generated, 'OBSERVABILITY_ENABLED']) {
    if ((await envValue(a.envFile, name)) !== '') throw new VerifyError(`the file of A should not have ${name} before prod:keys (the production default generates it or leaves it out)`);
  }

  const first = await ok('prod:keys (A)', prod(a, ['keys'], { timeoutMs: 60_000 }));
  if (!first.stdout.includes('Master key created at')) throw new VerifyError(`prod:keys did not create the master key:\n${tail(first)}`);
  if (((await stat(KEY_FILE)).mode & 0o777) !== 0o600) throw new VerifyError('the master key did not get mode 0600');
  const [accessKeyId = '', secretAccessKey = ''] = await secrets();
  if (!/^AK[A-Z0-9]{18}$/.test(accessKeyId) || !/^[A-Za-z0-9]{40}$/.test(secretAccessKey)) throw new VerifyError('prod:keys did not write the S3 credentials in the expected format');
  if (((await stat(a.envFile)).mode & 0o777) !== 0o600) throw new VerifyError('the environment file of A is no longer 0600');
  for (const value of [accessKeyId, secretAccessKey]) {
    if (first.stdout.includes(value) || first.stderr.includes(value)) throw new VerifyError('prod:keys printed an S3 credential');
  }
  const [postgresPassword, secretsKey, grafanaPassword] = await Promise.all(generated.map((name) => envValue(a.envFile, name)));
  if (!/^[0-9a-f]{48}$/.test(postgresPassword ?? '')) throw new VerifyError('prod:keys did not write the Postgres password in the expected format (48 hexadecimal digits)');
  if (!/^[A-Za-z0-9+/]{43}=$/.test(secretsKey ?? '')) throw new VerifyError('prod:keys did not write the secrets key in the expected format');
  if (!/^[A-Za-z0-9]{24}$/.test(grafanaPassword ?? '')) throw new VerifyError('prod:keys did not write the Grafana password in the expected format (24 letters and digits)');
  for (const value of [postgresPassword ?? '', secretsKey ?? '', grafanaPassword ?? '']) {
    if (first.stdout.includes(value) || first.stderr.includes(value)) throw new VerifyError('prod:keys printed a secret from the environment file');
  }
  const keyBefore = await readFile(KEY_FILE, 'utf8');
  const envBefore = await readFile(a.envFile, 'utf8');

  const again = await ok('prod:keys again (A)', prod(a, ['keys'], { timeoutMs: 60_000 }));
  if (!again.stdout.includes('already exists') || !again.stdout.includes('kept')) throw new VerifyError(`the repeated prod:keys did not say it kept the key and the credentials:\n${tail(again)}`);
  if ((await readFile(KEY_FILE, 'utf8')) !== keyBefore) throw new VerifyError('the repeated prod:keys changed the master key');
  if ((await readFile(a.envFile, 'utf8')) !== envBefore) throw new VerifyError('the repeated prod:keys changed the environment file');
  if (again.stdout.includes(secretAccessKey) || again.stderr.includes(secretAccessKey)) throw new VerifyError('the repeated prod:keys printed the S3 secret');

  for (const other of [b, c]) {
    const kept = await ok(`prod:keys (${other.name})`, prod(other, ['keys'], { timeoutMs: 60_000 }));
    if (!kept.stdout.includes('already exists')) throw new VerifyError(`prod:keys in ${other.name} should keep the key of A:\n${tail(kept)}`);
    if ((await readFile(KEY_FILE, 'utf8')) !== keyBefore) throw new VerifyError(`prod:keys in ${other.name} changed the master key`);
    if ((await envValue(other.envFile, 'S3_SECRET_ACCESS_KEY')) === secretAccessKey || (await envValue(other.envFile, 'S3_SECRET_ACCESS_KEY')) === '') {
      throw new VerifyError(`prod:keys in ${other.name} should generate its own credentials`);
    }
  }
}

const OBJECT_COPY_FILE = /^physalis-object-[0-9a-f]{64}\.phsobj$/;

async function objectCopiesInFolder(): Promise<Map<string, { size: number; mtimeMs: number }>> {
  const copies = new Map<string, { size: number; mtimeMs: number }>();
  for (const name of (await readdir(BACKUPS_DIR)).filter((entry) => OBJECT_COPY_FILE.test(entry))) {
    const info = await stat(join(BACKUPS_DIR, name));
    copies.set(name, { size: info.size, mtimeMs: info.mtimeMs });
  }
  return copies;
}

async function backupNowWithRetry(env: Environment, limitMs = 10 * 60_000): Promise<void> {
  const deadline = Date.now() + limitMs;
  for (;;) {
    const result = await prod(env, ['backup']);
    if (result.code === 0) return;
    if (result.code !== 3 || Date.now() >= deadline) throw new VerifyError(`prod:backup (${env.name}) exited with ${String(result.code)}:\n${tail(result)}`);
    await sleep(5_000);
  }
}

async function latestManifest(kind: string): Promise<unknown> {
  const names = (await readdir(BACKUPS_DIR)).filter((entry) => entry.startsWith(`physalis-${kind}-`) && entry.endsWith('.json')).sort();
  const latest = names[names.length - 1];
  if (latest === undefined) throw new VerifyError(`the folder has no ${kind} backup manifest`);
  const manifest: unknown = JSON.parse(await readFile(join(BACKUPS_DIR, latest), 'utf8'));
  return manifest;
}

async function verifyA(a: Environment): Promise<Seeded> {
  await runStep('A: prod:up builds, starts and waits for the healthchecks of all the services', async () => {
    const up = await ok('prod:up (A)', prod(a, ['up']));
    if (!up.stdout.includes(`Grafana at http://127.0.0.1:${String(a.grafana?.port)} (user admin).`)) throw new VerifyError(`prod:up did not say the Grafana address:\n${tail(up, 5)}`);
    if (!up.stdout.includes('GRAFANA_ADMIN_PASSWORD in ')) throw new VerifyError(`prod:up did not say where the Grafana password is:\n${tail(up, 5)}`);
    const grafanaPassword = await envValue(a.envFile, 'GRAFANA_ADMIN_PASSWORD');
    if (grafanaPassword === '' || up.stdout.includes(grafanaPassword) || up.stderr.includes(grafanaPassword)) throw new VerifyError('prod:up printed the Grafana password (or it was not generated)');
    const paths = await ok('prod:paths (A)', prod(a, ['paths']));
    if (!paths.stdout.includes('OBSERVABILITY_ENABLED=true')) throw new VerifyError(`prod:paths should show the observability on by default:\n${tail(paths, 5)}`);
    const ps = await ok('ps (A)', compose(a, ['--profile', 'diagnostic', 'ps', '--format', '{{.Service}} {{.Health}}']));
    for (const service of ['postgres', 'api', 'web', 'backup', 'worker', 'seaweedfs', 'collab', 'lgtm']) {
      if (!ps.stdout.split('\n').includes(`${service} healthy`)) throw new VerifyError(`${service} is not healthy:\n${ps.stdout}`);
    }
  });

  await runStep('A: [prod:verify-worker-and-attachments] the worker healthy by the heartbeat and listed in prod:status; the seaweedfs healthy and the init finished; the bucket with PUT, GET and DELETE with the app credentials, and 403 without a credential and with the wrong one', async () => {
    const all = await ok('ps -a (A)', compose(a, ['ps', '-a', '--format', '{{.Service}} {{.State}} {{.ExitCode}}']));
    if (!all.stdout.split('\n').includes('seaweedfs-init exited 0')) throw new VerifyError(`seaweedfs-init should have exited with 0:\n${all.stdout}`);
    const text = await status(a);
    if (!/^.*worker.*\(healthy\)/m.test(text)) throw new VerifyError(`prod:status does not list the healthy worker:\n${text}`);
    await checkS3(a);
  });

  await runStep('A: [prod:verify-ai-in-services] the api and the worker receive from compose every AI variable name that packages/ai reads (AI_ENV_NAMES), and the two gateway addresses of the verification arrive with the right value', async () => {
    const { AI_ENV_NAMES } = await import('../../../packages/ai/src/env.ts');
    const script =
      'console.log(JSON.stringify({ names: Object.keys(process.env), urls: { ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL ?? null, OPENAI_BASE_URL: process.env.OPENAI_BASE_URL ?? null } }));';
    const expectedUrls: Record<string, string> = { ANTHROPIC_BASE_URL: VERIFY_ANTHROPIC_BASE_URL, OPENAI_BASE_URL: VERIFY_OPENAI_BASE_URL };
    for (const service of ['api', 'worker']) {
      const result = await ok(`node -e (${service}, A)`, compose(a, ['exec', '-T', service, 'node', '-e', script], 120_000));
      const reply: unknown = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '');
      const names = field(reply, 'names');
      if (!Array.isArray(names)) throw new VerifyError(`${service}: the response does not bring the list of names`);
      const missing = AI_ENV_NAMES.filter((name) => !names.includes(name));
      if (missing.length > 0) throw new VerifyError(`${service}: missing from the process environment: ${missing.join(', ')}`);
      for (const [name, value] of Object.entries(expectedUrls)) {
        if (field(reply, 'urls', name) !== value) throw new VerifyError(`${service}: ${name} did not arrive with the value of the verification`);
      }
    }
  });

  await runStep('A: [prod:verify-api-memory-flags] the node process of the api container runs with --max-semi-space-size=8 and --memory-saver-mode (no value), and /api/health/ready answers 200', async () => {
    const script =
      "const fs = require('node:fs'); const found = []; for (const pid of fs.readdirSync('/proc')) { if (!/^\\d+$/.test(pid) || Number(pid) === process.pid) continue; try { const args = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\\0').filter(Boolean); if (args.includes('src/main.ts')) found.push(args); } catch {} } console.log(JSON.stringify(found));";
    const result = await ok('node -e (api, A)', compose(a, ['exec', '-T', 'api', 'node', '-e', script], 120_000));
    const reply: unknown = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '');
    if (!Array.isArray(reply) || reply.length !== 1) throw new VerifyError(`the api container should have a node process with src/main.ts: ${result.stdout.slice(0, 500)}`);
    const args: unknown = reply[0];
    if (!Array.isArray(args)) throw new VerifyError('the API command line did not come as a list');
    const hook = args.indexOf('--import');
    const flags = args.slice(0, hook === -1 ? args.length : hook);
    if (!flags.includes('--max-semi-space-size=8')) throw new VerifyError(`the API starts without --max-semi-space-size=8: ${args.join(' ')}`);
    const saver = flags.filter((arg) => typeof arg === 'string' && arg.startsWith('--memory-saver-mode'));
    if (saver.length !== 1 || saver[0] !== '--memory-saver-mode') throw new VerifyError(`the API should start with --memory-saver-mode once, without a value: ${args.join(' ')}`);
    expectStatus(await http(a, 'GET', '/api/health/ready'), 200, 'API ready with the memory flags');
  });

  await runStep('A: [prod:verify-seaweedfs-gomemlimit] the GOMEMLIMIT of the compose reaches the environment of the seaweedfs weed process, and the service is healthy', async () => {
    const block = /^ {2}seaweedfs:\n((?: {4}.*\n|\n)+)/m.exec(await readFile(COMPOSE_FILE, 'utf8'))?.[1] ?? '';
    const expected = /^ {6}GOMEMLIMIT: *"?(\d+MiB)"?\s*$/m.exec(block)?.[1];
    if (expected === undefined) throw new VerifyError('the compose seaweedfs has no GOMEMLIMIT in MiB');
    const script = 'for p in /proc/[0-9]*; do if [ "$(cat "$p/comm" 2>/dev/null)" = weed ]; then tr "\\000" "\\n" < "$p/environ" | grep "^GOMEMLIMIT=" || echo "GOMEMLIMIT missing (or the weed environment unreadable)"; fi; done';
    const result = await ok('sh (seaweedfs, A)', compose(a, ['exec', '-T', '-u', 'seaweed', 'seaweedfs', 'sh', '-c', script], 120_000));
    const lines = result.stdout.split('\n').filter((line) => line !== '');
    if (lines.length === 0) throw new VerifyError('the seaweedfs container has no weed process');
    for (const line of lines) {
      if (line !== `GOMEMLIMIT=${expected}`) throw new VerifyError(`the weed process should have GOMEMLIMIT=${expected}: ${line}`);
    }
    const ps = await ok('ps (seaweedfs, A)', compose(a, ['ps', '--format', '{{.Service}} {{.Health}}']));
    if (!ps.stdout.split('\n').includes('seaweedfs healthy')) throw new VerifyError(`seaweedfs is not healthy:\n${ps.stdout}`);
  });

  await runStep('A: [prod:verify-pgvector-image] postgres has the vector extension available, is version 18, and the cluster was born with the builtin locale', async () => {
    const sql = "SELECT (SELECT count(*) FROM pg_available_extensions WHERE name = 'vector') || '|' || current_setting('server_version_num') || '|' || (SELECT datlocprovider FROM pg_database WHERE datname = 'template1')::text";
    const result = await ok('psql (A)', compose(a, ['exec', '-T', 'postgres', 'sh', '-c', `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -XtAc "${sql}"`]));
    const [vector, version, provider] = result.stdout.trim().split('|');
    if (vector !== '1') throw new VerifyError(`the vector extension is not available in postgres: ${result.stdout}`);
    if (!/^18\d{4}$/.test(version ?? '')) throw new VerifyError(`the server is not version 18: ${result.stdout}`);
    if (provider !== 'b') throw new VerifyError(`the cluster does not use the builtin locale provider (datlocprovider = ${provider ?? ''})`);
  });

  const sampler = startMemorySampler(a);

  await runStep('A: the backup read the master key inside the container (public key published in the database)', async () => {
    const sql = "SELECT ops_public_key IS NOT NULL AND ops_key_id IS NOT NULL FROM backup_settings";
    const result = await ok('psql (A)', compose(a, ['exec', '-T', 'postgres', 'sh', '-c', `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -XtAc "${sql}"`]));
    if (result.stdout.trim() !== 't') throw new VerifyError(`the public key was not published: ${result.stdout}`);
  });

  const password = `proof-${randomBytes(12).toString('hex')}`;
  await runStep('A: prod:account creates the account with --password-stdin', async () => {
    const result = await ok(
      'prod:account (A)',
      prod(a, ['account', '--', '--email', EMAIL, '--name', 'Verify Person', '--workspace', 'Verify workspace', '--password-stdin'], { input: `${password}\n`, timeoutMs: 120_000 }),
    );
    if (!result.stdout.includes('Account created.')) throw new VerifyError(`prod:account did not create the account:\n${tail(result)}`);
    if (result.stdout.includes(password)) throw new VerifyError('prod:account printed the password');
  });

  const seeded = await runStep('A: logs in through the Caddy port with Origin, and creates space, list and task through /api', async () => {
    const cookie = await login(a, password);
    const headers = { Origin: a.origin, Cookie: cookie };
    const me = await http(a, 'GET', '/api/me', { headers });
    expectStatus(me, 200, 'GET /api/me');
    const workspaceId = stringField(jsonOf(me), 'workspaces', 0, 'id');
    const space = await http(a, 'POST', `/api/workspaces/${workspaceId}/spaces`, { headers: { ...headers, 'Idempotency-Key': 'proof-space' }, body: { name: SPACE } });
    expectStatus(space, 201, 'create the space');
    const spaceId = stringField(jsonOf(space), 'id');
    const list = await http(a, 'POST', `/api/workspaces/${workspaceId}/lists`, { headers: { ...headers, 'Idempotency-Key': 'proof-list' }, body: { spaceId, name: LIST } });
    expectStatus(list, 201, 'create the list');
    const listId = stringField(jsonOf(list), 'id');
    const task = await http(a, 'POST', `/api/workspaces/${workspaceId}/tasks`, { headers: { ...headers, 'Idempotency-Key': 'proof-task' }, body: { listId, title: TASK } });
    expectStatus(task, 201, 'create the task');
    const taskRef = stringField(jsonOf(task), 'ref');
    const taskId = stringField(jsonOf(task), 'id');
    const noOrigin = await http(a, 'POST', `/api/workspaces/${workspaceId}/spaces`, { headers: { Cookie: cookie, 'Idempotency-Key': 'proof-no-origin' }, body: { name: 'No origin' } });
    expectStatus(noOrigin, 403, 'write without Origin');
    return { workspaceId, taskRef, taskId, listId, spaceId, cookie };
  });

  await runStep('A: [prod:verify-attachment-by-api] uploads a few MB of binary through Caddy, attaches it to the task, downloads it and checks the bytes (sha256) and the headers, sees the attachment in the history and turns it off', async () => {
    const headers = { Origin: a.origin, Cookie: seeded.cookie };
    const base = `/api/workspaces/${seeded.workspaceId}`;
    const bytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(3 * 1024 * 1024)]);
    const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');
    const name = 'verify-attachment.pdf';
    const deadline = Date.now() + 30_000;
    let uploaded = await http(a, 'POST', `${base}/files?name=${encodeURIComponent(name)}`, { headers, body: bytes });
    while (uploaded.status === 503 && Date.now() < deadline) {
      await sleep(2000);
      uploaded = await http(a, 'POST', `${base}/files?name=${encodeURIComponent(name)}`, { headers, body: bytes });
    }
    expectStatus(uploaded, 201, 'upload the file');
    const file = jsonOf(uploaded);
    const fileId = stringField(file, 'id');
    if (stringField(file, 'sha256') !== sha256(bytes) || field(file, 'sizeBytes') !== bytes.length) throw new VerifyError(`the stored file does not match the uploaded one: ${uploaded.body.slice(0, 300)}`);
    if (stringField(file, 'mimeType') !== 'application/pdf') throw new VerifyError(`the detected type should be application/pdf: ${uploaded.body.slice(0, 300)}`);

    const attached = await http(a, 'POST', `${base}/items/${seeded.taskId}/attachments`, { headers: { ...headers, 'Idempotency-Key': 'proof-attachment' }, body: { fileId } });
    expectStatus(attached, 201, 'attach the file to the task');
    const attachmentId = stringField(jsonOf(attached), 'id');

    const download = await http(a, 'GET', `${base}/files/${fileId}/content`, { headers });
    expectStatus(download, 200, 'download the file');
    if (sha256(download.raw) !== sha256(bytes)) throw new VerifyError('the downloaded bytes are different from the uploaded ones');
    const disposition = download.headers['content-disposition'];
    if (download.headers['x-content-type-options'] !== 'nosniff') throw new VerifyError('the download came without X-Content-Type-Options: nosniff');
    if (download.headers['content-type'] !== 'application/pdf') throw new VerifyError(`the download Content-Type should be application/pdf: ${String(download.headers['content-type'])}`);
    if (typeof disposition !== 'string' || !disposition.startsWith(`inline; filename="${name}"`)) throw new VerifyError(`the Content-Disposition of the download is wrong: ${String(disposition)}`);

    const history = async () => {
      const reply = await http(a, 'GET', `${base}/tasks/${seeded.taskId}/activity`, { headers });
      expectStatus(reply, 200, 'read the task history');
      const items = field(jsonOf(reply), 'items');
      return Array.isArray(items) ? items.map((item: unknown) => item) : [];
    };
    const operations = (await history()).map((item) => stringField(item, 'operation'));
    if (!operations.includes('add_attachment')) throw new VerifyError(`the history does not bring the attachment (attached): ${operations.join(', ')}`);

    const removed = await http(a, 'DELETE', `${base}/items/${seeded.taskId}/attachments/${attachmentId}`, { headers: { ...headers, 'Idempotency-Key': 'proof-detach-attachment' } });
    expectStatus(removed, 200, 'turn off the attachment');
    if (!(await history()).some((item) => stringField(item, 'operation') === 'remove_attachment')) throw new VerifyError('the history does not bring the attachment being turned off');
    expectStatus(await http(a, 'GET', `${base}/files/${fileId}/content`, { headers }), 404, 'download the turned-off file');
  });

  const attachment = await runStep('A: [prod:verify-attachment-backup] uploads and leaves on a binary of about 3 MB, runs prod:backup and checks in the folder one physalis-object-*.phsobj copy per available file and the objects in the manifest; a second prod:backup keeps the copies with the same size and mtime (incremental)', async () => {
    const headers = { Origin: a.origin, Cookie: seeded.cookie };
    const base = `/api/workspaces/${seeded.workspaceId}`;
    const bytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(3 * 1024 * 1024)]);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const name = 'backup-attachment.pdf';
    const deadline = Date.now() + 30_000;
    let uploaded = await http(a, 'POST', `${base}/files?name=${encodeURIComponent(name)}`, { headers, body: bytes });
    while (uploaded.status === 503 && Date.now() < deadline) {
      await sleep(2000);
      uploaded = await http(a, 'POST', `${base}/files?name=${encodeURIComponent(name)}`, { headers, body: bytes });
    }
    expectStatus(uploaded, 201, 'upload the backup file');
    const fileId = stringField(jsonOf(uploaded), 'id');
    const attached = await http(a, 'POST', `${base}/items/${seeded.taskId}/attachments`, { headers: { ...headers, 'Idempotency-Key': 'proof-attachment-of-the-backup' }, body: { fileId } });
    expectStatus(attached, 201, 'attach the backup file to the task');

    await backupNowWithRetry(a);
    const copies = await objectCopiesInFolder();
    const sql = "SELECT count(*) FROM files WHERE state = 'available'";
    const available = Number((await ok('psql (A)', compose(a, ['exec', '-T', 'postgres', 'sh', '-c', `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -XtAc "${sql}"`]))).stdout.trim());
    if (!Number.isInteger(available) || available < 1) throw new VerifyError(`the database should have at least one available file, it has ${String(available)}`);
    if (copies.size < available) throw new VerifyError(`the folder has ${String(copies.size)} attachment copies for ${String(available)} available files`);
    const objects = field(await latestManifest('manual'), 'objects');
    if (!Array.isArray(objects)) throw new VerifyError('the manual backup manifest does not bring the objects index');
    const key = `${seeded.workspaceId}/${fileId}`;
    const indexed: unknown = objects.find((entry: unknown) => field(entry, 'key') === key);
    if (indexed === undefined || field(indexed, 'sizeBytes') !== bytes.length) throw new VerifyError(`the objects index does not bring the attached file (${key}) with ${String(bytes.length)} bytes`);
    if (JSON.stringify(objects).includes(sha256)) throw new VerifyError('the objects index of the manifest brings the sha256 of an attachment');

    await backupNowWithRetry(a);
    const again = await objectCopiesInFolder();
    for (const [copy, before] of copies) {
      const now = again.get(copy);
      if (now?.size !== before.size || now.mtimeMs !== before.mtimeMs) throw new VerifyError(`the copy ${copy} changed in the second backup (it is not incremental)`);
    }
    return { fileId, sha256, sizeBytes: bytes.length };
  });

  const mcpToken = await runStep('A: MCP: connection created; /mcp without Origin lists the tools, with Origin gets 403; /api/mcp and /API/MCP are refused', async () => {
    const headers = { Origin: a.origin, Cookie: seeded.cookie };
    const created = await http(a, 'POST', `/api/workspaces/${seeded.workspaceId}/connections`, {
      headers: { ...headers, 'Idempotency-Key': 'proof-connection' },
      body: { name: 'Verify connection', scopes: [], places: [{ kind: 'workspace' }], expiresInDays: 30 },
    });
    expectStatus(created, 201, 'create the MCP connection');
    const token = stringField(jsonOf(created), 'token');
    const mcpHeaders = { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' };
    const listTools = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

    const cli = await http(a, 'POST', '/mcp', { headers: mcpHeaders, body: listTools });
    expectStatus(cli, 200, '/mcp without Origin');
    const tools = field(jsonOf(cli), 'result', 'tools');
    const expected = await mcpToolNames();
    const listed = Array.isArray(tools) ? tools.map((tool) => stringField(tool, 'name')) : [];
    if (listed.join(',') !== expected.join(',')) {
      throw new VerifyError(`/mcp without Origin did not list the ${String(expected.length)} tools of the contract (${expected.join(', ')}): ${listed.join(', ')}`);
    }
    const localhost = await http(a, 'POST', '/mcp', { headers: { ...mcpHeaders, Host: `localhost:${String(a.port)}` }, body: listTools });
    expectStatus(localhost, 200, '/mcp without Origin through the localhost Host');

    for (const origin of [a.origin, `http://localhost:${String(a.port)}`, 'https://evil.example', 'null']) {
      expectStatus(await http(a, 'POST', '/mcp', { headers: { ...mcpHeaders, Origin: origin }, body: listTools }), 403, `/mcp with Origin ${origin}`);
    }
    for (const path of ['/api/mcp', '/API/MCP', '/api/Mcp/', '/api//mcp', '/api/./mcp', '/api/x/../mcp']) {
      for (const withOrigin of [false, true]) {
        const reply = await http(a, 'POST', path, { headers: { ...mcpHeaders, ...(withOrigin ? { Origin: a.origin } : {}) }, body: listTools });
        if (reply.status !== 403 && reply.status !== 404 && reply.status !== 400) {
          throw new VerifyError(`${path} ${withOrigin ? 'with' : 'without'} Origin was not refused: ${String(reply.status)} ${reply.body.slice(0, 200)}`);
        }
      }
    }
    return token;
  });

  await runStep('A: [prod:verify-oauth] through Caddy, the two OAuth discovery documents name this port as the issuer and /mcp as the resource, /mcp without a token answers 401 with the resource_metadata address, and /api/oauth never reaches the API', async () => {
    const resource = `${a.origin}/mcp`;
    for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
      const reply = await http(a, 'GET', path);
      expectStatus(reply, 200, path);
      const document = jsonOf(reply);
      const servers = field(document, 'authorization_servers');
      if (field(document, 'resource') !== resource || !Array.isArray(servers) || servers[0] !== a.origin) {
        throw new VerifyError(`${path} does not name ${resource} and the issuer ${a.origin}: ${reply.body.slice(0, 300)}`);
      }
    }
    const metadata = await http(a, 'GET', '/.well-known/oauth-authorization-server');
    expectStatus(metadata, 200, '/.well-known/oauth-authorization-server');
    const server = jsonOf(metadata);
    const expected = { issuer: a.origin, authorization_endpoint: `${a.origin}/oauth/authorize`, token_endpoint: `${a.origin}/oauth/token`, registration_endpoint: `${a.origin}/oauth/register` };
    for (const [key, value] of Object.entries(expected)) {
      if (field(server, key) !== value) throw new VerifyError(`the authorization server metadata has ${key} = ${String(field(server, key))}, not ${value}`);
    }
    const methods = field(server, 'code_challenge_methods_supported');
    if (!Array.isArray(methods) || methods.join(',') !== 'S256') throw new VerifyError('the authorization server metadata does not offer only S256');

    const unauthenticated = await http(a, 'POST', '/mcp', { headers: { Accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expectStatus(unauthenticated, 401, '/mcp without a token');
    const challenge = String(unauthenticated.headers['www-authenticate'] ?? '');
    if (!challenge.includes(`resource_metadata="${a.origin}/.well-known/oauth-protected-resource/mcp"`)) {
      throw new VerifyError(`the 401 of /mcp does not point to the protected resource metadata: ${challenge}`);
    }
    for (const path of ['/api/oauth/token', '/API/OAUTH/register', '/api//oauth/revoke', '/api/x/../oauth/token']) {
      const reply = await http(a, 'POST', path, { body: {} });
      if (reply.status !== 404 && reply.status !== 400) throw new VerifyError(`${path} was not refused by Caddy: ${String(reply.status)}`);
    }
  });

  await runStep('A: [prod:verify-collab] the collab healthy and listed in prod:status; through Caddy, /collab with the port Origin and the cookie gets 101, with a foreign Origin or without Origin gets 403, /collab/../api/health is resolved by Caddy as /api/health before the route (it never reaches the collab), and without a cookie the doc authentication is refused with forbidden', async () => {
    const text = await status(a);
    if (!/^.*collab.*\(healthy\)/m.test(text)) throw new VerifyError(`prod:status does not list the healthy collab:\n${text}`);
    const path = `/collab?schema=${String(await docSchemaVersion())}`;
    const accepted = await collabAttempt(a, path, { Origin: a.origin, Cookie: seeded.cookie });
    if (accepted.status !== 101) throw new VerifyError(`the /collab upgrade with the Origin of the port and the cookie gave ${String(accepted.status)}`);
    for (const headers of [{ Cookie: seeded.cookie }, { Origin: 'https://evil.example', Cookie: seeded.cookie }]) {
      const refused = await collabAttempt(a, path, headers);
      if (refused.status !== 403) throw new VerifyError(`the /collab upgrade without the right Origin gave ${String(refused.status)}`);
    }
    const dots = await http(a, 'GET', '/collab/../api/health');
    expectStatus(dots, 200, '/collab/../api/health');
    if (stringField(jsonOf(dots), 'status') !== 'ok') throw new VerifyError(`/collab/../api/health was not resolved as /api/health: ${dots.body.slice(0, 200)}`);
    const documentName = `${seeded.workspaceId}:${randomUUID()}`;
    const anonymous = await collabAttempt(a, path, { Origin: a.origin }, documentName);
    if (anonymous.status !== 101) throw new VerifyError(`the /collab upgrade without a cookie gave ${String(anonymous.status)}`);
    const denied = Buffer.concat([varString(documentName), Buffer.from([2, 1]), varString('forbidden')]);
    if (anonymous.reply === null || !anonymous.reply.equals(denied)) throw new VerifyError('without a cookie, the collab did not refuse the authentication with forbidden');
  });

  await runStep('A: [prod:verify-events] through Caddy, /api/events with the cookie opens the stream without buffer and without compression (the ready within 5 s), creating a task through /api brings an activity change of the workspace without the title, without a cookie gets 401 and with a foreign Origin gets 403', async () => {
    const stream = await openEventStream(a, { Cookie: seeded.cookie });
    try {
      if (stream.status !== 200) throw new VerifyError(`GET /api/events with the cookie gave ${String(stream.status)}: ${stream.text().slice(0, 200)}`);
      const contentType = String(stream.headers['content-type'] ?? '');
      if (!contentType.startsWith('text/event-stream')) throw new VerifyError(`the stream Content-Type is ${contentType}`);
      if (stream.headers['content-encoding'] !== undefined) throw new VerifyError(`the stream went through compression (${String(stream.headers['content-encoding'])}): SSE must not be encoded`);
      await stream.waitFor((text) => text.includes('event: ready'), 5000, 'the ready did not arrive in 5 s: Caddy is holding the stream in a buffer');
      const title = `Live task ${randomBytes(6).toString('hex')}`;
      const headers = { Origin: a.origin, Cookie: seeded.cookie, 'Idempotency-Key': `proof-events-${randomUUID()}` };
      const created = await http(a, 'POST', `/api/workspaces/${seeded.workspaceId}/tasks`, { headers, body: { listId: seeded.listId, title } });
      expectStatus(created, 201, 'create the stream task');
      await stream.waitFor((text) => text.includes('event: change') && text.includes('"kind":"activity"') && text.includes(seeded.workspaceId), 10_000, 'the activity change of the created task did not arrive');
      if (stream.text().includes(title)) throw new VerifyError('the stream brought the task title: the notice may only carry ids');
    } finally {
      stream.close();
    }
    const anonymous = await openEventStream(a, {});
    anonymous.close();
    if (anonymous.status !== 401) throw new VerifyError(`GET /api/events without a cookie gave ${String(anonymous.status)}`);
    const foreign = await openEventStream(a, { Cookie: seeded.cookie, Origin: 'https://evil.example' });
    foreign.close();
    if (foreign.status !== 403) throw new VerifyError(`GET /api/events with a foreign Origin gave ${String(foreign.status)}`);
  });

  const newPassword = `proof-${randomBytes(12).toString('hex')}`;
  await runStep('A: prod:password changes the password with --password-stdin: the old one does not get in, the new one does, the MCP token from before stops opening /mcp, and the output does not bring the password', async () => {
    const result = await ok('prod:password (A)', prod(a, ['password', '--', EMAIL, '--password-stdin'], { input: `${newPassword}\n`, timeoutMs: 120_000 }));
    if (!result.stdout.includes('Password set.') || !result.stdout.includes('1 MCP token revoked')) {
      throw new VerifyError(`prod:password did not change the password nor revoke the token:\n${tail(result)}`);
    }
    if (result.stdout.includes(newPassword) || result.stderr.includes(newPassword) || result.stdout.includes(password)) throw new VerifyError('prod:password printed the password');
    const old = await http(a, 'POST', '/api/auth/login', { headers: { Origin: a.origin }, body: { email: EMAIL, password } });
    expectStatus(old, 401, 'login with the old password');
    await login(a, newPassword);
    const listTools = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
    const revoked = await http(a, 'POST', '/mcp', { headers: { Authorization: `Bearer ${mcpToken}`, Accept: 'application/json, text/event-stream' }, body: listTools });
    expectStatus(revoked, 401, '/mcp with the token from before the password change');
  });

  await runStep('A: [prod:verify-csp-v1] browser check (apps/web/e2e-prod): no CSP violation, with the security headers; the doc editor with the /collab WebSocket, the /api/events stream and the PNG preview through Caddy, and the PDF headers', async () => {
    const cookie = await login(a, newPassword);
    const headers = { Origin: a.origin, Cookie: cookie };
    const base = `/api/workspaces/${seeded.workspaceId}`;
    expectStatus(await http(a, 'PATCH', '/api/me', { headers: { ...headers, 'Idempotency-Key': 'proof-language' }, body: { locale: 'en' } }), 200, 'set the profile language');
    const docTitle = 'Verify CSP doc';
    const doc = await http(a, 'POST', `${base}/docs`, {
      headers: { ...headers, 'Idempotency-Key': 'proof-csp-doc' },
      body: { title: docTitle, location: { kind: 'space', id: seeded.spaceId }, contentMd: 'Initial text of the proof.' },
    });
    expectStatus(doc, 201, 'create the CSP doc');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(4096)]);
    const files: Record<string, string> = {};
    for (const [name, bytes] of [
      ['verify-image.png', png],
      ['proof-document.pdf', pdf],
    ] as const) {
      const uploaded = await http(a, 'POST', `${base}/files?name=${encodeURIComponent(name)}`, { headers, body: bytes });
      expectStatus(uploaded, 201, `upload \${name} ${name}`);
      const fileId = stringField(jsonOf(uploaded), 'id');
      expectStatus(await http(a, 'POST', `${base}/items/${seeded.taskId}/attachments`, { headers: { ...headers, 'Idempotency-Key': `proof-csp-${name}` }, body: { fileId } }), 201, `attach \${name} ${name}`);
      files[name] = fileId;
    }
    const result = await run(process.execPath, [join(WEB_DIR, 'node_modules/@playwright/test/cli.js'), 'test', '--config', 'e2e-prod/playwright.config.ts'], {
      cwd: WEB_DIR,
      env: {
        ...baseEnv(),
        PROD_BASE_URL: a.origin,
        E2E_EMAIL: EMAIL,
        E2E_PASSWORD: newPassword,
        PROD_SPACE: SPACE,
        PROD_LIST: LIST,
        PROD_TASK: TASK,
        PROD_TASK_REF: seeded.taskRef,
        PROD_DOC_REF: stringField(jsonOf(doc), 'ref'),
        PROD_DOC_TITLE: docTitle,
        PROD_PNG_NAME: 'verify-image.png',
        PROD_PDF_CONTENT: `${base}/files/${files['proof-document.pdf'] ?? ''}/content`,
      },
      inherit: true,
      timeoutMs: 300_000,
    });
    if (result.code !== 0) throw new VerifyError(`the browser check failed (code ${String(result.code)})`);
  });

  await runStep('A: the scheduler does the backup and the restore drill by itself (status checked within a deadline)', async () => {
    const backup = await waitForOk(a, 'Last backup:', 10 * 60_000);
    const drill = await waitForOk(a, 'Last restore drill:', 15 * 60_000);
    const daily = (await backupsInFolder()).filter((file) => file.kind === 'daily');
    if (daily.length === 0) throw new VerifyError('the folder has no daily backup with the manifest');
    console.log(`   ${backup}\n   ${drill}\n   file: ${daily.map((file) => file.fileName).join(', ')}`);
  });

  await runStep('A: memory of the containers (docker stats every 2 s, from startup until the restore drill): peak and now, against the mem_limit', async () => {
    const peaks = await sampler.stop();
    const now = await memoryNow(a);
    let total = 0;
    for (const [service, { peak, limit }] of [...peaks].sort(([x], [y]) => x.localeCompare(y))) {
      total += peak;
      console.log(`   ${service}: peak ${peak.toFixed(0)} MiB, now ${(now.get(service)?.used ?? 0).toFixed(0)} MiB, limit ${limit.toFixed(0)} MiB`);
    }
    console.log(`   sum of the peaks: ${total.toFixed(0)} MiB`);
    if (peaks.size === 0) throw new VerifyError('no memory sample');
  });

  await runStep('A: prod:backup makes a manual backup (with the lock busy, it waits and repeats)', async () => {
    const before = (await backupsInFolder()).filter((file) => file.kind === 'manual').length;
    await backupNowWithRetry(a);
    const manual = (await backupsInFolder()).filter((file) => file.kind === 'manual');
    if (manual.length !== before + 1) throw new VerifyError(`expected ${String(before + 1)} manual files in the folder, found ${String(manual.length)}`);
  });

  await runStep('A: [prod:verify-test-restore] prod:restore-drill runs the ops restore-drill, exits with 0 and prints the restore drill complete (with the lock busy, it waits and repeats)', async () => {
    const deadline = Date.now() + 15 * 60_000;
    let result = await prod(a, ['restore-drill']);
    while (result.code === 3 && Date.now() < deadline) {
      await sleep(5_000);
      result = await prod(a, ['restore-drill']);
    }
    if (result.code !== 0) throw new VerifyError(`prod:restore-drill exited with ${String(result.code)}:\n${tail(result)}`);
    if (!result.stdout.includes('Restore drill complete')) throw new VerifyError(`prod:restore-drill did not print the completion:\n${tail(result)}`);
    console.log(`   ${lineOf(result.stdout, 'Restore drill complete')}`);
  });

  await runStep('A: [prod:verify-key-rotation] prod:rotate-key re-encrypts the folder to a new key (without printing the key), keeps the old one beside it, recreates the backup service with the new one, and a prod:backup passes afterwards, with the warning without failure (with the lock busy, it waits and repeats)', async () => {
    const keyBefore = await readFile(KEY_FILE, 'utf8');
    const oldKeyId = stringField(await latestManifest('manual'), 'keyId');
    const deadline = Date.now() + 15 * 60_000;
    let result = await prod(a, ['rotate-key']);
    while (result.code === 3 && Date.now() < deadline) {
      await sleep(5_000);
      result = await prod(a, ['rotate-key']);
    }
    if (result.code !== 0) throw new VerifyError(`prod:rotate-key exited with ${String(result.code)}:\n${tail(result)}`);
    if (!result.stdout.includes('Rotation complete')) throw new VerifyError(`prod:rotate-key did not print the completion:\n${tail(result)}`);
    const keyAfter = await readFile(KEY_FILE, 'utf8');
    for (const key of [keyBefore.trim(), keyAfter.trim()]) {
      if (result.stdout.includes(key) || result.stderr.includes(key)) throw new VerifyError('prod:rotate-key printed a key');
    }
    if (keyAfter === keyBefore) throw new VerifyError('the key file still had the old key');
    if (((await stat(KEY_FILE)).mode & 0o777) !== 0o600) throw new VerifyError('the new key did not get mode 0600');
    const keyDir = dirname(KEY_FILE);
    const siblings = await readdir(keyDir);
    const olds = siblings.filter((name) => name.startsWith(`${basename(KEY_FILE)}.old-`));
    if (olds.length !== 1) throw new VerifyError(`expected an old key kept beside it, found ${String(olds.length)}`);
    if ((await readFile(join(keyDir, olds[0] ?? ''), 'utf8')) !== keyBefore) throw new VerifyError('the .old-* copy does not have the old key');
    if (siblings.includes(`${basename(KEY_FILE)}.new`)) throw new VerifyError('the new key was also left in .new after the change');
    const health = await ok('compose ps (A)', compose(a, ['ps', '--format', '{{.Service}} {{.Health}}']));
    if (!health.stdout.split('\n').includes('backup healthy')) throw new VerifyError(`the backup service did not come back healthy:\n${health.stdout}`);
    const keyIds = new Set<string>();
    for (const name of (await readdir(BACKUPS_DIR)).filter((entry) => entry.endsWith('.phsbk') || OBJECT_COPY_FILE.test(entry))) {
      const header = (await readFile(join(BACKUPS_DIR, name))).subarray(0, 10);
      if (header.subarray(0, 5).toString('ascii') !== 'PHSBK') throw new VerifyError(`unknown header in ${name}`);
      keyIds.add(header.subarray(6, 10).toString('hex'));
    }
    const [newKeyId] = [...keyIds];
    if (keyIds.size !== 1 || newKeyId === undefined || newKeyId === oldKeyId) throw new VerifyError(`the folder should have only the new id in the headers; found ${[...keyIds].join(', ')} (old ${oldKeyId})`);
    await backupNowWithRetry(a);
    if (stringField(await latestManifest('manual'), 'keyId') !== newKeyId) throw new VerifyError('the backup after the rotation did not use the new key');
    await backupsInFolder();
    const line = lineOf(await status(a), 'Last backup:');
    if (!/, ok\b/.test(line)) throw new VerifyError(`the warning stayed with a failure after the rotation: ${line}`);
    console.log(`   key ${oldKeyId} → ${newKeyId}; ${lineOf(result.stdout, 'Rotation complete').slice(0, 160)}`);
  });

  await runStep('A: prod:update with the database up to date: the migrate does not make a backup, the API comes back and the output brings the pg_dump 18 [prod:verify-pgvector-image]', async () => {
    const before = (await backupsInFolder()).length;
    const updated = await ok('prod:update (A)', prod(a, ['update']));
    if (!updated.stdout.includes('pg_dump (PostgreSQL) 18.')) throw new VerifyError(`prod:update did not print the pg_dump version:\n${tail(updated, 10)}`);
    const logs = await ok('migrate logs (A)', compose(a, ['logs', '--no-log-prefix', 'migrate']));
    if (!logs.stdout.trimEnd().endsWith('The database is already up to date. Nothing to migrate.')) throw new VerifyError(`the migrate did not say it was up to date:\n${tail(logs, 10)}`);
    const after = (await backupsInFolder()).length;
    if (after !== before) throw new VerifyError(`prod:update wrote a backup without a pending migration (${String(before)} → ${String(after)})`);
    expectStatus(await http(a, 'GET', '/api/health/ready'), 200, 'API ready after prod:update');
  });

  await runStep('A: [prod:verify-backup-in-subfolder] through the API, the screen sees the mounted root (rootLabel), lists the folders, chooses a subfolder that does not exist yet, validates it (the service creates it), and a prod:backup writes to it on the host; then it goes back to the root', async () => {
    const cookie = await login(a, newPassword);
    const headers = { Origin: a.origin, Cookie: cookie };
    const base = `/api/workspaces/${seeded.workspaceId}/backup`;
    const chosen = join(BACKUPS_DIR, 'Picked on screen');
    await mkdir(chosen, { recursive: true, mode: 0o700 });
    await mkdir(join(BACKUPS_DIR, '.hidden'), { recursive: true, mode: 0o700 });

    const overview = await http(a, 'GET', base, { headers });
    expectStatus(overview, 200, 'GET /backup');
    if (stringField(jsonOf(overview), 'destination', 'rootLabel') !== BACKUPS_DIR) throw new VerifyError(`rootLabel is not the root of the host: ${overview.body.slice(0, 300)}`);
    const folders = await http(a, 'GET', `${base}/folders`, { headers });
    expectStatus(folders, 200, 'GET /backup/folders');
    const names = field(jsonOf(folders), 'entries');
    if (!Array.isArray(names) || !names.some((entry) => field(entry, 'path') === 'Picked on screen') || names.some((entry) => field(entry, 'name') === '.hidden')) {
      throw new VerifyError(`the root listing did not bring the folder created on the host (or brought the hidden one): ${folders.body.slice(0, 300)}`);
    }
    const escaping = await http(a, 'GET', `${base}/folders?path=${encodeURIComponent('../')}`, { headers });
    expectStatus(escaping, 422, 'GET /backup/folders with ..');

    const target = 'Picked on screen/2026';
    const put = await http(a, 'PUT', `${base}/destination`, { headers: { ...headers, 'Idempotency-Key': 'proof-subfolder' }, body: { kind: 'folder', path: target } });
    expectStatus(put, 200, 'PUT /backup/destination with the subfolder');
    expectStatus(await http(a, 'POST', `${base}/destination/validation`, { headers: { ...headers, 'Idempotency-Key': 'proof-subfolder-validation' } }), 200, 'request the validation');
    const deadline = Date.now() + 3 * 60_000;
    for (;;) {
      const state = stringField(jsonOf(await http(a, 'GET', base, { headers })), 'validation', 'status');
      if (state === 'ok') break;
      if (state === 'failed' || Date.now() >= deadline) throw new VerifyError(`the subfolder validation did not become ok: ${state}`);
      await sleep(3_000);
    }
    if (!(await stat(join(BACKUPS_DIR, target))).isDirectory()) throw new VerifyError('the validation did not create the subfolder on the host');

    const rootBefore = (await readdir(BACKUPS_DIR)).filter((name) => name.endsWith('.phsbk')).length;
    await backupNowWithRetry(a);
    const inChosen = (await readdir(join(BACKUPS_DIR, target))).filter((name) => /^physalis-manual-.*\.phsbk$/.test(name));
    if (inChosen.length !== 1) throw new VerifyError(`expected 1 manual backup in the subfolder, found ${String(inChosen.length)}`);
    if (!(await readdir(join(BACKUPS_DIR, target))).includes((inChosen[0] ?? '').replace(/\.phsbk$/, '.json'))) throw new VerifyError('the subfolder backup has no manifest');
    const rootAfter = (await readdir(BACKUPS_DIR)).filter((name) => name.endsWith('.phsbk')).length;
    if (rootAfter !== rootBefore) throw new VerifyError(`the backup went to the root (${String(rootBefore)} → ${String(rootAfter)})`);

    const back = await http(a, 'PUT', `${base}/destination`, { headers: { ...headers, 'Idempotency-Key': 'proof-subfolder-back' }, body: { kind: 'folder' } });
    expectStatus(back, 200, 'PUT /backup/destination back to the root');
    console.log(`   ${inChosen[0] ?? ''} in ${target}`);
  });

  await verifyObservability(a);

  return { workspaceId: seeded.workspaceId, taskRef: seeded.taskRef, password: newPassword, attachment };
}

const GRAFANA_DIR = join(REPO_ROOT, 'infra/observability/grafana');

function items(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function grafanaStatusWithoutLogin(env: Environment, path: string): Promise<number | undefined> {
  const access = env.grafana;
  if (access === undefined) throw new VerifyError(`the environment ${env.name} has no Grafana`);
  return new Promise((done, fail) => {
    const req = httpRequest({ host: '127.0.0.1', port: access.port, path, method: 'GET', timeout: 30_000 }, (response) => {
      response.resume();
      response.on('end', () => {
        done(response.statusCode);
      });
    });
    req.on('timeout', () => req.destroy(new VerifyError(`Grafana GET ${path.slice(0, 80)} without login: no response in 30 s`)));
    req.on('error', fail);
    req.end();
  });
}

async function grafana(env: Environment, path: string): Promise<unknown> {
  const access = env.grafana;
  if (access === undefined) throw new VerifyError(`the environment ${env.name} has no Grafana`);
  const password = await envValue(env.envFile, 'GRAFANA_ADMIN_PASSWORD');
  return new Promise((done, fail) => {
    const req = httpRequest(
      { host: '127.0.0.1', port: access.port, path, method: 'GET', auth: `admin:${password}`, timeout: 30_000 },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (response.statusCode !== 200) {
            fail(new VerifyError(`Grafana GET ${path.slice(0, 80)}: ${String(response.statusCode)} ${body.slice(0, 200)}`));
            return;
          }
          try {
            const parsed: unknown = JSON.parse(body);
            done(parsed);
          } catch {
            fail(new VerifyError(`Grafana GET ${path.slice(0, 80)}: response without JSON`));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new VerifyError(`Grafana GET ${path.slice(0, 80)}: no response in 30 s`)));
    req.on('error', fail);
    req.end();
  });
}

async function generatedDashboards(): Promise<Map<string, Map<string, string>>> {
  const dashboards = new Map<string, Map<string, string>>();
  for (const name of (await readdir(join(GRAFANA_DIR, 'dashboards'))).filter((file) => file.endsWith('.json'))) {
    const json: unknown = JSON.parse(await readFile(join(GRAFANA_DIR, 'dashboards', name), 'utf8'));
    const queries = new Map<string, string>();
    for (const panel of items(field(json, 'panels')).flatMap((item) => [item, ...items(field(item, 'panels'))])) {
      const expr = field(panel, 'targets', 0, 'expr');
      if (typeof expr === 'string' && field(panel, 'datasource', 'uid') === 'prometheus') queries.set(stringField(panel, 'title'), expr);
    }
    dashboards.set(stringField(json, 'uid'), queries);
  }
  return dashboards;
}

function concrete(expr: string): string {
  return expr
    .replaceAll('$__rate_interval', '5m')
    .replaceAll('$__interval', '1h')
    .replaceAll('$__range', '1h')
    .replaceAll('$environment', '.*')
    .replaceAll('$service', '.*');
}

async function verifyObservability(a: Environment): Promise<void> {
  await runStep('A: [prod:verify-observability] with the observability at its default (without OBSERVABILITY_ENABLED), Grafana (HTTP API, with the password that prod:keys generated) has the Physalis folder with the 11 panels, Overview as the home page, the 8 alerts loaded and, after the verification, series in the key panels (requests by route, memory by service, jobs by queue and last backup)', async () => {
    const generated = await generatedDashboards();
    const withoutLogin = await grafanaStatusWithoutLogin(a, '/api/folders');
    if (withoutLogin !== 401) throw new VerifyError(`without login, Grafana should refuse (401), it gave ${String(withoutLogin)}`);
    const folders = items(await grafana(a, '/api/folders')).filter((folder) => field(folder, 'title') === 'Physalis');
    const folder = folders.length === 1 ? stringField(folders[0], 'uid') : undefined;
    if (folder === undefined) throw new VerifyError(`Grafana should have a Physalis folder, it has ${String(folders.length)}`);
    const search = await grafana(a, `/api/search?type=dash-db&folderUIDs=${encodeURIComponent(folder)}&limit=100`);
    const uids = items(search).map((item) => stringField(item, 'uid')).sort();
    const expected = [...generated.keys()].sort();
    if (expected.length !== 11 || uids.join(',') !== expected.join(',')) throw new VerifyError(`the Physalis folder should have the 11 generated panels (${expected.join(', ')}): ${uids.join(', ')}`);
    const everything = await grafana(a, '/api/search?type=dash-db&limit=100');
    const others = items(everything).filter((item) => field(item, 'folderUid') !== folder);
    if (others.length > 0) throw new VerifyError(`panels left outside the Physalis folder (the image examples?): ${others.map((item) => String(field(item, 'title'))).join(', ')}`);
    const home = await grafana(a, '/api/dashboards/home');
    if (field(home, 'redirectUri') !== '/d/physalis-overview') throw new VerifyError(`the home page is not Overview: ${JSON.stringify(home).slice(0, 200)}`);
    const rules = await grafana(a, '/api/v1/provisioning/alert-rules');
    const alertFile: unknown = JSON.parse(await readFile(join(GRAFANA_DIR, 'alerting', 'physalis.json'), 'utf8'));
    const expectedRules = items(field(alertFile, 'groups', 0, 'rules')).map((rule) => stringField(rule, 'uid')).sort();
    const loaded = items(rules).filter((rule) => field(rule, 'folderUID') === folder).map((rule) => stringField(rule, 'uid')).sort();
    if (expectedRules.length !== 8 || loaded.join(',') !== expectedRules.join(',')) throw new VerifyError(`the alert rules loaded in the Physalis folder do not match the generated ones (${expectedRules.join(', ')}): ${loaded.join(', ')}`);

    const keyPanels: readonly (readonly [string, string])[] = [
      ['physalis-api-http', 'Requests by route'],
      ['physalis-runtime', 'Resident memory by service'],
      ['physalis-worker-queues', 'Jobs by queue and outcome'],
      ['physalis-overview', 'Last backup'],
    ];
    const deadline = Date.now() + 5 * 60_000;
    for (const [uid, title] of keyPanels) {
      const expr = generated.get(uid)?.get(title);
      if (expr === undefined) throw new VerifyError(`the panel ${uid} does not have the inner panel ${title}`);
      let count: number;
      for (;;) {
        const reply = await grafana(a, `/api/datasources/proxy/uid/prometheus/api/v1/query?query=${encodeURIComponent(concrete(expr))}`);
        if (field(reply, 'status') !== 'success') throw new VerifyError(`the query of ${title} failed: ${JSON.stringify(reply).slice(0, 300)}`);
        const result = field(reply, 'data', 'result');
        count = items(result).length;
        if (count > 0 || Date.now() >= deadline) break;
        await sleep(10_000);
      }
      if (count === 0) throw new VerifyError(`the panel ${title} (${uid}) has no series after the verification`);
      console.log(`   ${uid} / ${title}: ${String(count)} series`);
    }
  });
}

async function verifyC(c: Environment): Promise<void> {
  await runStep('C: [prod:verify-cluster-libc-refusal] a cluster of the new image started without the builtin argument makes prod:update exit with 1, pointing at the backup, the new volume and the recovery, without starting or building anything else', async () => {
    await ok('postgres up (C)', compose(c, ['up', '-d', '--wait', '--wait-timeout', '300', 'postgres']));
    const sql = "SELECT datlocprovider FROM pg_database WHERE datname = 'template1'";
    const before = await ok('psql (C)', compose(c, ['exec', '-T', 'postgres', 'sh', '-c', `psql -U "$POSTGRES_USER" -d postgres -XtAc "${sql}"`]));
    if (before.stdout.trim() !== 'c') throw new VerifyError(`the cluster of C should have the libc provider, got: ${before.stdout}`);

    const refused = await prod(c, ['update']);
    if (refused.code !== 1) throw new VerifyError(`prod:update should exit with 1, exited with ${String(refused.code)}:\n${tail(refused)}`);
    for (const piece of ['Refused', 'backup', 'volume', 'recover']) {
      if (!refused.stderr.includes(piece)) throw new VerifyError(`the refusal message does not mention "${piece}":\n${refused.stderr}`);
    }
    const everything = (await ok('ps (C)', compose(c, ['ps', '-a', '--format', '{{.Service}}']))).stdout.trim();
    if (everything !== 'postgres') throw new VerifyError(`the refusal should leave only postgres (stopped), there is: ${everything.split('\n').join(', ')}`);
    const running = (await ok('running ps (C)', compose(c, ['ps', '--status', 'running', '--services']))).stdout.trim();
    if (running !== '') throw new VerifyError(`postgres should be stopped after the refusal, running: ${running}`);
    const images = (await run('docker', ['image', 'ls', '--filter', `label=com.docker.compose.project=${c.project}`, '--format', '{{.Repository}}'])).stdout.trim();
    if (images !== '') throw new VerifyError(`the refusal should not build an image, there is: ${images}`);
  });
}

async function verifyB(b: Environment, seeded: Seeded): Promise<void> {
  let recoveredOutput = '';
  await runStep('B: prod:recover starts only postgres and seaweedfs (empty volumes) and restores the most recent backup of the same folder, with the same key', async () => {
    const result = await ok('prod:recover (B)', prod(b, ['recover']));
    recoveredOutput = result.stdout;
    const services = (await ok('ps (B)', compose(b, ['ps', '--services', '--status', 'running']))).stdout.trim().split('\n').sort().join(',');
    if (services !== 'postgres,seaweedfs') throw new VerifyError(`during the recovery, only postgres and seaweedfs should be running: ${services}`);
    console.log(`   ${result.stdout.trim().split('\n').join('\n   ')}`);
  });

  await runStep('B: prod:up starts the rest and waits for the healthchecks', async () => {
    await ok('prod:up (B)', prod(b, ['up']));
  });

  await runStep('B: [prod:verify-worker-and-attachments] after prod:recover and prod:up, the worker healthy, the pgboss schema present and the bucket back, with the app credentials', async () => {
    const ps = await ok('ps (B)', compose(b, ['ps', '--format', '{{.Service}} {{.Health}}']));
    for (const service of ['worker', 'seaweedfs']) {
      if (!ps.stdout.split('\n').includes(`${service} healthy`)) throw new VerifyError(`${service} is not healthy in B:\n${ps.stdout}`);
    }
    const sql = "SELECT count(*) FROM information_schema.schemata WHERE schema_name = 'pgboss'";
    const schema = await ok('psql (B)', compose(b, ['exec', '-T', 'postgres', 'sh', '-c', `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -XtAc "${sql}"`]));
    if (schema.stdout.trim() !== '1') throw new VerifyError(`the pgboss schema is not in the recovered database: ${schema.stdout}`);
    await checkS3(b);
  });

  await runStep('B: [prod:verify-recover-attachments] prod:recover restored the attachments (without the warning about an attachment without a copy) and, after prod:up, the file attached in A downloads through Caddy with the same sha256', async () => {
    const restored = /^Attachments restored: ([\d,]+)\.$/m.exec(recoveredOutput);
    if (restored === null || Number(restored[1]?.replace(/,/g, '')) < 1) throw new VerifyError(`prod:recover did not say it restored attachments:\n${recoveredOutput}`);
    if (recoveredOutput.includes('Warning')) throw new VerifyError(`prod:recover warned about an attachment without a copy:\n${recoveredOutput}`);
    const cookie = await login(b, seeded.password);
    const base = `/api/workspaces/${seeded.workspaceId}`;
    const download = await http(b, 'GET', `${base}/files/${seeded.attachment.fileId}/content`, { headers: { Origin: b.origin, Cookie: cookie } });
    expectStatus(download, 200, 'download the recovered attachment');
    if (download.raw.byteLength !== seeded.attachment.sizeBytes || createHash('sha256').update(download.raw).digest('hex') !== seeded.attachment.sha256) {
      throw new VerifyError('the attachment downloaded after the recovery is different from the one uploaded in A');
    }
  });

  await runStep('B: logs in with the same password through the Caddy port and opens the task by its ref', async () => {
    const cookie = await login(b, seeded.password);
    const task = await http(b, 'GET', `/api/workspaces/${seeded.workspaceId}/tasks/${seeded.taskRef}`, { headers: { Origin: b.origin, Cookie: cookie } });
    expectStatus(task, 200, `open ${seeded.taskRef}`);
    if (stringField(jsonOf(task), 'title') !== TASK) throw new VerifyError(`the recovered task is not the verification task: ${task.body.slice(0, 200)}`);
  });

  await runStep('B: [prod:verify-recover-no-failure-notice] right after the recovery and the startup, before any prod:backup, the warning is born clean: the status does not report a backup failure or an error', async () => {
    const text = await status(b);
    if (text.includes('the last backup attempt failed') || text.includes('Physalis backup: error')) {
      throw new VerifyError(`the warning of environment B was born with a backup failure:\n${text}`);
    }
  });

  await runStep('B: after a successful backup (prod:backup), the warning does not report a backup failure', async () => {
    await backupNowWithRetry(b);
    const text = await status(b);
    if (!/, ok\b/.test(lineOf(text, 'Last backup:')) || text.includes('the last backup attempt failed') || text.includes('Physalis backup: error')) {
      throw new VerifyError(`the warning of environment B did not go back to normal:\n${text}`);
    }
    console.log(`   ${text.trim().split('\n').join('\n   ')}`);
  });
}

async function leftovers(): Promise<string[]> {
  const lists = await Promise.all([
    run('docker', ['ps', '-a', '--format', '{{.Names}} {{.Label "com.docker.compose.project"}}']),
    run('docker', ['volume', 'ls', '--format', '{{.Name}} {{.Label "com.docker.compose.project"}}']),
    run('docker', ['network', 'ls', '--format', '{{.Name}} {{.Label "com.docker.compose.project"}}']),
    run('docker', ['image', 'ls', '--format', '{{.Repository}} {{.Repository}}']),
  ]);
  return lists
    .flatMap((result) => result.stdout.split('\n'))
    .filter((line) => (line.split(' ')[1] ?? '').startsWith(PREFIX))
    .map((line) => line.split(' ')[0] ?? line);
}

async function cleanup(environments: readonly Environment[]): Promise<void> {
  for (const halt of samplers) halt();
  for (const child of children) child.kill('SIGTERM');
  for (const env of environments) {
    const result = await compose(env, ['--profile', 'diagnostic', 'down', '--volumes', '--rmi', 'local', '--remove-orphans', '--timeout', '30'], 300_000).catch(
      (error: unknown): RunResult => ({ code: 1, stdout: '', stderr: describe(error) }),
    );
    if (result.code !== 0) console.log(`   warning: the down of ${env.project} exited with ${String(result.code)}: ${tail(result, 5)}`);
  }
  await rm(VERIFY_DIR, { recursive: true, force: true });
}

async function main(): Promise<number> {
  const suffix = randomBytes(4).toString('hex');
  const [portA, portB, portC, grafanaPort] = await freePorts(4);
  if (portA === undefined || portB === undefined || portC === undefined || grafanaPort === undefined) throw new VerifyError('no free ports');
  const make = (name: 'A' | 'B' | 'C', port: number, override?: string, grafana?: Environment['grafana']): Environment => ({
    name,
    project: `${PREFIX}-${suffix}-${name.toLowerCase()}`,
    envFile: join(VERIFY_DIR, `${name.toLowerCase()}.env`),
    ...(override === undefined ? {} : { override }),
    ...(grafana === undefined ? {} : { grafana }),
    port,
    origin: `http://127.0.0.1:${String(port)}`,
  });
  const a = make('A', portA, undefined, { port: grafanaPort });
  const b = make('B', portB);
  const c = make('C', portC, join(VERIFY_DIR, 'c-override.yml'));
  const environments = [a, b, c];

  let cleaning: Promise<void> | undefined;
  const clean = (): Promise<void> => (cleaning ??= cleanup(environments));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      console.log(`${signal} received: removing the verification environments`);
      void clean().finally(() => process.exit(130));
    });
  }

  let failure: unknown;
  try {
    console.log(`production verification: projects ${a.project} (port ${String(a.port)}), ${b.project} (port ${String(b.port)}) and ${c.project} (port ${String(c.port)}, refusal only)`);
    await rm(VERIFY_DIR, { recursive: true, force: true });
    await mkdir(BACKUPS_DIR, { recursive: true, mode: 0o700 });
    await chmod(VERIFY_DIR, 0o700);
    await writeEnvFile(a);
    await writeEnvFile(b);
    await writeEnvFile(c);
    await writeFile(join(VERIFY_DIR, 'c-override.yml'), 'services:\n  postgres:\n    environment:\n      POSTGRES_INITDB_ARGS: ""\n', { mode: 0o600 });
    await runStep('A: [prod:verify-s3-key] prod:keys creates the master key (mode 0600) and the S3 credentials of the environment file; repeating keeps the key and does not change the file; the output does not bring the values; B keeps the key of A and generates its own', async () => {
      await keysAndS3(a, b, c);
    });
    const seeded = await verifyA(a);
    await runStep('A: taken down before B (down without deleting the folder or the key)', async () => {
      await ok('down (A)', compose(a, ['down', '--volumes', '--timeout', '30']));
    });
    await verifyC(c);
    await verifyB(b, seeded);
  } catch (error) {
    failure = error;
  }
  await clean();
  const rest = await leftovers();
  if (failure !== undefined) {
    console.log(`\nproduction verification: FAILED\n${describe(failure)}`);
    return 1;
  }
  if (rest.length > 0) {
    console.log(`\nproduction verification: FAILED\nleft over from ${PREFIX}*: ${rest.join(', ')}`);
    return 1;
  }
  console.log('ok    cleanup: no container, volume, network or image of physalis-prod-verify was left');
  console.log('\nproduction verification: ok');
  return 0;
}

process.exitCode = await main();
