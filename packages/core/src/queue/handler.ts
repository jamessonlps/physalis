import type { JobPayloadBase } from '@physalis/contracts';
import type { QueueDefinition } from './definition.ts';

export interface JobLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
  error(fields: Record<string, unknown>, message: string): void;
}

export interface JobContext {
  readonly jobId: string;
  readonly queue: string;
  readonly attempt: number;
  readonly lastAttempt: boolean;
  readonly signal: AbortSignal;
  readonly log: JobLog;
}

export interface TypedJobHandler<P extends JobPayloadBase> {
  readonly handle: (payload: P, ctx: JobContext) => Promise<void>;
  readonly isStale?: (payload: P) => Promise<boolean>;
}

export type JobExecution = 'invalid' | 'discarded' | 'done';

export interface JobHandler {
  readonly queue: string;
  readonly execute: (rawPayload: unknown, ctx: JobContext) => Promise<JobExecution>;
}

export function createJobHandler<P extends JobPayloadBase>(
  definition: QueueDefinition<P>,
  handler: TypedJobHandler<P>,
): JobHandler {
  return {
    queue: definition.name,
    execute: async (rawPayload, ctx) => {
      const parsed = definition.payload.safeParse(rawPayload);
      if (!parsed.success) return 'invalid';
      if (handler.isStale !== undefined && (await handler.isStale(parsed.data))) return 'discarded';
      await handler.handle(parsed.data, ctx);
      return 'done';
    },
  };
}
