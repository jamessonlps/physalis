import { backupSettingsRow, createCoreFixture, domainErrorOf, openTestDb, resetBackup, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore, BackupOps } from '../../../api-core.ts';
import { createBackupOps, createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let ops: BackupOps;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  ops = createBackupOps(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  await resetBackup(testDb.db);
  fx = await createCoreFixture(testDb.db, 'Validation workspace');
});

const T0 = new Date('2026-11-10T12:00:00.000Z');
const at = (minutes: number, seconds = 0) => new Date(T0.getTime() + (minutes * 60 + seconds) * 1000);
const KEY = 'physalis-x25519-v1:' + 'B'.repeat(43);
const KEY_2 = 'physalis-x25519-v1:' + 'C'.repeat(43);
const SEAL = 'physalis-sealed-v1:SEAL';
const S3 = {
  kind: 's3',
  endpoint: 'https://s3.example.test',
  region: 'us-east-1',
  bucket: 'my-bucket',
  prefix: '',
  forcePathStyle: true,
  accessKeyId: 'AKIAEXAMPLE',
  secretSealed: SEAL,
} as const;

const validation = async (now = at(60)) => (await core.getBackupOverview(fx.ctx, now)).validation;

describe('[core:backup-validation] request, taking and result of the destination validation', () => {
  it('[core:backup-validation] the request leaves the validation pending with the date; the taking returns that date; the result approves it', async () => {
    const requested = await core.requestDestinationValidation(fx.ctx, randomUUID(), at(1));

    expect(requested.response).toEqual({ validation: { status: 'pending', requestedAt: at(1).toISOString(), validatedAt: null, errorCode: null } });

    const taken = await ops.takeDestinationValidationRequest(at(2));
    expect(taken).toEqual({ requestedAt: at(1) });
    expect(await validation()).toEqual({ status: 'pending', requestedAt: at(1).toISOString(), validatedAt: null, errorCode: null });

    expect(await ops.recordDestinationValidation({ requestedAt: at(1), ok: true }, at(3))).toBe(true);

    expect(await validation()).toEqual({ status: 'ok', requestedAt: at(1).toISOString(), validatedAt: at(3).toISOString(), errorCode: null });
    expect((await core.getBackupOverview(fx.ctx, at(60))).evaluation.reasons).not.toContain('destination_not_validated');
  });

  it('[core:backup-validation] the failed result keeps only the code, and a new request goes back to pending and clears the code', async () => {
    await core.requestDestinationValidation(fx.ctx, randomUUID(), at(1));
    await ops.takeDestinationValidationRequest(at(2));

    await ops.recordDestinationValidation({ requestedAt: at(1), ok: false, errorCode: 'invalid_credentials' }, at(3));

    expect(await validation()).toEqual({ status: 'failed', requestedAt: at(1).toISOString(), validatedAt: at(3).toISOString(), errorCode: 'invalid_credentials' });

    await core.requestDestinationValidation(fx.ctx, randomUUID(), at(10));

    expect(await validation()).toEqual({ status: 'pending', requestedAt: at(10).toISOString(), validatedAt: null, errorCode: null });
    expect(await ops.takeDestinationValidationRequest(at(11))).toEqual({ requestedAt: at(10) });
  });

  it('[core:backup-validation] the taking is single: once taken, the request does not come out again, and with no pending request there is nothing to take', async () => {
    expect(await ops.takeDestinationValidationRequest(at(0))).toBeNull();
    await core.requestDestinationValidation(fx.ctx, randomUUID(), at(1));

    const first = await ops.takeDestinationValidationRequest(at(2));
    const second = await ops.takeDestinationValidationRequest(at(2, 1));

    expect(first).toEqual({ requestedAt: at(1) });
    expect(second).toBeNull();
    await ops.recordDestinationValidation({ requestedAt: at(1), ok: true }, at(3));
    expect(await ops.takeDestinationValidationRequest(at(4))).toBeNull();
  });

  it('[core:backup-validation] two simultaneous takings do not get the same request', async () => {
    for (let round = 0; round < 5; round += 1) {
      await core.requestDestinationValidation(fx.ctx, randomUUID(), at(round * 100 + 1));

      const results = await Promise.all(Array.from({ length: 8 }, () => ops.takeDestinationValidationRequest(at(round * 100 + 2))));

      expect(results.filter((result) => result !== null)).toEqual([{ requestedAt: at(round * 100 + 1) }]);
      await ops.recordDestinationValidation({ requestedAt: at(round * 100 + 1), ok: true }, at(round * 100 + 3));
    }
  });

  it('[core:backup-validation] the request taken and never completed (ops fell) can only be taken again after 10 minutes', async () => {
    await core.requestDestinationValidation(fx.ctx, randomUUID(), at(0));
    await ops.takeDestinationValidationRequest(at(1));

    expect(await ops.takeDestinationValidationRequest(at(10, 59))).toBeNull();
    expect(await ops.takeDestinationValidationRequest(at(11, 1))).toEqual({ requestedAt: at(0) });
    expect(await ops.takeDestinationValidationRequest(at(12))).toBeNull();
  });

  it('[core:backup-validation] the result of a request that is no longer the pending one is discarded: the destination changed, or the person asked again, while ops was validating', async () => {
    await core.requestDestinationValidation(fx.ctx, randomUUID(), at(1));
    await ops.takeDestinationValidationRequest(at(2));
    await core.updateBackupDestination(fx.ctx, S3, randomUUID(), at(3));

    expect(await ops.recordDestinationValidation({ requestedAt: at(1), ok: true }, at(4))).toBe(false);

    expect(await validation()).toEqual({ status: 'pending', requestedAt: at(3).toISOString(), validatedAt: null, errorCode: null });
    expect(await ops.takeDestinationValidationRequest(at(5))).toEqual({ requestedAt: at(3) });
    expect(await ops.recordDestinationValidation({ requestedAt: at(3), ok: false, errorCode: 'bucket_not_found' }, at(6))).toBe(true);
    expect((await validation()).errorCode).toBe('bucket_not_found');
  });

  it('[core:backup-validation] the result with no taking, no request or already written changes nothing', async () => {
    expect(await ops.recordDestinationValidation({ requestedAt: at(0), ok: true }, at(1))).toBe(false);
    expect(await backupSettingsRow(testDb.db)).toBeNull();

    await core.requestDestinationValidation(fx.ctx, randomUUID(), at(2));
    expect(await ops.recordDestinationValidation({ requestedAt: at(2), ok: true }, at(3))).toBe(false);
    expect((await validation()).status).toBe('pending');

    await ops.takeDestinationValidationRequest(at(4));
    expect(await ops.recordDestinationValidation({ requestedAt: at(2), ok: true }, at(5))).toBe(true);
    expect(await ops.recordDestinationValidation({ requestedAt: at(2), ok: false, errorCode: 'timeout' }, at(6))).toBe(false);
    expect((await validation()).status).toBe('ok');
  });

  it('[core:backup-validation] only the person requests validation: the agent is forbidden', async () => {
    const agent = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };

    expect(await domainErrorOf(core.requestDestinationValidation(agent, randomUUID(), at(0)))).toEqual({ kind: 'forbidden' });
    expect(await backupSettingsRow(testDb.db)).toBeNull();
  });
});

describe('[core:backup-heartbeat] service public key and heartbeat', () => {
  it('[core:backup-heartbeat] the heartbeat keeps the service active for 5 minutes; past that, stopped, and the overview warns', async () => {
    await ops.recordOpsHeartbeat(at(0));

    const alive = await core.getBackupOverview(fx.ctx, at(5));
    const stopped = await core.getBackupOverview(fx.ctx, at(5, 1));

    expect(alive.serviceActive).toBe(true);
    expect(alive.evaluation.reasons).not.toContain('service_stopped');
    expect(stopped.serviceActive).toBe(false);
    expect(stopped.evaluation.reasons).toContain('service_stopped');
  });

  it('[core:backup-heartbeat] each heartbeat renews the previous one, without creating another row', async () => {
    await ops.recordOpsHeartbeat(at(0));
    await ops.recordOpsHeartbeat(at(10));

    expect((await backupSettingsRow(testDb.db))?.opsHeartbeatAt).toEqual(at(10));
    expect((await core.getBackupOverview(fx.ctx, at(14))).serviceActive).toBe(true);
    const rows = await testDb.pool.query('SELECT 1 FROM backup_settings');
    expect(rows.rowCount).toBe(1);
  });

  it('[core:backup-heartbeat] ops publishes the public key and the key id; the person reads the key to seal; republishing changes it, without touching the heartbeat', async () => {
    expect(await core.getBackupSealingKey(fx.ctx)).toBeNull();
    await ops.recordOpsHeartbeat(at(0));

    await ops.publishOpsKey(KEY, 'abcdef01', at(1));

    expect(await core.getBackupSealingKey(fx.ctx)).toBe(KEY);
    expect(await backupSettingsRow(testDb.db)).toMatchObject({ opsPublicKey: KEY, opsKeyId: 'abcdef01', opsHeartbeatAt: at(0) });

    await ops.publishOpsKey(KEY_2, '01234567', at(2));
    await ops.recordOpsHeartbeat(at(3));

    expect(await core.getBackupSealingKey(fx.ctx)).toBe(KEY_2);
    expect(await backupSettingsRow(testDb.db)).toMatchObject({ opsPublicKey: KEY_2, opsKeyId: '01234567', opsHeartbeatAt: at(3) });
  });

  it('[core:backup-heartbeat] the public key and the id out of the format are refused, and nothing is written', async () => {
    const bad: [string, string][] = [
      ['secret-in-light', 'abcdef01'],
      ['physalis-x25519-v1:short', 'abcdef01'],
      [KEY, 'ABCDEF01'],
      [KEY, 'abc'],
    ];
    for (const [publicKey, keyId] of bad) {
      expect(await domainErrorOf(ops.publishOpsKey(publicKey, keyId, at(0)))).toMatchObject({ kind: 'validation' });
    }
    expect(await backupSettingsRow(testDb.db)).toBeNull();
  });

  it('[core:backup-heartbeat] only the person reads the key: the agent is forbidden', async () => {
    await ops.publishOpsKey(KEY, 'abcdef01', at(0));
    const agent = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };

    expect(await domainErrorOf(core.getBackupSealingKey(agent))).toEqual({ kind: 'forbidden' });
  });
});
