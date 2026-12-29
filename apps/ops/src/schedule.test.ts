import { describe, expect, it } from 'vitest';
import { BACKUP_INTERVAL_MS, decideTickActions, RESTORE_DRILL_INTERVAL_MS, RESTORE_DRILL_RETRY_MS, RETRY_AFTER_FAILURE_MS, type RunHistory } from './schedule.ts';

const NOW = new Date('2026-11-11T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const DAY = 24 * HOUR;

const DRILL_UP_TO_DATE: RunHistory = { lastOkAt: ago(DAY), lastFinished: { failed: false, finishedAt: ago(DAY) } };
const BACKUP_UP_TO_DATE: RunHistory = { lastOkAt: ago(HOUR), lastFinished: { failed: false, finishedAt: ago(HOUR) } };

const state = (lastOkAt: Date | null, lastFinished: RunHistory['lastFinished'] = null) => ({ backup: { lastOkAt, lastFinished }, restoreDrill: DRILL_UP_TO_DATE });
const drill = (restoreDrill: RunHistory, backup: RunHistory = BACKUP_UP_TO_DATE) => ({ backup, restoreDrill });
const BACKUP = [{ kind: 'backup' }];
const RESTORE_DRILL = [{ kind: 'restore_drill' }];

describe('scheduler decision', () => {
  it('[ops:schedule-backup-24h] there was never a backup: makes one', () => {
    expect(decideTickActions(state(null), NOW)).toEqual(BACKUP);
  });

  it('[ops:schedule-backup-24h] a successful backup less than 24 h ago: does not make one', () => {
    expect(decideTickActions(state(ago(BACKUP_INTERVAL_MS - 1)), NOW)).toEqual([]);
    expect(decideTickActions(state(ago(MINUTE)), NOW)).toEqual([]);
  });

  it('[ops:schedule-backup-24h] exactly 24 h or more since the last successful one: makes one', () => {
    expect(decideTickActions(state(ago(BACKUP_INTERVAL_MS)), NOW)).toEqual(BACKUP);
    expect(decideTickActions(state(ago(30 * HOUR)), NOW)).toEqual(BACKUP);
  });

  it('[ops:schedule-backup-24h] a failure after a recent success does not bring anything forward: the success 23 h ago still counts', () => {
    expect(decideTickActions(state(ago(23 * HOUR), { failed: true, finishedAt: ago(30 * MINUTE) }), NOW)).toEqual([]);
  });

  it('[ops:schedule-retry] after a failure, it only tries again 10 minutes after the last attempt', () => {
    const lastOkAt = ago(25 * HOUR);

    expect(decideTickActions(state(lastOkAt, { failed: true, finishedAt: ago(RETRY_AFTER_FAILURE_MS - 1) }), NOW)).toEqual([]);
    expect(decideTickActions(state(lastOkAt, { failed: true, finishedAt: ago(RETRY_AFTER_FAILURE_MS) }), NOW)).toEqual(BACKUP);
    expect(decideTickActions(state(lastOkAt, { failed: true, finishedAt: ago(HOUR) }), NOW)).toEqual(BACKUP);
  });

  it('[ops:schedule-retry] without any success, the failure now also waits the 10 minutes', () => {
    expect(decideTickActions(state(null, { failed: true, finishedAt: ago(2 * MINUTE) }), NOW)).toEqual([]);
    expect(decideTickActions(state(null, { failed: true, finishedAt: ago(11 * MINUTE) }), NOW)).toEqual(BACKUP);
  });

  it('[ops:schedule-retry] the wait only comes after a failure: the last attempt that succeeded and is already past 24 h does not wait', () => {
    expect(decideTickActions(state(ago(25 * HOUR), { failed: false, finishedAt: ago(MINUTE) }), NOW)).toEqual(BACKUP);
  });
});

describe('tested restore decision', () => {
  it('[ops:schedule-restore-after-first] without any successful backup, there is nothing to restore: never decides the restore', () => {
    const never: RunHistory = { lastOkAt: null, lastFinished: null };
    const backupFailing: RunHistory = { lastOkAt: null, lastFinished: { failed: true, finishedAt: ago(MINUTE) } };

    expect(decideTickActions(drill(never, backupFailing), NOW)).toEqual([]);
    expect(decideTickActions(drill(never, { lastOkAt: null, lastFinished: null }), NOW)).toEqual(BACKUP);
  });

  it('[ops:schedule-restore-after-first] right after the first successful backup, the restore runs on the next tick', () => {
    const firstBackup: RunHistory = { lastOkAt: ago(MINUTE), lastFinished: { failed: false, finishedAt: ago(MINUTE) } };

    expect(decideTickActions(drill({ lastOkAt: null, lastFinished: null }, firstBackup), NOW)).toEqual(RESTORE_DRILL);
  });

  it('[ops:schedule-restore-after-first] never on the same tick as a backup: with the backup due, only the backup, and the restore comes after', () => {
    const overdueBackup: RunHistory = { lastOkAt: ago(25 * HOUR), lastFinished: { failed: false, finishedAt: ago(25 * HOUR) } };

    expect(decideTickActions(drill({ lastOkAt: null, lastFinished: null }, overdueBackup), NOW)).toEqual(BACKUP);
    expect(decideTickActions(drill({ lastOkAt: ago(40 * DAY), lastFinished: null }, overdueBackup), NOW)).toEqual(BACKUP);
  });

  it('[ops:schedule-restore-after-first] the backup waiting for the retry does not hold back the restore of an old backup that succeeded', () => {
    const backupRetrying: RunHistory = { lastOkAt: ago(25 * HOUR), lastFinished: { failed: true, finishedAt: ago(MINUTE) } };

    expect(decideTickActions(drill({ lastOkAt: null, lastFinished: null }, backupRetrying), NOW)).toEqual(RESTORE_DRILL);
  });

  it('[ops:schedule-restore-30d] with a successful restore less than 30 days ago, does not run; with exactly 30 days or more, runs', () => {
    const okAt = (ms: number): RunHistory => ({ lastOkAt: ago(ms), lastFinished: { failed: false, finishedAt: ago(ms) } });

    expect(decideTickActions(drill(okAt(RESTORE_DRILL_INTERVAL_MS - 1)), NOW)).toEqual([]);
    expect(decideTickActions(drill(okAt(29 * DAY)), NOW)).toEqual([]);
    expect(decideTickActions(drill(okAt(RESTORE_DRILL_INTERVAL_MS)), NOW)).toEqual(RESTORE_DRILL);
    expect(decideTickActions(drill(okAt(45 * DAY)), NOW)).toEqual(RESTORE_DRILL);
  });

  it('[ops:schedule-restore-30d] a failure after a recent success does not bring anything forward: the success 10 days ago still counts', () => {
    expect(decideTickActions(drill({ lastOkAt: ago(10 * DAY), lastFinished: { failed: true, finishedAt: ago(7 * HOUR) } }), NOW)).toEqual([]);
  });

  it('[ops:schedule-restore-retry] after a restore that failed, the new attempt only comes 6 hours later', () => {
    const failedAt = (ms: number): RunHistory => ({ lastOkAt: ago(31 * DAY), lastFinished: { failed: true, finishedAt: ago(ms) } });

    expect(decideTickActions(drill(failedAt(MINUTE)), NOW)).toEqual([]);
    expect(decideTickActions(drill(failedAt(RESTORE_DRILL_RETRY_MS - 1)), NOW)).toEqual([]);
    expect(decideTickActions(drill(failedAt(RESTORE_DRILL_RETRY_MS)), NOW)).toEqual(RESTORE_DRILL);
    expect(decideTickActions(drill(failedAt(RESTORE_DRILL_RETRY_MS + HOUR)), NOW)).toEqual(RESTORE_DRILL);
  });

  it('[ops:schedule-restore-retry] without any successful restore, the failure also waits the 6 hours', () => {
    expect(decideTickActions(drill({ lastOkAt: null, lastFinished: { failed: true, finishedAt: ago(5 * HOUR) } }), NOW)).toEqual([]);
    expect(decideTickActions(drill({ lastOkAt: null, lastFinished: { failed: true, finishedAt: ago(6 * HOUR) } }), NOW)).toEqual(RESTORE_DRILL);
  });

  it('[ops:schedule-restore-retry] the 6-hour wait belongs to the restore: the backup one (10 minutes) does not apply to it', () => {
    expect(decideTickActions(drill({ lastOkAt: null, lastFinished: { failed: true, finishedAt: ago(RETRY_AFTER_FAILURE_MS) } }), NOW)).toEqual([]);
  });
});
