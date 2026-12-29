import { generateMasterKey, publicKeyFromMasterKey, sealSecret, sha256File, type MasterKey } from '@physalis/backup';
import { BACKUP_S3_SECRET_AAD } from '@physalis/contracts';
import { DomainFailure, migrateDatabase, openCore } from '@physalis/core';
import { createOperatorSession, createRestoreDatabase, databaseUrlFor, dropRestoreDatabase, listRestoreDatabases, readRestoreDrillTargets } from '@physalis/core/ops-restore';
import {
  backupRunRowsFor,
  createMemoryLog,
  queryRows,
  seedRestoreData,
  startOpsWorld,
  startTestS3,
  waitFor,
  type MemoryLog,
  type OpsWorld,
  type RestoreSeed,
  type RunningTestS3,
  type ServerDatabase,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { readOpsConfig } from '../config.ts';
import { API_NODE_ARGS } from './api-process.ts';
import { keyIdOf, openOpsContext, type OpsContext, type OpsContextOverrides } from './context.ts';
import { runRestoreDrill } from './restore-drill.ts';
import { runBackup } from './run-backup.ts';
import { startScheduler } from './scheduler.ts';

const JsonObject = z.record(z.string(), z.unknown());
const REPO_ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const TEMP_PREFIX = 'physalis_restore_';

let world: OpsWorld;
let masterKey: MasterKey;
let s3: RunningTestS3;
const toClose: (() => Promise<void>)[] = [];

beforeAll(async () => {
  world = await startOpsWorld('restore');
  masterKey = await generateMasterKey(world.keyFile);
  s3 = await startTestS3();
}, 240_000);

afterAll(async () => {
  for (const close of toClose.reverse()) await close();
  await s3.stop();
  await world.stop();
});

const SLOW = { timeout: 240_000 };
const neverAborted = () => new AbortController().signal;
let sequence = 0;

interface Env {
  readonly db: ServerDatabase;
  readonly seed: RestoreSeed;
  readonly folder: string;
  readonly workDir: string;
  readonly log: MemoryLog;
  readonly ctx: OpsContext;
}

async function setup(overrides: OpsContextOverrides = {}): Promise<Env> {
  sequence += 1;
  const db = await world.server.createDatabase();
  await migrateDatabase(db.url);
  const seed = await seedRestoreData(db.url);
  const folder = await world.newDir(`destination-${String(sequence)}`);
  const workDir = await world.newDir(`work-${String(sequence)}`);
  const log = createMemoryLog();
  const opened = await openOpsContext(readOpsConfig(world.envFor(db, { BACKUP_FOLDER: folder, OPS_WORK_DIR: workDir })), log, overrides);
  toClose.push(() => opened.close());
  return { db, seed, folder, workDir, log, ctx: opened.context };
}

async function backup(env: Env): Promise<string> {
  const outcome = await runBackup(env.ctx, { trigger: 'manual', signal: neverAborted() });
  if (outcome.status !== 'ok') throw new Error(`the test backup failed: ${outcome.status}`);
  return outcome.fileName;
}

async function temporaryDatabases(env: Env): Promise<string[]> {
  const rows = await queryRows(env.db.url, 'SELECT datname FROM pg_database WHERE starts_with(datname, $1) ORDER BY datname', [TEMP_PREFIX]);
  return rows.map((row) => String(row['datname']));
}

const drillRuns = async (env: Env) => (await backupRunRowsFor(env.db.url)).filter((run) => run['operation'] === 'restore_drill');
const sessionsIn = async (url: string) => Number((await queryRows(url, 'SELECT count(*)::int AS n FROM auth_sessions'))[0]?.['n']);
const tasksIn = async (url: string) => Number((await queryRows(url, 'SELECT count(*)::int AS n FROM tasks'))[0]?.['n']);

async function refusalOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return 'no error';
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues.map((issue) => issue.code).join(',');
    return 'other error';
  }
}

async function expectNothingLeft(env: Env): Promise<void> {
  expect(await temporaryDatabases(env)).toEqual([]);
  expect(await readdir(env.workDir)).toEqual([]);
  expect(JSON.stringify(env.log.entries)).not.toContain(TEMP_PREFIX);
  expect(JSON.stringify(env.log.entries)).not.toContain(world.server.password);
}

describe('[ops:restore] tested restore', () => {
  it('[ops:restore-opens-tasks] the backup comes back in a temporary database and the API opens all the tasks: ok, with the open tasks equal to the total', SLOW, async () => {
    const env = await setup();
    const fileName = await backup(env);
    const sessionsBefore = await sessionsIn(env.db.url);
    const tasksBefore = await tasksIn(env.db.url);

    const outcome = await runRestoreDrill(env.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(outcome).toEqual({ status: 'ok', fileName, tasksOpened: env.seed.tasks, tasksTotal: env.seed.tasks, objectsOpened: 0, objectsTotal: 0 });
    const [run] = await drillRuns(env);
    expect(run).toMatchObject({ operation: 'restore_drill', trigger: 'manual', status: 'ok', destination_kind: 'folder', file_name: fileName, error_code: null });
    expect(run?.['details']).toMatchObject({
      orphans_removed: 0,
      migrations_applied: 0,
      users: 2,
      workspaces: 2,
      lists: 3,
      tasks_listed: 5,
      tasks_total: env.seed.tasks,
      tasks_opened: env.seed.tasks,
      activity_checked: env.seed.tasks - 1,
      search_checked: 1,
      task_created: 1,
    });
    for (const value of Object.values(run?.['details'] ?? {})) expect(typeof value).toBe('number');
    expect(await sessionsIn(env.db.url)).toBe(sessionsBefore);
    expect(await tasksIn(env.db.url)).toBe(tasksBefore);
    await expectNothingLeft(env);
    expect(env.log.entries.find((entry) => entry.message === 'restore drill complete')).toMatchObject({ level: 'info', fields: { tasks_opened: env.seed.tasks } });
  });

  it('[ops:restore-counts] tampered manifest, with a different count and the sha of the file still correct: count_mismatch', SLOW, async () => {
    const env = await setup();
    const fileName = await backup(env);
    const manifestPath = join(env.folder, fileName.replace(/\.phsbk$/, '.json'));
    const manifest = JsonObject.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
    const counts = JsonObject.parse(manifest['counts']);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, counts: { ...counts, 'public.tasks': env.seed.tasks + 2 } }));

    const outcome = await runRestoreDrill(env.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(outcome).toEqual({ status: 'failed', errorCode: 'count_mismatch' });
    expect((await drillRuns(env))[0]).toMatchObject({ status: 'failed', error_code: 'count_mismatch', file_name: null });
    await expectNothingLeft(env);
  });

  it('[ops:restore-tampered-refusal] a byte swapped in the encrypted file is not restored: checksum_mismatch from the manifest, tampered_file from the tag, and no temporary database is left', SLOW, async () => {
    const env = await setup();
    const fileName = await backup(env);
    const filePath = join(env.folder, fileName);
    const bytes = await readFile(filePath);
    bytes[bytes.length >> 1] = (bytes[bytes.length >> 1] ?? 0) ^ 0xff;
    await writeFile(filePath, bytes);

    const bySha = await runRestoreDrill(env.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(bySha).toEqual({ status: 'failed', errorCode: 'checksum_mismatch' });
    await expectNothingLeft(env);

    const manifestPath = join(env.folder, fileName.replace(/\.phsbk$/, '.json'));
    const manifest = JsonObject.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
    await writeFile(manifestPath, JSON.stringify({ ...manifest, sha256: await sha256File(filePath) }));

    const byTag = await runRestoreDrill(env.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(byTag).toEqual({ status: 'failed', errorCode: 'tampered_file' });
    expect((await drillRuns(env)).map((run) => run['error_code']).sort()).toEqual(['checksum_mismatch', 'tampered_file']);
    await expectNothingLeft(env);
  });

  it('[ops:restore-cleans-orphans] the orphan database matching the pattern is deleted at the start of the round; a database with another name is not touched', SLOW, async () => {
    const env = await setup();
    await backup(env);
    const orphan = `${TEMP_PREFIX}orphan0123`;
    const outsidePattern = [`${TEMP_PREFIX}x`, `${TEMP_PREFIX}UPPERCASE1`, 'physalis_other_database'];
    for (const name of [orphan, ...outsidePattern]) await queryRows(env.db.url, `CREATE DATABASE "${name}"`);
    await queryRows(databaseUrlFor(env.db.url, orphan), 'CREATE TABLE leftover (id int)');
    try {
      expect(await listRestoreDatabases(env.db.url)).toEqual([orphan]);

      const outcome = await runRestoreDrill(env.ctx, { trigger: 'manual', signal: neverAborted() });

      expect(outcome.status).toBe('ok');
      expect((await drillRuns(env))[0]?.['details']).toMatchObject({ orphans_removed: 1 });
      const remaining = (await queryRows(env.db.url, 'SELECT datname FROM pg_database')).map((row) => String(row['datname']));
      expect(remaining).not.toContain(orphan);
      for (const name of outsidePattern) expect(remaining).toContain(name);
      expect(remaining).toContain(env.db.name);
    } finally {
      for (const name of outsidePattern) await queryRows(env.db.url, `DROP DATABASE IF EXISTS "${name}"`);
    }
  });

  it('[ops:restore-never-deletes-main] forcing the main database name in the guard is refused, and the main one keeps its data', SLOW, async () => {
    const env = await setup();
    const before = await tasksIn(env.db.url);

    expect(await refusalOf(dropRestoreDatabase(env.db.url, env.db.name))).toBe('restore_database_is_main');
    expect(await refusalOf(createRestoreDatabase(env.db.url, env.db.name))).toBe('restore_database_is_main');
    for (const name of ['postgres', 'template1']) expect(await refusalOf(dropRestoreDatabase(env.db.url, name))).toBe('restore_database_reserved');
    for (const name of [`${TEMP_PREFIX}abcdefgh"; DROP DATABASE "${env.db.name}"; --`, `${TEMP_PREFIX}abcd efgh`, `${TEMP_PREFIX}abcd;efgh`]) {
      expect(await refusalOf(dropRestoreDatabase(env.db.url, name))).toBe('restore_database_name_invalid');
      expect(await refusalOf(createRestoreDatabase(env.db.url, name))).toBe('restore_database_name_invalid');
    }
    const onMaintenance = databaseUrlFor(env.db.url, 'postgres');
    expect(await refusalOf(dropRestoreDatabase(onMaintenance, `${TEMP_PREFIX}abcdefgh`))).toBe('main_database_is_maintenance');
    expect(await refusalOf(listRestoreDatabases(onMaintenance))).toBe('main_database_is_maintenance');

    expect(await tasksIn(env.db.url)).toBe(before);
    expect((await queryRows(env.db.url, 'SELECT current_database() AS name'))[0]?.['name']).toBe(env.db.name);
  });

  it('[ops:restore-s3-destination] the most recent backup in the configured S3 comes back and opens the tasks', SLOW, async () => {
    const env = await setup();
    await env.ctx.ops.publishOpsKey(publicKeyFromMasterKey(masterKey), keyIdOf(masterKey), new Date());
    const core = openCore(env.db.url);
    try {
      const [workspaceId] = env.seed.workspaceIds;
      const [actor] = await queryRows(env.db.url, `SELECT id FROM actors WHERE workspace_id = $1 AND kind = 'user'`, [workspaceId]);
      await core.core.updateBackupDestination(
        { workspaceId: String(workspaceId), actorId: String(actor?.['id']) },
        { kind: 's3', endpoint: s3.endpoint, region: s3.region, bucket: s3.bucket, prefix: `restore-${randomUUID().slice(0, 8)}/`, forcePathStyle: true, accessKeyId: s3.app.accessKeyId, secretSealed: sealSecret(publicKeyFromMasterKey(masterKey), s3.app.secretAccessKey, BACKUP_S3_SECRET_AAD) },
        randomUUID(),
        new Date(),
      );
    } finally {
      await core.close();
    }
    const fileName = await backup(env);
    expect(await readdir(env.folder)).toEqual([]);

    const outcome = await runRestoreDrill(env.ctx, { trigger: 'scheduled', signal: neverAborted() });

    expect(outcome).toEqual({ status: 'ok', fileName, tasksOpened: env.seed.tasks, tasksTotal: env.seed.tasks, objectsOpened: 0, objectsTotal: 0 });
    expect((await drillRuns(env))[0]).toMatchObject({ status: 'ok', trigger: 'scheduled', destination_kind: 's3', file_name: fileName });
    await expectNothingLeft(env);
    expect(JSON.stringify(env.log.entries)).not.toContain(s3.app.secretAccessKey);
  });

  it('[ops:restore-no-backup] without any complete backup in the destination: no_backup_found, recorded', SLOW, async () => {
    const env = await setup();

    expect(await runRestoreDrill(env.ctx, { trigger: 'manual', signal: neverAborted() })).toEqual({ status: 'failed', errorCode: 'no_backup_found' });
    expect((await drillRuns(env))[0]).toMatchObject({ status: 'failed', error_code: 'no_backup_found' });
    await expectNothingLeft(env);
    expect(env.log.entries.find((entry) => entry.message === 'restore drill failed')).toMatchObject({ level: 'error', fields: { 'backup.error_code': 'no_backup_found' } });
  });

  it('[ops:restore-temporary-api] the API that does not start gives api_start_failed, and the temporary database is deleted', SLOW, async () => {
    const env = await setup({ apiDir: await world.newDir(`api-empty-${String(sequence + 1)}`) });
    await backup(env);

    expect(await runRestoreDrill(env.ctx, { trigger: 'manual', signal: neverAborted() })).toEqual({ status: 'failed', errorCode: 'api_start_failed' });
    await expectNothingLeft(env);
  });

  it('[ops:restore-temporary-api] the temporary API starts with the same flags as the start of apps/api', async () => {
    const pkg = z.object({ scripts: z.object({ start: z.string() }) }).parse(JSON.parse(await readFile(join(REPO_ROOT, 'apps', 'api', 'package.json'), 'utf8')));
    const start = pkg.scripts.start;

    expect(start.split(' ').filter((part) => !part.startsWith('--env-file-if-exists'))).toEqual(['node', ...API_NODE_ARGS]);
  });

  it('[ops:restore-lock] with the backup lock held by another process, the round returns busy right away and records nothing', SLOW, async () => {
    const env = await setup();
    let release = (): void => undefined;
    const held = env.ctx.ops.withBackupLock(() => new Promise<void>((resolve) => { release = resolve; }));
    await waitFor(async () => (await queryRows(env.db.url, `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted`)).length > 0, { timeoutMs: 10_000, intervalMs: 50, description: 'the lock is taken' });
    const other = await openOpsContext(readOpsConfig(world.envFor(env.db, { BACKUP_FOLDER: env.folder, OPS_WORK_DIR: env.workDir })), env.log);
    try {
      expect(await runRestoreDrill(other.context, { trigger: 'scheduled', signal: neverAborted() })).toEqual({ status: 'busy' });
    } finally {
      release();
      await held;
      await other.close();
    }
    expect(await drillRuns(env)).toEqual([]);
    expect(env.log.entries.some((entry) => entry.level === 'warn' && entry.message === 'restore drill did not run: another process holds the backup lock')).toBe(true);
  });

  it('[ops:restore-sigterm] SIGTERM in the middle of the round cancels it: failed/internal, and the API, the temporary database and the files disappear', SLOW, async () => {
    const env = await setup();
    await backup(env);
    const controller = new AbortController();

    const running = runRestoreDrill(env.ctx, { trigger: 'scheduled', signal: controller.signal });
    await waitFor(async () => (await temporaryDatabases(env)).length > 0, { timeoutMs: 60_000, intervalMs: 20, description: 'the temporary database appears' });
    controller.abort();
    const outcome = await running;

    expect(outcome).toEqual({ status: 'failed', errorCode: 'internal' });
    await expectNothingLeft(env);
  });

  it('[ops:schedule-restore-after-first] the scheduler makes the first backup and, on the next tick, its tested restore', SLOW, async () => {
    const env = await setup();
    const scheduler = await startScheduler(env.ctx, { tickMs: 200, heartbeatMs: 60_000 });
    try {
      await waitFor(async () => (await drillRuns(env)).some((run) => run['status'] === 'ok'), { timeoutMs: 180_000, intervalMs: 200, description: 'the tested restore of the scheduler' });
    } finally {
      await scheduler.stop();
    }
    const runs = await backupRunRowsFor(env.db.url);
    expect(runs.filter((run) => run['operation'] === 'backup').map((run) => run['status'])).toEqual(['ok']);
    expect((await drillRuns(env))[0]).toMatchObject({ trigger: 'scheduled', status: 'ok' });
    await expectNothingLeft(env);
  });
});

describe('[core:operator-session] operator session', () => {
  it('[core:operator-session-only-on-temporary] on the main database it is refused; validity above 15 min is refused; after a round, the main database has no new session', SLOW, async () => {
    const env = await setup();
    const [member] = await queryRows(env.db.url, 'SELECT user_id FROM workspace_members ORDER BY user_id LIMIT 1');
    const userId = String(member?.['user_id']);
    const onMain = { url: env.db.url, mainDatabase: env.db.name };
    const before = await sessionsIn(env.db.url);

    expect(await refusalOf(createOperatorSession({ connection: onMain, userId, ttlMinutes: 15, now: new Date() }))).toBe('restore_database_is_main');
    expect(await refusalOf(readRestoreDrillTargets(onMain))).toBe('restore_database_is_main');
    expect(await refusalOf(createOperatorSession({ connection: { url: env.db.url, mainDatabase: 'other' }, userId, ttlMinutes: 15, now: new Date() }))).toBe('restore_database_name_invalid');

    const name = `${TEMP_PREFIX}${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const tempUrl = await createRestoreDatabase(env.db.url, name);
    try {
      await migrateDatabase(tempUrl);
      const [user] = await queryRows(tempUrl, `INSERT INTO users (email) VALUES ('operator@example.test') RETURNING id`);
      const tempUser = String(user?.['id']);
      const onTemp = { url: tempUrl, mainDatabase: env.db.name };
      for (const ttlMinutes of [16, 0, 1.5]) expect(await refusalOf(createOperatorSession({ connection: onTemp, userId: tempUser, ttlMinutes, now: new Date() }))).toBe(ttlMinutes === 16 ? 'too_big' : ttlMinutes === 0 ? 'too_small' : 'invalid_type');

      const now = new Date();
      const session = await createOperatorSession({ connection: onTemp, userId: tempUser, ttlMinutes: 15, now });

      expect(session.expiresAt.getTime() - now.getTime()).toBe(15 * 60 * 1000);
      const core = openCore(tempUrl);
      try {
        expect(await core.core.authenticate(session.token, now)).toMatchObject({ id: tempUser });
        expect(await core.core.authenticate(session.token, new Date(now.getTime() + 15 * 60 * 1000 + 1))).toBeNull();
      } finally {
        await core.close();
      }
      expect(await sessionsIn(tempUrl)).toBe(1);
      expect(await readRestoreDrillTargets(onTemp)).toEqual({ userIds: [], tasks: [] });
    } finally {
      await dropRestoreDatabase(env.db.url, name);
    }

    await backup(env);
    expect((await runRestoreDrill(env.ctx, { trigger: 'manual', signal: neverAborted() })).status).toBe('ok');

    expect(await sessionsIn(env.db.url)).toBe(before);
    await expectNothingLeft(env);
  });
});
