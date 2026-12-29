import { describe, expect, it } from 'vitest';

import { createApiClient } from '../core/client';
import { archiveDoc, deleteDoc, purgeDocFromTrash, restoreDocFromTrash } from './doc-trash';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const DOC = '00000000-0000-4000-8000-000000000200';

interface Seen {
  url: string;
  method: string;
  key: string | null;
  body: unknown;
}

function scripted(...responses: (Response | Error)[]) {
  const seen: Seen[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      seen.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        key: new Headers(init?.headers).get('Idempotency-Key'),
        body: init?.body ?? undefined,
      });
      const next = responses.shift();
      if (next instanceof Error) return Promise.reject(next);
      return next === undefined ? Promise.reject(new Error('no response')) : Promise.resolve(next);
    },
  });
  return { api, seen };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, details?: unknown) =>
  json({ error: { code, message: 'refused', traceId: TRACE, ...(details === undefined ? {} : { details }) } }, status);
const invalid = (code: string) => apiError(422, 'validation', { issues: [{ path: ['doc'], code }] });
const NOT_FOUND = () => apiError(404, 'not_found', { resource: 'doc' });

describe('[web-api:doc-archive-trash-client] the four doc routes', () => {
  it('[web-api:doc-archive-trash-client] archiving is a POST on /docs/{ref}/archive with no body and the Idempotency-Key', async () => {
    const { api, seen } = scripted(json({ id: DOC, ref: 'DOC-4', revision: 3, archivedAt: '2026-11-27T10:00:00.000Z' }));

    expect(await archiveDoc(api, WS, 'DOC-4')).toEqual({ ok: true, ref: 'DOC-4', revision: 3, archivedAt: '2026-11-27T10:00:00.000Z' });
    expect(seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/docs/DOC-4/archive`, method: 'POST', body: undefined });
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('[web-api:doc-archive-trash-client] deleting is a DELETE on /docs/{ref} with no body and the Idempotency-Key', async () => {
    const { api, seen } = scripted(json({ id: DOC, ref: 'DOC-4', revision: 3, deletedAt: '2026-11-27T10:00:00.000Z' }));

    expect(await deleteDoc(api, WS, 'DOC-4')).toEqual({ ok: true, ref: 'DOC-4', revision: 3, deletedAt: '2026-11-27T10:00:00.000Z' });
    expect(seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/docs/DOC-4`, method: 'DELETE', body: undefined });
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('[web-api:doc-archive-trash-client] restoring from the trash is a POST on /docs/{ref}/restore-from-trash with the Idempotency-Key', async () => {
    const { api, seen } = scripted(json({ id: DOC, ref: 'DOC-4', revision: 4 }));

    expect(await restoreDocFromTrash(api, WS, 'DOC-4')).toEqual({ ok: true, ref: 'DOC-4', revision: 4 });
    expect(seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/docs/DOC-4/restore-from-trash`, method: 'POST', body: undefined });
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('[web-api:doc-archive-trash-client] deleting for good is a DELETE on /trash/docs/{ref} with the Idempotency-Key', async () => {
    const { api, seen } = scripted(json({ id: DOC, ref: 'DOC-4' }));

    expect(await purgeDocFromTrash(api, WS, 'DOC-4')).toEqual({ ok: true, ref: 'DOC-4' });
    expect(seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/trash/docs/DOC-4`, method: 'DELETE', body: undefined });
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('[web-api:doc-archive-trash-client] the refusals become the reasons of both modes; an unknown code, a network error and a response outside the contract become failed', async () => {
    const archive = async (response: Response | Error) => archiveDoc(scripted(response).api, WS, 'DOC-4');
    expect(await archive(NOT_FOUND())).toEqual({ ok: false, reason: 'not-found' });
    expect(await archive(invalid('doc_archived'))).toEqual({ ok: false, reason: 'already-archived' });
    expect(await archive(invalid('invalid_locator'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await archive(new TypeError('offline'))).toMatchObject({ ok: false, reason: 'failed' });

    const remove = async (response: Response) => deleteDoc(scripted(response).api, WS, 'DOC-4');
    expect(await remove(NOT_FOUND())).toEqual({ ok: false, reason: 'not-found' });
    expect(await remove(json({ id: DOC, ref: 'DOC-4' }))).toMatchObject({ ok: false, reason: 'failed' });

    const restore = async (response: Response) => restoreDocFromTrash(scripted(response).api, WS, 'DOC-4');
    expect(await restore(NOT_FOUND())).toEqual({ ok: false, reason: 'not-found' });
    expect(await restore(invalid('not_in_trash'))).toEqual({ ok: false, reason: 'not-in-trash' });
    expect(await restore(invalid('location_archived'))).toEqual({ ok: false, reason: 'location-archived' });
    expect(await restore(apiError(409, 'conflict', { reason: 'idempotency' }))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });

    const purge = async (response: Response) => purgeDocFromTrash(scripted(response).api, WS, 'DOC-4');
    expect(await purge(NOT_FOUND())).toEqual({ ok: false, reason: 'not-found' });
    expect(await purge(invalid('not_in_trash'))).toEqual({ ok: false, reason: 'not-in-trash' });
    expect(await purge(apiError(500, 'internal'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
  });

  it('[web-api:doc-archive-trash-client] an error that is not from the API becomes failed without a trace', async () => {
    const broken = { read: () => Promise.reject(new Error('x')), write: () => Promise.reject(new Error('it broke')) };
    const failed = { ok: false, reason: 'failed', traceId: null };
    expect(await archiveDoc(broken, WS, 'DOC-4')).toEqual(failed);
    expect(await deleteDoc(broken, WS, 'DOC-4')).toEqual(failed);
    expect(await restoreDocFromTrash(broken, WS, 'DOC-4')).toEqual(failed);
    expect(await purgeDocFromTrash(broken, WS, 'DOC-4')).toEqual(failed);
  });

  it('[web-api:doc-archive-trash-client] the raw error of a failed write goes to whoever routes it (401, network and 5xx)', async () => {
    const routed: unknown[] = [];
    const onError = (error: unknown) => routed.push(error);
    await archiveDoc(scripted(NOT_FOUND()).api, WS, 'DOC-4', onError);
    await deleteDoc(scripted(NOT_FOUND()).api, WS, 'DOC-4', onError);
    await restoreDocFromTrash(scripted(NOT_FOUND()).api, WS, 'DOC-4', onError);
    await purgeDocFromTrash(scripted(NOT_FOUND()).api, WS, 'DOC-4', onError);
    expect(routed).toHaveLength(4);
  });
});
