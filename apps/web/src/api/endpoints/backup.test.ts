import { it, expect, describe } from 'vitest';
import { BACKUP_ERROR_CODES, BACKUP_REASONS } from '@physalis/contracts';
import { isKnownBackupErrorCode, backupErrorText, BACKUP_REASON_TEXT } from '@physalis/ui';

import { createApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { fetchBackupOverview, updateBackupDestination, requestDestinationValidation, toDestinationInput, fetchBackupFolders } from './backup';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SECRET = `wJal${globalThis.crypto.randomUUID().replaceAll('-', '')}`;

const VALIDATION = { status: 'pending', requestedAt: '2026-11-10T11:00:00.000Z', validatedAt: null, errorCode: null };
const S3_FIELDS = {
  endpoint: 'https://s3.example.test',
  region: 'us-east-1',
  bucket: 'my-bucket',
  prefix: 'physalis/',
  forcePathStyle: true,
  accessKeyId: 'AKIAEXAMPLE',
};
const S3_VIEW = { kind: 's3', ...S3_FIELDS, hasSecret: true };
const OVERVIEW = {
  evaluation: { level: 'warning', reasons: ['backup_overdue', 'destination_not_validated'] },
  lastBackup: { status: 'ok', startedAt: '2026-11-08T02:00:00.000Z', finishedAt: '2026-11-08T02:03:00.000Z', sizeBytes: 4096, destinationKind: 'folder', errorCode: null },
  lastRestoreDrill: null,
  destination: S3_VIEW,
  validation: VALIDATION,
  serviceActive: true,
};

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
  it('[web-api:backup] the overview is read from the workspace route and checked by the contract schema, without the secret', async () => {
    const { api, seen } = recorder(() => json(OVERVIEW));

    const overview = await fetchBackupOverview(api, WS);

    expect(seen.map((request) => [request.method, request.url])).toEqual([['GET', `/api/workspaces/${WS}/backup`]]);
    expect(overview.evaluation).toEqual({ level: 'warning', reasons: ['backup_overdue', 'destination_not_validated'] });
    expect(overview.destination).toEqual(S3_VIEW);
    expect(overview.lastBackup?.sizeBytes).toBe(4096);
    expect(JSON.stringify(overview)).not.toContain('secret');
  });

  it('[web-api:backup] a response outside the contract (the secret in the destination, an invented level) is refused and does not reach the screens', async () => {
    const leaky = recorder(() => json({ ...OVERVIEW, destination: { ...S3_VIEW, secretAccessKey: SECRET } }));
    const invented = recorder(() => json({ ...OVERVIEW, evaluation: { level: 'critical', reasons: [] } }));

    for (const { api } of [leaky, invented]) {
      const error = await rejectionOf(fetchBackupOverview(api, WS));
      expect(isApiError(error) && error.kind).toBe('invalid-response');
    }
  });

  it('[web-api:backup] switching to S3 is a PUT with the idempotency key and the secret in the body, and returns the destination and the validation without the secret', async () => {
    const { api, seen } = recorder(() => json({ destination: S3_VIEW, validation: VALIDATION }));

    const response = await updateBackupDestination(api, WS, { ...S3_FIELDS, kind: 's3', secretAccessKey: SECRET });

    expect(seen).toEqual([
      { url: `/api/workspaces/${WS}/backup/destination`, method: 'PUT', body: { ...S3_FIELDS, kind: 's3', secretAccessKey: SECRET }, key: 'generated-key' },
    ]);
    expect(response).toEqual({ destination: S3_VIEW, validation: VALIDATION });
    expect(JSON.stringify(response)).not.toContain(SECRET);
  });

  it('[web-api:backup] switching to the folder and switching S3 without a new secret do not carry secretAccessKey', async () => {
    const { api, seen } = recorder(() => json({ destination: { kind: 'folder', path: '', rootLabel: null }, validation: VALIDATION }));

    await updateBackupDestination(api, WS, { kind: 'folder' });
    await updateBackupDestination(api, WS, { ...S3_FIELDS, kind: 's3' });

    expect(seen.map((request) => request.body)).toEqual([{ kind: 'folder' }, { ...S3_FIELDS, kind: 's3' }]);
    expect(JSON.stringify(seen)).not.toContain('secretAccessKey');
  });

  it('[web-api:backup] repeating the switch (the response was lost) uses the same idempotency key in the new attempts', async () => {
    let calls = 0;
    const { api, seen } = recorder(() => {
      calls += 1;
      return calls === 1 ? new Response('', { status: 502 }) : json({ destination: { kind: 'folder', path: '', rootLabel: null }, validation: VALIDATION });
    });

    await updateBackupDestination(api, WS, { kind: 'folder' });

    expect(seen.map((request) => [request.method, request.key])).toEqual([
      ['PUT', 'generated-key'],
      ['PUT', 'generated-key'],
    ]);
  });

  it('[web-api:backup] the validation request is a POST with no body, with Idempotency-Key like the other writes, and returns the pending validation', async () => {
    const { api, seen } = recorder(() => json({ validation: VALIDATION }));

    const response = await requestDestinationValidation(api, WS);

    expect(seen).toEqual([{ url: `/api/workspaces/${WS}/backup/destination/validation`, method: 'POST', body: undefined, key: 'generated-key' }]);
    expect(response).toEqual({ validation: VALIDATION });
  });

  it('[web-api:backup] without the backup service key, the API answers 409 and the typed error carries the reason backup_service_unavailable', async () => {
    const { api } = recorder(() => errorBody(409, { code: 'conflict', details: { reason: 'backup_service_unavailable' } }));

    const error = await rejectionOf(updateBackupDestination(api, WS, { kind: 'folder' }));

    expect(isApiError(error) && { kind: error.kind, status: error.status, reason: error.reason }).toEqual({
      kind: 'conflict',
      status: 409,
      reason: 'backup_service_unavailable',
    });
  });

  it('[web-api:backup] the required secret arrives as 422 with the secretAccessKey field and the required code, and the error does not repeat the secret', async () => {
    const { api } = recorder(() => errorBody(422, { code: 'validation', details: { issues: [{ path: ['secretAccessKey'], code: 'required' }] } }));

    const error = await rejectionOf(updateBackupDestination(api, WS, { ...S3_FIELDS, kind: 's3' }));

    expect(isApiError(error) && { kind: error.kind, issues: error.issues }).toEqual({
      kind: 'validation',
      issues: [{ path: ['secretAccessKey'], code: 'required' }],
    });
    expect(JSON.stringify(error)).not.toContain(SECRET);
  });

  it('[web-api:backup] the workspace token goes encoded in the path: nothing that comes from the app URL changes the route', async () => {
    const { api, seen } = recorder(() => json(OVERVIEW));

    await fetchBackupOverview(api, 'a/b?c');

    expect(seen[0]?.url).toBe('/api/workspaces/a%2Fb%3Fc/backup');
  });

  it('[web-api:backup] the switch body carries the secret only when the person typed one, and the folder carries no S3 field at all', () => {
    const fields = { ...S3_FIELDS, kind: 's3' as const };

    expect(toDestinationInput({ kind: 'folder', path: '' })).toEqual({ kind: 'folder', path: '' });
    expect(toDestinationInput({ kind: 'folder', path: 'Google Drive/Physalis' })).toEqual({ kind: 'folder', path: 'Google Drive/Physalis' });
    expect(toDestinationInput({ ...fields, secretAccessKey: null })).toEqual(fields);
    expect('secretAccessKey' in toDestinationInput({ ...fields, secretAccessKey: null })).toBe(false);
    expect(toDestinationInput({ ...fields, secretAccessKey: SECRET })).toEqual({ ...fields, secretAccessKey: SECRET });
  });

  it('[web-api:backup] each error code and each warning reason of the contract has its own sentence, and a new API code falls back to the generic sentence with the code', () => {
    for (const code of BACKUP_ERROR_CODES) {
      expect(isKnownBackupErrorCode(code), code).toBe(true);
      expect(backupErrorText(code), code).not.toContain('Code:');
    }
    for (const reason of BACKUP_REASONS) expect(BACKUP_REASON_TEXT[reason], reason).toMatch(/\.$/);
    expect(Object.keys(BACKUP_REASON_TEXT).sort()).toEqual([...BACKUP_REASONS].sort());
    expect(backupErrorText('new_api_code')).toBe("Couldn't finish. Code: new_api_code");
  });
  describe('folder browser', () => {
    const LISTING = {
      path: 'Google Drive',
      parent: '',
      entries: [
        { name: 'Physalis', path: 'Google Drive/Physalis' },
        { name: 'Photos', path: 'Google Drive/Photos' },
      ],
      truncated: false,
    };
    const folderIssue = (code: string) => ({ details: { issues: [{ path: ['query', 'path'], code }] } });

    it('[web-api:backup-folders-client] GET /folders carries the path encoded in the query (the root goes without it) and returns the validated listing', async () => {
      const { api, seen } = recorder(() => json(LISTING));

      const listing = await fetchBackupFolders(api, WS, 'Google Drive/My & Backup');
      await fetchBackupFolders(api, WS, '');

      expect(listing).toEqual(LISTING);
      expect(seen.map((request) => [request.method, request.url, request.key])).toEqual([
        ['GET', `/api/workspaces/${WS}/backup/folders?path=Google+Drive%2FMy+%26+Backup`, null],
        ['GET', `/api/workspaces/${WS}/backup/folders`, null],
      ]);
    });

    it('[web-api:backup-folders-client] the 503 folder_browser_unavailable becomes "no root" (null), with no error and no retry; another 503 stays an error', async () => {
      const noRoot = recorder(() => errorBody(503, { code: 'unavailable', ...folderIssue('folder_browser_unavailable') }));
      expect(await fetchBackupFolders(noRoot.api, WS, '')).toBeNull();
      expect(noRoot.seen).toHaveLength(1);

      const down = recorder(() => errorBody(503, { code: 'unavailable' }));
      const error = await rejectionOf(fetchBackupFolders(down.api, WS, ''));
      expect(isApiError(error) && { kind: error.kind, status: error.status }).toEqual({ kind: 'unavailable', status: 503 });
    });

    it('[web-api:backup-folders-client] a listing outside the contract (path with ..) does not reach the screen', async () => {
      const { api } = recorder(() => json({ ...LISTING, path: '../outside' }));

      const error = await rejectionOf(fetchBackupFolders(api, WS, ''));

      expect(isApiError(error) && error.kind).toBe('invalid-response');
    });
});
});
