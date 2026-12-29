import { backupSettings } from '@physalis/db';
import { backupSettingsRow, domainErrorOf, openTestDb, resetBackup, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { BackupOps } from '../domain/port.ts';
import { createBackupOps } from '../../../create-core.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let ops: BackupOps;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb();
  ops = createBackupOps(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  await resetBackup(testDb.db);
  exporter.reset();
});

const publicKey = (): string => `physalis-x25519-v1:${randomBytes(32).toString('base64url')}`;
const keyId = (): string => randomBytes(4).toString('hex');
const sealed = (): string => `physalis-sealed-v1:${randomBytes(80).toString('base64url')}`;
const T0 = new Date('2026-11-19T10:00:00.000Z');

async function storeS3(seal: string, destinationKind: 'folder' | 's3'): Promise<void> {
  await testDb.db.insert(backupSettings).values({
    singleton: true,
    destinationKind,
    s3Endpoint: 'https://s3.example.test',
    s3Region: 'us-east-1',
    s3Bucket: 'physalis-backup',
    s3Prefix: '',
    s3ForcePathStyle: true,
    s3AccessKeyId: 'AKEXAMPLE',
    s3SecretSealed: seal,
  });
}

describe('[core:rotation-key-state] key state for ops', () => {
  it('[core:rotation-key-state] no row: id and seal null; with the key published: the id', async () => {
    expect(await ops.readKeyStateForOps()).toEqual({ publishedKeyId: null, sealedSecret: null });
    expect(await backupSettingsRow(testDb.db)).toBeNull();

    const id = keyId();
    await ops.publishOpsKey(publicKey(), id, T0);

    expect(await ops.readKeyStateForOps()).toEqual({ publishedKeyId: id, sealedSecret: null });
    expect(exporter.getFinishedSpans().map((span) => span.name)).toContain('backup_ops_key.read');
  });

  it('[core:rotation-key-state] the stored seal also comes with the folder destination', async () => {
    const seal = sealed();
    await storeS3(seal, 'folder');

    expect(await ops.readKeyStateForOps()).toEqual({ publishedKeyId: null, sealedSecret: seal });
    expect(await ops.readBackupDestinationForOps()).toEqual({ kind: 'folder', path: '' });
  });
});

describe('[core:rotation-atomic-commit] closing the rotation', () => {
  it('[core:rotation-atomic-commit] swaps seal, public key and id together when the stored seal is the expected one', async () => {
    const oldSeal = sealed();
    await storeS3(oldSeal, 's3');
    await ops.publishOpsKey(publicKey(), keyId(), T0);
    const next = { publicKey: publicKey(), keyId: keyId(), sealedSecret: sealed() };

    expect(await ops.commitKeyRotation({ expectedSealedSecret: oldSeal, ...next }, new Date(T0.getTime() + 60_000))).toBe(true);

    const row = await backupSettingsRow(testDb.db);
    expect(row).toMatchObject({ opsPublicKey: next.publicKey, opsKeyId: next.keyId, s3SecretSealed: next.sealedSecret, destinationKind: 's3', s3Bucket: 'physalis-backup' });
    expect(row?.updatedAt).toEqual(new Date(T0.getTime() + 60_000));
    expect(exporter.getFinishedSpans().map((span) => span.name)).toContain('backup_ops_key.commit_rotation');
  });

  it('[core:rotation-atomic-commit] stored seal different from the expected one: false and nothing changes', async () => {
    const current = sealed();
    await storeS3(current, 'folder');
    const pub = publicKey();
    const id = keyId();
    await ops.publishOpsKey(pub, id, T0);
    const before = await backupSettingsRow(testDb.db);

    expect(await ops.commitKeyRotation({ expectedSealedSecret: sealed(), sealedSecret: sealed(), publicKey: publicKey(), keyId: keyId() }, new Date())).toBe(false);
    expect(await ops.commitKeyRotation({ expectedSealedSecret: null, sealedSecret: null, publicKey: publicKey(), keyId: keyId() }, new Date())).toBe(false);

    expect(await backupSettingsRow(testDb.db)).toEqual(before);
  });

  it('[core:rotation-atomic-commit] no seal: only publishes, even without the configuration row', async () => {
    const pub = publicKey();
    const id = keyId();

    expect(await ops.commitKeyRotation({ expectedSealedSecret: null, sealedSecret: null, publicKey: pub, keyId: id }, T0)).toBe(true);

    expect(await backupSettingsRow(testDb.db)).toMatchObject({ opsPublicKey: pub, opsKeyId: id, s3SecretSealed: null, destinationKind: 'folder' });
  });

  it('[core:rotation-atomic-commit] a seal that no key opens stays as it is and the key is published', async () => {
    const kept = sealed();
    await storeS3(kept, 'folder');
    const id = keyId();

    expect(await ops.commitKeyRotation({ expectedSealedSecret: kept, sealedSecret: null, publicKey: publicKey(), keyId: id }, T0)).toBe(true);

    expect(await backupSettingsRow(testDb.db)).toMatchObject({ opsKeyId: id, s3SecretSealed: kept });
  });

  it('[core:rotation-atomic-commit] invalid input is validation and nothing is written', async () => {
    const base = { expectedSealedSecret: null, sealedSecret: null, publicKey: publicKey(), keyId: keyId() };

    expect(await domainErrorOf(ops.commitKeyRotation({ ...base, publicKey: 'key' }, T0))).toMatchObject({ kind: 'validation', issues: [{ path: ['publicKey'] }] });
    expect(await domainErrorOf(ops.commitKeyRotation({ ...base, keyId: 'XYZ' }, T0))).toMatchObject({ kind: 'validation', issues: [{ path: ['keyId'] }] });
    expect(await domainErrorOf(ops.commitKeyRotation({ ...base, expectedSealedSecret: 'secret' }, T0))).toMatchObject({ kind: 'validation', issues: [{ path: ['expectedSealedSecret'] }] });
    expect(await domainErrorOf(ops.commitKeyRotation({ ...base, sealedSecret: 'secret' }, T0))).toMatchObject({ kind: 'validation', issues: [{ path: ['sealedSecret'] }] });
    expect(await domainErrorOf(ops.commitKeyRotation({ ...base, sealedSecret: sealed() }, T0))).toMatchObject({
      kind: 'validation',
      issues: [{ path: ['sealedSecret'], code: 'not_allowed' }],
    });

    expect(await backupSettingsRow(testDb.db)).toBeNull();
  });
});
