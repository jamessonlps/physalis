import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, domainErrorOf, openTestDb, resetBackup, type CoreFixture, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore, BackupOps } from '../../../api-core.ts';
import { createBackupOps, createCore } from '../../../create-core.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let core: ApiCore;
let ops: BackupOps;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb({ max: 5 });
  core = createCore(testDb.db);
  ops = createBackupOps(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  await resetBackup(testDb.db);
  fx = await createCoreFixture(testDb.db, 'Workspace of the backup spans');
  exporter.reset();
});

const NOW = new Date('2026-11-10T12:00:00.000Z');
const SECRET_MARKERS = ['SEAL-SECRET', 'physalis-sealed', 's3.private.example.test', 'bucket-private', 'AKIAPRIVATE', 'x25519'];

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

function backupSpans(): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => span.name.startsWith('backup'));
}

describe('[core:backup-spans-no-secret] backup spans', () => {
  it('[core:backup-spans-no-secret] each backup function generates the convention span, only with allowed attributes, with no secret, endpoint, bucket or message', async () => {
    const destination = {
      kind: 's3',
      endpoint: 'https://s3.private.example.test',
      region: 'us-east-1',
      bucket: 'bucket-private',
      prefix: '',
      forcePathStyle: true,
      accessKeyId: 'AKIAPRIVATE',
      secretSealed: 'physalis-sealed-v1:SEAL-SECRET',
    } as const;
    await ops.publishOpsKey('physalis-x25519-v1:' + 'D'.repeat(43), 'abcdef01', NOW);
    await ops.recordOpsHeartbeat(NOW);
    await core.updateBackupDestination(fx.ctx, destination, randomUUID(), NOW);
    await core.getBackupSealingKey(fx.ctx);
    await core.requestDestinationValidation(fx.ctx, randomUUID(), NOW);
    await ops.takeDestinationValidationRequest(NOW);
    await ops.recordDestinationValidation({ requestedAt: NOW, ok: false, errorCode: 'access_denied' }, NOW);
    await ops.readBackupDestinationForOps();
    const run = await ops.startBackupRun({ operation: 'backup', trigger: 'manual', destinationKind: 's3' }, NOW);
    await ops.finishBackupRun(run.id, { ok: false, errorCode: 'pg_dump_failed' }, NOW);
    await ops.withBackupLock(() => Promise.resolve());
    await core.getBackupOverview(fx.ctx, NOW);

    const spans = backupSpans();
    expect(spans.map((span) => span.name).sort()).toEqual([
      'backup_destination.read_for_ops',
      'backup_destination.update',
      'backup_lock.run',
      'backup_ops.heartbeat',
      'backup_ops_key.publish',
      'backup_overview.read',
      'backup_run.finish',
      'backup_run.start',
      'backup_sealing_key.read',
      'backup_validation.record',
      'backup_validation.request',
      'backup_validation.take',
    ]);
    for (const span of spans) {
      expect(span.attributes['feature']).toBe('backup');
      expect(span.attributes['session_id']).toBe('none');
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key), `${span.name}: ${key}`).toBe(true);
      for (const marker of SECRET_MARKERS) expect(exported(span), span.name).not.toContain(marker);
    }
    const byName = (name: string) => spans.find((span) => span.name === name);
    expect(byName('backup_overview.read')?.attributes['workspace_id']).toBe(fx.workspaceId);
    expect(byName('backup_destination.update')?.attributes['workspace_id']).toBe(fx.workspaceId);
    expect(byName('backup_run.start')?.attributes).toMatchObject({ workspace_id: 'none', 'backup.operation': 'backup' });
    expect(byName('backup_run.finish')?.attributes).toMatchObject({ 'backup.status': 'failed', 'backup.error_code': 'pg_dump_failed' });
    expect(byName('backup_validation.record')?.attributes).toMatchObject({ 'backup.status': 'failed' });
  });

  it('[core:backup-spans-no-secret] a domain failure of a write leaves the span with the error type, without the secret or the message', async () => {
    const error = await domainErrorOf(
      core.updateBackupDestination(
        fx.ctx,
        { kind: 's3', endpoint: 'https://s3.private.example.test', region: 'us-east-1', bucket: 'bucket-private', prefix: '', forcePathStyle: true, accessKeyId: 'AKIAPRIVATE', secretSealed: null },
        randomUUID(),
        NOW,
      ),
    );

    expect(error.kind).toBe('validation');
    const spans = backupSpans();
    expect(spans.map((span) => span.name)).toEqual(['backup_destination.update']);
    for (const span of spans) for (const marker of SECRET_MARKERS) expect(exported(span)).not.toContain(marker);
  });

  it('[core:backup-spans-no-secret] the lock that is not obtained marks the span as busy', async () => {
    let inner: { status: string } | undefined;
    await ops.withBackupLock(async () => {
      inner = await createBackupOps(testDb.db).withBackupLock(() => Promise.resolve());
    });

    const spans = backupSpans().filter((span) => span.name === 'backup_lock.run');
    expect(inner).toEqual({ status: 'busy' });
    expect(spans.map((span) => span.attributes['backup.status'])).toEqual(['busy', undefined]);
  });
});
