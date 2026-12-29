import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError, isApiError } from '../core/errors';
import { fetchBackupFolders } from '../endpoints/backup';
import { backupSaveFailureOf, backupFolderFailureOf } from './backup';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SECRET = `wJal${globalThis.crypto.randomUUID().replaceAll('-', '')}`;

interface Seen {
  url: string;
  method: string;
  body: unknown;
  key: string | null;
}

function recorder(response: () => Response) {
  const seen: Seen[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    createKey: () => 'generated-key',
    fetch: (input, init) => {
      seen.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
      return Promise.resolve(response());
    },
  });
  return { api, seen };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function errorBody(status: number, error: Record<string, unknown>) {
  return json({ error: { message: 'Server text.', traceId: '4bf92f3577b34da6a3ce929d0e0e4736', ...error } }, status);
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the call should have been refused');
}

describe('[web-api:backup] backup', () => {

  it('[web-api:backup] the failure of the change says whether it was the backup service unavailable, the refused fields or something else, without repeating the secret', () => {
    const conflict = (reason: 'backup_service_unavailable' | 'revision') => new ApiError({ kind: 'conflict', status: 409, traceId: 't1', reason });
    const invalid = (issues: { path: (string | number)[]; code: string }[]) => new ApiError({ kind: 'validation', status: 422, traceId: 't2', issues });

    expect(backupSaveFailureOf(conflict('backup_service_unavailable'))).toEqual({ reason: 'service-unavailable' });
    expect(backupSaveFailureOf(conflict('revision'))).toEqual({ reason: 'failed', traceId: 't1' });
    expect(
      backupSaveFailureOf(
        invalid([
          { path: ['secretAccessKey'], code: 'required' },
          { path: ['bucket'], code: 'invalid_format' },
          { path: ['kind'], code: 'invalid_value' },
        ]),
      ),
    ).toEqual({
      reason: 'invalid',
      issues: [
        { field: 'secretAccessKey', code: 'required' },
        { field: 'bucket', code: 'invalid_format' },
      ],
    });
    expect(backupSaveFailureOf(invalid([{ path: ['kind'], code: 'invalid_value' }]))).toEqual({ reason: 'failed', traceId: 't2' });
    expect(backupSaveFailureOf(new ApiError({ kind: 'not-found', status: 404, traceId: null }))).toEqual({ reason: 'not-found' });
    expect(backupSaveFailureOf(new TypeError('failure'))).toEqual({ reason: 'failed', traceId: null });
    expect(JSON.stringify(backupSaveFailureOf(invalid([{ path: ['secretAccessKey'], code: 'required' }])))).not.toContain(SECRET);
  });
  describe('folder browser', () => {
    const folderIssue = (code: string) => ({ details: { issues: [{ path: ['query', 'path'], code }] } });

    it('[web-api:backup-folders-client] the 404 folder_not_found arrives typed and is told apart from the workspace’s 404; the 409 folder_unreadable too; the 401 stays a session error', async () => {
      const missing = recorder(() => errorBody(404, { code: 'not_found', ...folderIssue('folder_not_found') }));
      const missingError = await rejectionOf(fetchBackupFolders(missing.api, WS, 'Deleted one'));
      expect(isApiError(missingError) && { kind: missingError.kind, status: missingError.status, code: missingError.issues[0]?.code }).toEqual({
        kind: 'not-found',
        status: 404,
        code: 'folder_not_found',
      });
      expect(backupFolderFailureOf(missingError)).toEqual({ reason: 'not-found' });

      const workspace = recorder(() => errorBody(404, { code: 'not_found', details: { resource: 'workspace' } }));
      expect(backupFolderFailureOf(await rejectionOf(fetchBackupFolders(workspace.api, WS, '')))).toEqual({ reason: 'failed', traceId: '4bf92f3577b34da6a3ce929d0e0e4736' });

      const unreadable = recorder(() => errorBody(409, { code: 'conflict', ...folderIssue('folder_unreadable') }));
      expect(backupFolderFailureOf(await rejectionOf(fetchBackupFolders(unreadable.api, WS, 'Closed one')))).toEqual({ reason: 'unreadable' });

      const anonymous = recorder(() => errorBody(401, { code: 'unauthenticated' }));
      const unauthenticated = await rejectionOf(fetchBackupFolders(anonymous.api, WS, ''));
      expect(isApiError(unauthenticated) && unauthenticated.kind).toBe('unauthenticated');
      expect(backupFolderFailureOf(new TypeError('failure'))).toEqual({ reason: 'failed', traceId: null });
    });

    it('[web-api:backup-folders-client] the change’s 422 not_a_folder becomes the path’s own refusal; another 422 in the body stays a failure', () => {
      const invalid = (issues: { path: (string | number)[]; code: string }[]) => new ApiError({ kind: 'validation', status: 422, traceId: 't3', issues });

      expect(backupSaveFailureOf(invalid([{ path: ['body', 'path'], code: 'not_a_folder' }]))).toEqual({ reason: 'not-a-folder' });
      expect(backupSaveFailureOf(invalid([{ path: ['body', 'path'], code: 'too_big' }]))).toEqual({ reason: 'failed', traceId: 't3' });
    });
});
});
