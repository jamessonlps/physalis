import {
  BACKUP_S3_SECRET_AAD,
  BackupFolderListing,
  BackupOverview,
  CreateConnectionResponse,
  ErrorResponse,
  RequestDestinationValidationResponse,
  UpdateBackupDestinationResponse,
} from '@physalis/contracts';
import { MasterKey, openSealedSecret, publicKeyFromMasterKey } from '@physalis/backup';
import { createBackupOps, createCore, type ApiCore, type BackupOps } from '@physalis/core';
import {
  adminActivity,
  backupRunRows,
  backupSettingsRow,
  createCoreFixture,
  idempotencyEntries,
  openTestDb,
  resetBackup,
  seedSynthetic,
  TEST_USER_PASSWORD,
  type CoreFixture,
  type SeededWorkspace,
  type TestDb,
} from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBackupFolderBrowser } from './folder-browser.ts';
import { createClient, createContractApp, loginOverHttp, type ContractApp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const T0 = new Date('2026-11-10T12:00:00.000Z');
const clock = movableClock(T0);

let testDb: TestDb;
let core: ApiCore;
let ops: BackupOps;
let app: ContractApp;
let client: ContractClient;
let aurora: SeededWorkspace;
let stranger: CoreFixture;

const MASTER_KEY = MasterKey.fromBytes(randomBytes(32));
const SECRET = `wJal${randomBytes(18).toString('hex')}`;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  ops = createBackupOps(testDb.db);
  app = createContractApp(core, clock);
  client = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
  stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  await resetBackup(testDb.db);
  clock.set(T0);
});

const base = (workspaceId = aurora.id) => `/workspaces/${workspaceId}/backup`;
const S3 = {
  kind: 's3',
  endpoint: 'https://s3.example.test',
  region: 'us-east-1',
  bucket: 'my-bucket',
  prefix: 'physalis/',
  forcePathStyle: true,
  accessKeyId: 'AKIAEXAMPLE',
} as const;

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

const publishKey = () => ops.publishOpsKey(publicKeyFromMasterKey(MASTER_KEY), 'abcdef01', T0);

describe('[api:real-backup] the backup through the API, with the real core and database', () => {
  it('[api:real-backup] without any configuration, the overview gives the default: folder, validation never, service stopped', async () => {
    const response = await client.get(base());

    expect(response.status).toBe(200);
    expect(BackupOverview.parse(await response.json())).toEqual({
      evaluation: { level: 'warning', reasons: ['no_backup_yet', 'no_restore_drill_yet', 'service_stopped', 'destination_not_validated'] },
      lastBackup: null,
      lastRestoreDrill: null,
      destination: { kind: 'folder', path: '', rootLabel: null },
      validation: { status: 'never', requestedAt: null, validatedAt: null, errorCode: null },
      serviceActive: false,
    });
    expect(await backupSettingsRow(testDb.db)).toBeNull();
  });

  it('[api:real-backup] the S3 with a secret: the database keeps only the seal, which ops opens; the overview shows hasSecret and never the secret nor the seal', async () => {
    await publishKey();

    const put = await client.put(`${base()}/destination`, 'key-s3', { ...S3, secretAccessKey: SECRET });
    const settings = await backupSettingsRow(testDb.db);
    const overview = await client.get(base());

    expect(put.status).toBe(200);
    expect(UpdateBackupDestinationResponse.parse(await put.clone().json())).toEqual({
      destination: { ...S3, hasSecret: true },
      validation: { status: 'pending', requestedAt: T0.toISOString(), validatedAt: null, errorCode: null },
    });
    expect(settings?.s3SecretSealed).toMatch(/^physalis-sealed-v1:/);
    expect(openSealedSecret(MASTER_KEY, settings?.s3SecretSealed ?? '', BACKUP_S3_SECRET_AAD)).toBe(SECRET);
    expect(BackupOverview.parse(await overview.clone().json()).destination).toEqual({ ...S3, hasSecret: true });
    const everywhere = JSON.stringify([
      await put.text(),
      await overview.text(),
      await adminActivity(testDb.db, aurora.id),
      await idempotencyEntries(testDb.db, aurora.id),
      await backupRunRows(testDb.db),
    ]);
    expect(everywhere).not.toContain(SECRET);
    expect(everywhere).not.toContain(settings?.s3SecretSealed ?? 'no-seal');
    expect(await ops.readBackupDestinationForOps()).toMatchObject({ kind: 's3', secretSealed: settings?.s3SecretSealed });
  });

  it('[api:real-backup] without the ops key, the S3 with a secret is 409 backup_service_unavailable and nothing is written; the folder passes', async () => {
    const refused = await client.put(`${base()}/destination`, 'key-no-ops', { ...S3, secretAccessKey: SECRET });

    expect(refused.status).toBe(409);
    expect((await errorOf(refused)).details).toEqual({ reason: 'backup_service_unavailable' });
    expect(await backupSettingsRow(testDb.db)).toBeNull();
    expect((await client.put(`${base()}/destination`, 'folder-key', { kind: 'folder' })).status).toBe(200);
  });

  it('[api:real-backup] the omitted secret keeps the seal if the fields are the same, and is required (422 required) if they changed or never existed', async () => {
    await publishKey();
    const never = await client.put(`${base()}/destination`, 'key-1', S3);
    expect(never.status).toBe(422);
    expect((await errorOf(never)).details?.issues).toEqual([{ path: ['secretAccessKey'], code: 'required' }]);

    await client.put(`${base()}/destination`, 'key-2', { ...S3, secretAccessKey: SECRET });
    const sealed = (await backupSettingsRow(testDb.db))?.s3SecretSealed;
    const kept = await client.put(`${base()}/destination`, 'key-3', S3);
    const changed = await client.put(`${base()}/destination`, 'key-4', { ...S3, bucket: 'other-bucket' });

    expect(kept.status).toBe(200);
    expect((await backupSettingsRow(testDb.db))?.s3SecretSealed).toBe(sealed);
    expect(changed.status).toBe(422);
    expect((await errorOf(changed)).details?.issues).toEqual([{ path: ['secretAccessKey'], code: 'required' }]);
    expect(await backupSettingsRow(testDb.db)).toMatchObject({ s3Bucket: S3.bucket });
  });

  it('[api:real-backup] the same key repeats the response with Idempotency-Replayed (even with a new sealing), and with another body it is 409 of idempotency', async () => {
    await publishKey();
    const first = await client.put(`${base()}/destination`, 'key-idem', { ...S3, secretAccessKey: SECRET });
    const sealed = (await backupSettingsRow(testDb.db))?.s3SecretSealed;

    const replay = await client.put(`${base()}/destination`, 'key-idem', { ...S3, secretAccessKey: SECRET });
    const other = await client.put(`${base()}/destination`, 'key-idem', { ...S3, secretAccessKey: SECRET, bucket: 'other-bucket' });

    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(await replay.json()).toEqual(await first.json());
    expect((await backupSettingsRow(testDb.db))?.s3SecretSealed).toBe(sealed);
    expect(other.status).toBe(409);
    expect((await errorOf(other)).details).toEqual({ reason: 'idempotency' });
  });

  it('[api:real-backup] the validation request goes on to ops and the result appears in the overview, together with the heartbeat and one run', async () => {
    await publishKey();
    await ops.recordOpsHeartbeat(T0);

    const requested = await client.post(`${base()}/destination/validation`, 'validation-1', undefined);
    expect(RequestDestinationValidationResponse.parse(await requested.json()).validation.status).toBe('pending');
    clock.set(new Date(T0.getTime() + 60_000));
    const replay = await client.post(`${base()}/destination/validation`, 'validation-1', undefined);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect((await backupSettingsRow(testDb.db))?.validationRequestedAt).toEqual(T0);
    clock.set(T0);
    const taken = await ops.takeDestinationValidationRequest(T0);
    expect(taken).toEqual({ requestedAt: T0 });
    await ops.recordDestinationValidation({ requestedAt: T0, ok: true }, T0);
    const run = await ops.startBackupRun({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' }, T0);
    await ops.finishBackupRun(run.id, { ok: true, fileName: 'physalis-daily-20261110T120000Z-ab12.phsbk', sizeBytes: 2048, sha256: 'c'.repeat(64) }, T0);

    const overview = BackupOverview.parse(await (await client.get(base())).json());

    expect(overview.validation).toMatchObject({ status: 'ok', errorCode: null });
    expect(overview.serviceActive).toBe(true);
    expect(overview.lastBackup).toMatchObject({ status: 'ok', sizeBytes: 2048, destinationKind: 'folder' });
    expect(overview.evaluation).toEqual({ level: 'warning', reasons: ['no_restore_drill_yet'] });
  });

  it('[api:real-backup] the connection token gets 401 on the three routes, in Bearer and in the cookie, and nothing is written', async () => {
    const created = await client.post(`/workspaces/${aurora.id}/connections`, 'token-backup', { name: 'Connection of the backup', scopes: [], places: [{ kind: 'workspace' }] });
    const { token } = CreateConnectionResponse.parse(await created.json());
    if (token === undefined) throw new Error('the creation should return the token text');
    await publishKey();
    const before = await backupSettingsRow(testDb.db);

    const statuses: number[] = [];
    for (const credential of [{ Authorization: `Bearer ${token}` }, { Cookie: `physalis_session=${token}`, Origin: 'http://localhost:5173' }]) {
      const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': 'no-chance', ...credential };
      statuses.push((await app.request(base(), { headers })).status);
      statuses.push((await app.request(`${base()}/destination`, { method: 'PUT', headers, body: JSON.stringify({ kind: 'folder' }) })).status);
      statuses.push((await app.request(`${base()}/destination/validation`, { method: 'POST', headers })).status);
    }

    expect(statuses).toEqual([401, 401, 401, 401, 401, 401]);
    expect(await backupSettingsRow(testDb.db)).toEqual(before);
  });

  it('[api:real-backup] whoever is not a member of the workspace gets 404 on the three routes; another person’s workspace does not leak', async () => {
    const other = base(stranger.workspaceId);

    const responses = [
      await client.get(other),
      await client.put(`${other}/destination`, randomUUID(), { kind: 'folder' }),
      await client.post(`${other}/destination/validation`, randomUUID(), undefined),
    ];

    expect(responses.map((response) => response.status)).toEqual([404, 404, 404]);
    expect(await backupSettingsRow(testDb.db)).toBeNull();
  });

  it('[api:real-backup] the full S3 in the overview has the same fields the person sent', async () => {
    await publishKey();
    await client.put(`${base()}/destination`, 'key-fields', { ...S3, secretAccessKey: SECRET });

    const overview = BackupOverview.parse(await (await client.get(base())).json());

    expect(overview.destination).toEqual({ ...S3, hasSecret: true });
  });
});

describe('[api:backup-folders-isolation] the folder browser with the real core', () => {
  const LABEL = '/Users/person/Physalis/backups';
  let sandbox: string;
  let browsing: ContractClient;
  let browsingApp: ContractApp;

  beforeAll(async () => {
    sandbox = await mkdtemp(join(tmpdir(), 'physalis-folders-int-'));
    await mkdir(join(sandbox, 'root', 'Documents', 'Backups'), { recursive: true });
    await mkdir(join(sandbox, 'outside'), { recursive: true });
    await symlink(join(sandbox, 'outside'), join(sandbox, 'root', 'escapes'));
    browsingApp = createContractApp(core, clock, undefined, { backupFolders: createBackupFolderBrowser({ root: join(sandbox, 'root'), rootLabel: LABEL }) });
    browsing = createClient(browsingApp, await loginOverHttp(browsingApp, 'dev@physalis.local', TEST_USER_PASSWORD));
  });

  afterAll(async () => {
    await rm(sandbox, { recursive: true, force: true });
  });

  it('[api:backup-folders-isolation] the foreign workspace and the nonexistent one give the same 404 of workspace, without reading the root; one’s own lists', async () => {
    const foreign = await browsing.get(`${base(stranger.workspaceId)}/folders`);
    const missing = await browsing.get(`${base(randomUUID())}/folders`);

    for (const response of [foreign, missing]) {
      expect(response.status).toBe(404);
      const { traceId, ...error } = await errorOf(response);
      expect(traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(error).toEqual({ code: 'not_found', message: 'Not found.', details: { resource: 'workspace' } });
    }
    const own = await browsing.get(`${base()}/folders`);
    expect(own.status).toBe(200);
    expect(BackupFolderListing.parse(await own.json())).toEqual({ path: '', parent: null, entries: [{ name: 'Documents', path: 'Documents' }], truncated: false });
  });

  it('[api:backup-folders-isolation] the folder chosen through the API goes to the database and comes back in the overview with the rootLabel; the link outside is refused without writing', async () => {
    const chosen = await browsing.put(`${base()}/destination`, randomUUID(), { kind: 'folder', path: 'Documents/Backups/new' });
    expect(chosen.status).toBe(200);
    expect(UpdateBackupDestinationResponse.parse(await chosen.json()).destination).toEqual({ kind: 'folder', path: 'Documents/Backups/new', rootLabel: LABEL });
    expect(BackupOverview.parse(await (await browsing.get(base())).json()).destination).toEqual({ kind: 'folder', path: 'Documents/Backups/new', rootLabel: LABEL });
    expect(await ops.readBackupDestinationForOps()).toEqual({ kind: 'folder', path: 'Documents/Backups/new' });

    const refused = await browsing.put(`${base()}/destination`, randomUUID(), { kind: 'folder', path: 'escapes/inside' });
    expect(refused.status).toBe(422);
    expect((await errorOf(refused)).details).toEqual({ issues: [{ path: ['body', 'path'], code: 'not_a_folder' }] });
    expect((await backupSettingsRow(testDb.db))?.folderPath).toBe('Documents/Backups/new');
  });
});
