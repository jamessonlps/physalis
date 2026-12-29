export interface Timers {
  setTimeout(callback: () => void, delayMs: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}
export type TimerHandle = ReturnType<typeof setTimeout>;

export const HEARTBEAT_INTERVAL_MS = 30_000;
export const TICK_INTERVAL_MS = 60_000;

export type LoopName = 'heartbeat' | 'tick';

export interface LoopOptions {
  readonly timers: Timers;
  heartbeat(): Promise<void>;
  tick(): Promise<void>;
  onError(loop: LoopName, error: unknown): void;
  readonly heartbeatMs?: number | undefined;
  readonly tickMs?: number | undefined;
}

export interface RunningLoops {
  stop(): Promise<void>;
}

function startChain(timers: Timers, delayMs: number, work: () => Promise<void>, onError: (error: unknown) => void) {
  let stopped = false;
  let handle: TimerHandle | undefined;
  let running: Promise<void> | undefined;
  const run = (): void => {
    running = (async () => {
      try {
        await work();
      } catch (error) {
        onError(error);
      }
      if (!stopped) handle = timers.setTimeout(run, delayMs);
    })();
  };
  run();
  return {
    stop: async (): Promise<void> => {
      stopped = true;
      if (handle !== undefined) timers.clearTimeout(handle);
      await running;
    },
  };
}

export function startLoops(options: LoopOptions): RunningLoops {
  const { timers } = options;
  const heartbeat = startChain(
    timers,
    options.heartbeatMs ?? HEARTBEAT_INTERVAL_MS,
    () => options.heartbeat(),
    (error) => {
      options.onError('heartbeat', error);
    },
  );
  const tick = startChain(
    timers,
    options.tickMs ?? TICK_INTERVAL_MS,
    () => options.tick(),
    (error) => {
      options.onError('tick', error);
    },
  );
  return {
    stop: async () => {
      await Promise.all([heartbeat.stop(), tick.stop()]);
    },
  };
}
