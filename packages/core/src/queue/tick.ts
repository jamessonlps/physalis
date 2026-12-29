import type { JobPayloadBase } from '@physalis/contracts';

export interface QueueTick {
  readonly queue: string;
  readonly everySeconds: number;
  readonly payloads: (now: Date) => Promise<readonly JobPayloadBase[]>;
}
