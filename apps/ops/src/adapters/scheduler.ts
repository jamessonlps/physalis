import { publicKeyFromMasterKey } from '@physalis/backup';
import type { Timers } from '../loops.ts';
import { startLoops } from '../loops.ts';
import { performAction, runTick } from '../tick.ts';
import { keyIdOf, type OpsContext } from './context.ts';
import { runRestoreDrill } from './restore-drill.ts';
import { runBackup } from './run-backup.ts';
import { REAL_TIMERS } from './timers.ts';
import { processValidationRequest } from './validation.ts';
import { clearWorkDir } from './work-dir.ts';

export interface SchedulerOptions {
  readonly timers?: Timers;
  readonly heartbeatMs?: number;
  readonly tickMs?: number;
}

export interface RunningScheduler {
  stop(): Promise<void>;
}

export async function startScheduler(ctx: OpsContext, options: SchedulerOptions = {}): Promise<RunningScheduler> {
  const controller = new AbortController();
  await ctx.ops.publishOpsKey(publicKeyFromMasterKey(ctx.masterKey), keyIdOf(ctx.masterKey), ctx.clock.now());
  const startup = await ctx.ops.withBackupLock(async () => ({ closedRuns: await ctx.ops.closeOrphanedRuns(ctx.clock.now()), clearedDirs: await clearWorkDir(ctx.workDir) }));
  if (startup.status === 'busy') ctx.log.warn({}, 'another process holds the backup lock: the runs in progress stay with it');
  else ctx.log.info({ closed_runs: startup.value.closedRuns, cleared_dirs: startup.value.clearedDirs }, 'scheduler running');

  const loops = startLoops({
    timers: options.timers ?? REAL_TIMERS,
    heartbeatMs: options.heartbeatMs,
    tickMs: options.tickMs,
    heartbeat: () => ctx.ops.recordOpsHeartbeat(ctx.clock.now()),
    tick: () =>
      runTick({
        clock: ctx.clock,
        log: ctx.log,
        processValidation: () => processValidationRequest(ctx),
        readSchedule: async () => {
          const state = await ctx.ops.readBackupStateForOps(ctx.clock.now());
          return { backup: state.backup, restoreDrill: state.restoreDrill };
        },
        perform: (action) =>
          performAction(action, {
            backup: async () => {
              await runBackup(ctx, { trigger: 'scheduled', signal: controller.signal });
            },
            restoreDrill: async () => {
              await runRestoreDrill(ctx, { trigger: 'scheduled', signal: controller.signal });
            },
          }),
      }),
    onError: (loop) => {
      ctx.log.error({ loop }, 'failure in a scheduler loop');
    },
  });
  return {
    stop: async () => {
      controller.abort();
      await loops.stop();
    },
  };
}
