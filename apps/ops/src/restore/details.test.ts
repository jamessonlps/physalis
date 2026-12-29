import { describe, expect, it } from 'vitest';
import { recoverDetails, restoreDetails, restoreDrillDetails } from './details.ts';

const RESTORED = { tables: 24, rows: 310, migrationsApplied: 2 };

describe('the numbers of the run', () => {
  it('[ops:restore-opens-tasks] the recovery records numbers only: tables, rows, migrations and duration', () => {
    expect(restoreDetails(RESTORED, 1234)).toEqual({ tables: 24, rows: 310, migrations_applied: 2, duration_ms: 1234 });
  });

  it('[ops:attachment-messages] the recovery adds up the attachments put back into the bucket and the database ones without a copy, numbers only', () => {
    const details = recoverDetails(RESTORED, 1234, { restored: 7, missing: 2 });

    expect(details).toEqual({ tables: 24, rows: 310, migrations_applied: 2, duration_ms: 1234, objects_restored: 7, objects_missing: 2 });
  });

  it('[ops:restore-opens-tasks] the tested restore adds up the orphans and the round on the API, with the keys in the details format', () => {
    const details = restoreDrillDetails({
      orphansRemoved: 1,
      restored: RESTORED,
      durationMs: 5000,
      objects: { inBackup: 12, opened: 10 },
      probe: { users: 2, workspaces: 2, lists: 3, tasksListed: 7, tasksTotal: 9, tasksOpened: 9, activityChecked: 9, searchChecked: 1, taskCreated: 1 },
    });

    expect(details).toEqual({
      tables: 24,
      rows: 310,
      migrations_applied: 2,
      duration_ms: 5000,
      orphans_removed: 1,
      users: 2,
      workspaces: 2,
      lists: 3,
      tasks_listed: 7,
      tasks_total: 9,
      tasks_opened: 9,
      activity_checked: 9,
      search_checked: 1,
      task_created: 1,
      objects_in_backup: 12,
      objects_opened: 10,
    });
    for (const [key, value] of Object.entries(details)) {
      expect(key).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
      expect(typeof value).toBe('number');
    }
  });
});
