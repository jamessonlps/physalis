import { describe, expect, it } from 'vitest';
import type { OpsLog } from './log.ts';
import type { ScheduleState, TickAction } from './schedule.ts';
import { performAction, runTick, type TickPorts } from './tick.ts';

const NOW = new Date('2026-11-11T12:00:00.000Z');
const RECENTLY = { lastOkAt: new Date(NOW.getTime() - 60_000), lastFinished: null };
const NEVER_RAN: ScheduleState = { backup: { lastOkAt: null, lastFinished: null }, restoreDrill: { lastOkAt: null, lastFinished: null } };
const RECENT: ScheduleState = { backup: RECENTLY, restoreDrill: RECENTLY };

function setup(options: { schedule?: ScheduleState; validation?: () => Promise<void> } = {}) {
  const calls: string[] = [];
  const errors: string[] = [];
  const log: OpsLog = {
    info: () => undefined,
    warn: () => undefined,
    error: (_fields, message) => {
      errors.push(message);
    },
  };
  const ports: TickPorts = {
    clock: { now: () => NOW },
    log,
    processValidation: async () => {
      calls.push('validation');
      await options.validation?.();
    },
    readSchedule: () => {
      calls.push('reads the record');
      return Promise.resolve(options.schedule ?? NEVER_RAN);
    },
    perform: (action: TickAction) => {
      calls.push(`does ${action.kind}`);
      return Promise.resolve();
    },
  };
  return { ports, calls, errors };
}

describe('scheduler tick', () => {
  it('[ops:schedule-validation-first] the validation request is processed before the backup, in the same tick', async () => {
    const { ports, calls } = setup();

    await runTick(ports);

    expect(calls).toEqual(['validation', 'reads the record', 'does backup']);
  });

  it('[ops:schedule-validation-first] with no backup to do, the tick only serves the validation and reads the record', async () => {
    const { ports, calls } = setup({ schedule: RECENT });

    await runTick(ports);

    expect(calls).toEqual(['validation', 'reads the record']);
  });

  it('[ops:schedule-validation-first] a validation that fails goes to the log and does not prevent the backup of the tick', async () => {
    const { ports, calls, errors } = setup({ validation: () => Promise.reject(new Error('the database went down')) });

    await runTick(ports);

    expect(calls).toEqual(['validation', 'reads the record', 'does backup']);
    expect(errors).toEqual(['failed to handle the destination validation request']);
  });
});

describe('execution of the actions', () => {
  it('[ops:schedule-restore-after-first] each action goes to its executor: the backup and the tested restore', async () => {
    const ran: string[] = [];
    const runners = {
      backup: () => {
        ran.push('backup');
        return Promise.resolve();
      },
      restoreDrill: () => {
        ran.push('tested restore');
        return Promise.resolve();
      },
    };

    await performAction({ kind: 'restore_drill' }, runners);
    await performAction({ kind: 'backup' }, runners);

    expect(ran).toEqual(['tested restore', 'backup']);
  });
});
