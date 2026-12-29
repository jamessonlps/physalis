import { setTimeout as sleep } from 'node:timers/promises';

export const WAIT_LIMIT_MS = 60_000;

export class ProveError extends Error {
  override readonly name = 'ProveError';
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface WaitUntilOptions {
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
}

export async function waitUntil(
  description: string,
  check: () => boolean | Promise<boolean>,
  options: WaitUntilOptions = {},
): Promise<void> {
  const { timeoutMs = WAIT_LIMIT_MS, intervalMs = 500 } = options;
  const deadline = Date.now() + timeoutMs;
  let lastError: string | undefined;
  for (;;) {
    try {
      if (await check()) return;
      lastError = undefined;
    } catch (error) {
      lastError = describeError(error);
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const detail = lastError === undefined ? '' : ` (last error: ${lastError})`;
      throw new ProveError(`Missing, in ${String(timeoutMs / 1000)} s: ${description}${detail}`);
    }
    await sleep(Math.min(intervalMs, remaining));
  }
}
