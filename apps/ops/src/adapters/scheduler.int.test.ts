import { generateMasterKey, publicKeyFromMasterKey, sealSecret, type MasterKey } from '@physalis/backup';
import { BACKUP_S3_SECRET_AAD } from '@physalis/contracts';
import { migrateDatabase, openBackupOps, openCore } from '@physalis/core';
import {
  backupRunRowsFor,
  createMemoryLog,
  createUncountedTable,
  holdTableLock,
  queryRows,
  seedWorkspace,
  startOpsWorld,
  startTestS3,
  waitFor,
  type MemoryLog,
  type OpsWorld,
  type RunningTestS3,
  type SeededData,
  type ServerDatabase,
} from '@physalis/testing';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readOpsConfig } from '../config.ts';
import { openOpsContext, keyIdOf, type OpsContext } from './context.ts';
import { startScheduler } from './scheduler.ts';
import { processValidationRequest } from './validation.ts';

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..', '..');

let world: OpsWorld;
let masterKey: MasterKey;
let s3: RunningTestS3;
const toClose: (() => Promise<void>)[] = [];

beforeAll(async () => {
  world = await startOpsWorld('scheduler');
  masterKey = await generateMasterKey(world.keyFile);
  s3 = await startTestS3();
}, 240_000);

afterAll(async () => {
  for (const close of toClose.reverse()) await close();
  await s3.stop();
  await world.stop();
});

const SLOW = { timeout: 180_000 };
let sequence = 0;

interface Env {
  readonly db: ServerDatabase;
  readonly data: SeededData;
  readonly folder: string;
  readonly workDir: string;
  readonly log: MemoryLog;
  readonly ctx: OpsContext;
}

async function setup(options: { folder?: string; clock?: { now(): Date }; recentBackup?: boolean } = {}): Promise<Env> {
  sequence += 1;
  const db = await world.server.createDatabase();
  await migrateDatabase(db.url);
  const data = await seedWorkspace(db.url, 2);
  const folder = options.folder ?? (await world.newDir(`destination-${String(sequence)}`));
  const workDir = await world.newDir(`work-${String(sequence)}`);
  const log = createMemoryLog();
  const opened = await openOpsContext(readOpsConfig(world.envFor(db, { BACKUP_FOLDER: folder, OPS_WORK_DIR: workDir })), log, options.clock === undefined ? {} : { clock: options.clock });
  toClose.push(() => opened.close());
  if (options.recentBackup === true) {
    const now = new Date();
    const run = await opened.context.ops.startBackupRun({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' }, now);
    await opened.context.ops.finishBackupRun(run.id, { ok: true, fileName: 'physalis-daily-20261111T020000Z-abcd.phsbk', sizeBytes: 10, sha256: 'a'.repeat(64) }, now);
  }
  return { db, data, folder, workDir, log, ctx: opened.context };
}

const settingsOf = async (env: Env) => (await queryRows(env.db.url, 'SELECT * FROM backup_settings'))[0];

async function requestValidation(env: Env): Promise<void> {
  const opened = openCore(env.db.url);
  try {
    await opened.core.requestDestinationValidation(env.data.ctx, randomUUID(), new Date());
  } finally {
    await opened.close();
  }
}

async function configureS3(env: Env, secretAccessKey: string, sealedWith: MasterKey = masterKey): Promise<void> {
  await env.ctx.ops.publishOpsKey(publicKeyFromMasterKey(sealedWith), keyIdOf(sealedWith), new Date());
  const opened = openCore(env.db.url);
  try {
    await opened.core.updateBackupDestination(
      env.data.ctx,
      { kind: 's3', endpoint: s3.endpoint, region: s3.region, bucket: s3.bucket, prefix: 'validation/', forcePathStyle: true, accessKeyId: s3.app.accessKeyId, secretSealed: sealSecret(publicKeyFromMasterKey(sealedWith), secretAccessKey, BACKUP_S3_SECRET_AAD) },
      randomUUID(),
      new Date(),
    );
  } finally {
    await opened.close();
  }
  await requestValidation(env);
}

const pgDumpWaiting = (env: Env) => async () => (await queryRows(env.db.url, `SELECT 1 FROM pg_stat_activity WHERE application_name = 'pg_dump' AND wait_event_type = 'Lock'`)).length > 0;

describe('[ops:validate] destination validation', () => {
  it('[ops:validate-destination] the S3 with the right credentials gives ok, records the validation and writes a destination_check run', SLOW, async () => {
    const env = await setup();
    await configureS3(env, s3.app.secretAccessKey);
    expect((await settingsOf(env))?.['validation_status']).toBe('pending');

    await processValidationRequest(env.ctx);

    expect(await settingsOf(env)).toMatchObject({ validation_status: 'ok', validation_error_code: null });
    const runs = await backupRunRowsFor(env.db.url);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ operation: 'destination_check', trigger: 'manual', status: 'ok', destination_kind: 's3', error_code: null, file_name: null });
    expect(env.log.entries.map((entry) => entry.message)).toContain('destination validated');
    expect(JSON.stringify(env.log.entries)).not.toContain(s3.app.secretAccessKey);
    expect(await readdir(env.workDir)).toEqual([]);
  });

  it('[ops:validate-destination] the wrong credential gives failed with the code, in the configuration and in the run, without the secret anywhere', SLOW, async () => {
    const env = await setup();
    await configureS3(env, 'wrong-secret-that-never-leaves-9f3a');

    await processValidationRequest(env.ctx);

    expect(await settingsOf(env)).toMatchObject({ validation_status: 'failed', validation_error_code: 'invalid_credentials' });
    const runs = await backupRunRowsFor(env.db.url);
    expect(runs[0]).toMatchObject({ operation: 'destination_check', status: 'failed', error_code: 'invalid_credentials' });
    expect(JSON.stringify({ settings: await settingsOf(env), runs, log: env.log.entries })).not.toContain('wrong-secret-that-never-leaves-9f3a');
  });

  it('[ops:validate-destination] a secret sealed for another master key gives failed with wrong_key (ops cannot open it)', SLOW, async () => {
    const env = await setup();
    const other = await generateMasterKey(join(world.root, `other-key-${randomUUID()}`));
    await configureS3(env, s3.app.secretAccessKey, other);

    await processValidationRequest(env.ctx);

    expect(await settingsOf(env)).toMatchObject({ validation_status: 'failed', validation_error_code: 'wrong_key' });
    expect((await backupRunRowsFor(env.db.url))[0]).toMatchObject({ status: 'failed', error_code: 'wrong_key' });
  });

  it('[ops:validate-destination] the folder destination also validates, and without a pending request nothing happens', SLOW, async () => {
    const env = await setup();
    await processValidationRequest(env.ctx);
    expect(await backupRunRowsFor(env.db.url)).toEqual([]);

    await requestValidation(env);
    await processValidationRequest(env.ctx);

    expect(await settingsOf(env)).toMatchObject({ validation_status: 'ok' });
    expect((await backupRunRowsFor(env.db.url))[0]).toMatchObject({ operation: 'destination_check', status: 'ok', destination_kind: 'folder' });
    await processValidationRequest(env.ctx);
    expect(await backupRunRowsFor(env.db.url)).toHaveLength(1);
  });

  it('[ops:validate-destination] the folder that does not exist as a folder gives failed with folder_unavailable', SLOW, async () => {
    const notAFolder = join(world.root, `file-${randomUUID()}`);
    await writeFile(notAFolder, 'I am not a folder');
    const env = await setup({ folder: notAFolder });
    await requestValidation(env);

    await processValidationRequest(env.ctx);

    expect(await settingsOf(env)).toMatchObject({ validation_status: 'failed', validation_error_code: 'folder_unavailable' });
  });
});

describe('[ops:scheduler] scheduler', () => {
  it('[ops:heartbeat-and-key] on startup it publishes the public key and the id, the heartbeat beats again at its own pace, and stopping the scheduler stops the heartbeat', SLOW, async () => {
    const env = await setup({ recentBackup: true });

    const scheduler = await startScheduler(env.ctx, { heartbeatMs: 100, tickMs: 60_000 });
    const keys = await settingsOf(env);
    expect(keys).toMatchObject({ ops_public_key: publicKeyFromMasterKey(masterKey), ops_key_id: keyIdOf(masterKey) });
    await waitFor(async () => (await settingsOf(env))?.['ops_heartbeat_at'] != null, { timeoutMs: 30_000, description: 'the first heartbeat' });
    const first = new Date(String((await settingsOf(env))?.['ops_heartbeat_at'])).getTime();
    await waitFor(async () => new Date(String((await settingsOf(env))?.['ops_heartbeat_at'])).getTime() > first, { timeoutMs: 30_000, intervalMs: 20, description: 'a new heartbeat' });
    const state = await env.ctx.ops.readBackupStateForOps(new Date());
    expect(state.overview.serviceActive).toBe(true);

    await scheduler.stop();
    const stopped = new Date(String((await settingsOf(env))?.['ops_heartbeat_at'])).getTime();
    await sleep(500);

    expect(new Date(String((await settingsOf(env))?.['ops_heartbeat_at'])).getTime()).toBe(stopped);
  });

  it('[ops:heartbeat-and-key] a heartbeat that fails goes to the log with the name of the loop, without the error, and the loop goes on', SLOW, async () => {
    const env = await setup({ recentBackup: true });
    let beats = 0;
    const failing: OpsContext = {
      ...env.ctx,
      ops: {
        ...env.ctx.ops,
        recordOpsHeartbeat: () => {
          beats += 1;
          return Promise.reject(new Error('database down with postgres://u:password@h/db'));
        },
      },
    };

    const scheduler = await startScheduler(failing, { heartbeatMs: 20, tickMs: 60_000 });
    await waitFor(() => beats >= 3, { timeoutMs: 30_000, intervalMs: 10, description: 'three heartbeat attempts' });
    await scheduler.stop();

    const errors = env.log.entries.filter((entry) => entry.message === 'failure in a scheduler loop');
    expect(errors.length).toBeGreaterThanOrEqual(3);
    expect(errors.every((entry) => entry.level === 'error' && entry.fields['loop'] === 'heartbeat')).toBe(true);
    expect(JSON.stringify(env.log.entries)).not.toContain('password');
  });

  it('[ops:close-stuck-run] a running row from a process that went down is closed as failed/internal on scheduler startup, and the working files it left behind disappear', SLOW, async () => {
    const closedAt = new Date('2031-01-01T00:00:00.000Z');
    const env = await setup({ clock: { now: () => closedAt } });
    const early = new Date('2030-12-31T23:00:00.000Z');
    const stuckBackup = await env.ctx.ops.startBackupRun({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' }, early);
    const stuckCheck = await env.ctx.ops.startBackupRun({ operation: 'destination_check', trigger: 'manual', destinationKind: 'folder' }, early);
    const done = await env.ctx.ops.startBackupRun({ operation: 'backup', trigger: 'manual', destinationKind: 'folder' }, early);
    await env.ctx.ops.finishBackupRun(done.id, { ok: false, errorCode: 'folder_unavailable' }, early);
    await mkdir(join(env.workDir, 'run-left-by-the-process-that-crashed'));
    await writeFile(join(env.workDir, 'run-left-by-the-process-that-crashed', 'physalis-daily.phsbk.partial'), 'rest');

    const scheduler = await startScheduler(env.ctx, { heartbeatMs: 60_000, tickMs: 60_000 });
    await scheduler.stop();

    const rows = await backupRunRowsFor(env.db.url);
    for (const id of [stuckBackup.id, stuckCheck.id]) {
      expect(rows.find((row) => row['id'] === id)).toMatchObject({ status: 'failed', error_code: 'internal' });
      expect(new Date(String(rows.find((row) => row['id'] === id)?.['finished_at'])).getTime()).toBe(closedAt.getTime());
    }
    expect(rows.find((row) => row['id'] === done.id)).toMatchObject({ status: 'failed', error_code: 'folder_unavailable' });
    expect(await readdir(env.workDir)).toEqual([]);
    expect(env.log.entries.find((entry) => entry.message === 'scheduler running')?.fields).toMatchObject({ closed_runs: 2, cleared_dirs: 1 });
  });

  it('[ops:close-stuck-run] with the backup lock held by another process, it does not close what is running: the run belongs to it', SLOW, async () => {
    const env = await setup({ recentBackup: true });
    const running = await env.ctx.ops.startBackupRun({ operation: 'backup', trigger: 'manual', destinationKind: 'folder' }, new Date());
    await mkdir(join(env.workDir, 'run-in-use'));
    const other = openBackupOps(env.db.url);
    let scheduler: Awaited<ReturnType<typeof startScheduler>> | undefined;
    try {
      await other.ops.withBackupLock(async () => {
        scheduler = await startScheduler(env.ctx, { heartbeatMs: 60_000, tickMs: 60_000 });
        await scheduler.stop();
      });
    } finally {
      await other.close();
    }

    const rows = await backupRunRowsFor(env.db.url);
    expect(rows.find((row) => row['id'] === running.id)).toMatchObject({ status: 'running', error_code: null });
    expect(await readdir(env.workDir)).toEqual(['run-in-use']);
    expect(env.log.entries.some((entry) => entry.level === 'warn' && entry.message === 'another process holds the backup lock: the runs in progress stay with it')).toBe(true);
  });

  it('[ops:daily-scheduler] without any backup, the first tick makes the daily one; once it is made, the following ticks do not repeat it', SLOW, async () => {
    const env = await setup();

    const scheduler = await startScheduler(env.ctx, { heartbeatMs: 60_000, tickMs: 100 });
    await waitFor(async () => (await backupRunRowsFor(env.db.url)).some((row) => row['status'] === 'ok'), { timeoutMs: 120_000, intervalMs: 100, description: 'the daily backup' });
    await sleep(600);
    await scheduler.stop();

    const runs = (await backupRunRowsFor(env.db.url)).filter((row) => row['operation'] === 'backup');
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ operation: 'backup', trigger: 'scheduled', status: 'ok' });
    expect((await readdir(env.folder)).filter((name) => name.startsWith('physalis-daily-') && name.endsWith('.phsbk'))).toHaveLength(1);
  });

  it('[ops:daily-scheduler] after a failure, the following ticks do not try again before 10 minutes', SLOW, async () => {
    const notAFolder = join(world.root, `file-${randomUUID()}`);
    await writeFile(notAFolder, 'I am not a folder');
    const env = await setup({ folder: notAFolder });

    const scheduler = await startScheduler(env.ctx, { heartbeatMs: 60_000, tickMs: 100 });
    await waitFor(async () => (await backupRunRowsFor(env.db.url)).some((row) => row['status'] === 'failed'), { timeoutMs: 120_000, intervalMs: 100, description: 'the first attempt fails' });
    await sleep(600);
    await scheduler.stop();

    const runs = await backupRunRowsFor(env.db.url);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'failed', error_code: 'folder_unavailable' });
  });

  it('[ops:daily-scheduler] the validation request is served by the tick, before any backup', SLOW, async () => {
    const env = await setup();
    await requestValidation(env);

    const scheduler = await startScheduler(env.ctx, { heartbeatMs: 60_000, tickMs: 60_000 });
    await waitFor(async () => (await backupRunRowsFor(env.db.url)).some((row) => row['operation'] === 'backup' && row['status'] === 'ok'), { timeoutMs: 120_000, intervalMs: 100, description: 'the validation and the backup of the first tick' });
    await scheduler.stop();

    const runs = await backupRunRowsFor(env.db.url);
    expect(runs.map((row) => row['operation'])).toEqual(['destination_check', 'backup']);
    expect(await settingsOf(env)).toMatchObject({ validation_status: 'ok' });
  });

  it('[ops:clean-sigterm] stopping the scheduler in the middle of a backup kills the pg_dump, deletes the working files and closes the run as failed/internal', SLOW, async () => {
    const env = await setup();
    await createUncountedTable(env.db.url, 'lock', 'table');
    const held = await holdTableLock(env.db.url, 'lock', 'table');
    try {
      const scheduler = await startScheduler(env.ctx, { heartbeatMs: 100, tickMs: 60_000 });
      await waitFor(pgDumpWaiting(env), { timeoutMs: 60_000, intervalMs: 100, description: 'pg_dump waits for the locked table' });
      expect((await backupRunRowsFor(env.db.url))[0]).toMatchObject({ status: 'running' });
      expect((await readdir(env.workDir)).length).toBe(1);

      const started = Date.now();
      await scheduler.stop();

      expect(Date.now() - started).toBeLessThan(20_000);
      const runs = await backupRunRowsFor(env.db.url);
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({ status: 'failed', error_code: 'internal' });
      expect(await readdir(env.workDir)).toEqual([]);
      expect(await readdir(env.folder)).toEqual([]);
    } finally {
      await held.release();
    }
  });

  it('[ops:clean-sigterm] the real process: SIGTERM in the middle of a backup exits within 20 s, with no working file and no run left in running', SLOW, async () => {
    const env = await setup();
    await createUncountedTable(env.db.url, 'lock', 'table');
    const held = await holdTableLock(env.db.url, 'lock', 'table');
    const child = spawn(process.execPath, ['apps/ops/src/scheduler/main.ts'], {
      cwd: REPO_ROOT,
      env: { ...process.env, ...world.envFor(env.db, { BACKUP_FOLDER: env.folder, OPS_WORK_DIR: env.workDir }) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once('exit', (code, signal) => {
        resolve({ code, signal });
      });
    });
    try {
      await waitFor(pgDumpWaiting(env), { timeoutMs: 90_000, intervalMs: 100, description: 'the pg_dump of the process waits for the locked table' });
      expect((await backupRunRowsFor(env.db.url))[0]).toMatchObject({ status: 'running' });

      const started = Date.now();
      child.kill('SIGTERM');
      const result = await exited;

      expect(Date.now() - started).toBeLessThan(20_000);
      expect(result).toEqual({ code: 0, signal: null });
      const runs = await backupRunRowsFor(env.db.url);
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({ status: 'failed', error_code: 'internal' });
      expect(await readdir(env.workDir)).toEqual([]);
      expect(await readdir(env.folder)).toEqual([]);
      expect(output).toContain('shutting down the scheduler');
      expect(output).not.toContain(world.server.password);
    } finally {
      child.kill('SIGKILL');
      await held.release();
    }
  });
});
