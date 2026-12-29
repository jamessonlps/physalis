import { expectPostgresRefusal, openTestDb, PG_ERROR, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { backupRuns, backupSettings } from './schema/index.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  await testDb.db.delete(backupRuns);
  await testDb.db.delete(backupSettings);
});

const STARTED = new Date('2026-11-10T10:00:00.000Z');
const FINISHED = new Date('2026-11-10T10:05:00.000Z');
const SHA = 'a'.repeat(64);
const FILE = { fileName: 'physalis-daily-20261110T100000Z-ab12.phsbk', sizeBytes: 1024, sha256: SHA };

type RunValues = typeof backupRuns.$inferInsert;

function run(overrides: Partial<RunValues> = {}): RunValues {
  return { operation: 'backup', trigger: 'scheduled', status: 'running', startedAt: STARTED, destinationKind: 'folder', ...overrides };
}

const finished = (overrides: Partial<RunValues> = {}) => run({ status: 'ok', finishedAt: FINISHED, ...overrides });
const failed = (overrides: Partial<RunValues> = {}) => run({ status: 'failed', finishedAt: FINISHED, errorCode: 'pg_dump_failed', ...overrides });

describe('[db:backup-runs-checks] backup_runs', () => {
  it('[db:backup-runs-checks] accepts the valid combinations of each operation, and the id is generated as a uuidv7', async () => {
    const accepted: RunValues[] = [
      run(),
      finished(FILE),
      failed(),
      failed(FILE),
      run({ operation: 'restore_drill', trigger: 'manual' }),
      finished({ operation: 'restore_drill' }),
      finished({ operation: 'restore_drill', ...FILE }),
      finished({ operation: 'restore', trigger: 'manual' }),
      failed({ operation: 'restore', errorCode: 'database_not_empty' }),
      finished({ operation: 'destination_check', trigger: 'manual', destinationKind: 's3' }),
      failed({ operation: 'destination_check', errorCode: 'access_denied', destinationKind: 's3' }),
      finished({ ...FILE, details: { open_tasks: 12, phase: 'restore_done' } }),
    ];

    for (const values of accepted) await testDb.db.insert(backupRuns).values(values);

    const version = await testDb.pool.query<{ version: number }>('SELECT DISTINCT uuid_extract_version(id) AS version FROM backup_runs');
    expect(version.rows).toEqual([{ version: 7 }]);
    expect((await testDb.db.select().from(backupRuns)).length).toBe(accepted.length);
  });

  it.each([
    ['a run in progress with an end date', run({ finishedAt: FINISHED }), 'backup_runs_finished_check'],
    ['a finished run without an end date', run({ status: 'ok', ...FILE }), 'backup_runs_finished_check'],
    ['a failure without an end date', run({ status: 'failed', errorCode: 'internal' }), 'backup_runs_finished_check'],
    ['an end before the start', finished({ ...FILE, finishedAt: new Date(STARTED.getTime() - 1000) }), 'backup_runs_finished_order_check'],
    ['an error code on a run that succeeded', finished({ ...FILE, errorCode: 'internal' }), 'backup_runs_error_code_check'],
    ['an error code on a run in progress', run({ errorCode: 'internal' }), 'backup_runs_error_code_check'],
    ['a failure without an error code', failed({ errorCode: null }), 'backup_runs_error_code_check'],
    ['a message in place of the error code', failed({ errorCode: 'connection refused at /mnt/c/Users/x' }), 'backup_runs_error_code_format_check'],
    ['an error code in uppercase', failed({ errorCode: 'PG_DUMP_FAILED' }), 'backup_runs_error_code_format_check'],
    ['a successful backup without a file name', finished({ sizeBytes: 1, sha256: SHA }), 'backup_runs_artifact_check'],
    ['a successful backup without a size', finished({ fileName: FILE.fileName, sha256: SHA }), 'backup_runs_artifact_check'],
    ['a successful backup without a sha256', finished({ fileName: FILE.fileName, sizeBytes: 1 }), 'backup_runs_artifact_check'],
    ['a destination check with a file name', finished({ operation: 'destination_check', fileName: FILE.fileName }), 'backup_runs_artifact_check'],
    ['a destination check with a size', finished({ operation: 'destination_check', sizeBytes: 0 }), 'backup_runs_artifact_check'],
    ['a destination check with a sha256', finished({ operation: 'destination_check', sha256: SHA }), 'backup_runs_artifact_check'],
    ['a failed destination check with a file', failed({ operation: 'destination_check', ...FILE }), 'backup_runs_artifact_check'],
    ['an empty file name', finished({ operation: 'restore', fileName: '' }), 'backup_runs_file_name_check'],
    ['a file name with more than 200 characters', finished({ operation: 'restore', fileName: 'a'.repeat(201) }), 'backup_runs_file_name_check'],
    ['a negative size', finished({ operation: 'restore', sizeBytes: -1 }), 'backup_runs_size_check'],
    ['a sha256 outside the format', finished({ operation: 'restore', sha256: 'A'.repeat(64) }), 'backup_runs_sha256_check'],
    ['details that is not an object', finished({ ...FILE, details: [1, 2] }), 'backup_runs_details_check'],
  ])('[db:backup-runs-checks] refuses %s', async (_case, values, constraint) => {
    await expectPostgresRefusal(testDb.db.insert(backupRuns).values(values), { code: PG_ERROR.checkViolation, constraint });
  });

  it('[db:backup-runs-checks] the trigger is required in every operation', async () => {
    for (const operation of ['backup', 'restore_drill', 'restore', 'destination_check'] as const) {
      await expectPostgresRefusal(
        testDb.pool.query(
          `INSERT INTO backup_runs (operation, status, started_at, destination_kind) VALUES ($1, 'running', now(), 'folder')`,
          [operation],
        ),
        { code: PG_ERROR.notNullViolation },
      );
    }
  });

  it('[db:backup-runs-checks] refuses operation, trigger, state and destination outside the enums', async () => {
    for (const [column, value] of [
      ['operation', 'dump'],
      ['trigger', 'cron'],
      ['status', 'done'],
      ['destination_kind', 'ftp'],
    ] as const) {
      const values = { operation: 'backup', trigger: 'manual', status: 'running', destination_kind: 'folder', [column]: value };
      await expectPostgresRefusal(
        testDb.pool.query(
          `INSERT INTO backup_runs (operation, trigger, status, started_at, destination_kind) VALUES ($1, $2, $3, now(), $4)`,
          [values.operation, values.trigger, values.status, values.destination_kind],
        ),
        { code: '22P02' },
      );
    }
  });

  it('[db:backup-runs-checks] the table belongs to the installation: no column or foreign key points to a workspace', async () => {
    const columns = await testDb.pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name IN ('backup_runs', 'backup_settings') AND column_name LIKE '%workspace%'`,
    );
    const foreignKeys = await testDb.pool.query(
      `SELECT 1 FROM pg_constraint WHERE contype = 'f' AND conrelid IN ('backup_runs'::regclass, 'backup_settings'::regclass)`,
    );
    expect(columns.rows).toEqual([]);
    expect(foreignKeys.rows).toEqual([]);
  });
});

type SettingsValues = typeof backupSettings.$inferInsert;

const S3_FIELDS = {
  s3Endpoint: 'https://s3.example.test',
  s3Region: 'us-east-1',
  s3Bucket: 'my-bucket',
  s3Prefix: 'physalis/',
  s3ForcePathStyle: true,
  s3AccessKeyId: 'AKIAEXAMPLE',
  s3SecretSealed: 'physalis-sealed-v1:AAAA',
};

describe('[db:backup-runs-checks] backup_settings', () => {
  it('[db:backup-runs-checks] one row only per installation, with the folder default and the never validation', async () => {
    await testDb.db.insert(backupSettings).values({});

    const [row] = await testDb.db.select().from(backupSettings);
    expect(row).toMatchObject({ singleton: true, destinationKind: 'folder', validationStatus: 'never', opsHeartbeatAt: null, s3SecretSealed: null });
    await expectPostgresRefusal(testDb.db.insert(backupSettings).values({}), { code: PG_ERROR.uniqueViolation, constraint: 'backup_settings_pkey' });
    await expectPostgresRefusal(testDb.db.insert(backupSettings).values({ singleton: false }), {
      code: PG_ERROR.checkViolation,
      constraint: 'backup_settings_singleton_check',
    });
    const columns = await testDb.pool.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'backup_settings' AND column_name = 'id'`);
    expect(columns.rows).toEqual([]);
  });

  it('[db:backup-runs-checks] accepts the full S3 with the seal, the published key and the validation in each state', async () => {
    const accepted: SettingsValues[] = [
      { destinationKind: 's3', ...S3_FIELDS },
      { destinationKind: 'folder', ...S3_FIELDS },
      { opsPublicKey: 'physalis-x25519-v1:' + 'A'.repeat(43), opsKeyId: 'abcdef01', opsHeartbeatAt: STARTED },
      { validationStatus: 'pending', validationRequestedAt: STARTED },
      { validationStatus: 'ok', validatedAt: FINISHED },
      { validationStatus: 'failed', validatedAt: FINISHED, validationErrorCode: 'access_denied' },
    ];

    for (const values of accepted) {
      await testDb.db.delete(backupSettings);
      await testDb.db.insert(backupSettings).values(values);
    }
  });

  it.each([
    ['S3 fields without the seal', { ...S3_FIELDS, s3SecretSealed: null }, 'backup_settings_s3_fields_check'],
    ['only the S3 endpoint', { s3Endpoint: 'https://s3.example.test' }, 'backup_settings_s3_fields_check'],
    ['only the secret seal', { s3SecretSealed: 'physalis-sealed-v1:AAAA' }, 'backup_settings_s3_fields_check'],
    ['an S3 destination with no S3 field', { destinationKind: 's3' }, 'backup_settings_s3_destination_check'],
    ['a public key without the key id', { opsPublicKey: 'physalis-x25519-v1:' + 'A'.repeat(43) }, 'backup_settings_ops_key_check'],
    ['a key id without the public key', { opsKeyId: 'abcdef01' }, 'backup_settings_ops_key_check'],
    ['a pending validation without the request date', { validationStatus: 'pending' }, 'backup_settings_validation_requested_check'],
    ['a failed validation without a code', { validationStatus: 'failed' }, 'backup_settings_validation_error_check'],
    ['an error code with an approved validation', { validationStatus: 'ok', validationErrorCode: 'access_denied' }, 'backup_settings_validation_error_check'],
    ['a message in place of the validation code', { validationStatus: 'failed', validationErrorCode: 'Access Denied for bucket x' }, 'backup_settings_validation_error_format_check'],
  ] satisfies [string, SettingsValues, string][])('[db:backup-runs-checks] refuses %s', async (_case, values, constraint) => {
    await expectPostgresRefusal(testDb.db.insert(backupSettings).values(values), { code: PG_ERROR.checkViolation, constraint });
  });

  it('[db:backup-runs-checks] the row does not store the S3 secret in clear text: only the seal, as text', async () => {
    const columns = await testDb.pool.query<{ column_name: string; data_type: string }>(
      `SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'backup_settings' AND column_name LIKE '%secret%'`,
    );
    expect(columns.rows).toEqual([{ column_name: 's3_secret_sealed', data_type: 'text' }]);
  });
});

describe('[db:backup-folder-check] the destination folder of the folder-type destination', () => {
  it('[db:backup-folder-check] is born empty (the root) and accepts relative paths, with a space, an accent, a hidden segment and 200 characters', async () => {
    await testDb.db.insert(backupSettings).values({});
    const [row] = await testDb.db.select({ folderPath: backupSettings.folderPath }).from(backupSettings);
    expect(row).toEqual({ folderPath: '' });

    for (const folderPath of ['a', 'a/b', 'Physalis backups/2026', 'café', '.hidden/x', 'x'.repeat(200)]) {
      await testDb.db.delete(backupSettings);
      await testDb.db.insert(backupSettings).values({ folderPath });
    }
  });

  it.each([
    ['..', '..'],
    ['.. in the middle', 'a/../b'],
    ['.. at the end', 'a/..'],
    ['.', 'a/./b'],
    ['a leading slash', '/a'],
    ['only the slash', '/'],
    ['a trailing slash', 'a/'],
    ['a double slash', 'a//b'],
    ['a backslash', 'a\\b'],
    ['a line break', 'a\nb'],
    ['more than 200 characters', 'x'.repeat(201)],
  ])('[db:backup-folder-check] refuses %s', async (_case, folderPath) => {
    await expectPostgresRefusal(testDb.db.insert(backupSettings).values({ folderPath }), { code: PG_ERROR.checkViolation, constraint: 'backup_settings_folder_path_check' });
  });
});
