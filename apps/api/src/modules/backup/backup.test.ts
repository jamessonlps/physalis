import {
  BACKUP_S3_SECRET_AAD,
  BackupOverview,
  BackupOverviewState,
  ErrorResponse,
  RequestDestinationValidationResponse,
  UpdateBackupDestinationResponse,
  conflict,
  forbidden,
  validation,
  type SealedBackupDestinationInput,
} from '@physalis/contracts';
import { MasterKey, openSealedSecret, publicKeyFromMasterKey } from '@physalis/backup';
import { DomainFailure, PersistenceError, type ApiCore } from '@physalis/core';
import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, MCP_TOKEN_TEXT, ORIGIN, OTHER_WORKSPACE_ID, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}/backup`;
const DESTINATION = `${BASE}/destination`;
const VALIDATION = `${DESTINATION}/validation`;
const NOW = new Date('2026-11-10T12:00:00.000Z');
const KEY = { 'Idempotency-Key': 'backup-key-1' };

const SECRET = `wJal${randomBytes(18).toString('hex')}`;
const MASTER_KEY = MasterKey.fromBytes(randomBytes(32));
const PUBLIC_KEY = publicKeyFromMasterKey(MASTER_KEY);

const S3_BODY = {
  kind: 's3',
  endpoint: 'https://s3.example.test',
  region: 'us-east-1',
  bucket: 'my-bucket',
  prefix: 'physalis/',
  forcePathStyle: true,
  accessKeyId: 'AKIAEXAMPLE',
} as const;

const OVERVIEW = BackupOverview.parse({
  evaluation: { level: 'warning', reasons: ['backup_overdue', 'destination_not_validated'] },
  lastBackup: {
    status: 'ok',
    startedAt: '2026-11-08T02:00:00.000Z',
    finishedAt: '2026-11-08T02:03:00.000Z',
    sizeBytes: 4096,
    destinationKind: 'folder',
    errorCode: null,
  },
  lastRestoreDrill: null,
  destination: { ...S3_BODY, hasSecret: true },
  validation: { status: 'pending', requestedAt: '2026-11-10T11:00:00.000Z', validatedAt: null, errorCode: null },
  serviceActive: true,
});
const UPDATED = UpdateBackupDestinationResponse.parse({ destination: { ...S3_BODY, hasSecret: true }, validation: OVERVIEW.validation });

function create(overrides: Partial<ApiCore> = {}) {
  const getBackupOverview = vi.fn<ApiCore['getBackupOverview']>(() => Promise.resolve(OVERVIEW));
  const getBackupSealingKey = vi.fn<ApiCore['getBackupSealingKey']>(() => Promise.resolve(PUBLIC_KEY));
  const updateBackupDestination = vi.fn<ApiCore['updateBackupDestination']>(() => Promise.resolve({ response: UPDATED, replayed: false }));
  const requestDestinationValidation = vi.fn<ApiCore['requestDestinationValidation']>(() =>
    Promise.resolve({ response: { validation: OVERVIEW.validation }, replayed: false }),
  );
  const test = createTestApp({
    core: { getBackupOverview, getBackupSealingKey, updateBackupDestination, requestDestinationValidation, ...overrides },
    clock: { now: () => NOW },
  });
  return { ...test, getBackupOverview, getBackupSealingKey, updateBackupDestination, requestDestinationValidation };
}

const post: RequestInit = { method: 'POST', headers: { ...BEARER, ...KEY } };

const put = (body: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): RequestInit => ({ ...jsonInit(body, headers), method: 'PUT' });

function looksLikeOverview(value: unknown): value is BackupOverview {
  return typeof value === 'object' && value !== null;
}

function brokenOverview(overrides: Record<string, unknown>): BackupOverview {
  const candidate: unknown = { ...OVERVIEW, ...overrides };
  if (!looksLikeOverview(candidate)) throw new Error('unreachable');
  return candidate;
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

function sealedInputOf(call: Parameters<ApiCore['updateBackupDestination']> | undefined): SealedBackupDestinationInput {
  if (call === undefined) throw new Error('the core should have been called');
  return call[1];
}

describe('[api:backup-overview] GET /workspaces/{workspaceId}/backup', () => {
  it('[api:backup-overview] returns 200 with the core overview, in the contract, without cache, and calls the core with the person’s actor and the API clock', async () => {
    const { app, getBackupOverview } = create();

    const response = await app.request(BASE, { headers: BEARER });

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(BackupOverview.parse(await response.json())).toEqual(OVERVIEW);
    expect(getBackupOverview).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') }, NOW);
  });

  it('[api:backup-overview] the folder destination and the missing runs come out as the contract says; without the mounted root, rootLabel is null', async () => {
    const empty = BackupOverviewState.parse({
      evaluation: { level: 'warning', reasons: ['no_backup_yet', 'no_restore_drill_yet', 'service_stopped', 'destination_not_validated'] },
      lastBackup: null,
      lastRestoreDrill: null,
      destination: { kind: 'folder', path: 'a/b' },
      validation: { status: 'never', requestedAt: null, validatedAt: null, errorCode: null },
      serviceActive: false,
    });
    const { app } = create({ getBackupOverview: () => Promise.resolve(empty) });

    const response = await app.request(BASE, { headers: BEARER });

    expect(await response.json()).toEqual({ ...empty, destination: { kind: 'folder', path: 'a/b', rootLabel: null } });
  });

  it('[api:backup-overview] an overview outside the contract (a core bug) becomes 500 without internal detail, and the response does not leave', async () => {
    const { app, logs } = create({ getBackupOverview: () => Promise.resolve(brokenOverview({ evaluation: { level: 'critical', reasons: [] } })) });

    const response = await app.request(BASE, { headers: BEARER });

    expect(response.status).toBe(500);
    expect((await errorOf(response)).code).toBe('internal');
    expect(logs.text()).not.toContain('critical');
  });
});

describe('[api:backup-s3-destination-seals] PUT /workspaces/{workspaceId}/backup/destination', () => {
  it('[api:backup-s3-destination-seals] the core receives only the seal of the secret, which opens with the test key and the right AAD; the plain secret never reaches it', async () => {
    const { app, updateBackupDestination, getBackupSealingKey } = create();

    const response = await app.request(DESTINATION, put({ ...S3_BODY, secretAccessKey: SECRET }));

    expect(response.status).toBe(200);
    expect(UpdateBackupDestinationResponse.parse(await response.json())).toEqual(UPDATED);
    expect(getBackupSealingKey).toHaveBeenCalledTimes(1);
    expect(updateBackupDestination).toHaveBeenCalledTimes(1);
    const call = updateBackupDestination.mock.calls[0];
    const input = sealedInputOf(call);
    expect(call?.[0]).toEqual({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });
    expect(call?.slice(2)).toEqual(['backup-key-1', NOW]);
    expect(input).toMatchObject(S3_BODY);
    expect(JSON.stringify(call)).not.toContain(SECRET);
    expect('secretAccessKey' in input).toBe(false);
    if (input.kind !== 's3' || input.secretSealed === null) throw new Error('the seal should have reached the core');
    expect(input.secretSealed).toMatch(/^physalis-sealed-v1:/);
    expect(openSealedSecret(MASTER_KEY, input.secretSealed, BACKUP_S3_SECRET_AAD)).toBe(SECRET);
    expect(() => openSealedSecret(MASTER_KEY, input.secretSealed ?? '', 'backup_settings:other_field')).toThrow();
  });

  it('[api:backup-s3-destination-seals] the folder goes straight to the core, without asking for the sealing key', async () => {
    const { app, updateBackupDestination, getBackupSealingKey } = create();

    const response = await app.request(DESTINATION, put({ kind: 'folder' }));

    expect(response.status).toBe(200);
    expect(sealedInputOf(updateBackupDestination.mock.calls[0])).toEqual({ kind: 'folder', path: '' });
    expect(getBackupSealingKey).not.toHaveBeenCalled();
  });

  it('[api:backup-s3-destination-seals] the idempotent repetition returns 200 with Idempotency-Replayed: true, without cache; the first execution does not carry the header', async () => {
    const { app } = create({ updateBackupDestination: () => Promise.resolve({ response: UPDATED, replayed: true }) });
    const { app: first } = create();

    const replay = await app.request(DESTINATION, put({ ...S3_BODY, secretAccessKey: SECRET }));
    const original = await first.request(DESTINATION, put({ ...S3_BODY, secretAccessKey: SECRET }));

    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(replay.headers.get('Cache-Control')).toBe('no-store');
    expect(original.headers.get('Idempotency-Replayed')).toBeNull();
    expect(original.headers.get('Cache-Control')).toBe('no-store');
  });

  it('[api:backup-s3-destination-seals] requires Idempotency-Key and a valid body, with 422 on the field path and without repeating the value, and does not call the core', async () => {
    const { app, updateBackupDestination, getBackupSealingKey } = create();
    const bad: [string, unknown, string[]][] = [
      ['no endpoint', { ...S3_BODY, endpoint: undefined, secretAccessKey: SECRET }, ['body', 'endpoint']],
      ['endpoint with path', { ...S3_BODY, endpoint: 'https://s3.example.test/bucket', secretAccessKey: SECRET }, ['body', 'endpoint']],
      ['invalid region', { ...S3_BODY, region: 'United States', secretAccessKey: SECRET }, ['body', 'region']],
      ['unknown destination', { kind: 'ftp' }, ['body', 'kind']],
    ];

    for (const [name, body, path] of bad) {
      const response = await app.request(DESTINATION, put(body));
      expect(response.status, name).toBe(422);
      const text = JSON.stringify(await response.json());
      expect(text, name).toContain(JSON.stringify(path));
      expect(text, name).not.toContain(SECRET);
    }
    const noKey = await app.request(DESTINATION, put({ kind: 'folder' }, BEARER));
    expect(noKey.status).toBe(422);
    expect((await errorOf(noKey)).details?.issues).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(updateBackupDestination).not.toHaveBeenCalled();
    expect(getBackupSealingKey).not.toHaveBeenCalled();
  });

  it('[api:backup-s3-destination-seals] refuses an unknown field in the body, including a seal sent by the client', async () => {
    const { app, updateBackupDestination } = create();

    const response = await app.request(DESTINATION, put({ ...S3_BODY, secretAccessKey: SECRET, secretSealed: 'physalis-sealed-v1:AAAA' }));

    expect(response.status).toBe(422);
    expect(updateBackupDestination).not.toHaveBeenCalled();
  });

  it('[api:backup-s3-destination-seals] the same key with another body is 409 of idempotency, coming from the core', async () => {
    const { app } = create({ updateBackupDestination: () => Promise.reject(new DomainFailure(conflict('idempotency'))) });

    const response = await app.request(DESTINATION, put({ kind: 'folder' }));

    expect(response.status).toBe(409);
    expect((await errorOf(response)).details).toEqual({ reason: 'idempotency' });
  });
});

describe('[api:backup-secret-never-returned] the S3 secret never leaves the API', () => {
  it('[api:backup-secret-never-returned] neither the response, nor the log, nor the validation error, nor the 500 bring the secret or the seal', async () => {
    const seals: string[] = [];
    const ok = create({
      updateBackupDestination: (_ctx, input) => {
        if (input.kind === 's3' && input.secretSealed !== null) seals.push(input.secretSealed);
        return Promise.resolve({ response: UPDATED, replayed: false });
      },
    });
    const invalid = create();
    const required = create({
      updateBackupDestination: () => Promise.reject(new DomainFailure(validation([{ path: ['secretAccessKey'], code: 'required' }]))),
    });
    const broken = create({ updateBackupDestination: () => Promise.reject(new PersistenceError('23514', 'backup_settings_s3_fields_check')) });
    const body = { ...S3_BODY, secretAccessKey: SECRET };

    const responses = [
      await ok.app.request(DESTINATION, put(body)),
      await invalid.app.request(DESTINATION, put({ ...body, region: 'Invalid Region' })),
      await required.app.request(DESTINATION, put(body)),
      await broken.app.request(DESTINATION, put(body)),
      await ok.app.request(BASE, { headers: BEARER }),
    ];

    expect(responses.map((response) => response.status)).toEqual([200, 422, 422, 500, 200]);
    const [seal] = seals;
    expect(seal).toBeDefined();
    for (const response of responses) {
      const text = await response.text();
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain('physalis-sealed');
    }
    for (const test of [ok, invalid, required, broken]) {
      expect(test.logs.text()).not.toContain(SECRET);
      expect(test.logs.text()).not.toContain(seal ?? 'no-seal');
    }
  });

  it('[api:backup-secret-never-returned] the response contract does not even have a field for the secret or the seal', () => {
    const leaky = { ...UPDATED, destination: { ...UPDATED.destination, secretAccessKey: SECRET } };
    const leakyOverview = { ...OVERVIEW, destination: { ...OVERVIEW.destination, secretSealed: 'physalis-sealed-v1:AAAA' } };

    expect(UpdateBackupDestinationResponse.safeParse(leaky).success).toBe(false);
    expect(BackupOverview.safeParse(leakyOverview).success).toBe(false);
  });
});

describe('[api:backup-destination-no-ops-key] without the public key of the backup service', () => {
  it('[api:backup-destination-no-ops-key] the S3 with a new secret gets 409 with the reason backup_service_unavailable, without calling the swap in the core', async () => {
    const { app, updateBackupDestination, getBackupSealingKey } = create({ getBackupSealingKey: () => Promise.resolve(null) });

    const response = await app.request(DESTINATION, put({ ...S3_BODY, secretAccessKey: SECRET }));

    expect(response.status).toBe(409);
    const error = await errorOf(response);
    expect(error.code).toBe('conflict');
    expect(error.details).toEqual({ reason: 'backup_service_unavailable' });
    expect(error.message).toBe('The backup service has not published the key that seals the destination secret yet.');
    expect(JSON.stringify(error)).not.toContain(SECRET);
    expect(updateBackupDestination).not.toHaveBeenCalled();
    expect(getBackupSealingKey).not.toHaveBeenCalled();
  });

  it('[api:backup-destination-no-ops-key] without the key, the folder and the S3 without a new secret do not need it', async () => {
    const { app, updateBackupDestination } = create({ getBackupSealingKey: () => Promise.resolve(null) });

    const folder = await app.request(DESTINATION, put({ kind: 'folder' }));
    const keep = await app.request(DESTINATION, put(S3_BODY));

    expect([folder.status, keep.status]).toEqual([200, 200]);
    expect(updateBackupDestination).toHaveBeenCalledTimes(2);
  });
});

describe('[api:backup-secret-kept-or-required] secret omitted in S3', () => {
  it('[api:backup-secret-kept-or-required] without secretAccessKey, the core receives secretSealed null (keeping the recorded seal) and the API seals nothing and does not query the key', async () => {
    const { app, updateBackupDestination, getBackupSealingKey } = create();

    const response = await app.request(DESTINATION, put(S3_BODY));

    expect(response.status).toBe(200);
    expect(sealedInputOf(updateBackupDestination.mock.calls[0])).toEqual({ ...S3_BODY, secretSealed: null });
    expect(getBackupSealingKey).not.toHaveBeenCalled();
  });

  it('[api:backup-secret-kept-or-required] when the core requires the secret (S3 fields changed or there is no seal), the response is 422 with the issue on secretAccessKey and the code required', async () => {
    const { app } = create({
      updateBackupDestination: () => Promise.reject(new DomainFailure(validation([{ path: ['secretAccessKey'], code: 'required' }]))),
    });

    const response = await app.request(DESTINATION, put({ ...S3_BODY, bucket: 'other-bucket' }));

    expect(response.status).toBe(422);
    const error = await errorOf(response);
    expect(error.code).toBe('validation');
    expect(error.details?.issues).toEqual([{ path: ['secretAccessKey'], code: 'required' }]);
  });

  it('[api:backup-secret-kept-or-required] an empty secret in the body is invalid, and does not count as "keep"', async () => {
    const { app, updateBackupDestination } = create();

    const response = await app.request(DESTINATION, put({ ...S3_BODY, secretAccessKey: '' }));

    expect(response.status).toBe(422);
    expect((await errorOf(response)).details?.issues).toEqual([{ path: ['body', 'secretAccessKey'], code: 'invalid_format' }]);
    expect(updateBackupDestination).not.toHaveBeenCalled();
  });
});

describe('[api:backup-validation-requested] POST /workspaces/{workspaceId}/backup/destination/validation', () => {
  it('[api:backup-validation-requested] marks the request in the core and returns 200 with the validation pending', async () => {
    const { app, requestDestinationValidation } = create();

    const response = await app.request(VALIDATION, post);

    expect(response.status).toBe(200);
    expect(RequestDestinationValidationResponse.parse(await response.json())).toEqual({ validation: OVERVIEW.validation });
    expect(requestDestinationValidation).toHaveBeenCalledWith(
      { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') },
      'backup-key-1',
      NOW,
    );
  });
});

describe('[api:backup-validation-idempotent] POST /workspaces/{workspaceId}/backup/destination/validation requires Idempotency-Key', () => {
  it('[api:backup-validation-idempotent] without the key it is refused like the other writes (422 in the header) and the core is not called', async () => {
    const { app, requestDestinationValidation } = create();

    const response = await app.request(VALIDATION, { method: 'POST', headers: BEARER });

    expect(response.status).toBe(422);
    expect((await errorOf(response)).details?.issues).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(requestDestinationValidation).not.toHaveBeenCalled();
  });

  it('[api:backup-validation-idempotent] with the key, repeating returns the stored response with Idempotency-Replayed: true; the first execution does not carry the header', async () => {
    const { app, requestDestinationValidation } = create();
    requestDestinationValidation.mockResolvedValueOnce({ response: { validation: OVERVIEW.validation }, replayed: false });
    requestDestinationValidation.mockResolvedValueOnce({ response: { validation: OVERVIEW.validation }, replayed: true });

    const original = await app.request(VALIDATION, post);
    const replay = await app.request(VALIDATION, post);

    expect(original.status).toBe(200);
    expect(original.headers.get('Idempotency-Replayed')).toBeNull();
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(RequestDestinationValidationResponse.parse(await replay.json())).toEqual({ validation: OVERVIEW.validation });
    expect(requestDestinationValidation.mock.calls.map((call) => call[1])).toEqual(['backup-key-1', 'backup-key-1']);
  });
});

describe('[api:backup-person-only] who accesses the backup', () => {
  const calls: [string, string, RequestInit][] = [
    ['GET', BASE, { headers: BEARER }],
    ['PUT', DESTINATION, put({ kind: 'folder' })],
    ['POST', VALIDATION, post],
  ];

  it('[api:backup-person-only] the MCP token gets 401 on the three routes, and the core is not called', async () => {
    const { app, getBackupOverview, updateBackupDestination, requestDestinationValidation, getBackupSealingKey } = create();
    const mcp = { Authorization: `Bearer ${MCP_TOKEN_TEXT}` };

    const statuses = [
      (await app.request(BASE, { headers: mcp })).status,
      (await app.request(DESTINATION, put({ kind: 'folder' }, { ...mcp, ...KEY }))).status,
      (await app.request(VALIDATION, { method: 'POST', headers: { ...mcp, ...KEY } })).status,
    ];

    expect(statuses).toEqual([401, 401, 401]);
    for (const spy of [getBackupOverview, updateBackupDestination, requestDestinationValidation, getBackupSealingKey]) expect(spy).not.toHaveBeenCalled();
  });

  it('[api:backup-person-only] without session, 401 on the three routes', async () => {
    const { app } = create();
    const origin = { Origin: ORIGIN };

    const statuses = [
      (await app.request(BASE)).status,
      (await app.request(DESTINATION, put({ kind: 'folder' }, { ...origin, ...KEY }))).status,
      (await app.request(VALIDATION, { method: 'POST', headers: { ...origin, ...KEY } })).status,
    ];

    expect(statuses).toEqual([401, 401, 401]);
  });

  it('[api:backup-person-only] whoever is not a member of the workspace gets 404, like on the other routes, and the core is not called', async () => {
    const { app, getBackupOverview, updateBackupDestination, requestDestinationValidation } = create();
    const other = `/workspaces/${OTHER_WORKSPACE_ID}/backup`;

    const responses = [
      await app.request(other, { headers: BEARER }),
      await app.request(`${other}/destination`, put({ ...S3_BODY, secretAccessKey: SECRET })),
      await app.request(`${other}/destination/validation`, post),
    ];

    expect(responses.map((response) => response.status)).toEqual([404, 404, 404]);
    for (const response of responses) expect((await errorOf(response)).details).toEqual({ resource: 'workspace' });
    for (const spy of [getBackupOverview, updateBackupDestination, requestDestinationValidation]) expect(spy).not.toHaveBeenCalled();
  });

  it.each(calls)('[api:backup-person-only] %s %s: the workspace agent (forbidden in the core) gets 403', async (_method, url, init) => {
    const { app } = create({
      getBackupOverview: () => Promise.reject(new DomainFailure(forbidden())),
      getBackupSealingKey: () => Promise.reject(new DomainFailure(forbidden())),
      updateBackupDestination: () => Promise.reject(new DomainFailure(forbidden())),
      requestDestinationValidation: () => Promise.reject(new DomainFailure(forbidden())),
    });

    const response = await app.request(url, init);

    expect(response.status).toBe(403);
  });

  it('[api:backup-person-only] workspace that is not a UUID gives 422 on the path, and not 404 nor 500', async () => {
    const { app } = create();

    const response = await app.request('/workspaces/not-a-uuid/backup', { headers: BEARER });

    expect(response.status).toBe(422);
    expect((await errorOf(response)).details?.issues).toEqual([{ path: ['path', 'workspaceId'], code: 'invalid_format' }]);
  });
});
