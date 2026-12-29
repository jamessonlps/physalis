import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { backupRunRows, openTestDb, resetBackup, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { BackupOps } from '../domain/port.ts';
import { createBackupOps } from '../../../create-core.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let ops: BackupOps;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb();
  ops = createBackupOps(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  await resetBackup(testDb.db);
  exporter.reset();
});

const T0 = new Date('2026-11-10T02:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60 * 1000);
const FILE = { fileName: 'physalis-daily-20261110T020000Z-ab12.phsbk', sizeBytes: 4096, sha256: 'b'.repeat(64) };

describe('[core:backup-state-ops] backup state for ops', () => {
  it('[core:backup-state-ops] with no run at all, the state is that of a new installation', async () => {
    const state = await ops.readBackupStateForOps(at(0));

    expect(state.overview.lastBackup).toBeNull();
    expect(state.overview.lastRestoreDrill).toBeNull();
    expect(state.overview.destination).toEqual({ kind: 'folder', path: '' });
    expect(state.overview.validation.status).toBe('never');
    expect(state.overview.evaluation.reasons).toContain('no_backup_yet');
    expect(state.heartbeatAt).toBeNull();
    expect(state.backup).toEqual({ lastOkAt: null, lastFinished: null });
    expect(state.restoreDrill).toEqual({ lastOkAt: null, lastFinished: null });
  });

  it('[core:backup-state-ops] the tested restore has its own history, separate from the backup', async () => {
    const backup = await ops.startBackupRun({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' }, T0);
    await ops.finishBackupRun(backup.id, { ok: true, ...FILE }, at(1));
    const drillOk = await ops.startBackupRun({ operation: 'restore_drill', trigger: 'scheduled', destinationKind: 'folder' }, at(2));
    await ops.finishBackupRun(drillOk.id, { ok: true, details: { tasks_opened: 3 } }, at(5));
    const drillFailed = await ops.startBackupRun({ operation: 'restore_drill', trigger: 'manual', destinationKind: 'folder' }, at(30));
    await ops.finishBackupRun(drillFailed.id, { ok: false, errorCode: 'count_mismatch' }, at(31));

    const state = await ops.readBackupStateForOps(at(40));

    expect(state.restoreDrill).toEqual({ lastOkAt: at(5), lastFinished: { failed: true, finishedAt: at(31) } });
    expect(state.backup).toEqual({ lastOkAt: at(1), lastFinished: { failed: false, finishedAt: at(1) } });
  });

  it('[core:backup-state-ops] the last successful one and the last finished one come apart: a failure after the success does not erase the success', async () => {
    const ok = await ops.startBackupRun({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' }, T0);
    await ops.finishBackupRun(ok.id, { ok: true, ...FILE }, at(2));
    const failed = await ops.startBackupRun({ operation: 'backup', trigger: 'manual', destinationKind: 'folder' }, at(60));
    await ops.finishBackupRun(failed.id, { ok: false, errorCode: 'folder_unavailable' }, at(61));
    await ops.startBackupRun({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' }, at(120));
    await ops.recordOpsHeartbeat(at(125));

    const state = await ops.readBackupStateForOps(at(130));

    expect(state.backup).toEqual({ lastOkAt: at(2), lastFinished: { failed: true, finishedAt: at(61) } });
    expect(state.heartbeatAt).toEqual(at(125));
    expect(state.overview.lastBackup).toMatchObject({ status: 'running' });
    expect(state.overview.serviceActive).toBe(true);
  });

  it('[core:backup-state-ops] the span is born from the convention, with allowed attributes', async () => {
    await ops.readBackupStateForOps(at(0));

    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe('backup_state.read_for_ops');
    expect(span?.attributes).toMatchObject({ workspace_id: 'none', session_id: 'none', feature: 'backup' });
    for (const key of Object.keys(span?.attributes ?? {})) expect(ALLOWED_ATTRIBUTES.has(key), key).toBe(true);
  });
});

describe('[core:backup-orphans] runs that were left in progress', () => {
  it('[core:backup-orphans] closes what is running as failed/internal and leaves the finished ones as they are', async () => {
    const done = await ops.startBackupRun({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' }, T0);
    await ops.finishBackupRun(done.id, { ok: true, ...FILE }, at(1));
    const stuckBackup = await ops.startBackupRun({ operation: 'backup', trigger: 'manual', destinationKind: 'folder' }, at(10));
    const stuckCheck = await ops.startBackupRun({ operation: 'destination_check', trigger: 'manual', destinationKind: 's3' }, at(11));

    const closed = await ops.closeOrphanedRuns(at(20));

    expect(closed).toBe(2);
    const rows = await backupRunRows(testDb.db);
    expect(rows.find((row) => row.id === done.id)).toMatchObject({ status: 'ok', finishedAt: at(1), errorCode: null });
    for (const id of [stuckBackup.id, stuckCheck.id]) {
      expect(rows.find((row) => row.id === id)).toMatchObject({ status: 'failed', errorCode: 'internal', finishedAt: at(20) });
    }
    expect(await ops.closeOrphanedRuns(at(21))).toBe(0);
  });

  it('[core:backup-orphans] the end never comes before the start, even with the clock of whoever closes it running late', async () => {
    const stuck = await ops.startBackupRun({ operation: 'backup', trigger: 'manual', destinationKind: 'folder' }, at(30));

    await ops.closeOrphanedRuns(at(10));

    const rows = await backupRunRows(testDb.db);
    expect(rows.find((row) => row.id === stuck.id)).toMatchObject({ status: 'failed', finishedAt: at(30) });
  });

  it('[core:backup-orphans] the span is born from the convention, with allowed attributes', async () => {
    await ops.closeOrphanedRuns(at(0));

    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe('backup_run.close_orphans');
    for (const key of Object.keys(span?.attributes ?? {})) expect(ALLOWED_ATTRIBUTES.has(key), key).toBe(true);
  });
});

describe('[core:backup-discards-running-runs] runs in progress of the recovery', () => {
  it('[core:backup-discards-running-runs] deletes only the running ones, returns the count and emits the span', async () => {
    const done = await ops.startBackupRun({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' }, T0);
    await ops.finishBackupRun(done.id, { ok: true, ...FILE }, at(1));
    const failed = await ops.startBackupRun({ operation: 'backup', trigger: 'manual', destinationKind: 'folder' }, at(2));
    await ops.finishBackupRun(failed.id, { ok: false, errorCode: 'pg_dump_failed' }, at(3));
    const stuckBackup = await ops.startBackupRun({ operation: 'backup', trigger: 'manual', destinationKind: 'folder' }, at(10));
    const stuckCheck = await ops.startBackupRun({ operation: 'destination_check', trigger: 'manual', destinationKind: 's3' }, at(11));
    exporter.reset();

    const discarded = await ops.discardRunningRuns();

    expect(discarded).toBe(2);
    const ids = (await backupRunRows(testDb.db)).map((row) => row.id);
    expect(ids).toHaveLength(2);
    expect(ids).toEqual(expect.arrayContaining([done.id, failed.id]));
    expect(ids).not.toContain(stuckBackup.id);
    expect(ids).not.toContain(stuckCheck.id);
    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe('backup_run.discard_running');
    for (const key of Object.keys(span?.attributes ?? {})) expect(ALLOWED_ATTRIBUTES.has(key), key).toBe(true);

    expect(await ops.discardRunningRuns()).toBe(0);
    expect(await backupRunRows(testDb.db)).toHaveLength(2);
  });
});
