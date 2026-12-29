import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runHealthCheck } from './check.ts';

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'physalis-health-'));
  file = join(dir, 'worker.heartbeat');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function check(env: Record<string, string>): Promise<{ code: number; messages: string[] }> {
  const messages: string[] = [];
  const code = await runHealthCheck(env, (message) => {
    messages.push(message);
  });
  return { code, messages };
}

describe('[worker:heartbeat] health command', () => {
  it('[worker:heartbeat] exits with 0 if the heartbeat is at most 3 intervals old, and with 1 if it is older or missing', async () => {
    const env = { WORKER_HEARTBEAT_FILE: file, WORKER_HEARTBEAT_SECONDS: '10' };

    expect(await check(env)).toEqual({ code: 1, messages: ['the worker heartbeat is stale or missing'] });
    await writeFile(file, new Date().toISOString());
    expect(await check(env)).toEqual({ code: 0, messages: [] });
    const old = new Date(Date.now() - 31_000);
    await utimes(file, old, old);
    expect((await check(env)).code).toBe(1);
    const withinTolerance = new Date(Date.now() - 25_000);
    await utimes(file, withinTolerance, withinTolerance);
    expect((await check(env)).code).toBe(0);
  });

  it('[worker:heartbeat] without the file in the environment or with an invalid environment, exits with 1 and states the reason without values', async () => {
    expect(await check({})).toEqual({ code: 1, messages: ['WORKER_HEARTBEAT_FILE is not set: there is no heartbeat to check'] });

    const invalid = await check({ WORKER_HEARTBEAT_FILE: 'relative/with-secret-value' });

    expect(invalid.code).toBe(1);
    expect(invalid.messages.join()).toContain('WORKER_HEARTBEAT_FILE');
    expect(invalid.messages.join()).not.toContain('value-secret');
  });
});
