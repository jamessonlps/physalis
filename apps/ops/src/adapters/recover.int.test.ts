import { generateMasterKey, S3Destination } from '@physalis/backup';
import { installQueueSchema, isEmptyDatabase, migrateDatabase, openBackupOps, openCore, openQueueRuntime } from '@physalis/core';
import { databaseUrlFor } from '@physalis/core/ops-restore';
import {
  backupRunRowsFor,
  createMemoryLog,
  extendMigrations,
  queryRows,
  seedRestoreData,
  startOpsWorld,
  startPostgresServer,
  startTestS3,
  waitFor,
  type ExtendedMigrations,
  type MemoryLog,
  type OpsWorld,
  type RestoreSeed,
  type RunningPostgresServer,
  type RunningTestS3,
  type ServerDatabase,
} from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readOpsConfig, readRecoverConfig } from '../config.ts';
import type { RecoverOutcome } from '../recover/command.ts';
import { openBaseContext, openOpsContext, type OpsContext } from './context.ts';
import { runRecover } from './recover.ts';
import { runBackup } from './run-backup.ts';

let world: OpsWorld;
let target: RunningPostgresServer;
let s3: RunningTestS3;
let source: { readonly db: ServerDatabase; readonly seed: RestoreSeed; readonly ctx: OpsContext; readonly folder: string; readonly files: string[] };
let s3Prefix: string;
let s3File: string;
let extra: ExtendedMigrations;
const toClose: (() => Promise<void>)[] = [];

const neverAborted = () => new AbortController().signal;

async function backupNow(ctx: OpsContext): Promise<string> {
  const outcome = await runBackup(ctx, { trigger: 'manual', signal: neverAborted() });
  if (outcome.status !== 'ok') throw new Error(`the test backup failed: ${outcome.status}`);
  return outcome.fileName;
}

beforeAll(async () => {
  world = await startOpsWorld('recovery');
  await generateMasterKey(world.keyFile);
  [target, s3] = await Promise.all([startPostgresServer(), startTestS3()]);
  extra = await extendMigrations(await world.newDir('migrations'));

  const db = await world.server.createDatabase();
  await migrateDatabase(db.url);
  const seed = await seedRestoreData(db.url);
  const folder = await world.newDir('destination');
  const opened = await openOpsContext(readOpsConfig(world.envFor(db, { BACKUP_FOLDER: folder })), createMemoryLog());
  toClose.push(() => opened.close());
  const first = await backupNow(opened.context);
  const later = await openOpsContext(readOpsConfig(world.envFor(db, { BACKUP_FOLDER: folder })), createMemoryLog(), { clock: { now: () => new Date(Date.now() + 60 * 60 * 1000) } });
  toClose.push(() => later.close());
  const second = await backupNow(later.context);
  source = { db, seed, ctx: opened.context, folder, files: [first, second] };

  s3Prefix = `recovery-${randomUUID().slice(0, 8)}/`;
  const bucket = new S3Destination({ endpoint: s3.endpoint, region: s3.region, bucket: s3.bucket, prefix: s3Prefix, forcePathStyle: true, ...s3.app });
  const viaS3 = await openOpsContext(readOpsConfig(world.envFor(db, { BACKUP_FOLDER: folder })), createMemoryLog(), { openDestination: () => bucket });
  toClose.push(() => viaS3.close());
  s3File = await backupNow(viaS3.context);
}, 300_000);

afterAll(async () => {
  for (const close of toClose.reverse()) await close();
  await target.stop();
  await s3.stop();
  await world.stop();
});

const SLOW = { timeout: 240_000 };

function recoverEnv(db: ServerDatabase, server: RunningPostgresServer, workDir: string, destination: Record<string, string>): Record<string, string> {
  return { DATABASE_URL: db.url, BACKUP_MASTER_KEY_FILE: world.keyFile, OPS_WORK_DIR: workDir, OPS_PG_TOOLS: 'docker', OPS_PG_CONTAINER: server.containerId, ...destination };
}

const folderEnv = () => ({ BACKUP_FOLDER: source.folder });
const s3Env = () => ({
  RECOVER_S3_ENDPOINT: s3.endpoint,
  RECOVER_S3_REGION: s3.region,
  RECOVER_S3_BUCKET: s3.bucket,
  RECOVER_S3_PREFIX: s3Prefix,
  RECOVER_S3_FORCE_PATH_STYLE: 'true',
  RECOVER_S3_ACCESS_KEY_ID: s3.app.accessKeyId,
  RECOVER_S3_SECRET_ACCESS_KEY: s3.app.secretAccessKey,
});

let sequence = 0;

async function recover(
  db: ServerDatabase,
  options: { server?: RunningPostgresServer; destination?: 'folder' | 's3'; folder?: string; fileName?: string | null; log?: MemoryLog; migrationsFolder?: string; keyFile?: string } = {},
): Promise<{ outcome: RecoverOutcome; workDir: string; log: MemoryLog }> {
  sequence += 1;
  const destination = options.destination ?? 'folder';
  const workDir = await world.newDir(`work-${String(sequence)}`);
  const log = options.log ?? createMemoryLog();
  const env = recoverEnv(db, options.server ?? target, workDir, destination === 'folder' ? { BACKUP_FOLDER: options.folder ?? source.folder } : s3Env());
  const config = readRecoverConfig(options.keyFile === undefined ? env : { ...env, BACKUP_MASTER_KEY_FILE: options.keyFile }, destination);
  const opened = await openBaseContext(config.base, log, options.migrationsFolder === undefined ? {} : { migrationsFolder: options.migrationsFolder });
  try {
    return { outcome: await runRecover(opened.context, { source: config.source, fileName: options.fileName ?? null, signal: neverAborted() }), workDir, log };
  } finally {
    await opened.close();
  }
}

const queueSchemaExists = async (url: string): Promise<boolean> => (await queryRows(url, `SELECT to_regnamespace('pgboss') IS NOT NULL AS found`))[0]?.['found'] === true;

async function queueRuntimeStarts(url: string): Promise<void> {
  const runtime = openQueueRuntime(url);
  try {
    await runtime.start();
    expect(await runtime.health()).toBe(true);
  } finally {
    await runtime.stop({ timeoutMs: 1000 });
  }
}

const tasksIn = async (url: string) => Number((await queryRows(url, 'SELECT count(*)::int AS n FROM tasks'))[0]?.['n']);

async function canLogin(url: string): Promise<boolean> {
  const core = openCore(url);
  try {
    return (await core.core.login({ email: source.seed.email, password: source.seed.password }, new Date())) !== null;
  } finally {
    await core.close();
  }
}

describe('[ops:recover] disaster recovery', () => {
  it('[ops:recover-refuses-database-with-data] a database with data is refused with database_not_empty, without touching anything', SLOW, async () => {
    const before = await tasksIn(source.db.url);
    const runsBefore = await backupRunRowsFor(source.db.url);

    const { outcome, workDir, log } = await recover(source.db, { server: world.server });

    expect(outcome).toEqual({ status: 'failed', errorCode: 'database_not_empty', database: 'untouched' });
    expect(await tasksIn(source.db.url)).toBe(before);
    expect(await backupRunRowsFor(source.db.url)).toEqual(runsBefore);
    expect(await readdir(workDir)).toEqual([]);
    expect(log.entries.find((entry) => entry.message === 'recovery failed')).toMatchObject({ level: 'error', fields: { 'backup.error_code': 'database_not_empty' } });
  });

  it('[ops:recover-refuses-database-with-data] an empty table in the drizzle schema already counts as data', SLOW, async () => {
    const db = await target.createDatabase();
    await queryRows(db.url, 'CREATE SCHEMA drizzle');
    await queryRows(db.url, 'CREATE TABLE drizzle.any (id int)');

    expect((await recover(db)).outcome).toEqual({ status: 'failed', errorCode: 'database_not_empty', database: 'untouched' });
    expect((await queryRows(db.url, `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`))[0]?.['n']).toBe(0);
  });

  it('[ops:recover-empty-database] on a new and empty server, the recovery from the folder restores the most recent one, migrates, records it and the login with the password works', SLOW, async () => {
    const db = await target.createDatabase();
    expect(await isEmptyDatabase(db.url)).toBe(true);
    expect(await canLogin(db.url).catch(() => false)).toBe(false);

    const { outcome, workDir } = await recover(db, { migrationsFolder: extra.folder });

    expect(outcome).toEqual({ status: 'ok', fileName: source.files[1], migrationsApplied: 1, objectsRestored: 0, objectsMissing: 0 });
    expect(await tasksIn(db.url)).toBe(await tasksIn(source.db.url));
    expect(await queryRows(db.url, 'SELECT * FROM ops_extra_migration')).toEqual([]);
    expect(await canLogin(db.url)).toBe(true);
    const restores = (await backupRunRowsFor(db.url)).filter((run) => run['operation'] === 'restore');
    expect(restores).toHaveLength(1);
    expect(restores[0]).toMatchObject({ trigger: 'manual', status: 'ok', destination_kind: 'folder', file_name: source.files[1], error_code: null });
    expect(restores[0]?.['details']).toMatchObject({ migrations_applied: 1 });
    expect(await readdir(workDir)).toEqual([]);
  });

  it('[ops:recover-installs-queue] a backup of a database without the queue schema (older than the worker) is recovered with the schema and the queues installed, and the queue runtime starts', SLOW, async () => {
    expect(await queueSchemaExists(source.db.url)).toBe(false);
    const db = await target.createDatabase();

    const { outcome } = await recover(db);

    expect(outcome).toMatchObject({ status: 'ok', fileName: source.files[1] });
    expect(await queueSchemaExists(db.url)).toBe(true);
    await queueRuntimeStarts(db.url);
  });

  it('[ops:recover-queue-already-in-backup] a backup of a database that already had the queue schema finishes well, and the queue runtime starts', SLOW, async () => {
    const withQueue = await world.server.createDatabase();
    await migrateDatabase(withQueue.url);
    await installQueueSchema(withQueue.url);
    await seedRestoreData(withQueue.url);
    const folder = await world.newDir('destination-with-queue');
    const opened = await openOpsContext(readOpsConfig(world.envFor(withQueue, { BACKUP_FOLDER: folder })), createMemoryLog());
    toClose.push(() => opened.close());
    const file = await backupNow(opened.context);
    const db = await target.createDatabase();

    const { outcome } = await recover(db, { folder });

    expect(outcome).toMatchObject({ status: 'ok', fileName: file });
    expect(await queueSchemaExists(db.url)).toBe(true);
    await queueRuntimeStarts(db.url);
  });

  it('[ops:recover-from-s3] the same, reading from S3 through the RECOVER_S3_* variables', SLOW, async () => {
    const db = await target.createDatabase();

    const { outcome, log } = await recover(db, { destination: 's3' });

    expect(outcome).toEqual({ status: 'ok', fileName: s3File, migrationsApplied: 0, objectsRestored: 0, objectsMissing: 0 });
    expect(await tasksIn(db.url)).toBe(await tasksIn(source.db.url));
    expect(await canLogin(db.url)).toBe(true);
    expect((await backupRunRowsFor(db.url)).filter((run) => run['operation'] === 'restore')[0]).toMatchObject({ status: 'ok', destination_kind: 's3', file_name: s3File });
    expect(JSON.stringify(log.entries)).not.toContain(s3.app.secretAccessKey);
  });

  it('[ops:recover-requested-file] the file requested with --file is the one restored, even when it is not the most recent', SLOW, async () => {
    const db = await target.createDatabase();

    expect((await recover(db, { fileName: source.files[0] ?? '' })).outcome).toEqual({ status: 'ok', fileName: source.files[0], migrationsApplied: 0, objectsRestored: 0, objectsMissing: 0 });
  });

  it('[ops:recover-requested-file] the requested file that is not in the destination gives no_backup_found, and the database stays empty', SLOW, async () => {
    const db = await target.createDatabase();

    expect((await recover(db, { fileName: 'physalis-manual-20200101T000000Z-abcd.phsbk' })).outcome).toEqual({ status: 'failed', errorCode: 'no_backup_found', database: 'untouched' });
    expect(await isEmptyDatabase(db.url)).toBe(true);
  });

  it('[ops:recover-lock] with the backup lock held by another process in the destination database, busy and nothing restored', SLOW, async () => {
    const db = await target.createDatabase();
    const holder = await openBaseContext(readRecoverConfig(recoverEnv(db, target, await world.newDir('work-lock'), folderEnv()), 'folder').base, createMemoryLog());
    let release = (): void => undefined;
    const held = holder.context.ops.withBackupLock(() => new Promise<void>((resolve) => { release = resolve; }));
    try {
      await waitFor(async () => (await queryRows(db.url, `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted`)).length > 0, { timeoutMs: 10_000, intervalMs: 50, description: 'the lock is taken' });

      const { outcome, log } = await recover(db);

      expect(outcome).toEqual({ status: 'busy' });
      expect(log.entries.find((entry) => entry.message === 'recovery finished')).toMatchObject({ level: 'info', fields: { 'backup.status': 'busy' } });
    } finally {
      release();
      await held;
      await holder.close();
    }
    expect(await isEmptyDatabase(db.url)).toBe(true);
  });
});

const databaseOid = async (db: ServerDatabase): Promise<string> => String((await queryRows(db.url, `SELECT oid::text AS oid FROM pg_database WHERE datname = current_database()`))[0]?.['oid']);

const publicTables = async (url: string): Promise<number> => Number((await queryRows(url, `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`))[0]?.['n']);

describe('[ops:recover-hardening] the recovery clears the alert and leaves no tables when it fails', () => {
  it('[ops:recover-discards-running-run] after the recover no running run is left and the alert does not show last_backup_failed', SLOW, async () => {
    const db = await target.createDatabase();

    const { outcome, log } = await recover(db);

    expect(outcome).toMatchObject({ status: 'ok' });
    expect(log.entries.find((entry) => entry.message === 'runs in progress discarded')).toMatchObject({ level: 'info', fields: { discarded_runs: 1 } });
    const runs = await backupRunRowsFor(db.url);
    expect(runs.filter((run) => run['status'] === 'running')).toEqual([]);
    expect(runs.filter((run) => run['operation'] === 'restore')).toHaveLength(1);
    const opened = openBackupOps(db.url);
    try {
      expect(await opened.ops.closeOrphanedRuns(new Date())).toBe(0);
      const state = await opened.ops.readBackupStateForOps(new Date());
      expect(state.overview.evaluation.reasons).not.toContain('last_backup_failed');
      expect(state.backup.lastFinished?.failed ?? false).toBe(false);
    } finally {
      await opened.close();
    }
  });

  it('[ops:recover-failure-recreates-database] a failure after pg_restore (invalid migration) leaves the database empty, recreated, and a new recovery works', SLOW, async () => {
    const db = await target.createDatabase();
    const broken = await extendMigrations(await world.newDir('invalid-migrations'), 'THIS IS NOT SQL;\n');
    const before = await databaseOid(db);

    const { outcome, workDir } = await recover(db, { migrationsFolder: broken.folder });

    expect(outcome).toEqual({ status: 'failed', errorCode: 'internal', database: 'recreated' });
    expect(await databaseOid(db)).not.toBe(before);
    expect(await isEmptyDatabase(db.url)).toBe(true);
    expect(await publicTables(db.url)).toBe(0);
    expect(await readdir(workDir)).toEqual([]);

    const again = await recover(db);

    expect(again.outcome).toMatchObject({ status: 'ok', fileName: source.files[1] });
    expect(await tasksIn(db.url)).toBe(await tasksIn(source.db.url));
    expect(await canLogin(db.url)).toBe(true);
  });

  it('[ops:recover-failure-before-restore-no-recreate] wrong_key and a tampered file do not recreate the database: the oid is the same and the state is untouched', SLOW, async () => {
    const db = await target.createDatabase();
    const before = await databaseOid(db);

    const otherKey = join(await world.newDir('other-key'), 'key');
    await generateMasterKey(otherKey);
    const wrongKey = await recover(db, { keyFile: otherKey });
    expect(wrongKey.outcome).toEqual({ status: 'failed', errorCode: 'wrong_key', database: 'untouched' });

    const tampered = await world.newDir('destination-tampered');
    await cp(source.folder, tampered, { recursive: true });
    const file = join(tampered, source.files[1] ?? '');
    const bytes = await readFile(file);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
    await writeFile(file, bytes);
    const corrupted = await recover(db, { folder: tampered });
    expect(corrupted.outcome).toEqual({ status: 'failed', errorCode: 'checksum_mismatch', database: 'untouched' });

    expect(await databaseOid(db)).toBe(before);
    expect(await isEmptyDatabase(db.url)).toBe(true);
  });

  it('[ops:recover-no-permission-no-delete] without CREATEDB, the failure after pg_restore gives left_with_tables and nothing is deleted', SLOW, async () => {
    const role = `role_${randomBytes(6).toString('hex')}`;
    const password = randomBytes(18).toString('base64url');
    const name = `ops_${randomBytes(6).toString('hex')}`;
    const helper = await target.createDatabase();
    const admin = databaseUrlFor(helper.url, 'postgres');
    const ownerUrl = databaseUrlFor(admin, name);
    try {
      await queryRows(admin, `CREATE ROLE "${role}" NOSUPERUSER NOCREATEDB LOGIN PASSWORD '${password}'`);
      await queryRows(admin, `CREATE DATABASE "${name}" OWNER "${role}"`);
      for (const extension of ['unaccent', 'pg_trgm', 'vector']) await queryRows(ownerUrl, `CREATE EXTENSION IF NOT EXISTS ${extension}`);
      const restricted = new URL(ownerUrl);
      restricted.username = role;
      restricted.password = password;
      const db: ServerDatabase = { name, url: restricted.toString(), drop: () => Promise.resolve() };
      const broken = await extendMigrations(await world.newDir('migrations-without-permission'), 'THIS IS NOT SQL;\n');
      const oidBefore = await databaseOid({ ...db, url: ownerUrl });

      const { outcome } = await recover(db, { migrationsFolder: broken.folder });

      expect(outcome).toMatchObject({ status: 'failed', database: 'left_with_tables' });
      expect(await databaseOid({ ...db, url: ownerUrl })).toBe(oidBefore);
    } finally {
      await queryRows(admin, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await queryRows(admin, `DROP ROLE IF EXISTS "${role}"`);
      await helper.drop();
    }
  });
});
