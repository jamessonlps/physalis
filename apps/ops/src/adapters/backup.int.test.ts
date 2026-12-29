import {
  BackupError,
  decryptFile,
  FolderDestination,
  generateMasterKey,
  parseBackupManifestJson,
  publicKeyFromMasterKey,
  S3Destination,
  sealSecret,
  type BackupDestination,
  type MasterKey,
} from '@physalis/backup';
import { BACKUP_S3_SECRET_AAD } from '@physalis/contracts';
import { migrateDatabase, openBackupOps, openCore } from '@physalis/core';
import {
  backupRunRowsFor,
  closedPortEndpoint,
  createMemoryLog,
  createUncountedTable,
  holdTableLock,
  queryRows,
  seedWorkspace,
  startOpsWorld,
  startTestS3,
  startWriter,
  waitFor,
  type MemoryLog,
  type OpsWorld,
  type RunningTestS3,
  type SeededData,
  type ServerDatabase,
} from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readOpsConfig } from '../config.ts';
import { keyIdOf, openOpsContext, type OpenedOpsContext, type OpsContext } from './context.ts';
import { createPgTools } from './pg-tools.ts';
import { executeBackup, runBackup } from './run-backup.ts';

let world: OpsWorld;
let masterKey: MasterKey;
let s3: RunningTestS3;
const toClose: (() => Promise<void>)[] = [];

beforeAll(async () => {
  world = await startOpsWorld('backup');
  masterKey = await generateMasterKey(world.keyFile);
  s3 = await startTestS3();
}, 240_000);

afterAll(async () => {
  for (const close of toClose.reverse()) await close();
  await s3.stop();
  await world.stop();
});

const SLOW = { timeout: 180_000 };
const neverAborted = () => new AbortController().signal;
let sequence = 0;

interface Env {
  readonly db: ServerDatabase;
  readonly data: SeededData;
  readonly folder: string;
  readonly workDir: string;
  readonly log: MemoryLog;
  readonly opened: OpenedOpsContext;
  readonly ctx: OpsContext;
}

async function setup(options: { extraEnv?: Record<string, string>; overrides?: Parameters<typeof openOpsContext>[2]; folder?: string; toolsPassword?: string } = {}): Promise<Env> {
  sequence += 1;
  const db = await world.server.createDatabase();
  await migrateDatabase(db.url);
  const data = await seedWorkspace(db.url, 3);
  const folder = options.folder ?? (await world.newDir(`destination-${String(sequence)}`));
  const workDir = await world.newDir(`work-${String(sequence)}`);
  const log = createMemoryLog();
  const config = readOpsConfig(world.envFor(db, { BACKUP_FOLDER: folder, OPS_WORK_DIR: workDir, ...options.extraEnv }));
  const wrongTools =
    options.toolsPassword === undefined
      ? {}
      : { tools: createPgTools({ kind: 'docker', container: world.server.containerId }, { host: world.server.host, port: world.server.port, user: world.server.user, password: options.toolsPassword, database: db.name }) };
  const opened = await openOpsContext(config, log, { ...options.overrides, ...wrongTools });
  toClose.push(() => opened.close());
  return { db, data, folder, workDir, log, opened, ctx: opened.context };
}

const runsOf = (env: Env) => backupRunRowsFor(env.db.url);

async function configureS3(env: Env, destination: { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string; prefix?: string }, sealedWith: MasterKey = masterKey): Promise<void> {
  await env.ctx.ops.publishOpsKey(publicKeyFromMasterKey(sealedWith), keyIdOf(sealedWith), new Date());
  const core = openCore(env.db.url);
  try {
    await core.core.updateBackupDestination(
      env.data.ctx,
      {
        kind: 's3',
        endpoint: destination.endpoint,
        region: destination.region,
        bucket: destination.bucket,
        prefix: destination.prefix ?? '',
        forcePathStyle: true,
        accessKeyId: destination.accessKeyId,
        secretSealed: sealSecret(publicKeyFromMasterKey(sealedWith), destination.secretAccessKey, BACKUP_S3_SECRET_AAD),
      },
      randomUUID(),
      new Date(),
    );
  } finally {
    await core.close();
  }
}

async function filesIn(dir: string): Promise<string[]> {
  return (await readdir(dir)).sort();
}

async function countsOf(url: string): Promise<Record<string, number>> {
  const opened = openBackupOps(url);
  try {
    return await opened.ops.withBackupSnapshot((snapshot) => Promise.resolve({ ...snapshot.counts }));
  } finally {
    await opened.close();
  }
}

async function restoreCounts(env: Env, fileName: string): Promise<Record<string, number>> {
  const target = await world.server.createDatabase();
  const plain = join(world.root, `${randomUUID()}.dump`);
  await decryptFile(masterKey, join(env.folder, fileName), plain);
  const restoreTools = createPgTools({ kind: 'docker', container: world.server.containerId }, { host: world.server.host, port: world.server.port, user: world.server.user, password: world.server.password, database: target.name });
  await restoreTools.restore({ inputPath: plain, signal: neverAborted() });
  return countsOf(target.url);
}

describe('[ops:backup] backup to the folder', () => {
  it('[ops:backup-folder-destination] writes the encrypted file and the manifest next to it, records the run and leaves nothing in the working folder', SLOW, async () => {
    const env = await setup();

    const outcome = await runBackup(env.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(outcome.status).toBe('ok');
    if (outcome.status !== 'ok') return;
    const files = await filesIn(env.folder);
    expect(files).toEqual([outcome.fileName, outcome.fileName.replace(/\.phsbk$/, '.json')].sort());
    expect(outcome.fileName).toMatch(/^physalis-manual-\d{8}T\d{6}Z-[0-9a-f]{4}\.phsbk$/);
    const manifest = parseBackupManifestJson(await readFile(join(env.folder, outcome.fileName.replace(/\.phsbk$/, '.json')), 'utf8'));
    expect(manifest).toMatchObject({ formatVersion: 1, kind: 'manual', fileName: outcome.fileName, sizeBytes: outcome.sizeBytes, sha256: outcome.sha256 });
    expect(manifest.postgres.serverVersion).toMatch(/^18\./);
    expect(manifest.postgres.pgDumpVersion).toMatch(/^pg_dump \(PostgreSQL\) 18\./);
    expect(manifest.counts['public.tasks']).toBe(3);
    expect(manifest.counts['drizzle.__drizzle_migrations']).toBeGreaterThanOrEqual(1);
    expect(Object.keys(manifest.counts).every((name) => name.startsWith('public.') || name.startsWith('drizzle.'))).toBe(true);
    const plain = join(world.root, `${randomUUID()}.dump`);
    await decryptFile(masterKey, join(env.folder, outcome.fileName), plain);
    expect((await readFile(plain)).subarray(0, 5).toString('latin1')).toBe('PGDMP');

    const [run] = await runsOf(env);
    expect(run).toMatchObject({ operation: 'backup', trigger: 'manual', status: 'ok', destination_kind: 'folder', error_code: null, file_name: outcome.fileName, size_bytes: String(outcome.sizeBytes), sha256: outcome.sha256 });
    expect(run?.['details']).toMatchObject({ tables: Object.keys(manifest.counts).length, retention_deleted: 0 });
    expect(await readdir(env.workDir)).toEqual([]);
    expect(env.log.entries.map((entry) => entry.message)).toContain('backup complete');
    expect(JSON.stringify(env.log.entries)).not.toContain(world.server.password);
  });

  it('[ops:backup-subfolder] the backup goes to the subfolder chosen in the database, created on the spot (0700), and the root stays without a file; a link pointing outside fails without writing outside', SLOW, async () => {
    const env = await setup();
    await queryRows(env.db.url, `INSERT INTO backup_settings (singleton, folder_path) VALUES (true, 'Physalis backups/2026')`);

    const outcome = await runBackup(env.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(outcome.status).toBe('ok');
    if (outcome.status !== 'ok') return;
    const dir = join(env.folder, 'Physalis backups', '2026');
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect(await filesIn(dir)).toEqual([outcome.fileName, outcome.fileName.replace(/\.phsbk$/, '.json')].sort());
    expect(await readdir(env.folder)).toEqual(['Physalis backups']);

    const outside = await world.newDir(`outside-${String(sequence)}`);
    await symlink(outside, join(env.folder, 'escapes'));
    await queryRows(env.db.url, `UPDATE backup_settings SET folder_path = 'escapes/sub'`);
    expect(await runBackup(env.ctx, { trigger: 'manual', signal: neverAborted() })).toEqual({ status: 'failed', errorCode: 'folder_unavailable' });
    expect(await readdir(outside)).toEqual([]);
  });

  it('[ops:backup-folder-destination] the file type follows the trigger: scheduled is daily, before the migration it is pre_migration', SLOW, async () => {
    const env = await setup();

    const daily = await runBackup(env.ctx, { trigger: 'scheduled', signal: neverAborted() });
    const pre = await runBackup(env.ctx, { trigger: 'pre_migration', signal: neverAborted() });

    expect([daily.status, pre.status]).toEqual(['ok', 'ok']);
    const names = (await filesIn(env.folder)).filter((name) => name.endsWith('.phsbk'));
    expect(names.map((name) => name.split('-')[1]).sort()).toEqual(['daily', 'pre_migration'].sort());
    expect((await runsOf(env)).map((run) => run['trigger'])).toEqual(['scheduled', 'pre_migration']);
  });

  it('[ops:backup-consistent-snapshot] concurrent writes during the dump do not make the manifest diverge: the restored database has exactly the counts of the manifest', SLOW, async () => {
    const env = await setup();
    const writer = await startWriter(env.db.url, env.data.workspaceId);

    const outcome = await runBackup(env.ctx, { trigger: 'manual', signal: neverAborted() });
    const written = await writer.stop();

    expect(outcome.status).toBe('ok');
    if (outcome.status !== 'ok') return;
    const manifest = parseBackupManifestJson(await readFile(join(env.folder, outcome.fileName.replace(/\.phsbk$/, '.json')), 'utf8'));
    const live = await countsOf(env.db.url);
    expect(written).toBeGreaterThan(1);
    expect(live['public.spaces']).toBeGreaterThan(manifest.counts['public.spaces'] ?? Infinity);
    expect(await restoreCounts(env, outcome.fileName)).toEqual(manifest.counts);
  });

  it('[ops:backup-pg-dump-version] a pg_dump of a major version above that of the server is refused before any dump, without writing anything', SLOW, async () => {
    const dir = await world.newDir('stub-pg-16');
    const calls = join(dir, 'calls.log');
    await writeFile(join(dir, 'pg_dump'), `#!/bin/sh\necho "$@" >> ${calls}\necho "pg_dump (PostgreSQL) 16.15 (Ubuntu 16.15)"\n`);
    await chmod(join(dir, 'pg_dump'), 0o755);
    const env = await setup({ extraEnv: { OPS_PG_TOOLS: 'direct', OPS_PG_BIN_DIR: dir } });

    const outcome = await runBackup(env.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(outcome).toEqual({ status: 'failed', errorCode: 'pg_dump_version_mismatch' });
    expect((await readFile(calls, 'utf8')).trim()).toBe('--version');
    expect(await filesIn(env.folder)).toEqual([]);
    expect(await readdir(env.workDir)).toEqual([]);
    const [run] = await runsOf(env);
    expect(run).toMatchObject({ status: 'failed', error_code: 'pg_dump_version_mismatch', file_name: null });
  });

  it('[ops:backup-retention] after writing, keeps the 10 newest manual backups and deletes the oldest ones together with their manifest, without touching files of another type or of the user', SLOW, async () => {
    const env = await setup();
    const old = Array.from({ length: 11 }, (_, index) => `physalis-manual-202601${String(index + 10).padStart(2, '0')}T020000Z-00${String(index).padStart(2, '0')}.phsbk`);
    for (const name of old) {
      await writeFile(join(env.folder, name), 'x');
      await writeFile(join(env.folder, name.replace(/\.phsbk$/, '.json')), '{}');
    }
    await writeFile(join(env.folder, 'physalis-daily-20250101T020000Z-aaaa.phsbk'), 'x');
    await writeFile(join(env.folder, 'user-annotation.txt'), 'my text');

    const outcome = await runBackup(env.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(outcome.status).toBe('ok');
    if (outcome.status !== 'ok') return;
    const files = await filesIn(env.folder);
    const manuals = files.filter((name) => name.startsWith('physalis-manual-') && name.endsWith('.phsbk'));
    expect(manuals).toHaveLength(10);
    expect(manuals).toContain(outcome.fileName);
    expect(manuals).not.toContain(old[0]);
    expect(manuals).not.toContain(old[1]);
    expect(manuals).toContain(old[2]);
    expect(files).not.toContain((old[0] ?? '').replace(/\.phsbk$/, '.json'));
    expect(files).toContain('physalis-daily-20250101T020000Z-aaaa.phsbk');
    expect(files).toContain('user-annotation.txt');
    expect(outcome.details).toMatchObject({ retention_deleted: 2 });
  });

  it('[ops:backup-retention] a retention failure does not invalidate the backup that is already in the destination: the code goes to the details', SLOW, async () => {
    const folder = await world.newDir('destination-retention-failure');
    const real = new FolderDestination(folder);
    const broken: BackupDestination = {
      put: (name, path) => real.put(name, path),
      get: (name, path, options) => real.get(name, path, options),
      list: () => Promise.reject(new BackupError('folder_unavailable')),
      delete: (name) => real.delete(name),
      check: () => real.check(),
    };
    const env = await setup({ overrides: { openDestination: () => broken } });

    const outcome = await runBackup(env.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(outcome.status).toBe('ok');
    if (outcome.status !== 'ok') return;
    expect(outcome.details).toMatchObject({ retention_error: 'folder_unavailable' });
    expect(await filesIn(folder)).toEqual([outcome.fileName, outcome.fileName.replace(/\.phsbk$/, '.json')].sort());
    const [run] = await runsOf(env);
    expect(run).toMatchObject({ status: 'ok' });
  });

  it('[ops:backup-s3-destination] with the S3 destination from the configuration, the secret sealed by the API is opened by the master key and the backup goes to the bucket', SLOW, async () => {
    const env = await setup();
    await configureS3(env, { endpoint: s3.endpoint, region: s3.region, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey, prefix: 'prod/' });

    const outcome = await runBackup(env.ctx, { trigger: 'scheduled', signal: neverAborted() });

    expect(outcome.status).toBe('ok');
    if (outcome.status !== 'ok') return;
    const bucket = new S3Destination({ endpoint: s3.endpoint, region: s3.region, bucket: s3.bucket, prefix: 'prod/', forcePathStyle: true, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey });
    const names = (await bucket.list()).map((object) => object.name);
    expect(names).toContain(outcome.fileName);
    expect(names).toContain(outcome.fileName.replace(/\.phsbk$/, '.json'));
    const downloaded = join(world.root, `${randomUUID()}.phsbk`);
    await bucket.get(outcome.fileName, downloaded, { expectedSha256: outcome.sha256 });
    await decryptFile(masterKey, downloaded, join(world.root, `${randomUUID()}.dump`));
    expect(await filesIn(env.folder)).toEqual([]);
    const [run] = await runsOf(env);
    expect(run).toMatchObject({ status: 'ok', destination_kind: 's3', sha256: outcome.sha256 });
    expect(JSON.stringify(env.log.entries)).not.toContain(s3.app.secretAccessKey);
  });

  it('[ops:backup-failure-recorded] the unreachable destination (a folder that is a file) gives failed with the code, and nothing stays in the working folder', SLOW, async () => {
    const notAFolder = join(world.root, 'i-am-a-file');
    await writeFile(notAFolder, 'I am not a folder');
    const env = await setup({ folder: notAFolder });

    const outcome = await runBackup(env.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(outcome).toEqual({ status: 'failed', errorCode: 'folder_unavailable' });
    expect(await readdir(env.workDir)).toEqual([]);
    const [run] = await runsOf(env);
    expect(run).toMatchObject({ status: 'failed', error_code: 'folder_unavailable', file_name: null, size_bytes: null, sha256: null });
    expect(run?.['finished_at']).not.toBeNull();
    const failure = env.log.entries.find((entry) => entry.message === 'backup failed');
    expect(failure).toMatchObject({ level: 'error', fields: { 'backup.error_code': 'folder_unavailable', 'backup.status': 'failed', 'backup.trigger': 'manual' } });
  });

  it('[ops:backup-failure-recorded] the unreachable S3 gives failed with network_error, and the secret goes neither to the log nor to the record', SLOW, async () => {
    const env = await setup();
    await configureS3(env, { endpoint: await closedPortEndpoint(), region: 'us-east-1', bucket: 'any-bucket', accessKeyId: 'AKIAFAKE', secretAccessKey: 'secret-that-never-leaves-9f3a' });

    const outcome = await runBackup(env.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(outcome).toEqual({ status: 'failed', errorCode: 'network_error' });
    expect(await readdir(env.workDir)).toEqual([]);
    expect(JSON.stringify(await runsOf(env)) + JSON.stringify(env.log.entries)).not.toContain('secret-that-never-leaves-9f3a');
  });

  it('[ops:backup-failure-recorded] the cancellation after the dump, before writing, writes nothing to the destination and closes the run as failed/internal', SLOW, async () => {
    const env = await setup();
    const controller = new AbortController();
    const realSnapshot = env.ctx.ops.withBackupSnapshot.bind(env.ctx.ops);
    const cancelling: OpsContext = {
      ...env.ctx,
      ops: {
        ...env.ctx.ops,
        withBackupSnapshot: async (fn, options) => {
          const value = await realSnapshot(fn, options);
          controller.abort();
          return value;
        },
      },
    };

    const outcome = await runBackup(cancelling, { trigger: 'manual', signal: controller.signal });

    expect(outcome).toEqual({ status: 'failed', errorCode: 'internal' });
    expect(await filesIn(env.folder)).toEqual([]);
    expect(await readdir(env.workDir)).toEqual([]);
    const [run] = await runsOf(env);
    expect(run).toMatchObject({ status: 'failed', error_code: 'internal' });
  });

  it('[ops:backup-canceled-during-count] the cancellation with the count stuck closes the run as failed/internal within seconds, with no running run and no working folder', SLOW, async () => {
    const env = await setup();
    const held = await holdTableLock(env.db.url, 'public', 'workspaces');
    const controller = new AbortController();
    try {
      const running = runBackup(env.ctx, { trigger: 'manual', signal: controller.signal });
      await waitFor(
        async () => (await queryRows(env.db.url, `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND state = 'active' AND wait_event_type = 'Lock' AND query LIKE 'SELECT count(*)%'`)).length > 0,
        { timeoutMs: 60_000, intervalMs: 100, description: 'the snapshot count waits for the locked table' },
      );
      expect((await runsOf(env))[0]).toMatchObject({ status: 'running' });

      const abortedAt = Date.now();
      controller.abort();
      const outcome = await running;

      expect(Date.now() - abortedAt).toBeLessThan(10_000);
      expect(outcome).toEqual({ status: 'failed', errorCode: 'internal' });
    } finally {
      await held.release();
    }

    const runs = await runsOf(env);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'failed', error_code: 'internal' });
    expect(runs.filter((run) => run['status'] === 'running')).toEqual([]);
    expect(await filesIn(env.folder)).toEqual([]);
    expect(await readdir(env.workDir)).toEqual([]);
  });

  it('[ops:backup-lock] two backups at the same time result in just one: the other returns busy right away and records nothing', SLOW, async () => {
    const env = await setup();
    await createUncountedTable(env.db.url, 'lock', 'table');
    const held = await holdTableLock(env.db.url, 'lock', 'table');
    let heldReleased = false;
    try {
      const first = runBackup(env.ctx, { trigger: 'manual', signal: neverAborted() });
      await waitFor(
        async () => (await queryRows(env.db.url, `SELECT 1 FROM pg_stat_activity WHERE application_name = 'pg_dump' AND wait_event_type = 'Lock'`)).length > 0,
        { timeoutMs: 60_000, intervalMs: 100, description: 'pg_dump waits for the locked table' },
      );

      const second = await runBackup(env.ctx, { trigger: 'manual', signal: neverAborted() });

      expect(second).toEqual({ status: 'busy' });
      expect(await runsOf(env)).toHaveLength(1);
      expect((await runsOf(env))[0]).toMatchObject({ status: 'running' });
      await held.release();
      heldReleased = true;
      expect((await first).status).toBe('ok');
    } finally {
      if (!heldReleased) await held.release();
    }

    const runs = await runsOf(env);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'ok' });
    expect((await filesIn(env.folder)).filter((name) => name.endsWith('.phsbk'))).toHaveLength(1);
    expect(env.log.entries.some((entry) => entry.level === 'warn' && entry.message === 'backup did not run: another backup holds the lock')).toBe(true);
  });

  it('[ops:pg-error-no-secret] a real pg_dump failure (wrong password) does not carry the password or the URL into the error, the log or backup_runs', SLOW, async () => {
    const wrong = `wrong-${randomBytes(8).toString('hex')}`;
    const env = await setup({ toolsPassword: wrong });
    const failing = env.ctx;

    const outcome = await runBackup(failing, { trigger: 'manual', signal: neverAborted() });
    const thrown = await executeBackup(failing, { kind: 'manual', destination: () => new FolderDestination(env.folder), signal: neverAborted() }).catch((error: unknown) => error);

    expect(outcome).toEqual({ status: 'failed', errorCode: 'pg_dump_failed' });
    expect(thrown).toBeInstanceOf(BackupError);
    const everything = JSON.stringify({ runs: await runsOf(env), log: env.log.entries, thrown: String(thrown) });
    for (const secret of [wrong, world.server.password, 'postgres://', env.db.url]) expect(everything).not.toContain(secret);
    expect(String(thrown)).toContain('password authentication failed');
    expect(await filesIn(env.folder)).toEqual([]);
    expect(await readdir(env.workDir)).toEqual([]);
  });
});
