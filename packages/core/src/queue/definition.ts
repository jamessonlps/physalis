import type { JobPayloadBase } from '@physalis/contracts';
import type { QueueOptions, QueuePolicy } from 'pg-boss';
import type { z } from 'zod';

export const QUEUE_SCHEMA = 'pgboss';

export const QUEUE_DEFAULTS = {
  retryLimit: 5,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 900,
  expireInSeconds: 900,
} as const satisfies QueueOptions;

export const DEAD_LETTER_RETENTION_SECONDS = 30 * 24 * 60 * 60;

export type QueueDefinitionOptions = QueueOptions & { readonly policy?: QueuePolicy };

export interface QueueDefinition<P extends JobPayloadBase = JobPayloadBase> {
  readonly name: string;
  readonly payload: z.ZodType<P>;
  readonly options?: QueueDefinitionOptions;
}

export function deadLetterName(queue: string): string {
  return `${queue}.dead`;
}

export function queueCreateOptions(definition: QueueDefinition): QueueDefinitionOptions & { deadLetter: string } {
  const options: QueueDefinitionOptions = { ...QUEUE_DEFAULTS, ...definition.options };
  if (options.retryBackoff !== true) delete options.retryDelayMax;
  return { ...options, deadLetter: deadLetterName(definition.name) };
}

export function deadLetterCreateOptions(): QueueOptions {
  return { retryLimit: 0, retentionSeconds: DEAD_LETTER_RETENTION_SECONDS };
}
