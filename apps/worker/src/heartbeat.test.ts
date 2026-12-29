import { mkdtemp, readdir, readFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isHeartbeatFresh, startHeartbeat } from './heartbeat.ts';
import type { Heartbeat } from './heartbeat.ts';

let dir: string;
let running: Heartbeat | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'physalis-heartbeat-'));
});

afterEach(async () => {
  await running?.stop();
  running = undefined;
  await rm(dir, { recursive: true, force: true });
});

const HOUR = 3_600_000;

async function until(condition: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error('the condition did not become true within 10 s');
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10);
    });
  }
}

async function read(file: string): Promise<string | undefined> {
  return readFile(file, 'utf8').catch(() => undefined);
}

function warnings() {
  const lines: string[] = [];
  return {
    lines,
    warn: (_fields: Record<string, unknown>, message: string) => {
      lines.push(message);
    },
  };
}

describe('[worker:heartbeat] heartbeat writing', () => {
  it('[worker:heartbeat] writes the clock instant while health returns true, and stops writing when it returns false', async () => {
    const file = join(dir, 'worker.heartbeat');
    let healthy = true;
    let clock = new Date('2026-11-12T10:00:00.000Z');
    const log = warnings();
    running = startHeartbeat({ file, intervalMs: HOUR, health: () => Promise.resolve(healthy), now: () => clock, log });

    await until(async () => (await read(file)) === '2026-11-12T10:00:00.000Z');
    clock = new Date('2026-11-12T10:00:15.000Z');
    await running.beat();
    expect(await read(file)).toBe('2026-11-12T10:00:15.000Z');
    healthy = false;
    clock = new Date('2026-11-12T10:00:30.000Z');
    await running.beat();

    expect(await read(file)).toBe('2026-11-12T10:00:15.000Z');
    expect(log.lines).toEqual([]);
  });

  it('[worker:heartbeat] on each interval the file is renewed with the clock, and no temporary file is left behind', async () => {
    const file = join(dir, 'worker.heartbeat');
    let ticks = 0;
    running = startHeartbeat({
      file,
      intervalMs: 20,
      health: () => Promise.resolve(true),
      now: () => new Date(Date.UTC(2026, 10, 12, 10, 0, ticks++)),
      log: warnings(),
    });

    await until(async () => ((await read(file)) ?? '') >= '2026-11-12T10:00:03.000Z');
    await running.stop();

    expect(await readdir(dir)).toEqual(['worker.heartbeat']);
    const stopped = await read(file);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 80);
    });
    expect(await read(file)).toBe(stopped);
  });

  it('[worker:heartbeat] a write failure becomes a fixed warning and does not bring the worker down', async () => {
    const log = warnings();
    running = startHeartbeat({ file: join(dir, 'folder-that-does-not-exist', 'worker.heartbeat'), intervalMs: HOUR, health: () => Promise.resolve(true), now: () => new Date(), log });

    await running.beat();

    expect(log.lines.length).toBeGreaterThanOrEqual(1);
    expect(new Set(log.lines)).toEqual(new Set(['failed to write the heartbeat']));
  });

  it('[worker:heartbeat] isHeartbeatFresh accepts a recent file and rejects an old or missing one', async () => {
    const file = join(dir, 'worker.heartbeat');
    running = startHeartbeat({ file, intervalMs: HOUR, health: () => Promise.resolve(true), now: () => new Date(), log: warnings() });
    await until(async () => (await read(file)) !== undefined);

    expect(await isHeartbeatFresh(file, 45_000)).toBe(true);
    const longAgo = new Date(Date.now() - 10 * 60_000);
    await utimes(file, longAgo, longAgo);
    expect(await isHeartbeatFresh(file, 45_000)).toBe(false);
    expect(await isHeartbeatFresh(file, 15 * 60_000)).toBe(true);
    expect(await isHeartbeatFresh(join(dir, 'absent'), 45_000)).toBe(false);
  });

  it('[worker:heartbeat] the age comes from the injected clock, with the limit included', async () => {
    const file = join(dir, 'worker.heartbeat');
    running = startHeartbeat({ file, intervalMs: HOUR, health: () => Promise.resolve(true), now: () => new Date(), log: warnings() });
    await until(async () => (await read(file)) !== undefined);
    const modified = new Date('2026-11-12T10:00:00.000Z');
    await utimes(file, modified, modified);

    expect(await isHeartbeatFresh(file, 45_000, () => new Date('2026-11-12T10:00:45.000Z'))).toBe(true);
    expect(await isHeartbeatFresh(file, 45_000, () => new Date('2026-11-12T10:00:45.001Z'))).toBe(false);
  });
});
