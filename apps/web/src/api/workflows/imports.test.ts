import { it, expect, describe } from 'vitest';
import { GetLatestImportOutput } from '@physalis/contracts';

import type { RetryRequestResult } from '../endpoints/imports';
import { retryAndWait, RETRY_POLL_MS, RETRY_TIMEOUT_MS, IMPORT_POLL_MS, importRefetchMs, IMPORT_POLL, type RetryDeps } from './imports';

const IMPORT = '00000000-0000-4000-8000-0000000000f1';
const SESSION = '00000000-0000-4000-8000-0000000000f2';
const AGENT = '00000000-0000-4000-8000-0000000000f3';
const N1 = '00000000-0000-4000-8000-000000000e01';
const N2 = '00000000-0000-4000-8000-000000000e02';
const N3 = '00000000-0000-4000-8000-000000000e03';
const N4 = '00000000-0000-4000-8000-000000000e04';
const SPACE = '00000000-0000-4000-8000-0000000000a1';

const note = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  title: `Note ${id.slice(-2)}`,
  vaultPath: `Folder/${id.slice(-2)}.md`,
  kind: 'doc',
  status: 'imported',
  targetRef: 'DOC-1',
  location: { kind: 'space', id: SPACE },
  tags: [],
  unresolvedLinkCount: 0,
  errorCode: null,
  attempts: 0,
  ...overrides,
});

const failedNote = (id: string, overrides: Record<string, unknown> = {}) =>
  note(id, { status: 'failed', targetRef: null, location: null, errorCode: 'doc_too_large', ...overrides });

function output(notes: Record<string, unknown>[], overrides: Record<string, unknown> = {}, links: Record<string, unknown>[] = []) {
  return GetLatestImportOutput.parse({
    job: {
      id: IMPORT,
      vault: 'Vault',
      sessionId: SESSION,
      sessionName: 'Obsidian import',
      agent: { id: AGENT, name: 'Claude Code' },
      startedAt: '2026-11-19T12:00:00.000Z',
      finishedAt: null,
      total: notes.length,
      notes,
      unresolvedLinks: links,
      ...overrides,
    },
  });
}

describe('[web-api:import-retry] the request and the wait for the worker', () => {

  function world(states: ReturnType<typeof output>[], request: RetryRequestResult = { ok: true, queued: 1 }) {
    let clock = 0;
    let reads = 0;
    const waits: number[] = [];
    const requests: { importId: string; noteId: string | null }[] = [];
    const deps: RetryDeps = {
      request: (target) => {
        requests.push(target);
        return Promise.resolve(request);
      },
      reread: () => Promise.resolve(states[Math.min(reads++, states.length - 1)] ?? { job: null }),
      wait: (ms) => {
        waits.push(ms);
        clock += ms;
        return Promise.resolve();
      },
      now: () => clock,
    };
    return { deps, waits, requests, reads: () => reads };
  }

  it('[web-api:import-retry] the note that goes in: it asks, waits for the worker (attempts goes up and it becomes imported) and returns the note as imported', async () => {
    const before = output([failedNote(N1, { attempts: 1 })]);
    const processing = output([failedNote(N1, { attempts: 1 })]);
    const done = output([note(N1, { attempts: 2 })]);
    const w = world([before, before, processing, done]);

    const result = await retryAndWait(w.deps, N1);

    expect(result).toEqual({ imported: [N1], asked: 1 });
    expect(w.requests).toEqual([{ importId: IMPORT, noteId: N1 }]);
    expect(w.waits).toEqual([RETRY_POLL_MS, RETRY_POLL_MS]);
  });

  it('[web-api:import-retry] the note that stays failed: attempts goes up and it stays failed, so it returns without it among the imported', async () => {
    const w = world([output([failedNote(N1, { attempts: 0 })]), output([failedNote(N1, { attempts: 0 })]), output([failedNote(N1, { attempts: 1 })])]);

    const result = await retryAndWait(w.deps, N1);

    expect(result).toEqual({ imported: [], asked: 1 });
    expect(w.waits).toEqual([RETRY_POLL_MS]);
  });

  it('[web-api:import-retry] the deadline exceeded (worker stopped) returns the note as not imported, after waiting 30 s on the fake clock', async () => {
    const stuck = output([failedNote(N1, { attempts: 0 })]);
    const w = world([stuck]);

    const result = await retryAndWait(w.deps, N1);

    expect(result).toEqual({ imported: [], asked: 1 });
    expect(w.waits.reduce((sum, ms) => sum + ms, 0)).toBe(RETRY_TIMEOUT_MS);
    expect(w.waits).toHaveLength(RETRY_TIMEOUT_MS / RETRY_POLL_MS);
  });

  it('[web-api:import-retry] all: it asks by the job and counts the ones that went in and the ones that stay failed; the imported ones and those with another status do not enter the count', async () => {
    const before = output([note(N1), failedNote(N2, { attempts: 0 }), failedNote(N3, { attempts: 2 }), failedNote(N4, { attempts: 0 })]);
    const after = output([note(N1), note(N2, { attempts: 1 }), failedNote(N3, { attempts: 3 }), failedNote(N4, { attempts: 1 })]);
    const w = world([before, before, after]);

    const result = await retryAndWait(w.deps, null);

    expect(result).toEqual({ imported: [N2], asked: 3 });
    expect(w.requests).toEqual([{ importId: IMPORT, noteId: null }]);
  });

  it('[web-api:import-retry] the wait has the default values (1 s and 30 s) and accepts others from the test', async () => {
    expect([RETRY_POLL_MS, RETRY_TIMEOUT_MS]).toEqual([1000, 30_000]);
    const stuck = output([failedNote(N1)]);
    const w = world([stuck]);

    await retryAndWait({ ...w.deps, pollMs: 10, timeoutMs: 35 }, N1);

    expect(w.waits).toEqual([10, 10, 10, 10]);
  });

  it('[web-api:import-retry] a note that disappears from the reread counts as processed, not imported', async () => {
    const w = world([output([failedNote(N1)]), output([failedNote(N1)]), output([note(N2)])]);
    expect(await retryAndWait(w.deps, N1)).toEqual({ imported: [], asked: 1 });
    const empty = world([output([failedNote(N1)]), output([failedNote(N1)]), { job: null }]);
    expect(await retryAndWait(empty.deps, null)).toEqual({ imported: [], asked: 1 });
  });

  it('[web-api:import-retry] with no import, no failed note or a refused request, it waits for nothing: returns null or none requested', async () => {
    const none = world([{ job: null }]);
    expect(await retryAndWait(none.deps, null)).toBeNull();
    expect(none.requests).toEqual([]);

    const nothingFailed = world([output([note(N1)])]);
    expect(await retryAndWait(nothingFailed.deps, null)).toEqual({ imported: [], asked: 0 });
    expect(await retryAndWait(nothingFailed.deps, N1)).toEqual({ imported: [], asked: 0 });
    expect(nothingFailed.requests).toEqual([]);

    for (const refusal of [{ ok: false, reason: 'not-found' }, { ok: false, reason: 'failed', traceId: null }] as const) {
      const refused = world([output([failedNote(N1)])], refusal);
      expect(await retryAndWait(refused.deps, N1)).toBeNull();
      expect(refused.waits).toEqual([]);
      expect(refused.reads()).toBe(1);
    }
  });
});

describe('[web-api:import-wired-to-api] the import is connected to the backend', () => {
  it('[web-api:import-wired-to-api] the read renews every 5 s only while the job has not finished; without a job, with the job closed or without data, it does not', () => {
    expect(IMPORT_POLL_MS).toBe(5000);
    expect(importRefetchMs(output([note(N1)]))).toBe(5000);
    expect(importRefetchMs(output([note(N1)], { finishedAt: '2026-11-19T12:05:00.000Z' }))).toBe(false);
    expect(importRefetchMs({ job: null })).toBe(false);
    expect(importRefetchMs(undefined)).toBe(false);
  });

  it('[web-api:import-wired-to-api] the reread stops in the background, comes back with focus and does not take the person to the unavailable-server screen', () => {
    expect(IMPORT_POLL).toEqual({ refetchIntervalInBackground: false, refetchOnWindowFocus: true, meta: { routeOnError: false } });
  });
});
