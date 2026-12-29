import { it, expect, describe, afterEach, vi } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { queryKeys, keysAffectedByAttachmentWrite } from '../query-keys/index';
import { fetchAttachments, linkAttachment, unlinkAttachment, discardFile, removeAttachmentOutcome } from './attachments';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '7c9e6679-7425-40de-944b-e07fc1f90ae8';
const TASK = '00000000-0000-4000-8000-000000000101';
const DOC = '00000000-0000-4000-8000-000000000102';
const FILE = '00000000-0000-4000-8000-000000000701';
const ATTACHMENT = '00000000-0000-4000-8000-000000000702';
const ME = '00000000-0000-4000-8000-0000000000f1';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function recordingClient(...replies: Response[]) {
  const calls: Call[] = [];
  let keys = 0;
  const api = createApiClient({
    createKey: () => `key-${String((keys += 1))}`,
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the promise did not fail');
}

function apiAttachment(overrides: Record<string, unknown> = {}, fileOverrides: Record<string, unknown> = {}) {
  return {
    id: ATTACHMENT,
    ownerId: TASK,
    file: { id: FILE, ref: 'FILE-1', name: 'contract.pdf', mimeType: 'application/pdf', sizeBytes: 2048, ...fileOverrides },
    author: { id: ME, kind: 'user', name: 'John Doe' },
    createdAt: '2026-11-18T15:00:00.000Z',
    ...overrides,
  };
}

describe('[web-api:attachments] attachments client', () => {
  it('[web-api:attachments] reads the owner attachments by id, in order, without following a cursor', async () => {
    const { api, calls } = recordingClient(json(200, { items: [apiAttachment(), apiAttachment({ id: '00000000-0000-4000-8000-000000000703' })] }));

    const all = await fetchAttachments(api, WS, TASK);

    expect(all.map((item) => item.id)).toEqual([ATTACHMENT, '00000000-0000-4000-8000-000000000703']);
    expect(calls).toEqual([{ method: 'GET', url: `/api/workspaces/${WS}/items/${TASK}/attachments`, body: undefined, key: null }]);
  });

  it('[web-api:attachments] attaches with the fileId and the idempotency key, and returns the saved attachment', async () => {
    const { api, calls } = recordingClient(json(201, apiAttachment({ ownerId: DOC })));

    const linked = await linkAttachment(api, WS, DOC, FILE);

    expect(linked.ownerId).toBe(DOC);
    expect(calls).toEqual([{ method: 'POST', url: `/api/workspaces/${WS}/items/${DOC}/attachments`, body: { fileId: FILE }, key: 'key-1' }]);
  });

  it('[web-api:attachments] detaches and discards with a key, each one through its own route', async () => {
    const { api, calls } = recordingClient(json(200, { id: ATTACHMENT }), json(200, { id: FILE }));

    await unlinkAttachment(api, WS, TASK, ATTACHMENT);
    await discardFile(api, WS, FILE);

    expect(calls).toEqual([
      { method: 'DELETE', url: `/api/workspaces/${WS}/items/${TASK}/attachments/${ATTACHMENT}`, body: undefined, key: 'key-1' },
      { method: 'DELETE', url: `/api/workspaces/${WS}/files/${FILE}`, body: undefined, key: 'key-2' },
    ]);
  });

  it('[web-api:attachments] the API errors arrive typed: 404 for the attachment and the 503 of the storage with the code', async () => {
    const notFound = recordingClient(json(404, { error: { code: 'not_found', message: 'x', traceId: TRACE, details: { resource: 'attachment' } } }));
    const unavailable = recordingClient(json(503, { error: { code: 'storage_unavailable', message: 'x', traceId: TRACE } }));

    expect(await rejectionOf(unlinkAttachment(notFound.api, WS, TASK, ATTACHMENT))).toMatchObject({ kind: 'not-found', resource: 'attachment' });
    const error = await rejectionOf(fetchAttachments(unavailable.api, WS, TASK));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'unavailable', code: 'storage_unavailable', traceId: TRACE });
  });

  it('[web-api:attachments] a response outside the contract does not reach the screens', async () => {
    const { api } = recordingClient(json(200, { items: [{ ...apiAttachment(), file: { id: 'x' } }] }));

    expect(await rejectionOf(fetchAttachments(api, WS, TASK))).toMatchObject({ kind: 'invalid-response' });
  });

  it('[web-api:owner-attachment-list] removeAttachmentOutcome: detached is ok; a link that no longer exists counts as done; another failure becomes the failure result with the traceId', async () => {
    const done = recordingClient(json(200, { id: ATTACHMENT }));
    const gone = recordingClient(json(404, { error: { code: 'not_found', message: 'x', traceId: TRACE, details: { resource: 'attachment' } } }));
    const broken = recordingClient(json(409, { error: { code: 'conflict', message: 'x', traceId: TRACE, details: { reason: 'idempotency' } } }));
    const offline = createApiClient({ wait: () => Promise.resolve(), fetch: () => Promise.reject(new Error('no network')) });

    expect(await removeAttachmentOutcome(done.api, WS, TASK, ATTACHMENT)).toEqual({ ok: true });
    expect(done.calls).toEqual([{ method: 'DELETE', url: `/api/workspaces/${WS}/items/${TASK}/attachments/${ATTACHMENT}`, body: undefined, key: 'key-1' }]);
    expect(await removeAttachmentOutcome(gone.api, WS, TASK, ATTACHMENT)).toEqual({ ok: true });
    expect(await removeAttachmentOutcome(broken.api, WS, TASK, ATTACHMENT)).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await removeAttachmentOutcome(offline, WS, TASK, ATTACHMENT)).toEqual({ ok: false, reason: 'failed', traceId: null });
  });

  it('[web-api:attachments] the query key changes with the owner and the workspace, and the write invalidates only the attachments and, on the task, the activity', () => {
    expect(queryKeys.attachments(WS, TASK)).toEqual(['workspace', WS, 'attachments', TASK]);
    expect(queryKeys.attachments(WS, TASK)).not.toEqual(queryKeys.attachments(WS, DOC));
    expect(queryKeys.attachments(WS, TASK)).not.toEqual(queryKeys.attachments(OTHER_WS, TASK));
    expect(keysAffectedByAttachmentWrite(WS, TASK, 'TASK-7')).toEqual([queryKeys.attachments(WS, TASK), queryKeys.activity(WS, 'TASK-7')]);
    expect(keysAffectedByAttachmentWrite(WS, DOC, null)).toEqual([queryKeys.attachments(WS, DOC)]);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
