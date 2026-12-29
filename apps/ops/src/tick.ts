import type { Clock, OpsLog } from './log.ts';
import { recordLastBackupSuccess } from './metrics.ts';
import { decideTickActions, type ScheduleState, type TickAction } from './schedule.ts';

export interface TickPorts {
  readonly clock: Clock;
  readonly log: OpsLog;
  processValidation(): Promise<void>;
  readSchedule(): Promise<ScheduleState>;
  perform(action: TickAction): Promise<void>;
}

export async function runTick(ports: TickPorts): Promise<void> {
  try {
    await ports.processValidation();
  } catch {
    ports.log.error({}, 'failed to handle the destination validation request');
  }
  const schedule = await ports.readSchedule();
  recordLastBackupSuccess(schedule.backup.lastOkAt);
  for (const action of decideTickActions(schedule, ports.clock.now())) await ports.perform(action);
}

export interface ActionRunners {
  backup(): Promise<void>;
  restoreDrill(): Promise<void>;
}

export async function performAction(action: TickAction, runners: ActionRunners): Promise<void> {
  if (action.kind === 'backup') await runners.backup();
  else await runners.restoreDrill();
}
