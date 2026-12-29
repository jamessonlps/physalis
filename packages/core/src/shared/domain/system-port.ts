import type { ChangeFeed } from './change-feed.ts';
import type { PingResult } from './ping.ts';

export interface SystemCore {
  ping(timeoutMs: number): Promise<PingResult>;
  readonly changes: ChangeFeed;
}
