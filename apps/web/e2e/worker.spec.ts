import { expect, test } from '@playwright/test';
import { readFile, stat } from 'node:fs/promises';

const MAX_AGE_MS = 10_000;

test('[e2e:worker-in-environment] the environment’s child worker has a fresh heartbeat and it renews itself by the clock', async () => {
  const file = process.env['E2E_WORKER_HEARTBEAT_FILE'];
  expect(file, 'run.ts passes E2E_WORKER_HEARTBEAT_FILE to Playwright').toBeDefined();
  const heartbeat = file ?? '';

  const first = await readFile(heartbeat, 'utf8');
  const firstAge = Date.now() - (await stat(heartbeat)).mtimeMs;
  expect(Number.isNaN(Date.parse(first))).toBe(false);
  expect(firstAge).toBeLessThan(MAX_AGE_MS);

  await expect.poll(() => readFile(heartbeat, 'utf8'), { timeout: 15_000, message: 'the heartbeat to renew' }).not.toBe(first);
  const second = await readFile(heartbeat, 'utf8');
  expect(Date.parse(second)).toBeGreaterThan(Date.parse(first));
  expect(Date.now() - (await stat(heartbeat)).mtimeMs).toBeLessThan(MAX_AGE_MS);
});
