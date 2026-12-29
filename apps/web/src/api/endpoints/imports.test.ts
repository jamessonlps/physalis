import { it, expect, describe } from 'vitest';
import { GetLatestImportOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { fetchLatestImport, requestNoteRetry, requestFailedRetry } from './imports';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const IMPORT = '00000000-0000-4000-8000-0000000000f1';
const SESSION = '00000000-0000-4000-8000-0000000000f2';
const AGENT = '00000000-0000-4000-8000-0000000000f3';
const N1 = '00000000-0000-4000-8000-000000000e01';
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

interface Call {
  method: string;
  url: string;
  key: string | null;
  body: string | null;
}

function recordingClient(...replies: Response[]) {
  const calls: Call[] = [];
  const api = createApiClient({
    createKey: () => 'call-key',
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        key: new Headers(init?.headers).get('Idempotency-Key'),
        body: typeof init?.body === 'string' ? init.body : null,
      });
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('[web-api:import-adapter] the Obsidian import on the API', () => {

  it('[web-api:import-adapter] the read calls the latest workspace job and checks the response by the contract, with the job null and without it', async () => {
    const { api, calls } = recordingClient(json(200, output([failedNote(N1)])), json(200, { job: null }), json(200, { job: { id: 'not a job' } }));

    const found = await fetchLatestImport(api, WS);
    const none = await fetchLatestImport(api, WS, new AbortController().signal);

    expect(found.job?.notes).toHaveLength(1);
    expect(none).toEqual({ job: null });
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ['GET', `/api/workspaces/${WS}/imports/latest`],
      ['GET', `/api/workspaces/${WS}/imports/latest`],
    ]);
    await expect(fetchLatestImport(api, WS)).rejects.toMatchObject({ kind: 'invalid-response' });
  });
});

describe('[web-api:import-retry] the request and the wait for the worker', () => {
  it('[web-api:import-retry] the request for one note and for all call the right routes, with one key per call and no body, and return how many entered the queue', async () => {
    const { api, calls } = recordingClient(json(200, { importId: IMPORT, queued: 1 }), json(200, { importId: IMPORT, queued: 4 }));

    expect(await requestNoteRetry(api, WS, N1)).toEqual({ ok: true, queued: 1 });
    expect(await requestFailedRetry(api, WS, IMPORT)).toEqual({ ok: true, queued: 4 });

    expect(calls).toEqual([
      { method: 'POST', url: `/api/workspaces/${WS}/import-notes/${N1}/retry`, key: 'call-key', body: null },
      { method: 'POST', url: `/api/workspaces/${WS}/imports/${IMPORT}/retry-failed`, key: 'call-key', body: null },
    ]);
  });

  it('[web-api:import-retry] 404 becomes not-found, another API error becomes failed with the trace, and what is not from the API becomes failed without a trace; never the server text', async () => {
    const trace = 'a'.repeat(32);
    const error = (status: number, code: string) => json(status, { error: { code, message: 'server text that must not appear', traceId: trace } });
    const { api } = recordingClient(error(404, 'not_found'), error(403, 'forbidden'), error(422, 'validation'));

    expect(await requestFailedRetry(api, WS, IMPORT)).toEqual({ ok: false, reason: 'not-found' });
    expect(await requestFailedRetry(api, WS, IMPORT)).toEqual({ ok: false, reason: 'failed', traceId: trace });
    const refused = await requestNoteRetry(api, WS, N1);
    expect(refused).toEqual({ ok: false, reason: 'failed', traceId: trace });
    expect(JSON.stringify(refused)).not.toContain('server text');
    const broken = createApiClient({ fetch: () => Promise.reject(new TypeError('network')), wait: () => Promise.resolve(), maxWriteAttempts: 1 });
    expect(await requestNoteRetry(broken, WS, N1)).toMatchObject({ ok: false, reason: 'failed' });
    const explosive = { read: () => Promise.reject(new Error('x')), write: () => Promise.reject(new Error('not from the API')) };
    expect(await requestNoteRetry(explosive, WS, N1)).toEqual({ ok: false, reason: 'failed', traceId: null });
  });
});
