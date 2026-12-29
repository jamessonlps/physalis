import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { ApiClient, type Target } from '../api-client.ts';
import { runProof } from '../lifecycle.ts';
import { REPO_ROOT, SEED_EMAIL } from '../stack.ts';
import { markdownTable, median } from '../stats.ts';
import { describeError, ProveError } from '../wait.ts';
import { isoNow, commandLineArgs, formatDecimal, loadavgOneMin, signIn, Jsonl, rowsByType, MB, percentilesText, runClients } from './common.ts';
import { CGROUP_COMMAND, parseCgroupMemory, parseStatsOutput, peakByService, type ContainerSample, type CgroupMemory } from './docker-stats.ts';
import { STATUS_CLASSES, statusClassOf, countStatus, isError, throughput } from './statistics.ts';
import { waitForIdleMachine } from './machine.ts';
import { evaluateLimits, limitLine } from './mem-limit.ts';

const { values } = parseArgs({
  args: commandLineArgs(),
  options: {
    output: { type: 'string' },
    'load-minutes': { type: 'string', default: '10' },
    'soak-minutes': { type: 'string', default: '20' },
    clients: { type: 'string', default: '16' },
    'soak-clients': { type: 'string', default: '4' },
    'peak-clients': { type: 'string', default: '64' },
    'peak-minutes': { type: 'string', default: '3' },
    'accept-processes': { type: 'boolean', default: false },
  },
});

const PREFIX = 'physalis-prod-verify-bench';
const COMPOSE = resolve(REPO_ROOT, 'infra/prod/compose.yml');
const PROD_SH = resolve(REPO_ROOT, 'infra/prod/prod.sh');
const ACCOUNT_NAME = 'Measurement Person';
const WORKSPACE = 'Measurement Home';
const SERVICES = ['postgres', 'api', 'web', 'backup', 'worker', 'collab', 'seaweedfs'] as const;
const COLLAB_CONNECTIONS = 20;
const COLLAB_DOCS = 10;

interface Execution {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const children = new Set<ReturnType<typeof spawn>>();

function baseEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '' };
  for (const [name, value] of Object.entries(process.env)) if (name.startsWith('DOCKER_') && value !== undefined) environment[name] = value;
  return environment;
}

function execute(command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number } = {}): Promise<Execution> {
  return new Promise((done, fail) => {
    const child = spawn(command, [...args], { cwd: REPO_ROOT, env: options.env ?? baseEnvironment(), stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    children.add(child);
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    const deadline = setTimeout(() => child.kill('SIGTERM'), options.timeoutMs ?? 900_000);
    child.once('error', (error) => {
      clearTimeout(deadline);
      children.delete(child);
      fail(error);
    });
    child.once('close', (code) => {
      clearTimeout(deadline);
      children.delete(child);
      done({ code: code ?? 1, stdout, stderr });
    });
    if (options.input !== undefined) child.stdin?.end(options.input);
  });
}

function tail(execution: Execution, lines = 20): string {
  return `${execution.stdout}\n${execution.stderr}`.trim().split('\n').slice(-lines).join('\n');
}

async function ok(label: string, promise: Promise<Execution>): Promise<Execution> {
  const execution = await promise;
  if (execution.code !== 0) throw new ProveError(`${label} exited with ${String(execution.code)}:\n${tail(execution)}`);
  return execution;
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
            if (address === null || typeof address === 'string') fail(new ProveError('free port unavailable'));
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

interface Environment {
  readonly project: string;
  readonly folder: string;
  readonly envFile: string;
  readonly override: string;
  readonly port: number;
  readonly postgresPort: number;
  readonly postgresPassword: string;
  readonly origin: string;
}

function runProd(environment: Environment, args: readonly string[], options: { input?: string; timeoutMs?: number } = {}): Promise<Execution> {
  return execute('bash', [PROD_SH, ...args], {
    env: { ...baseEnvironment(), PROD_PROJECT: environment.project, PROD_ENV_FILE: environment.envFile, PROD_COMPOSE_OVERRIDE: environment.override },
    ...(options.input === undefined ? {} : { input: options.input }),
    timeoutMs: options.timeoutMs ?? 900_000,
  });
}

function compose(environment: Environment, args: readonly string[], timeoutMs = 600_000): Promise<Execution> {
  return execute('docker', ['compose', '-f', COMPOSE, '-f', environment.override, '--env-file', environment.envFile, '-p', environment.project, ...args], { timeoutMs });
}

async function psql(environment: Environment, sql: string): Promise<string> {
  const args = ['compose', '-f', COMPOSE, '-f', environment.override, '--env-file', environment.envFile, '-p', environment.project, 'exec', '-T', 'postgres', 'sh', '-c', 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -XAt'];
  return (await ok('psql', execute('docker', args, { input: sql, timeoutMs: 120_000 }))).stdout.trim();
}

async function sampleStats(environment: Environment): Promise<ContainerSample[]> {
  const ids = (await compose(environment, ['ps', '-q'], 30_000)).stdout.split('\n').filter((id) => id !== '');
  if (ids.length === 0) return [];
  const stats = await execute('docker', ['stats', '--no-stream', '--format', '{{.Name}}|{{.MemUsage}}', ...ids], { timeoutMs: 30_000 });
  return parseStatsOutput(stats.stdout, environment.project);
}

const mib = (bytes: number): number => bytes / MB;

await runProof('bench:containers', async (onCleanup) => {
  const output = values.output;
  if (output === undefined) throw new ProveError('missing --output <folder>');
  const loadMs = Number(values['load-minutes']) * 60_000;
  const soakMs = Number(values['soak-minutes']) * 60_000;
  const peakMs = Number(values['peak-minutes']) * 60_000;
  const peakClients = Number(values['peak-clients']);
  const suffix = randomBytes(4).toString('hex');
  const [port, postgresPort] = await freePorts(2);
  if (port === undefined || postgresPort === undefined) throw new ProveError('no free ports');
  const folder = resolve(output, `containers-${suffix}`);
  const environment: Environment = {
    project: `${PREFIX}-${suffix}`,
    folder,
    envFile: join(folder, 'med.env'),
    override: join(folder, 'override.yml'),
    port,
    postgresPort,
    postgresPassword: randomBytes(24).toString('hex'),
    origin: `http://127.0.0.1:${String(port)}`,
  };
  const jsonl = new Jsonl(output, 'containers.jsonl');
  const report: string[] = [`# bench:containers (${isoNow()})`, '', `Project ${environment.project}, port ${String(port)}.`, ''];
  const findings: string[] = [];
  const milestones: string[][] = [];
  const mark = (what: string, start: number): void => {
    milestones.push([what, isoNow().slice(11, 19), formatDecimal((performance.now() - start) / 1000, 0), formatDecimal(loadavgOneMin(), 2)]);
  };

  const machine = await waitForIdleMachine('containers', [PREFIX], { acceptProcesses: values['accept-processes'] });
  jsonl.write({ at: 'start', time: isoNow(), project: environment.project, machine });

  onCleanup(async () => {
    for (const child of children) child.kill('SIGTERM');
    const downResult = await compose(environment, ['--profile', 'diagnostic', 'down', '--volumes', '--rmi', 'local', '--remove-orphans', '--timeout', '30'], 600_000);
    if (downResult.code !== 0) console.error(`[containers] down exited with ${String(downResult.code)}: ${tail(downResult, 5)}`);
    await rm(folder, { recursive: true, force: true });
  });
  await mkdir(join(folder, 'backups'), { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
  await writeFile(
    environment.envFile,
    [
      `POSTGRES_PASSWORD=${environment.postgresPassword}`,
      `APP_PORT=${String(port)}`,
      `BACKUP_HOST_DIR=${join(folder, 'backups')}`,
      `BACKUP_KEY_FILE=${join(folder, 'key', 'master-key')}`,
      'AI_PROVIDER=fake',
      'AI_DAILY_LIMIT_USD=1000',
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  await writeFile(environment.override, `services:\n  postgres:\n    ports:\n      - "127.0.0.1:${String(postgresPort)}:5432"\n`, { mode: 0o600 });

  let phase = 'boot';
  const samples: { phase: string; sample: ContainerSample }[] = [];
  const state = { active: true };
  const active = (): boolean => state.active;
  const loop = (async () => {
    while (active()) {
      const start = Date.now();
      const readings = await sampleStats(environment).catch(() => undefined);
      for (const sample of readings ?? []) samples.push({ phase, sample });
      await sleep(Math.max(0, 2000 - (Date.now() - start)));
    }
  })();
  const stopSampling = async (): Promise<void> => {
    state.active = false;
    await loop;
  };
  onCleanup(stopSampling);

  const start = performance.now();
  await ok('prod:keys', runProd(environment, ['keys'], { timeoutMs: 120_000 }));
  console.log('[containers] building the images');
  await ok('compose build', compose(environment, ['build'], 3_600_000));
  mark('images built', start);
  await ok('up postgres and seaweedfs', compose(environment, ['up', '-d', '--wait', '--wait-timeout', '300', 'postgres', 'seaweedfs']));
  await ok('up api (migrate and bucket first)', compose(environment, ['up', '-d', '--wait', '--wait-timeout', '300', 'api']));
  mark('postgres, seaweedfs, migrate and api up', start);

  const password = `med-${randomBytes(12).toString('hex')}`;
  const account = await ok('prod:account', runProd(environment, ['account', '--', '--email', SEED_EMAIL, '--name', ACCOUNT_NAME, '--workspace', WORKSPACE, '--password-stdin'], { input: `${password}\n`, timeoutMs: 120_000 }));
  if (!account.stdout.includes('Account created.')) throw new ProveError(`prod:account did not create the account:\n${tail(account)}`);
  const workspaceId = await psql(environment, `SELECT id FROM workspaces WHERE name = '${WORKSPACE}';`);
  if (!/^[0-9a-f-]{36}$/.test(workspaceId)) throw new ProveError(`account workspace not found: ${workspaceId}`);

  console.log('[containers] writing the volume database through the published port');
  const files = join(folder, 'files');
  const written = await ok(
    'volume seed',
    execute(process.execPath, ['packages/testing/src/seed-volume-main.ts', '--workspace', workspaceId, '--files-dir', files], {
      env: { PATH: process.env['PATH'] ?? '', DATABASE_URL: `postgres://physalis:${environment.postgresPassword}@127.0.0.1:${String(postgresPort)}/physalis` },
      timeoutMs: 3_600_000,
    }),
  );
  const volume = z
    .object({ spaceId: z.string(), listIds: z.array(z.string()), tasksCreated: z.number(), activityCreated: z.number(), seconds: z.number(), files: z.array(z.object({ name: z.string(), bytes: z.number() })) })
    .parse(JSON.parse(written.stdout.trim().split('\n').pop() ?? '{}'));
  jsonl.write({ at: 'volume', time: isoNow(), tasks: volume.tasksCreated, activities: volume.activityCreated, seconds: volume.seconds, files: volume.files });
  mark(`volume written (${String(volume.tasksCreated)} tasks in ${formatDecimal(volume.seconds)} s)`, start);

  await ok('up of everything', compose(environment, ['up', '-d', '--wait', '--wait-timeout', '300']));
  const servicesUpAt = performance.now();
  mark('all services healthy', start);

  const pendingSql = `SELECT (SELECT count(*) FROM items i WHERE i.workspace_id = '${workspaceId}' AND i.type = 'task' AND i.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM projection_state p WHERE p.workspace_id = i.workspace_id AND p.item_id = i.id AND p.published_at IS NOT NULL)) || '|' || (SELECT count(*) FROM projection_state p JOIN files f ON f.workspace_id = p.workspace_id AND f.item_id = p.item_id WHERE p.workspace_id = '${workspaceId}' AND p.published_at IS NOT NULL) || '|' || (SELECT count(*) FROM chunks c WHERE c.workspace_id = '${workspaceId}');`;
  let backlogDoneAt: number | undefined;
  let indexedFiles = 0;
  const backlog = (async () => {
    while (active()) {
      try {
        const [pending = '', indexed = '', chunks = ''] = (await psql(environment, pendingSql)).split('|');
        indexedFiles = Number(indexed);
        jsonl.write({ at: 'backlog', time: isoNow(), seconds: Math.round((performance.now() - servicesUpAt) / 1000), pending: Number(pending), indexedFiles, chunks: Number(chunks) });
        if (backlogDoneAt === undefined && Number(pending) === 0) backlogDoneAt = performance.now();
      } catch (error) {
        jsonl.write({ at: 'backlog-error', time: isoNow(), error: describeError(error).slice(0, 200) });
      }
      const until = Date.now() + 30_000;
      while (active() && Date.now() < until) await sleep(500);
    }
  })();
  onCleanup(async () => {
    state.active = false;
    await backlog;
  });

  phase = 'resting';
  await sleep(30_000);
  const resting: ContainerSample[][] = [];
  for (let index = 0; index < 3; index += 1) {
    resting.push(await sampleStats(environment));
    await sleep(5000);
  }
  mark('resting measured', start);

  phase = 'b9';
  const dbSize = Number(await psql(environment, 'SELECT pg_database_size(current_database());'));
  const retryIfBusy = async (command: string): Promise<{ execution: Execution; seconds: number }> => {
    const deadline = Date.now() + 15 * 60_000;
    for (;;) {
      const before = performance.now();
      const execution = await runProd(environment, [command], { timeoutMs: 3_600_000 });
      if (execution.code === 0) return { execution, seconds: (performance.now() - before) / 1000 };
      if (execution.code !== 3 || Date.now() >= deadline) throw new ProveError(`prod:${command} exited with ${String(execution.code)}:\n${tail(execution)}`);
      await sleep(5000);
    }
  };
  const backup = await retryIfBusy('backup');
  const names = await readdir(join(folder, 'backups'));
  const manifest = names.filter((name) => /^physalis-.*\.json$/.test(name)).sort().pop();
  if (manifest === undefined) throw new ProveError('the backup left no manifest in the folder');
  const manifestContent: unknown = JSON.parse(await readFile(join(folder, 'backups', manifest), 'utf8'));
  const backupFile = z.object({ fileName: z.string(), sizeBytes: z.number() }).parse(manifestContent);
  const manifestSize = (await stat(join(folder, 'backups', manifest))).size;
  const restore = await retryIfBusy('restore-drill');
  const restored = `${restore.execution.stdout}\n${restore.execution.stderr}`.includes('Restore drill complete');
  if (!restored) findings.push(`MEASUREMENT_FINDING: prod:restore-drill exited with 0 without the "Restore drill complete" line: ${tail(restore.execution, 5)}`);
  jsonl.write({ at: 'b9', time: isoNow(), dbBytes: dbSize, backupSeconds: backup.seconds, backupBytes: backupFile.sizeBytes, manifestBytes: manifestSize, restoreSeconds: restore.seconds, restored });
  mark('backup and restore drill', start);
  const b9Peaks = peakByService(samples.filter((item) => item.phase === 'b9').map((item) => item.sample));
  report.push(
    'B9 (volume database in the production environment):',
    '',
    markdownTable(
      ['Database (pg_database_size)', 'prod:backup', '.phsbk', 'Manifest', 'prod:restore-drill', '"Restore drill complete"', 'Backup peak (MiB) / limit'],
      [
        [
          `${formatDecimal(mib(dbSize))} MiB`,
          `${formatDecimal(backup.seconds)} s`,
          `${formatDecimal(mib(backupFile.sizeBytes))} MiB`,
          `${String(manifestSize)} B`,
          `${formatDecimal(restore.seconds)} s`,
          restored ? 'yes' : 'no',
          `${formatDecimal(mib(b9Peaks.get('backup')?.peakBytes ?? 0))} / ${formatDecimal(mib(b9Peaks.get('backup')?.limitBytes ?? 0), 0)}`,
        ],
      ],
    ),
    '',
  );

  const baseUrl = `http://127.0.0.1:${String(port)}/api`;
  const session = await signIn(baseUrl, environment.origin, SEED_EMAIL, password);
  const authHeaders = { Authorization: `Bearer ${session.token}` };
  const docs: { workspaceId: string; docItemId: string }[] = [];
  for (let index = 0; index < COLLAB_DOCS; index += 1) {
    const paragraphs = index === 0 ? 5000 : 50;
    const contentMd = Array.from({ length: paragraphs }, (_unused, line) => `Paragraph ${String(line + 1)} do doc ${String(index + 1)} of the measurement, with text for the collab to load and project.`).join('\n\n');
    const response = await fetch(`${baseUrl}/workspaces/${workspaceId}/docs`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ title: `Measurement doc ${String(index + 1)}`, location: { kind: 'space', id: volume.spaceId }, contentMd }),
      signal: AbortSignal.timeout(60_000),
    });
    if (response.status !== 201) throw new ProveError(`creating doc ${String(index + 1)} returned ${String(response.status)}: ${(await response.text()).slice(0, 200)}`);
    docs.push({ workspaceId, docItemId: z.object({ id: z.string() }).parse(await response.json()).id });
  }
  const bigDocSize = Buffer.byteLength(Array.from({ length: 5000 }, (_unused, line) => `Paragraph ${String(line + 1)} of doc 1 of the measurement, with text for the collab to load and project.`).join('\n\n'));

  const clients: { api: ApiClient; target: Target }[] = [];
  for (let index = 0; index < Math.max(Number(values.clients), peakClients); index += 1) {
    const client = new ApiClient(baseUrl, environment.origin);
    await client.login(password);
    const listId = volume.listIds[index % volume.listIds.length];
    if (listId === undefined) throw new ProveError('the volume has no lists');
    clients.push({ api: client, target: { workspaceId, listId } });
  }

  const collabLines: string[] = [];
  const collab = new Promise<number>((done) => {
    const child = spawn(process.execPath, ['apps/collab/scripts/bench-clients.ts'], { cwd: REPO_ROOT, env: { PATH: process.env['PATH'] ?? '' }, stdio: ['pipe', 'pipe', 'pipe'] });
    children.add(child);
    let remainder = '';
    child.stdout.on('data', (chunk: Buffer) => {
      remainder += chunk.toString('utf8');
      const lines = remainder.split('\n');
      remainder = lines.pop() ?? '';
      for (const line of lines.filter((item) => item.trim() !== '')) {
        collabLines.push(line);
        jsonl.write({ at: 'collab-line', time: isoNow(), line });
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      jsonl.write({ at: 'collab-error', time: isoNow(), text: chunk.toString('utf8').slice(0, 500) });
    });
    child.once('close', (code) => {
      children.delete(child);
      done(code ?? 1);
    });
    child.stdin.end(JSON.stringify({ port, origin: environment.origin, token: session.token, docs, connections: COLLAB_CONNECTIONS, minutes: (loadMs + soakMs) / 60_000, editsPerSecond: 1 }));
  });

  phase = 'load';
  const loadTime = isoNow();
  const loadBefore = loadavgOneMin();
  console.log(`[containers] combined load for ${String(loadMs / 60_000)} min`);
  const uploads: { name: string; status: number; ms: number; link: number }[] = [];
  const uploadFiles = (async () => {
    const list = await fetch(`${baseUrl}/workspaces/${workspaceId}/lists/${volume.listIds[volume.listIds.length - 1] ?? ''}/tasks?limit=25`, { headers: authHeaders });
    const tasks = z.object({ items: z.array(z.object({ id: z.string() })) }).parse(await list.json()).items;
    for (const [index, file] of volume.files.entries()) {
      const bytes = await readFile(join(files, file.name));
      const before = performance.now();
      let response = await fetch(`${baseUrl}/workspaces/${workspaceId}/files?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: authHeaders, body: bytes, signal: AbortSignal.timeout(120_000) });
      const deadline = Date.now() + 30_000;
      while (response.status === 503 && Date.now() < deadline) {
        await sleep(2000);
        response = await fetch(`${baseUrl}/workspaces/${workspaceId}/files?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: authHeaders, body: bytes, signal: AbortSignal.timeout(120_000) });
      }
      const ms = performance.now() - before;
      if (response.status !== 201) {
        uploads.push({ name: file.name, status: response.status, ms, link: 0 });
        continue;
      }
      const fileId = z.object({ id: z.string() }).parse(await response.json()).id;
      const task = tasks[index % tasks.length];
      const link = await fetch(`${baseUrl}/workspaces/${workspaceId}/items/${task?.id ?? ''}/attachments`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
        body: JSON.stringify({ fileId }),
      });
      uploads.push({ name: file.name, status: response.status, ms, link: link.status });
    }
  })();
  const round = await runClients(clients.slice(0, Number(values.clients)), loadMs);
  await uploadFiles;
  const loadAfter = loadavgOneMin();
  mark('combined load', start);

  phase = 'soak';
  const soakTime = isoNow();
  console.log(`[containers] soak for ${String(soakMs / 60_000)} min`);
  const soak = await runClients(clients.slice(0, Number(values['soak-clients'])), soakMs);
  const collabCode = await collab;
  mark('soak', start);

  phase = 'peak';
  const peakTime = isoNow();
  const loadBeforePeak = loadavgOneMin();
  console.log(`[containers] ${String(peakClients)} clients on the API for ${String(peakMs / 60_000)} min`);
  const peakLevel = await runClients(clients.slice(0, peakClients), peakMs);
  const loadAfterPeak = loadavgOneMin();
  mark(`${String(peakClients)} clients on the API`, start);
  phase = 'final';
  await sleep(10_000);
  const final = await sampleStats(environment);
  await stopSampling();
  state.active = false;
  await backlog;

  const ids = (await compose(environment, ['ps', '-a', '-q'], 30_000)).stdout.split('\n').filter((id) => id !== '');
  const inspection = await execute('docker', ['inspect', '--format', '{{.Name}}|{{.State.OOMKilled}}|{{.RestartCount}}', ...ids], { timeoutMs: 30_000 });
  const states = new Map(
    inspection.stdout
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [name = '', oom = '', restarts = ''] = line.replace(/^\//, '').split('|');
        return [name.slice(environment.project.length + 1).replace(/-\d+$/, ''), { oom: oom === 'true', restarts: Number(restarts) }] as const;
      }),
  );
  const cgroups = new Map<string, CgroupMemory>();
  for (const service of SERVICES) {
    const readResult = await compose(environment, ['exec', '-T', service, 'sh', '-c', CGROUP_COMMAND], 30_000);
    if (readResult.code === 0) cgroups.set(service, parseCgroupMemory(readResult.stdout));
    else jsonl.write({ at: 'cgroup-error', service, code: readResult.code, output: tail(readResult, 3).slice(0, 300) });
  }
  jsonl.write({ at: 'cgroup', time: isoNow(), services: Object.fromEntries(cgroups) });
  for (const [service, cgroup] of cgroups) {
    if ((cgroup.events['oom'] ?? 0) > 0 || (cgroup.events['oom_kill'] ?? 0) > 0) findings.push(`MEASUREMENT_FINDING: ${service} with oom=${String(cgroup.events['oom'] ?? 0)} and oom_kill=${String(cgroup.events['oom_kill'] ?? 0)} in memory.events`);
    const swapPeakBytes = cgroup.swapPeak ?? cgroup.swapCurrent ?? 0;
    if ((cgroup.events['max'] ?? 0) > 0 || swapPeakBytes > 0)
      findings.push(`MEASUREMENT_FINDING: ${service} reached the cgroup ceiling (memory.events max=${String(cgroup.events['max'] ?? 0)}) with swap of up to ${formatDecimal(mib(swapPeakBytes))} MiB: the docker stats peak is only a lower bound`);
  }

  const extractionSql = `SELECT i.title || '|' || coalesce(f.size_bytes, 0) || '|' || EXISTS (SELECT 1 FROM projection_state p WHERE p.workspace_id = f.workspace_id AND p.item_id = f.item_id AND p.published_at IS NOT NULL) || '|' || (SELECT count(*) FROM chunks c WHERE c.workspace_id = f.workspace_id AND c.item_id = f.item_id) FROM files f JOIN items i ON i.workspace_id = f.workspace_id AND i.id = f.item_id WHERE f.workspace_id = '${workspaceId}' ORDER BY i.title;`;
  const extraction = (await psql(environment, extractionSql))
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [name = '', bytes = '0', published = '', chunks = '0'] = line.split('|');
      return { name, bytes: Number(bytes), published: published === 'true', chunks: Number(chunks) };
    });
  jsonl.write({ at: 'extraction', time: isoNow(), files: extraction });

  const peaks = peakByService(samples.map((item) => item.sample));
  const loadPeaks = peakByService(samples.filter((item) => item.phase === 'load' || item.phase === 'soak').map((item) => item.sample));
  const levelPeaks = peakByService(samples.filter((item) => item.phase === 'peak').map((item) => item.sample));
  const mibOrDash = (value: number | null | undefined): string => (value === undefined ? '—' : value === null ? 'max' : formatDecimal(mib(value)));
  const serviceRows = [...SERVICES, 'migrate', 'seaweedfs-init'].flatMap((service) => {
    const peak = peaks.get(service);
    const serviceState = states.get(service);
    if (serviceState?.oom === true || (serviceState?.restarts ?? 0) > 0) findings.push(`MEASUREMENT_FINDING: ${service} with OOMKilled=${String(serviceState?.oom)} and RestartCount=${String(serviceState?.restarts)}`);
    if (peak === undefined) return [];
    const atRest = resting.map((batch) => batch.find((sample) => sample.service === service)?.usedBytes).filter((value) => value !== undefined);
    return [
      [
        service,
        atRest.length === 0 ? '—' : formatDecimal(mib(median(atRest))),
        formatDecimal(mib(peak.peakBytes)),
        formatDecimal(mib(loadPeaks.get(service)?.peakBytes ?? 0)),
        formatDecimal(mib(levelPeaks.get(service)?.peakBytes ?? 0)),
        formatDecimal(mib(final.find((sample) => sample.service === service)?.usedBytes ?? 0)),
        formatDecimal(mib(peak.limitBytes), 0),
        String(serviceState?.oom ?? '—'),
        String(serviceState?.restarts ?? '—'),
        String(peak.samples),
      ],
    ];
  });
  const cgroupRows = SERVICES.map((service) => {
    const cgroup = cgroups.get(service);
    if (cgroup === undefined) return [service, '—', '—', '—', '—', '—', '—', '—', '—'];
    const event = (name: string): string => String(cgroup.events[name] ?? '—');
    return [service, event('high'), event('max'), event('oom'), event('oom_kill'), mibOrDash(cgroup.max), mibOrDash(cgroup.peak), mibOrDash(cgroup.swapCurrent), `${mibOrDash(cgroup.swapPeak)} / ${mibOrDash(cgroup.swapMax)}`];
  });
  const limits = evaluateLimits(
    SERVICES.flatMap((service) => {
      const peak = peaks.get(service);
      return peak === undefined ? [] : [{ service, peakMib: mib(peak.peakBytes), limitMib: Math.round(mib(peak.limitBytes)) }];
    }),
  );
  jsonl.write({ at: 'services', time: isoNow(), peaks: Object.fromEntries([...peaks].map(([service, peak]) => [service, { peakMib: mib(peak.peakBytes), limitMib: mib(peak.limitBytes) }])), states: Object.fromEntries(states), limits });

  const counts = countStatus(round.requests.map((request) => request.status));
  const soakCounts = countStatus(soak.requests.map((request) => request.status));
  for (const [name, block] of [['combined load', round], ['soak', soak], [`the ${String(peakClients)}-client level`, peakLevel]] as const) {
    const errors = block.requests.filter((request) => isError(statusClassOf(request.status))).length;
    if (errors > 0) findings.push(`MEASUREMENT_FINDING: ${String(errors)} errors (5xx or network) on the API during ${name}; examples: ${block.errors.slice(0, 3).join(' | ')}`);
  }
  const badUploads = uploads.filter((upload) => upload.status !== 201 || upload.link !== 201);
  if (badUploads.length > 0) findings.push(`MEASUREMENT_FINDING: ${String(badUploads.length)} uploads or links other than 201: ${JSON.stringify(badUploads.slice(0, 5))}`);
  const CollabSummary = z.object({ at: z.string(), synced: z.number(), closed: z.array(z.unknown()), refused: z.array(z.unknown()) }).loose();
  const lastCollab = collabLines
    .map((line) => {
      try {
        return CollabSummary.safeParse(JSON.parse(line));
      } catch {
        return CollabSummary.safeParse(null);
      }
    })
    .filter((item) => item.success)
    .pop()?.data;
  if (collabCode !== 0) findings.push(`MEASUREMENT_FINDING: the collab clients exited with ${String(collabCode)}`);
  if (lastCollab === undefined) findings.push('MEASUREMENT_FINDING: the collab clients left no readable summary');
  else if (lastCollab.closed.length > 0 || lastCollab.refused.length > 0 || lastCollab.synced < COLLAB_CONNECTIONS)
    findings.push(`MEASUREMENT_FINDING: collab with ${String(lastCollab.synced)} of ${String(COLLAB_CONNECTIONS)} connections synced, ${String(lastCollab.closed.length)} closed and ${String(lastCollab.refused.length)} refused: ${JSON.stringify(lastCollab).slice(0, 300)}`);
  const ms = round.requests.map((request) => request.ms);
  const soakLatencies = soak.requests.map((request) => request.ms);
  const peakLatencies = peakLevel.requests.map((request) => request.ms);
  const peakCounts = countStatus(peakLevel.requests.map((request) => request.status));
  const peakApi = levelPeaks.get('api');
  if (peakApi !== undefined && mib(peakApi.peakBytes) * 1.25 > mib(peakApi.limitBytes))
    findings.push(`MEASUREMENT_FINDING: the API in the container with ${String(peakClients)} clients reached ${formatDecimal(mib(peakApi.peakBytes))} MiB against the mem_limit of ${formatDecimal(mib(peakApi.limitBytes), 0)} MiB (peak x 1.25 = ${formatDecimal(mib(peakApi.peakBytes) * 1.25)} MiB)`);
  const backlogTime = backlogDoneAt === undefined ? 'did not finish by the end' : `${formatDecimal((backlogDoneAt - servicesUpAt) / 60_000)} min after the services were up`;
  report.push(
    `Combined load (${loadTime.slice(11, 19)} UTC, loadavg ${formatDecimal(loadBefore, 2)} → ${formatDecimal(loadAfter, 2)}; ${values.clients} clients of the mix on the API through the Caddy port, ${String(volume.files.length)} files uploaded and linked to tasks, ${String(COLLAB_CONNECTIONS)} connections on ${String(COLLAB_DOCS)} docs in the collab, one with ${formatDecimal(bigDocSize / 1024, 0)} KiB, 1 edit per second per connection), soak (${soakTime.slice(11, 19)} UTC, ${values['soak-clients']} clients, collab open) and the short API-only level (${peakTime.slice(11, 19)} UTC, loadavg ${formatDecimal(loadBeforePeak, 2)} → ${formatDecimal(loadAfterPeak, 2)}, ${String(peakClients)} clients; API peak ${peakApi === undefined ? '—' : `${formatDecimal(mib(peakApi.peakBytes))} of ${formatDecimal(mib(peakApi.limitBytes), 0)} MiB`}):`,
    '',
    markdownTable(
      ['Block', 'Minutes', 'Requests', 'Throughput (req/s)', 'p50 / p95 / p99 (ms)', 'Status'],
      [
        ['combined load', String(loadMs / 60_000), String(round.requests.length), formatDecimal(throughput(round.requests.length, round.durationMs)), percentilesText(ms), STATUS_CLASSES.map((statusClass) => `${statusClass}: ${String(counts[statusClass])}`).join(', ')],
        ['soak', String(soakMs / 60_000), String(soak.requests.length), formatDecimal(throughput(soak.requests.length, soak.durationMs)), percentilesText(soakLatencies), STATUS_CLASSES.map((statusClass) => `${statusClass}: ${String(soakCounts[statusClass])}`).join(', ')],
        [`${String(peakClients)} clients on the API`, String(peakMs / 60_000), String(peakLevel.requests.length), formatDecimal(throughput(peakLevel.requests.length, peakLevel.durationMs)), percentilesText(peakLatencies), STATUS_CLASSES.map((statusClass) => `${statusClass}: ${String(peakCounts[statusClass])}`).join(', ')],
      ],
    ),
    '',
    'By type, in the combined load (ms):',
    '',
    markdownTable(['Type', 'n', 'p50', 'p95', 'p99'], rowsByType(round.requests)),
    '',
    `Uploads: ${String(uploads.filter((upload) => upload.status === 201).length)} of ${String(volume.files.length)} with 201 and ${String(uploads.filter((upload) => upload.link === 201).length)} linked (median of ${formatDecimal(uploads.length === 0 ? 0 : median(uploads.map((upload) => upload.ms)) / 1000)} s per file); files published by indexing at the end: ${String(indexedFiles)}; with extracted text (with chunks): ${String(extraction.filter((file) => file.chunks > 0).length)} of ${String(extraction.length)}. Reindex backlog: ${backlogTime}. Collab at the end: ${JSON.stringify(lastCollab ?? null)}.`,
    '',
    'Extraction per file (published and chunks; published without chunks is too_large, empty or failed):',
    '',
    markdownTable(['File', 'Bytes', 'Published', 'Chunks'], extraction.map((file) => [file.name, String(file.bytes), file.published ? 'yes' : 'no', String(file.chunks)])),
    '',
    'Per service (MiB; docker stats, cgroup memory):',
    '',
    markdownTable(['Service', 'Rest (median of 3)', 'Peak (boot to end)', 'Peak in the load and the soak', `Peak with ${String(peakClients)} clients`, 'Final', 'mem_limit', 'OOMKilled', 'RestartCount', 'Samples'], serviceRows),
    '',
    'Cgroup of each container at the end, before removing (memory.events; ceiling, memory.peak and swap in MiB; memory.peak counts the page cache, which docker stats discounts):',
    '',
    markdownTable(['Service', 'high', 'max', 'oom', 'oom_kill', 'memory.max', 'memory.peak', 'Swap current', 'Swap peak / ceiling'], cgroupRows),
    '',
    'mem_limit margin (peak x 1.25 <= limit; otherwise the multiple of 64 MiB above; never reduces):',
    '',
    ...limits.services.map((service) => `${limitLine(service)}${service.passes ? ` (passes; ${formatDecimal(service.spareMib, 0)} MiB spare beyond peak x 1.25)` : ' (goes up)'}`),
    `Sum of the ceilings without lgtm: ${String(limits.sumMib)} MiB${limits.apply ? '' : ` — ${limits.warnings.join('; ')}`}.`,
    '',
    'Milestones (since the start):',
    '',
    markdownTable(['Milestone', 'Time (UTC)', 'Seconds', 'loadavg 1 min'], milestones),
    '',
    ...(findings.length > 0 ? findings : ['No MEASUREMENT_FINDING: no OOM, no restart, no 5xx and no network failure.']),
    '',
  );
  const text = report.join('\n');
  await writeFile(resolve(output, 'containers.md'), `${text}\n`);
  console.log(text);
});
