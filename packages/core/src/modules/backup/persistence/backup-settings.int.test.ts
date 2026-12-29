import type { SealedBackupDestinationInput } from '@physalis/contracts';
import { idempotencyKeys } from '@physalis/db';
import {
  adminActivity,
  backupSettingsRow,
  createCoreFixture,
  domainErrorOf,
  idempotencyEntries,
  openTestDb,
  resetBackup,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore, BackupOps } from '../../../api-core.ts';
import { createBackupOps, createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let ops: BackupOps;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db);
  ops = createBackupOps(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  await resetBackup(testDb.db);
  fx = await createCoreFixture(testDb.db, 'Destination workspace');
});

const NOW = new Date('2026-11-10T12:00:00.000Z');
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60 * 1000);
const KEY = 'physalis-x25519-v1:' + 'A'.repeat(43);

interface S3Fields {
  kind: 's3';
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  forcePathStyle: boolean;
  accessKeyId: string;
}

const S3: S3Fields = {
  kind: 's3',
  endpoint: 'https://s3.example.test',
  region: 'us-east-1',
  bucket: 'my-bucket',
  prefix: 'physalis/',
  forcePathStyle: true,
  accessKeyId: 'AKIAEXAMPLE',
};

const sealed = (marker: string) => `physalis-sealed-v1:${marker}`;
const SEAL_1 = sealed('SEAL1ONE');
const SEAL_2 = sealed('SEAL2TWO');

function s3(secretSealed: string | null, overrides: Partial<S3Fields> = {}): SealedBackupDestinationInput {
  return { ...S3, ...overrides, secretSealed };
}

const update = (input: SealedBackupDestinationInput, now = NOW, key: string = randomUUID()) => core.updateBackupDestination(fx.ctx, input, key, now);

describe('[core:backup-no-row] database without the configuration row', () => {
  it('[core:backup-no-row] the read gives the default (folder, validation never, no key and no heartbeat) and does not create the row', async () => {
    expect(await backupSettingsRow(testDb.db)).toBeNull();

    const overview = await core.getBackupOverview(fx.ctx, NOW);
    const sealingKey = await core.getBackupSealingKey(fx.ctx);
    const forOps = await ops.readBackupDestinationForOps();

    expect(overview).toEqual({
      evaluation: {
        level: 'warning',
        reasons: ['no_backup_yet', 'no_restore_drill_yet', 'service_stopped', 'destination_not_validated'],
      },
      lastBackup: null,
      lastRestoreDrill: null,
      destination: { kind: 'folder', path: '' },
      validation: { status: 'never', requestedAt: null, validatedAt: null, errorCode: null },
      serviceActive: false,
    });
    expect(sealingKey).toBeNull();
    expect(forOps).toEqual({ kind: 'folder', path: '' });
    expect(await ops.takeDestinationValidationRequest(NOW)).toBeNull();
    expect(await backupSettingsRow(testDb.db)).toBeNull();
  });

  it('[core:backup-no-row] the first write creates the row, whatever it is: the destination, the validation request, the ops key or the heartbeat', async () => {
    const writes: [string, () => Promise<unknown>][] = [
      ['destination', () => update({ kind: 'folder' })],
      ['validation request', () => core.requestDestinationValidation(fx.ctx, randomUUID(), NOW)],
      ['key from ops', () => ops.publishOpsKey(KEY, 'abcdef01', NOW)],
      ['heartbeat', () => ops.recordOpsHeartbeat(NOW)],
    ];

    for (const [name, write] of writes) {
      await resetBackup(testDb.db);
      expect(await backupSettingsRow(testDb.db), name).toBeNull();

      await write();

      const rows = await testDb.pool.query('SELECT 1 FROM backup_settings');
      expect(rows.rowCount, name).toBe(1);
    }
  });

  it('[core:backup-no-row] writing again updates the same row, without creating another nor losing what ops already published', async () => {
    await ops.publishOpsKey(KEY, 'abcdef01', NOW);
    await ops.recordOpsHeartbeat(later(1));

    await update(s3(SEAL_1), later(2));
    await core.requestDestinationValidation(fx.ctx, randomUUID(), later(3));

    const rows = await testDb.pool.query('SELECT 1 FROM backup_settings');
    expect(rows.rowCount).toBe(1);
    expect(await backupSettingsRow(testDb.db)).toMatchObject({ opsPublicKey: KEY, opsKeyId: 'abcdef01', opsHeartbeatAt: later(1), destinationKind: 's3' });
  });
});

describe('[core:backup-destination-keeps-secret] destination change and secret seal', () => {
  it('[core:backup-destination-keeps-secret] the new S3 stores the seal, shows the fields without the secret and hasSecret, and leaves the validation pending', async () => {
    const response = await update(s3(SEAL_1));

    expect(response.replayed).toBe(false);
    expect(response.response).toEqual({
      destination: { ...S3, hasSecret: true },
      validation: { status: 'pending', requestedAt: NOW.toISOString(), validatedAt: null, errorCode: null },
    });
    expect(await backupSettingsRow(testDb.db)).toMatchObject({
      destinationKind: 's3',
      s3Endpoint: S3.endpoint,
      s3Region: S3.region,
      s3Bucket: S3.bucket,
      s3Prefix: S3.prefix,
      s3ForcePathStyle: true,
      s3AccessKeyId: S3.accessKeyId,
      s3SecretSealed: SEAL_1,
    });
    expect((await core.getBackupOverview(fx.ctx, NOW)).destination).toEqual({ ...S3, hasSecret: true });
  });

  it('[core:backup-destination-keeps-secret] with no new secret and with the same S3 fields, the stored seal is kept', async () => {
    await update(s3(SEAL_1));

    const again = await update(s3(null), later(1));

    expect(again.response.destination).toEqual({ ...S3, hasSecret: true });
    expect((await backupSettingsRow(testDb.db))?.s3SecretSealed).toBe(SEAL_1);
  });

  it.each([
    ['the endpoint', { endpoint: 'https://other.example.test' }],
    ['the region', { region: 'sa-east-1' }],
    ['the bucket', { bucket: 'other-bucket' }],
    ['the prefix', { prefix: '' }],
    ['the path style', { forcePathStyle: false }],
    ['the access key', { accessKeyId: 'AKIAOTHER' }],
  ] as const)('[core:backup-destination-keeps-secret] changing %s without giving the secret is 422 at secretAccessKey with the code required, and nothing changes', async (_field, change) => {
    await update(s3(SEAL_1));
    const before = await backupSettingsRow(testDb.db);

    const error = await domainErrorOf(update(s3(null, change), later(1)));

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['secretAccessKey'], code: 'required' }] });
    expect(await backupSettingsRow(testDb.db)).toEqual(before);
  });

  it('[core:backup-destination-keeps-secret] with no stored seal, S3 requires the secret; with a new secret, the seal is changed', async () => {
    expect(await domainErrorOf(update(s3(null)))).toEqual({ kind: 'validation', issues: [{ path: ['secretAccessKey'], code: 'required' }] });
    expect(await backupSettingsRow(testDb.db)).toBeNull();

    await update(s3(SEAL_1));
    await update(s3(SEAL_2, { bucket: 'other-bucket' }), later(1));

    expect(await backupSettingsRow(testDb.db)).toMatchObject({ s3Bucket: 'other-bucket', s3SecretSealed: SEAL_2 });
  });

  it('[core:backup-destination-keeps-secret] going back to the folder stores the fields and the S3 seal; going back to the same S3 does not ask for the secret, but a different one does', async () => {
    await update(s3(SEAL_1));

    const folder = await update({ kind: 'folder' }, later(1));

    expect(folder.response.destination).toEqual({ kind: 'folder', path: '' });
    expect(await backupSettingsRow(testDb.db)).toMatchObject({ destinationKind: 'folder', s3Bucket: S3.bucket, s3SecretSealed: SEAL_1 });
    expect(await ops.readBackupDestinationForOps()).toEqual({ kind: 'folder', path: '' });

    const back = await update(s3(null), later(2));
    expect(back.response.destination).toEqual({ ...S3, hasSecret: true });
    expect((await backupSettingsRow(testDb.db))?.s3SecretSealed).toBe(SEAL_1);

    await update({ kind: 'folder' }, later(3));
    expect(await domainErrorOf(update(s3(null, { bucket: 'other-bucket' }), later(4)))).toMatchObject({ kind: 'validation' });
  });

  it('[core:backup-destination-keeps-secret] ops reads the S3 destination with the seal, and only it: the overview, the response, the activity and the idempotency key never bring it', async () => {
    const response = await update(s3(SEAL_1), NOW, 'key-secret');
    await core.requestDestinationValidation(fx.ctx, randomUUID(), later(1));

    const forOps = await ops.readBackupDestinationForOps();
    const overview = await core.getBackupOverview(fx.ctx, later(2));

    expect(forOps).toEqual({ kind: 's3', endpoint: S3.endpoint, region: S3.region, bucket: S3.bucket, prefix: S3.prefix, forcePathStyle: true, accessKeyId: S3.accessKeyId, secretSealed: SEAL_1 });
    const visible = [
      response.response,
      overview,
      await adminActivity(testDb.db, fx.workspaceId),
      await idempotencyEntries(testDb.db, fx.workspaceId),
    ];
    for (const value of visible) {
      expect(JSON.stringify(value)).not.toContain('SEAL1ONE');
      expect(JSON.stringify(value)).not.toContain('physalis-sealed');
    }
  });

  it('[core:backup-destination-keeps-secret] changing the destination puts the validation back to pending, even after approval, and resets the taking', async () => {
    await update({ kind: 'folder' });
    await core.requestDestinationValidation(fx.ctx, randomUUID(), later(1));
    const taken = await ops.takeDestinationValidationRequest(later(2));
    expect(taken).not.toBeNull();
    await ops.recordDestinationValidation({ requestedAt: later(1), ok: true }, later(3));
    expect((await core.getBackupOverview(fx.ctx, later(4))).validation.status).toBe('ok');

    const changed = await update(s3(SEAL_1), later(5));

    expect(changed.response.validation).toEqual({ status: 'pending', requestedAt: later(5).toISOString(), validatedAt: null, errorCode: null });
    expect(await backupSettingsRow(testDb.db)).toMatchObject({ validationStatus: 'pending', validationTakenAt: null, validationErrorCode: null });
  });

  it('[core:backup-destination-keeps-secret] the destination change activity stores the destination before and after, without a secret, and the actor is the person', async () => {
    await update(s3(SEAL_1));
    await update({ kind: 'folder' }, later(1));

    const entries = await adminActivity(testDb.db, fx.workspaceId);

    expect(entries.map((entry) => [entry.operation, entry.actorId, entry.itemId, entry.sessionId])).toEqual([
      ['update_backup_destination', fx.actorId, null, null],
      ['update_backup_destination', fx.actorId, null, null],
    ]);
    expect(entries[0]?.before).toEqual({ destination: { kind: 'folder', path: '' }, validationStatus: 'never' });
    expect(entries[0]?.after).toEqual({ destination: { ...S3, hasSecret: true }, validationStatus: 'pending' });
    expect(entries[1]?.after).toEqual({ destination: { kind: 'folder', path: '' }, validationStatus: 'pending' });
  });

  it('[core:backup-destination-keeps-secret] only the person changes the destination, reads the overview and requests validation: the agent is forbidden and nothing changes', async () => {
    const agent = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };
    const stranger = { workspaceId: fx.workspaceId, actorId: (await createCoreFixture(testDb.db, 'Another')).actorId };

    for (const ctx of [agent, stranger]) {
      expect(await domainErrorOf(core.updateBackupDestination(ctx, s3(SEAL_1), randomUUID(), NOW))).toEqual({ kind: 'forbidden' });
      expect(await domainErrorOf(core.requestDestinationValidation(ctx, randomUUID(), NOW))).toEqual({ kind: 'forbidden' });
      expect(await domainErrorOf(core.getBackupSealingKey(ctx))).toEqual({ kind: 'forbidden' });
      expect(await domainErrorOf(core.checkBackupAccess(ctx))).toEqual({ kind: 'forbidden' });
    }
    await expect(core.checkBackupAccess(fx.ctx)).resolves.toBeUndefined();
    expect(await backupSettingsRow(testDb.db)).toBeNull();
    expect(await adminActivity(testDb.db, fx.workspaceId)).toEqual([]);
  });
});

describe('[core:backup-folder-write] the subfolder of the folder destination', () => {
  it('[core:backup-folder-write] changing the path writes, leaves the validation pending and returns the path in the view, in the response, in ops and in the activity', async () => {
    await update({ kind: 'folder', path: 'a' }, NOW);
    expect(await ops.takeDestinationValidationRequest(later(1))).not.toBeNull();
    await ops.recordDestinationValidation({ requestedAt: NOW, ok: true }, later(1));
    expect((await core.getBackupOverview(fx.ctx, later(2))).validation.status).toBe('ok');

    const changed = await update({ kind: 'folder', path: 'Physalis backups/2026' }, later(3));

    expect(changed.response).toEqual({
      destination: { kind: 'folder', path: 'Physalis backups/2026' },
      validation: { status: 'pending', requestedAt: later(3).toISOString(), validatedAt: null, errorCode: null },
    });
    expect((await core.getBackupOverview(fx.ctx, later(4))).destination).toEqual({ kind: 'folder', path: 'Physalis backups/2026' });
    expect(await ops.readBackupDestinationForOps()).toEqual({ kind: 'folder', path: 'Physalis backups/2026' });
    expect(await backupSettingsRow(testDb.db)).toMatchObject({ folderPath: 'Physalis backups/2026', validationStatus: 'pending' });
    const entries = (await adminActivity(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === 'update_backup_destination');
    expect(entries.at(-1)?.before).toEqual({ destination: { kind: 'folder', path: 'a' }, validationStatus: 'ok' });
    expect(entries.at(-1)?.after).toEqual({ destination: { kind: 'folder', path: 'Physalis backups/2026' }, validationStatus: 'pending' });
  });

  it('[core:backup-folder-write] the same Idempotency-Key returns the stored response, without writing again; with another path it is a conflict', async () => {
    const first = await update({ kind: 'folder', path: 'a/b' }, NOW, 'folder-key');
    await update({ kind: 'folder', path: 'c' }, later(1));

    const replay = await update({ kind: 'folder', path: 'a/b' }, later(2), 'folder-key');

    expect(replay).toEqual({ response: first.response, replayed: true });
    expect(replay.response.destination).toEqual({ kind: 'folder', path: 'a/b' });
    expect((await backupSettingsRow(testDb.db))?.folderPath).toBe('c');
    expect(await domainErrorOf(update({ kind: 'folder', path: 'another' }, later(3), 'folder-key'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await domainErrorOf(update({ kind: 'folder' }, later(3), 'folder-key'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
  });

  it('[core:backup-folder-write] the body without a path means the root; the path stays stored when switching to S3 and comes back with the folder only if sent again', async () => {
    await update({ kind: 'folder', path: 'stored' }, NOW);
    await update(s3(SEAL_1), later(1));

    expect((await backupSettingsRow(testDb.db))?.folderPath).toBe('stored');
    expect((await update({ kind: 'folder' }, later(2))).response.destination).toEqual({ kind: 'folder', path: '' });
  });

  it('[core:backup-folder-write] the invalid path is refused at the path field, normalized in NFC before, and nothing changes', async () => {
    for (const path of ['../outside', '/abs', 'a\\b', 'x'.repeat(201)]) {
      expect(await domainErrorOf(update({ kind: 'folder', path }, NOW))).toMatchObject({ kind: 'validation', issues: [{ path: ['path'] }] });
    }
    expect(await backupSettingsRow(testDb.db)).toBeNull();

    const nfc = await update({ kind: 'folder', path: 'cafe\u0301' }, NOW);
    expect(nfc.response.destination).toEqual({ kind: 'folder', path: 'caf\u00e9' });
  });
});

describe('[core:backup-destination-idempotency] idempotency of the destination change', () => {
  it('[core:backup-destination-idempotency] the same key with the same body repeats the response, with no new activity nor new effect', async () => {
    const first = await update(s3(SEAL_1), NOW, 'key-1');
    await core.requestDestinationValidation(fx.ctx, randomUUID(), later(1));
    const before = await backupSettingsRow(testDb.db);

    const second = await update(s3(SEAL_1), later(10), 'key-1');

    expect(second.replayed).toBe(true);
    expect(second.response).toEqual(first.response);
    expect(await backupSettingsRow(testDb.db)).toEqual(before);
    const entries = await adminActivity(testDb.db, fx.workspaceId);
    expect(entries.filter((entry) => entry.operation === 'update_backup_destination')).toHaveLength(1);
    expect(await testDb.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, 'key-1'))).toHaveLength(1);
  });

  it('[core:backup-destination-idempotency] repeating with a new seal of the same secret (the sealing changes each time) is still the same call', async () => {
    const first = await update(s3(SEAL_1), NOW, 'key-2');

    const second = await update(s3(SEAL_2), later(1), 'key-2');

    expect(second).toEqual({ response: first.response, replayed: true });
    expect((await backupSettingsRow(testDb.db))?.s3SecretSealed).toBe(SEAL_1);
  });

  it('[core:backup-destination-idempotency] the same key with another body is an idempotency conflict, and the destination does not change', async () => {
    await update(s3(SEAL_1), NOW, 'key-3');

    for (const other of [s3(SEAL_1, { bucket: 'other-bucket' }), s3(null), { kind: 'folder' } as const]) {
      expect(await domainErrorOf(update(other, later(1), 'key-3'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    }
    expect(await backupSettingsRow(testDb.db)).toMatchObject({ s3Bucket: S3.bucket, destinationKind: 's3' });
  });

  it('[core:backup-destination-idempotency] different keys are different requests, and the same key serves another operation without conflict', async () => {
    await update({ kind: 'folder' }, NOW, 'key-4');
    const other = await update(s3(SEAL_1), later(1), 'key-5');

    expect(other.replayed).toBe(false);
    expect(await adminActivity(testDb.db, fx.workspaceId)).toHaveLength(2);
  });

  it('[core:backup-destination-idempotency] two equal calls at the same time apply the effect only once', async () => {
    const results = await Promise.all([update(s3(SEAL_1), NOW, 'key-6'), update(s3(SEAL_1), NOW, 'key-6'), update(s3(SEAL_1), NOW, 'key-6')]);

    expect(results.map((result) => result.replayed).sort()).toEqual([false, true, true]);
    expect(await adminActivity(testDb.db, fx.workspaceId)).toHaveLength(1);
  });
});

describe('[core:backup-validation-idempotent] idempotency of the validation request', () => {
  const request = (key: string, now: Date) => core.requestDestinationValidation(fx.ctx, key, now);

  it('[core:backup-validation-idempotent] the request with the same key returns the stored response: does not mark again, does not change validation_requested_at and does not write another activity', async () => {
    const first = await request('key-v1', NOW);
    expect(first.replayed).toBe(false);
    expect(first.response.validation).toEqual({ status: 'pending', requestedAt: NOW.toISOString(), validatedAt: null, errorCode: null });
    expect(await ops.takeDestinationValidationRequest(later(1))).toEqual({ requestedAt: NOW });
    expect(await ops.recordDestinationValidation({ requestedAt: NOW, ok: true }, later(2))).toBe(true);
    const before = await backupSettingsRow(testDb.db);

    const second = await request('key-v1', later(30));

    expect(second).toEqual({ response: first.response, replayed: true });
    expect(await backupSettingsRow(testDb.db)).toEqual(before);
    expect(before).toMatchObject({ validationStatus: 'ok', validationRequestedAt: NOW });
    const entries = await adminActivity(testDb.db, fx.workspaceId);
    expect(entries.map((entry) => entry.operation)).toEqual(['request_backup_destination_validation']);
    expect(await testDb.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, 'key-v1'))).toHaveLength(1);
  });

  it('[core:backup-validation-idempotent] another key asks again: the validation goes back to pending with the new date', async () => {
    await request('key-v2', NOW);
    await ops.takeDestinationValidationRequest(later(1));
    await ops.recordDestinationValidation({ requestedAt: NOW, ok: true }, later(2));

    const again = await request('key-v3', later(30));

    expect(again.replayed).toBe(false);
    expect(again.response.validation).toEqual({ status: 'pending', requestedAt: later(30).toISOString(), validatedAt: null, errorCode: null });
    expect(await backupSettingsRow(testDb.db)).toMatchObject({ validationStatus: 'pending', validationRequestedAt: later(30), validationTakenAt: null });
  });

  it('[core:backup-validation-idempotent] two equal calls at the same time mark the request only once', async () => {
    const results = await Promise.all([request('key-v4', NOW), request('key-v4', NOW), request('key-v4', NOW)]);

    expect(results.map((result) => result.replayed).sort()).toEqual([false, true, true]);
    expect((await backupSettingsRow(testDb.db))?.validationRequestedAt).toEqual(NOW);
    expect(await adminActivity(testDb.db, fx.workspaceId)).toHaveLength(1);
  });

  it('[core:backup-validation-idempotent] the same key used in the destination change does not collide with the validation request key', async () => {
    await update({ kind: 'folder' }, NOW, 'key-v5');

    const validationRequest = await request('key-v5', later(1));

    expect(validationRequest.replayed).toBe(false);
    expect(validationRequest.response.validation.requestedAt).toBe(later(1).toISOString());
  });
});
