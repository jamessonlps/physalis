import { BackupError } from '@physalis/backup';
import { describe, expect, it } from 'vitest';
import { API_READY_POLL_MS, API_STOP_GRACE_MS, stopApi, waitForApiReady, type ReadinessPorts } from './api-lifecycle.ts';

function readiness(answers: readonly boolean[], options: { exitAfter?: number; signal?: AbortSignal } = {}) {
  let clock = 0;
  let calls = 0;
  const sleeps: number[] = [];
  const ports: ReadinessPorts = {
    ready: () => Promise.resolve(answers[calls++] ?? false),
    exited: () => options.exitAfter !== undefined && calls >= options.exitAfter,
    now: () => clock,
    sleep: (ms) => {
      sleeps.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    signal: options.signal ?? new AbortController().signal,
  };
  return { ports, sleeps, calls: () => calls };
}

const codeOf = (error: unknown) => (error instanceof BackupError ? error.code : 'other error');

describe('waiting for the temporary API', () => {
  it('[ops:restore-temporary-api] queries /health/ready until it answers ready, with the pause between the queries', async () => {
    const { ports, sleeps, calls } = readiness([false, false, true]);

    await waitForApiReady(ports);

    expect(calls()).toBe(3);
    expect(sleeps).toEqual([API_READY_POLL_MS, API_READY_POLL_MS]);
  });

  it('[ops:restore-temporary-api] the process that exits before becoming ready gives api_start_failed', async () => {
    const { ports } = readiness([false, false, false], { exitAfter: 2 });

    expect(codeOf(await waitForApiReady(ports).catch((error: unknown) => error))).toBe('api_start_failed');
  });

  it('[ops:restore-temporary-api] not ready within the deadline, api_start_failed', async () => {
    const { ports, calls } = readiness([]);

    expect(codeOf(await waitForApiReady(ports, 1000).catch((error: unknown) => error))).toBe('api_start_failed');
    expect(calls()).toBe(1000 / API_READY_POLL_MS + 1);
  });

  it('[ops:restore-temporary-api] the cancellation propagates as is', async () => {
    const controller = new AbortController();
    controller.abort(new Error('SIGTERM'));
    const { ports } = readiness([true], { signal: controller.signal });

    await expect(waitForApiReady(ports)).rejects.toThrow('SIGTERM');
  });
});

describe('stopping the temporary API', () => {
  function fakeChild(options: { exited?: boolean; exitsOnTerm: boolean }) {
    const signals: string[] = [];
    let exit = (): void => undefined;
    const exitPromise = new Promise<void>((resolve) => {
      exit = resolve;
    });
    let graceElapsed = (): void => undefined;
    const sleeps: number[] = [];
    return {
      signals,
      sleeps,
      elapse: () => {
        graceElapsed();
      },
      ports: {
        exited: () => options.exited === true,
        exit: exitPromise,
        kill: (signal: 'SIGTERM' | 'SIGKILL') => {
          signals.push(signal);
          if (signal === 'SIGKILL' || options.exitsOnTerm) exit();
        },
        sleep: (ms: number) => {
          sleeps.push(ms);
          return new Promise<void>((resolve) => {
            graceElapsed = resolve;
          });
        },
      },
    };
  }

  it('[ops:restore-temporary-api] SIGTERM, and the API exits within the deadline: no SIGKILL', async () => {
    const child = fakeChild({ exitsOnTerm: true });

    await stopApi(child.ports);

    expect(child.signals).toEqual(['SIGTERM']);
    expect(child.sleeps).toEqual([API_STOP_GRACE_MS]);
  });

  it('[ops:restore-temporary-api] the API that does not exit within the SIGTERM deadline gets SIGKILL', async () => {
    const child = fakeChild({ exitsOnTerm: false });

    const stopping = stopApi(child.ports);
    await Promise.resolve();
    child.elapse();
    await stopping;

    expect(child.signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('[ops:restore-temporary-api] stopping the API that has already exited sends no signal', async () => {
    const child = fakeChild({ exited: true, exitsOnTerm: true });

    await stopApi(child.ports);

    expect(child.signals).toEqual([]);
  });
});
