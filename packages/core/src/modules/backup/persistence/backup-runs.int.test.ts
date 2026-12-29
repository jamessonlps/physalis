import { backupRuns } from '@physalis/db';
import { backupRunRows, createCoreFixture, domainErrorOf, openTestDb, resetBackup, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore, BackupOps } from '../../../api-core.ts';
import { createBackupOps, createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let ops: BackupOps;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  ops = createBackupOps(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  await resetBackup(testDb.db);
  fx = await createCoreFixture(testDb.db, 'Workspace of the backup');
});

const T0 = new Date('2026-11-10T02:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60 * 1000);
const SHA = 'b'.repeat(64);
const FILE = { fileName: 'physalis-daily-20261110T020000Z-ab12.phsbk', sizeBytes: 4096, sha256: SHA };

describe('[core:backup-runs] run records', () => {
  it('[core:backup-runs] the backup starts running and ends with the file, the numbers and the end date', async () => {
    const { id } = await ops.startBackupRun({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' }, T0);

    const [running] = await backupRunRows(testDb.db);
    expect(running).toMatchObject({ id, operation: 'backup', trigger: 'scheduled', status: 'running', startedAt: T0, finishedAt: null, destinationKind: 'folder', errorCode: null });

    await ops.finishBackupRun(id, { ok: true, ...FILE, details: { tables: 17, rows: 1234 } }, at(3));

    const [done] = await backupRunRows(testDb.db);
    expect(done).toMatchObject({ id, status: 'ok', finishedAt: at(3), errorCode: null, ...FILE, details: { tables: 17, rows: 1234 } });
  });

  it('[core:backup-runs] the failure ends with an error code and no message, and the partial file may be left out', async () => {
    const { id } = await ops.startBackupRun({ operation: 'backup', trigger: 'pre_migration', destinationKind: 's3' }, T0);

    await ops.finishBackupRun(id, { ok: false, errorCode: 'pg_dump_failed' }, at(1));

    const [failed] = await backupRunRows(testDb.db);
    expect(failed).toMatchObject({ status: 'failed', trigger: 'pre_migration', destinationKind: 's3', errorCode: 'pg_dump_failed', finishedAt: at(1), fileName: null, sizeBytes: null, sha256: null, details: {} });
  });

  it('[core:backup-runs] tested restore, restore and destination check are recorded, each with its own trigger', async () => {
    const drill = await ops.startBackupRun({ operation: 'restore_drill', trigger: 'scheduled', destinationKind: 'folder' }, T0);
    const restore = await ops.startBackupRun({ operation: 'restore', trigger: 'manual', destinationKind: 'folder' }, at(1));
    const check = await ops.startBackupRun({ operation: 'destination_check', trigger: 'manual', destinationKind: 's3' }, at(2));

    await ops.finishBackupRun(drill.id, { ok: true, details: { open_tasks: 12 } }, at(5));
    await ops.finishBackupRun(restore.id, { ok: false, errorCode: 'database_not_empty' }, at(6));
    await ops.finishBackupRun(check.id, { ok: true }, at(7));

    const rows = await backupRunRows(testDb.db);
    expect(rows.map((row) => [row.operation, row.trigger, row.status, row.errorCode])).toEqual([
      ['restore_drill', 'scheduled', 'ok', null],
      ['restore', 'manual', 'failed', 'database_not_empty'],
      ['destination_check', 'manual', 'ok', null],
    ]);
    expect(rows[0]?.details).toEqual({ open_tasks: 12 });
  });

  it('[core:backup-runs] the overview reads the last run of each operation, with date, state, size, destination and error code', async () => {
    const older = await ops.startBackupRun({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' }, T0);
    await ops.finishBackupRun(older.id, { ok: true, ...FILE }, at(2));
    const newer = await ops.startBackupRun({ operation: 'backup', trigger: 'manual', destinationKind: 's3' }, at(60));
    await ops.finishBackupRun(newer.id, { ok: false, errorCode: 'access_denied' }, at(61));
    const drill = await ops.startBackupRun({ operation: 'restore_drill', trigger: 'scheduled', destinationKind: 'folder' }, at(30));
    await ops.finishBackupRun(drill.id, { ok: true, sizeBytes: 999 }, at(40));
    const restore = await ops.startBackupRun({ operation: 'restore', trigger: 'manual', destinationKind: 'folder' }, at(90));
    await ops.finishBackupRun(restore.id, { ok: true }, at(91));
    const check = await ops.startBackupRun({ operation: 'destination_check', trigger: 'manual', destinationKind: 'folder' }, at(95));
    await ops.finishBackupRun(check.id, { ok: true }, at(96));

    const overview = await core.getBackupOverview(fx.ctx, at(100));

    expect(overview.lastBackup).toEqual({
      status: 'failed',
      startedAt: at(60).toISOString(),
      finishedAt: at(61).toISOString(),
      sizeBytes: null,
      destinationKind: 's3',
      errorCode: 'access_denied',
    });
    expect(overview.lastRestoreDrill).toEqual({
      status: 'ok',
      startedAt: at(30).toISOString(),
      finishedAt: at(40).toISOString(),
      sizeBytes: 999,
      destinationKind: 'folder',
      errorCode: null,
    });
    expect(overview.evaluation.level).toBe('error');
    expect(overview.evaluation.reasons).toContain('last_backup_failed');
  });

  it('[core:backup-runs] with no runs, the overview has no last run of any type', async () => {
    const overview = await core.getBackupOverview(fx.ctx, T0);

    expect(overview.lastBackup).toBeNull();
    expect(overview.lastRestoreDrill).toBeNull();
    expect(overview.evaluation.reasons).toEqual(expect.arrayContaining(['no_backup_yet', 'no_restore_drill_yet']));
  });

  it('[core:backup-runs] a backup in progress is the last run, but the warning goes on by the last one that finished', async () => {
    const done = await ops.startBackupRun({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' }, T0);
    await ops.finishBackupRun(done.id, { ok: true, ...FILE }, at(2));
    await ops.startBackupRun({ operation: 'backup', trigger: 'manual', destinationKind: 'folder' }, at(60));

    const overview = await core.getBackupOverview(fx.ctx, at(61));

    expect(overview.lastBackup).toMatchObject({ status: 'running', startedAt: at(60).toISOString(), finishedAt: null });
    expect(overview.evaluation.reasons).not.toContain('no_backup_yet');
    expect(overview.evaluation.reasons).not.toContain('last_backup_failed');
  });

  it('[core:backup-runs] a failure, then a newer success, stops being an error; a lateness of more than 36 hours shows up', async () => {
    const failed = await ops.startBackupRun({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' }, T0);
    await ops.finishBackupRun(failed.id, { ok: false, errorCode: 'internal' }, at(1));
    const recovered = await ops.startBackupRun({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' }, at(10));
    await ops.finishBackupRun(recovered.id, { ok: true, ...FILE }, at(12));

    const fresh = await core.getBackupOverview(fx.ctx, at(60));
    const stale = await core.getBackupOverview(fx.ctx, at(12 + 36 * 60 + 1));

    expect(fresh.evaluation.reasons).not.toContain('last_backup_failed');
    expect(fresh.evaluation.reasons).not.toContain('backup_overdue');
    expect(stale.evaluation.reasons).toContain('backup_overdue');
  });

  it('[core:backup-runs] ending requires the file in the backup that succeeded and refuses it in the destination check, writing nothing', async () => {
    const backup = await ops.startBackupRun({ operation: 'backup', trigger: 'manual', destinationKind: 'folder' }, T0);
    const check = await ops.startBackupRun({ operation: 'destination_check', trigger: 'manual', destinationKind: 'folder' }, T0);

    expect(await domainErrorOf(ops.finishBackupRun(backup.id, { ok: true, fileName: FILE.fileName }, at(1)))).toEqual({
      kind: 'validation',
      issues: [
        { path: ['sizeBytes'], code: 'required' },
        { path: ['sha256'], code: 'required' },
      ],
    });
    expect(await domainErrorOf(ops.finishBackupRun(check.id, { ok: true, ...FILE }, at(1)))).toEqual({
      kind: 'validation',
      issues: [
        { path: ['fileName'], code: 'not_allowed' },
        { path: ['sizeBytes'], code: 'not_allowed' },
        { path: ['sha256'], code: 'not_allowed' },
      ],
    });
    expect((await backupRunRows(testDb.db)).map((row) => row.status)).toEqual(['running', 'running']);
  });

  it('[core:backup-runs] ending a run that does not exist, that has already ended or with an invalid id is validation, and the first close holds', async () => {
    const { id } = await ops.startBackupRun({ operation: 'restore', trigger: 'manual', destinationKind: 'folder' }, T0);
    await ops.finishBackupRun(id, { ok: true }, at(1));

    expect(await domainErrorOf(ops.finishBackupRun(id, { ok: false, errorCode: 'internal' }, at(2)))).toEqual({
      kind: 'validation',
      issues: [{ path: ['id'], code: 'already_finished' }],
    });
    expect(await domainErrorOf(ops.finishBackupRun('019a0000-0000-7000-8000-00000000dead', { ok: true }, at(2)))).toEqual({
      kind: 'validation',
      issues: [{ path: ['id'], code: 'unknown_run' }],
    });
    expect(await domainErrorOf(ops.finishBackupRun('not-a-uuid', { ok: true }, at(2)))).toMatchObject({ kind: 'validation', issues: [{ path: ['id'] }] });
    const [row] = await backupRunRows(testDb.db);
    expect(row).toMatchObject({ status: 'ok', errorCode: null, finishedAt: at(1) });
  });

  it('[core:backup-runs] the end never comes before the start, even with the clock of whoever ends late', async () => {
    const { id } = await ops.startBackupRun({ operation: 'backup', trigger: 'manual', destinationKind: 'folder' }, at(10));

    await ops.finishBackupRun(id, { ok: false, errorCode: 'timeout' }, at(5));

    const [row] = await testDb.db.select({ startedAt: backupRuns.startedAt, finishedAt: backupRuns.finishedAt }).from(backupRuns).where(eq(backupRuns.id, id));
    expect(row).toEqual({ startedAt: at(10), finishedAt: at(10) });
  });

  it('[core:backup-runs] the overview is only for the person: a workspace agent is forbidden', async () => {
    const agent = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };

    expect(await domainErrorOf(core.getBackupOverview(agent, T0))).toEqual({ kind: 'forbidden' });
  });
});
