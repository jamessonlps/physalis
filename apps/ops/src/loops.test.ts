import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HEARTBEAT_INTERVAL_MS, startLoops, TICK_INTERVAL_MS, type LoopName, type Timers } from './loops.ts';

const TIMERS: Timers = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => {
    clearTimeout(handle);
  },
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe('scheduler loops', () => {
  it('[ops:independent-heartbeat] with the clock and the timers injected, the heartbeat keeps going every 30 s during a 10-minute backup', async () => {
    const backup = gate();
    let beats = 0;
    let ticks = 0;
    const loops = startLoops({
      timers: TIMERS,
      heartbeat: () => {
        beats += 1;
        return Promise.resolve();
      },
      tick: async () => {
        ticks += 1;
        await backup.opened;
      },
      onError: () => undefined,
    });
    expect([beats, ticks]).toEqual([1, 1]);

    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(HEARTBEAT_INTERVAL_MS).toBe(30_000);
    expect(beats).toBe(1 + 20);
    expect(ticks).toBe(1);
    backup.open();
    await loops.stop();
  });

  it('[ops:independent-heartbeat] the tick does not overlap itself: the next one only starts 1 minute after the previous one ends', async () => {
    const first = gate();
    const started: number[] = [];
    const loops = startLoops({
      timers: TIMERS,
      heartbeat: () => Promise.resolve(),
      tick: async () => {
        started.push(Date.now());
        if (started.length === 1) await first.opened;
      },
      onError: () => undefined,
    });
    const origin = Date.now();

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(started).toEqual([origin]);
    first.open();
    await vi.advanceTimersByTimeAsync(TICK_INTERVAL_MS - 1);
    expect(started).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(started).toEqual([origin, origin + 5 * 60_000 + TICK_INTERVAL_MS]);
    await loops.stop();
  });

  it('[ops:independent-heartbeat] an error from a loop goes to onError with the loop name, and both loops keep going', async () => {
    const errors: LoopName[] = [];
    let beats = 0;
    let ticks = 0;
    const loops = startLoops({
      timers: TIMERS,
      heartbeat: () => {
        beats += 1;
        return Promise.reject(new Error('database down'));
      },
      tick: () => {
        ticks += 1;
        return Promise.reject(new Error('database down'));
      },
      onError: (loop) => {
        errors.push(loop);
      },
      heartbeatMs: 10,
      tickMs: 20,
    });

    await vi.advanceTimersByTimeAsync(40);

    expect(errors.filter((loop) => loop === 'heartbeat')).toHaveLength(beats);
    expect(errors.filter((loop) => loop === 'tick')).toHaveLength(ticks);
    expect(beats).toBe(5);
    expect(ticks).toBe(3);
    await loops.stop();
  });

  it('[ops:independent-heartbeat] stop cancels the armed timers and waits for what is in progress: nothing runs afterwards', async () => {
    const work = gate();
    let finished = false;
    let beats = 0;
    const loops = startLoops({
      timers: TIMERS,
      heartbeat: () => {
        beats += 1;
        return Promise.resolve();
      },
      tick: async () => {
        await work.opened;
        finished = true;
      },
      onError: () => undefined,
    });
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(beats).toBe(2);

    const stopping = loops.stop();
    work.open();
    await stopping;
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(finished).toBe(true);
    expect(beats).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('[ops:independent-heartbeat] stop with the timers armed (nothing in progress) cancels the next tick', async () => {
    let ticks = 0;
    const loops = startLoops({
      timers: TIMERS,
      heartbeat: () => Promise.resolve(),
      tick: () => {
        ticks += 1;
        return Promise.resolve();
      },
      onError: () => undefined,
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(2);

    await loops.stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(ticks).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
