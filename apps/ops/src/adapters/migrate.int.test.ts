import { decryptFile, generateMasterKey, parseBackupManifestJson, type MasterKey } from '@physalis/backup';
import { installQueueSchema, listPendingMigrations, migrateDatabase, openBackupOps, queueSchemaIsBehind, readQueueSchemaState } from '@physalis/core';
import {
  backupRunRowsFor,
  createMemoryLog,
  extendMigrations,
  queryRows,
  seedWorkspace,
  startOpsWorld,
  type OpsWorld,
  type ServerDatabase,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readOpsConfig } from '../config.ts';
import { openOpsContext, type OpsContext } from './context.ts';
import { migrateWithBackup } from './migrate.ts';
import { createPgTools } from './pg-tools.ts';

let world: OpsWorld;
let masterKey: MasterKey;
const toClose: (() => Promise<void>)[] = [];

beforeAll(async () => {
  world = await startOpsWorld('migrate');
  masterKey = await generateMasterKey(world.keyFile);
}, 180_000);

afterAll(async () => {
  for (const close of toClose.reverse()) await close();
  await world.stop();
});

const SLOW = { timeout: 180_000 };
const neverAborted = () => new AbortController().signal;
let sequence = 0;

interface Env {
  readonly db: ServerDatabase;
  readonly folder: string;
  readonly workDir: string;
  readonly ctx: OpsContext;
}

async function setup(state: 'empty' | 'head', options: { folder?: string; migrationsFolder?: string } = {}): Promise<Env> {
  sequence += 1;
  const db = await world.server.createDatabase();
  if (state === 'head') await migrateDatabase(db.url);
  const folder = options.folder ?? (await world.newDir(`destination-${String(sequence)}`));
  const workDir = await world.newDir(`work-${String(sequence)}`);
  const config = readOpsConfig(world.envFor(db, { BACKUP_FOLDER: folder, OPS_WORK_DIR: workDir }));
  const opened = await openOpsContext(config, createMemoryLog(), options.migrationsFolder === undefined ? {} : { migrationsFolder: options.migrationsFolder });
  toClose.push(() => opened.close());
  return { db, folder, workDir, ctx: opened.context };
}

async function restoreBackup(env: Env, fileName: string): Promise<string> {
  const target = await world.server.createDatabase();
  const plain = join(world.root, `${randomUUID()}.dump`);
  await decryptFile(masterKey, join(env.folder, fileName), plain);
  await createPgTools({ kind: 'docker', container: world.server.containerId }, { host: world.server.host, port: world.server.port, user: world.server.user, password: world.server.password, database: target.name }).restore({ inputPath: plain, signal: neverAborted() });
  return target.url;
}

async function backupFiles(folder: string): Promise<string[]> {
  return (await readdir(folder)).filter((name) => name.endsWith('.phsbk')).sort();
}

async function tableExists(url: string, table: string): Promise<boolean> {
  return (await queryRows(url, `SELECT to_regclass($1) IS NOT NULL AS found`, [`public.${table}`]))[0]?.['found'] === true;
}

async function queueSchemaExists(url: string): Promise<boolean> {
  return (await queryRows(url, `SELECT to_regnamespace('pgboss') IS NOT NULL AS found`))[0]?.['found'] === true;
}

describe('[ops:migrate] migration with a backup first', () => {
  it('[ops:migrate-new-database-no-backup] a database with no application table is migrated directly, without a backup: there is nothing to protect', SLOW, async () => {
    const env = await setup('empty');

    const outcome = await migrateWithBackup(env.ctx, neverAborted());

    expect(outcome).toMatchObject({ status: 'migrated', backup: 'none' });
    expect(await listPendingMigrations(env.db.url)).toEqual([]);
    expect(await tableExists(env.db.url, 'backup_runs')).toBe(true);
    expect(await readdir(env.folder)).toEqual([]);
    expect(await queryRows(env.db.url, 'SELECT 1 FROM backup_runs')).toEqual([]);
  });

  it('[ops:migrate-with-backup] with pending migrations, makes the pre_migration backup first, records the run and only then migrates', SLOW, async () => {
    const extra = await extendMigrations(await world.newDir('migrations'));
    const env = await setup('head', { migrationsFolder: extra.folder });
    await seedWorkspace(env.db.url, 3);

    const outcome = await migrateWithBackup(env.ctx, neverAborted());

    expect(outcome).toEqual({ status: 'migrated', pending: 1, backup: 'done' });
    expect(await tableExists(env.db.url, 'ops_extra_migration')).toBe(true);
    const files = await backupFiles(env.folder);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^physalis-pre_migration-/);
    const [run] = await backupRunRowsFor(env.db.url);
    expect(run).toMatchObject({ operation: 'backup', trigger: 'pre_migration', status: 'ok', file_name: files[0], destination_kind: 'folder' });
    const manifest = parseBackupManifestJson(await readFile(join(env.folder, (files[0] ?? '').replace(/\.phsbk$/, '.json')), 'utf8'));
    expect(manifest.kind).toBe('pre_migration');
    expect(manifest.counts['public.tasks']).toBe(3);
    const restored = await restoreBackup(env, files[0] ?? '');
    expect(await tableExists(restored, 'ops_extra_migration')).toBe(false);
    expect(await tableExists(restored, 'tasks')).toBe(true);
  });

  it('[ops:migrate-with-backup] without pending migrations, does nothing: neither backup nor migration', SLOW, async () => {
    const env = await setup('head');

    const outcome = await migrateWithBackup(env.ctx, neverAborted());

    expect(outcome).toEqual({ status: 'up_to_date' });
    expect(await readdir(env.folder)).toEqual([]);
    expect(await backupRunRowsFor(env.db.url)).toEqual([]);
  });

  it('[ops:migrate-backup-failed-no-migration] if the backup fails, it exits with the code without migrating, and the run stays recorded as failed', SLOW, async () => {
    const extra = await extendMigrations(await world.newDir('migrations'));
    const notAFolder = join(world.root, 'destination-that-is-a-file');
    await writeFile(notAFolder, 'I am not a folder');
    const env = await setup('head', { folder: notAFolder, migrationsFolder: extra.folder });

    const outcome = await migrateWithBackup(env.ctx, neverAborted());

    expect(outcome).toEqual({ status: 'backup_failed', errorCode: 'folder_unavailable' });
    expect(await tableExists(env.db.url, 'ops_extra_migration')).toBe(false);
    expect(await listPendingMigrations(env.db.url, extra.folder)).toEqual([extra.tag]);
    const [run] = await backupRunRowsFor(env.db.url);
    expect(run).toMatchObject({ trigger: 'pre_migration', status: 'failed', error_code: 'folder_unavailable' });
    expect(await readdir(env.workDir)).toEqual([]);
  });

  it('[ops:migrate-backup-failed-no-migration] with another backup in progress (lock busy), the one from before the migration does not run and the database is not migrated', SLOW, async () => {
    const extra = await extendMigrations(await world.newDir('migrations'));
    const env = await setup('head', { migrationsFolder: extra.folder });
    const other = openBackupOps(env.db.url);

    const outcome = await other.ops
      .withBackupLock(() => migrateWithBackup(env.ctx, neverAborted()))
      .finally(async () => {
        await other.close();
      });

    expect(outcome).toEqual({ status: 'done', value: { status: 'busy' } });
    expect(await tableExists(env.db.url, 'ops_extra_migration')).toBe(false);
    expect(await readdir(env.folder)).toEqual([]);
  });

  it('[ops:backup-subfolder] when the pending migration is the one that adds a column the destination needs, the pre_migration backup goes to the root of the folder and the database migrates; afterwards, the subfolder applies', SLOW, async () => {
    const extra = await extendMigrations(await world.newDir('migrations'), `ALTER TABLE "backup_settings" ADD COLUMN "folder_path" text DEFAULT '' NOT NULL;\n`);
    const env = await setup('head', { migrationsFolder: extra.folder });
    await seedWorkspace(env.db.url, 2);
    await queryRows(env.db.url, 'ALTER TABLE backup_settings DROP COLUMN folder_path CASCADE');

    const outcome = await migrateWithBackup(env.ctx, neverAborted());

    expect(outcome).toEqual({ status: 'migrated', pending: 1, backup: 'done' });
    const files = await backupFiles(env.folder);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^physalis-pre_migration-/);
    expect((await backupRunRowsFor(env.db.url))[0]).toMatchObject({ trigger: 'pre_migration', status: 'ok', file_name: files[0] });
    expect(await env.ctx.ops.readBackupDestinationForOps()).toEqual({ kind: 'folder', path: '' });
    await queryRows(env.db.url, `INSERT INTO backup_settings (singleton, folder_path) VALUES (true, 'chosen') ON CONFLICT (singleton) DO UPDATE SET folder_path = excluded.folder_path`);
    expect(await env.ctx.ops.readBackupDestinationForOps()).toEqual({ kind: 'folder', path: 'chosen' });
  });
});

describe('[ops:migrate-installs-queue] queue schema (pg-boss) after drizzle', () => {
  it('[ops:migrate-installs-queue] the new database comes out migrated and with the queue schema', SLOW, async () => {
    const env = await setup('empty');
    expect(await queueSchemaExists(env.db.url)).toBe(false);

    const outcome = await migrateWithBackup(env.ctx, neverAborted());

    expect(outcome).toMatchObject({ status: 'migrated', backup: 'none' });
    expect(await queueSchemaExists(env.db.url)).toBe(true);
  });

  it('[ops:migrate-installs-queue] the database already up to date, without the queue schema, receives the schema without backup or migration', SLOW, async () => {
    const env = await setup('head');
    expect(await queueSchemaExists(env.db.url)).toBe(false);

    const outcome = await migrateWithBackup(env.ctx, neverAborted());

    expect(outcome).toEqual({ status: 'up_to_date' });
    expect(await queueSchemaExists(env.db.url)).toBe(true);
    expect(await readdir(env.folder)).toEqual([]);
  });

  it('[ops:migrate-installs-queue] the database migrated with a backup ends up with the queue schema', SLOW, async () => {
    const extra = await extendMigrations(await world.newDir('migrations'));
    const current = await setup('head', { migrationsFolder: extra.folder });

    const outcome = await migrateWithBackup(current.ctx, neverAborted());

    expect(outcome).toMatchObject({ status: 'migrated', backup: 'done' });
    expect(await queueSchemaExists(current.db.url)).toBe(true);
  });

  it('[ops:migrate-installs-queue] the backup that failed neither migrates nor installs the queue schema', SLOW, async () => {
    const extra = await extendMigrations(await world.newDir('migrations'));
    const notAFolder = join(world.root, 'destination-without-queue-that-is-a-file');
    await writeFile(notAFolder, 'I am not a folder');
    const env = await setup('head', { folder: notAFolder, migrationsFolder: extra.folder });

    const outcome = await migrateWithBackup(env.ctx, neverAborted());

    expect(outcome).toMatchObject({ status: 'backup_failed' });
    expect(await queueSchemaExists(env.db.url)).toBe(false);
  });

  it('[ops:migrate-installs-queue] the database busy with another backup also does not install the schema', SLOW, async () => {
    const extra = await extendMigrations(await world.newDir('migrations'));
    const env = await setup('head', { migrationsFolder: extra.folder });
    const other = openBackupOps(env.db.url);

    const outcome = await other.ops
      .withBackupLock(() => migrateWithBackup(env.ctx, neverAborted()))
      .finally(async () => {
        await other.close();
      });

    expect(outcome).toEqual({ status: 'done', value: { status: 'busy' } });
    expect(await queueSchemaExists(env.db.url)).toBe(false);
  });
});

describe('backup before migrating only the queue schema (pg-boss)', () => {
  async function setupWithOldQueue(options: { folder?: string } = {}): Promise<Env> {
    const env = await setup('head', options);
    await installQueueSchema(env.db.url, []);
    await queryRows(env.db.url, `UPDATE pgboss.version SET version = version - 1`);
    expect(queueSchemaIsBehind(await readQueueSchemaState(env.db.url))).toBe(true);
    return env;
  }

  it('[ops:migrate-stale-queue] without a pending drizzle migration, but with the queue schema in an older version: makes the pre_migration backup first and updates the queue', SLOW, async () => {
    const env = await setupWithOldQueue();

    const outcome = await migrateWithBackup(env.ctx, neverAborted());

    expect(outcome).toEqual({ status: 'migrated', pending: 0, backup: 'done' });
    const files = await backupFiles(env.folder);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^physalis-pre_migration-/);
    expect(await backupRunRowsFor(env.db.url)).toMatchObject([{ trigger: 'pre_migration', status: 'ok', file_name: files[0] }]);
    const state = await readQueueSchemaState(env.db.url);
    expect(state.installed).toBe(state.required);
  });

  it('[ops:migrate-stale-queue] if the backup fails, the queue is not updated', SLOW, async () => {
    const notAFolder = join(world.root, 'destination-old-queue-that-is-a-file');
    await writeFile(notAFolder, 'I am not a folder');
    const env = await setupWithOldQueue({ folder: notAFolder });

    const outcome = await migrateWithBackup(env.ctx, neverAborted());

    expect(outcome).toEqual({ status: 'backup_failed', errorCode: 'folder_unavailable' });
    expect(queueSchemaIsBehind(await readQueueSchemaState(env.db.url))).toBe(true);
  });

  it('[ops:migrate-stale-queue] with the queue already at the version of the package, no backup is made', SLOW, async () => {
    const env = await setup('head');
    await installQueueSchema(env.db.url, []);

    const outcome = await migrateWithBackup(env.ctx, neverAborted());

    expect(outcome).toEqual({ status: 'up_to_date' });
    expect(await readdir(env.folder)).toEqual([]);
  });
});
