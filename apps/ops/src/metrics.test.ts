import { METRIC_NAMES } from '@physalis/telemetry';
import { installMetrics } from '@physalis/telemetry/testing';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { recordBackupRun, recordLastBackupSuccess, registerBackupLastSuccess, resetBackupMetrics } from './metrics.ts';
import type { BackupRunOutcome } from './outcome.ts';
import { runTick } from './tick.ts';

const installed = installMetrics();
afterAll(async () => {
  await installed.dispose();
});
beforeEach(() => {
  installed.reset();
  resetBackupMetrics();
});

const FINISHED = new Date('2026-11-21T03:00:00.000Z');
const OK: BackupRunOutcome = { status: 'ok', fileName: 'physalis-manual-20261121T030000Z-ab12.phsbk', sizeBytes: 1_234_567, sha256: 'a'.repeat(64), details: {} };
const FAILED: BackupRunOutcome = { status: 'failed', errorCode: 'folder_unavailable' };

describe('[ops:metric-backup] the backup runs', () => {
  it('[ops:metric-backup] the success counts the run, the duration, the size of the last file and the instant of the success, only with the trigger and the outcome as label', async () => {
    registerBackupLastSuccess();
    recordBackupRun('scheduled', OK, 42.5, FINISHED);

    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.backupRuns)).toEqual([{ attributes: { 'physalis.trigger': 'scheduled', 'physalis.outcome': 'ok' }, value: 1 }]);
    expect(snapshot.points(METRIC_NAMES.backupDuration)).toEqual([{ attributes: { 'physalis.trigger': 'scheduled' }, count: 1, sum: 42.5 }]);
    expect(snapshot.points(METRIC_NAMES.backupSize)).toEqual([{ attributes: { 'physalis.trigger': 'scheduled' }, value: 1_234_567 }]);
    expect(snapshot.points(METRIC_NAMES.backupLastSuccess)).toEqual([{ attributes: {}, value: FINISHED.getTime() / 1000 }]);
    const exported = JSON.stringify([...snapshot.names().map((name) => snapshot.points(name))]);
    expect(exported).not.toContain('phsbk');
    expect(exported).not.toContain('folder_unavailable');
  });

  it('[ops:metric-backup] the failure counts the run and the duration with the failed outcome, and does not touch the size nor the last success', async () => {
    registerBackupLastSuccess();
    recordBackupRun('manual', OK, 10, FINISHED);
    recordBackupRun('manual', FAILED, 3, new Date(FINISHED.getTime() + 3_600_000));

    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.backupRuns)).toEqual([
      { attributes: { 'physalis.trigger': 'manual', 'physalis.outcome': 'ok' }, value: 1 },
      { attributes: { 'physalis.trigger': 'manual', 'physalis.outcome': 'failed' }, value: 1 },
    ]);
    expect(snapshot.points(METRIC_NAMES.backupDuration)).toEqual([{ attributes: { 'physalis.trigger': 'manual' }, count: 2, sum: 13 }]);
    expect(snapshot.points(METRIC_NAMES.backupSize)).toEqual([{ attributes: { 'physalis.trigger': 'manual' }, value: 1_234_567 }]);
    expect(snapshot.points(METRIC_NAMES.backupLastSuccess)[0]?.value).toBe(FINISHED.getTime() / 1000);
  });

  it('[ops:metric-backup] the backup that did not run because another one holds the lock is not a run and counts nothing', async () => {
    registerBackupLastSuccess();
    recordBackupRun('scheduled', { status: 'busy' }, 0.1, FINISHED);

    expect((await installed.collect()).names()).toEqual([]);
  });

  it('[ops:metric-backup] the last success comes from the record on each tick, only moves forward, and with no known success the gauge emits no point', async () => {
    registerBackupLastSuccess();
    const tick = async (lastOkAt: Date | null) =>
      runTick({
        clock: { now: () => FINISHED },
        log: { info: () => undefined, warn: () => undefined, error: () => undefined },
        processValidation: () => Promise.resolve(),
        readSchedule: () => Promise.resolve({ backup: { lastOkAt, lastFinished: null }, restoreDrill: { lastOkAt: null, lastFinished: null } }),
        perform: () => Promise.resolve(),
      });

    await tick(null);
    expect((await installed.collect()).points(METRIC_NAMES.backupLastSuccess)).toEqual([]);

    const earlier = new Date(FINISHED.getTime() - 20 * 3_600_000);
    await tick(earlier);
    expect((await installed.collect()).points(METRIC_NAMES.backupLastSuccess)[0]?.value).toBe(earlier.getTime() / 1000);
    recordLastBackupSuccess(new Date(earlier.getTime() - 1000));
    expect((await installed.collect()).points(METRIC_NAMES.backupLastSuccess)[0]?.value).toBe(earlier.getTime() / 1000);
  });
});
