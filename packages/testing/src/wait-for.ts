import { setTimeout as sleep } from 'node:timers/promises';

export interface WaitForOptions {
  timeoutMs: number;
  intervalMs?: number;
  description?: string;
}

export class WaitForTimeoutError extends Error {
  readonly description: string;
  readonly timeoutMs: number;

  constructor(description: string, timeoutMs: number) {
    super(`Timed out (${String(timeoutMs)} ms) waiting for: ${description}`);
    this.name = 'WaitForTimeoutError';
    this.description = description;
    this.timeoutMs = timeoutMs;
  }
}

export async function waitFor(
  condition: () => boolean | Promise<boolean>,
  options: WaitForOptions,
): Promise<void> {
  const { timeoutMs, intervalMs = 50, description = 'the condition to become true' } = options;
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new WaitForTimeoutError(description, timeoutMs);
    await sleep(Math.min(intervalMs, remaining));
  }
}
