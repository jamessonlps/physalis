import { encryptFile, generateMasterKey, objectCopyName, parseBackupManifestJson, type MasterKey } from '@physalis/backup';
import { createObjectStorage, migrateDatabase, StorageFailure, type ObjectStorage } from '@physalis/core';
import {
  backupRunRowsFor,
  createMemoryLog,
  queryRows,
  readObject,
  seedAttachment,
  seedRestoreData,
  startOpsWorld,
  startPostgresServer,
  startTestS3,
  type MemoryLog,
  type OpsWorld,
  type RunningPostgresServer,
  type RunningTestS3,
  type SeededAttachment,
  type ServerDatabase,
} from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readOpsConfig, readRecoverConfig } from '../config.ts';
import type { RecoverOutcome } from '../recover/command.ts';
import { openBaseContext, openOpsContext, type OpsContext } from './context.ts';
import { runRecover } from './recover.ts';
import { runRestoreDrill } from './restore-drill.ts';
import { runBackup } from './run-backup.ts';

let world: OpsWorld;
let target: RunningPostgresServer;
let masterKey: MasterKey;
let s3: RunningTestS3;
let storage: ObjectStorage;
const toClose: (() => Promise<void>)[] = [];

beforeAll(async () => {
  world = await startOpsWorld('attachments-restore');
  masterKey = await generateMasterKey(world.keyFile);
  [target, s3] = await Promise.all([startPostgresServer(), startTestS3()]);
  storage = createObjectStorage({ endpoint: s3.endpoint, bucket: s3.bucket, region: s3.region, ...s3.app });
}, 300_000);

afterAll(async () => {
  for (const close of toClose.reverse()) await close();
  await target.stop();
  await s3.stop();
  await world.stop();
});

const SLOW = { timeout: 300_000 };
const neverAborted = () => new AbortController().signal;
let sequence = 0;

function s3Env(): Record<string, string> {
  return { S3_ENDPOINT: s3.endpoint, S3_BUCKET: s3.bucket, S3_REGION: s3.region, S3_ACCESS_KEY_ID: s3.app.accessKeyId, S3_SECRET_ACCESS_KEY: s3.app.secretAccessKey };
}

interface Source {
  readonly db: ServerDatabase;
  readonly folder: string;
  readonly workDir: string;
  readonly log: MemoryLog;
  readonly ctx: OpsContext;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly tasks: number;
}

async function setupSource(): Promise<Source> {
  sequence += 1;
  const db = await world.server.createDatabase();
  await migrateDatabase(db.url);
  const seed = await seedRestoreData(db.url);
  const workspaceId = seed.workspaceIds[0] ?? '';
  const actor = (await queryRows(db.url, `SELECT id FROM actors WHERE workspace_id = $1 AND kind = 'user' LIMIT 1`, [workspaceId]))[0]?.['id'];
  const folder = await world.newDir(`destination-${String(sequence)}`);
  const workDir = await world.newDir(`work-${String(sequence)}`);
  const log = createMemoryLog();
  const opened = await openOpsContext(readOpsConfig(world.envFor(db, { BACKUP_FOLDER: folder, OPS_WORK_DIR: workDir, ...s3Env() })), log);
  toClose.push(() => opened.close());
  return { db, folder, workDir, log, ctx: opened.context, workspaceId, actorId: String(actor), tasks: seed.tasks };
}

function attach(source: Source, bytes: Buffer = randomBytes(2500)): Promise<SeededAttachment> {
  return seedAttachment(source.db.url, { workspaceId: source.workspaceId, actorId: source.actorId, bytes }, storage);
}

async function backup(source: Source): Promise<string> {
  const outcome = await runBackup(source.ctx, { trigger: 'manual', signal: neverAborted() });
  if (outcome.status !== 'ok') throw new Error(`the test backup failed: ${outcome.status}`);
  return outcome.fileName;
}

async function flipByte(path: string, position: number): Promise<void> {
  const bytes = await readFile(path);
  bytes[position] = (bytes[position] ?? 0) ^ 0x01;
  await writeFile(path, bytes);
}

async function replaceCopy(source: Source, file: SeededAttachment, bytes: Buffer): Promise<void> {
  const plain = join(world.root, `${randomUUID()}.plain`);
  await writeFile(plain, bytes);
  await encryptFile(masterKey, plain, join(source.folder, objectCopyName(file.key)));
}

async function citeUnknownKey(source: Source, fileName: string): Promise<{ path: string; original: string }> {
  const path = join(source.folder, fileName.replace(/\.phsbk$/, '.json'));
  const original = await readFile(path, 'utf8');
  const manifest = parseBackupManifestJson(original);
  const unknown = { key: `${randomUUID()}/${randomUUID()}`, sizeBytes: 10 };
  const objects = [...(manifest.objects ?? []), unknown].sort((a, b) => (a.key < b.key ? -1 : 1));
  await writeFile(path, JSON.stringify({ ...manifest, objects }));
  return { path, original };
}

async function makeLegacyManifest(source: Source, fileName: string): Promise<void> {
  const path = join(source.folder, fileName.replace(/\.phsbk$/, '.json'));
  const manifest: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (typeof manifest !== 'object' || manifest === null) throw new Error('unexpected manifest');
  await writeFile(path, JSON.stringify(Object.fromEntries(Object.entries(manifest).filter(([name]) => name !== 'objects'))));
}

const TEMP_PREFIX = 'physalis_restore_';
const temporaryDatabases = async (source: Source): Promise<string[]> =>
  (await queryRows(source.db.url, 'SELECT datname FROM pg_database WHERE starts_with(datname, $1) ORDER BY datname', [TEMP_PREFIX])).map((row) => String(row['datname']));

describe('[ops:restore-attachments] attachments in the tested restore', () => {
  it('[ops:restore-opens-attachments] opens the sample (up to 10) of the copies, checks sha256 and size against the restored database and reports objectsOpened, without writing to the bucket', SLOW, async () => {
    const source = await setupSource();
    const files: SeededAttachment[] = [];
    for (let index = 0; index < 12; index += 1) files.push(await attach(source, randomBytes(100 + index)));
    const fileName = await backup(source);
    const [first] = files;
    await storage.remove(first?.key ?? '');

    const outcome = await runRestoreDrill(source.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(outcome).toEqual({ status: 'ok', fileName, tasksOpened: source.tasks, tasksTotal: source.tasks, objectsOpened: 10, objectsTotal: 12 });
    expect(await storage.head(first?.key ?? '')).toBeNull();
    const [run] = (await backupRunRowsFor(source.db.url)).filter((row) => row['operation'] === 'restore_drill');
    expect(run).toMatchObject({ status: 'ok' });
    expect(run?.['details']).toMatchObject({ objects_in_backup: 12, objects_opened: 10 });
    expect(await temporaryDatabases(source)).toEqual([]);
    expect(await readdir(source.workDir)).toEqual([]);
  });

  it('[ops:restore-opens-attachments] the backup from before the attachment copy (manifest without objects) opens zero and the round passes', SLOW, async () => {
    const source = await setupSource();
    await attach(source);
    const fileName = await backup(source);
    await makeLegacyManifest(source, fileName);

    const outcome = await runRestoreDrill(source.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(outcome).toMatchObject({ status: 'ok', fileName, objectsOpened: 0, objectsTotal: 0 });
  });

  it('[ops:restore-missing-copy] a copy in the index missing from the destination fails the round with backup_not_found, and nothing from the round is left', SLOW, async () => {
    const source = await setupSource();
    const file = await attach(source);
    await attach(source);
    await backup(source);
    await rm(join(source.folder, objectCopyName(file.key)));

    const outcome = await runRestoreDrill(source.ctx, { trigger: 'manual', signal: neverAborted() });

    expect(outcome).toEqual({ status: 'failed', errorCode: 'backup_not_found' });
    expect((await backupRunRowsFor(source.db.url)).filter((row) => row['operation'] === 'restore_drill')[0]).toMatchObject({ status: 'failed', error_code: 'backup_not_found' });
    expect(await temporaryDatabases(source)).toEqual([]);
    expect(await readdir(source.workDir)).toEqual([]);
  });

  it('[ops:restore-tampered-copy] a copy with a byte swapped and the same size fails the round with tampered_file; truncated too; other content encrypted with the same key gives checksum_mismatch', SLOW, async () => {
    const source = await setupSource();
    const file = await attach(source, randomBytes(4000));
    await backup(source);
    const copy = join(source.folder, objectCopyName(file.key));
    const intact = await readFile(copy);

    await flipByte(copy, 40);
    expect(await runRestoreDrill(source.ctx, { trigger: 'manual', signal: neverAborted() })).toEqual({ status: 'failed', errorCode: 'tampered_file' });

    await writeFile(copy, intact.subarray(0, intact.length - 1));
    expect(await runRestoreDrill(source.ctx, { trigger: 'manual', signal: neverAborted() })).toEqual({ status: 'failed', errorCode: 'tampered_file' });

    await replaceCopy(source, file, randomBytes(file.sizeBytes));
    expect(await runRestoreDrill(source.ctx, { trigger: 'manual', signal: neverAborted() })).toEqual({ status: 'failed', errorCode: 'checksum_mismatch' });

    await writeFile(copy, intact);
    expect(await runRestoreDrill(source.ctx, { trigger: 'manual', signal: neverAborted() })).toMatchObject({ status: 'ok', objectsOpened: 1, objectsTotal: 1 });
    expect(await temporaryDatabases(source)).toEqual([]);
    expect(await readdir(source.workDir)).toEqual([]);
  });
});

interface Recovery {
  readonly outcome: RecoverOutcome;
  readonly log: MemoryLog;
  readonly workDir: string;
}

async function recover(
  source: Source,
  db: ServerDatabase,
  options: { storage?: boolean; override?: ObjectStorage; delays?: readonly number[] } = {},
): Promise<Recovery> {
  sequence += 1;
  const workDir = await world.newDir(`recovery-${String(sequence)}`);
  const log = createMemoryLog();
  const env = {
    DATABASE_URL: db.url,
    BACKUP_MASTER_KEY_FILE: world.keyFile,
    OPS_WORK_DIR: workDir,
    OPS_PG_TOOLS: 'docker',
    OPS_PG_CONTAINER: target.containerId,
    BACKUP_FOLDER: source.folder,
    ...((options.storage ?? true) ? s3Env() : {}),
  };
  const config = readRecoverConfig(env, 'folder');
  const opened = await openBaseContext(config.base, log, options.override === undefined ? {} : { storage: options.override });
  try {
    return { outcome: await runRecover(opened.context, { source: config.source, fileName: null, signal: neverAborted(), putRetryDelaysMs: options.delays ?? [1, 1] }), log, workDir };
  } finally {
    await opened.close();
  }
}

function observed(failing: (key: string, attempt: number) => boolean): { storage: ObjectStorage; puts: string[]; attempts: Map<string, number> } {
  const puts: string[] = [];
  const attempts = new Map<string, number>();
  return {
    puts,
    attempts,
    storage: {
      head: (key) => storage.head(key),
      get: (key) => storage.get(key),
      remove: (key) => storage.remove(key),
      put: async (key, body, length) => {
        const attempt = (attempts.get(key) ?? 0) + 1;
        attempts.set(key, attempt);
        if (failing(key, attempt)) {
          await body.cancel();
          throw new StorageFailure('unavailable');
        }
        puts.push(key);
        await storage.put(key, body, length);
      },
    },
  };
}

async function removeFromBucket(files: readonly SeededAttachment[]): Promise<void> {
  for (const file of files) await storage.remove(file.key);
}

const sortedKeys = (files: readonly SeededAttachment[]): string[] => files.map((file) => file.key).sort();

describe('[ops:recover-attachments] attachments in the disaster recovery', () => {
  it('[ops:recover-restores-attachments] on an empty database and an empty bucket, the objects come back under the same keys with the same bytes and the outcome carries objectsRestored', SLOW, async () => {
    const source = await setupSource();
    const files = [await attach(source, Buffer.from('a')), await attach(source), await attach(source, randomBytes(1024 * 1024 + 9))];
    const fileName = await backup(source);
    await removeFromBucket(files);
    const db = await target.createDatabase();
    const watched = observed((_key, attempt) => attempt === 1);

    const { outcome, log, workDir } = await recover(source, db, { override: watched.storage });

    expect(outcome).toEqual({ status: 'ok', fileName, migrationsApplied: 0, objectsRestored: 3, objectsMissing: 0 });
    for (const file of files) expect(await readObject(storage, file.key)).toEqual(file.bytes);
    expect([...watched.attempts.values()]).toEqual([2, 2, 2]);
    const [run] = (await backupRunRowsFor(db.url)).filter((row) => row['operation'] === 'restore');
    expect(run?.['details']).toMatchObject({ objects_restored: 3, objects_missing: 0 });
    expect(log.entries.find((entry) => entry.message === 'recovery finished')?.fields).toMatchObject({ objects_restored: 3, objects_missing: 0 });
    expect(JSON.stringify(log.entries)).not.toContain(files[0]?.key ?? 'no key');
    expect(await readdir(workDir)).toEqual([]);
  });

  it('[ops:recover-attachments-resume] repeating after a failure skips the objects that are already in the bucket with the right size', SLOW, async () => {
    const source = await setupSource();
    const files = [await attach(source), await attach(source), await attach(source)];
    await backup(source);
    await removeFromBucket(files);
    const db = await target.createDatabase();
    const keys = sortedKeys(files);
    const last = keys[keys.length - 1] ?? '';
    const failing = observed((key) => key === last);

    const first = await recover(source, db, { override: failing.storage });

    expect(first.outcome).toEqual({ status: 'failed', errorCode: 'objects_storage_unavailable', database: 'recreated' });
    expect(failing.attempts.get(last)).toBe(3);
    expect(failing.puts).toEqual(keys.slice(0, -1));
    expect(await storage.head(last)).toBeNull();
    expect(await readdir(first.workDir)).toEqual([]);

    const healthy = observed(() => false);
    const second = await recover(source, db, { override: healthy.storage });

    expect(second.outcome).toMatchObject({ status: 'ok', objectsRestored: 3, objectsMissing: 0 });
    expect(healthy.puts).toEqual([last]);
    for (const file of files) expect(await readObject(storage, file.key)).toEqual(file.bytes);
  });

  it('[ops:recover-attachment-no-copy] an available row with no copy in the index counts in objectsMissing and the recovery concludes', SLOW, async () => {
    const source = await setupSource();
    const kept = await attach(source);
    const lost = await attach(source);
    await storage.remove(lost.key);
    await backup(source);
    await removeFromBucket([kept]);
    const db = await target.createDatabase();

    const { outcome } = await recover(source, db);

    expect(outcome).toMatchObject({ status: 'ok', objectsRestored: 1, objectsMissing: 1 });
    expect(await readObject(storage, kept.key)).toEqual(kept.bytes);
    expect(await storage.head(lost.key)).toBeNull();
    expect((await backupRunRowsFor(db.url)).filter((row) => row['operation'] === 'restore')[0]?.['details']).toMatchObject({ objects_restored: 1, objects_missing: 1 });
  });

  it('[ops:recover-attachment-no-copy] the backup from before the attachment copy (manifest without objects) recovers the database without the bytes and warns how many are missing', SLOW, async () => {
    const source = await setupSource();
    const files = [await attach(source), await attach(source)];
    const fileName = await backup(source);
    await makeLegacyManifest(source, fileName);
    await removeFromBucket(files);
    const db = await target.createDatabase();

    const { outcome } = await recover(source, db, { storage: false });

    expect(outcome).toEqual({ status: 'ok', fileName, migrationsApplied: 0, objectsRestored: 0, objectsMissing: 2 });
    expect(await storage.head(files[0]?.key ?? '')).toBeNull();
  });

  it('[ops:recover-no-storage-leaves-database-alone] a non-empty index without S3_* fails with objects_storage_unavailable and database untouched (the database oid does not change)', SLOW, async () => {
    const source = await setupSource();
    await attach(source);
    await backup(source);
    const db = await target.createDatabase();
    const oidOf = async (): Promise<unknown> => (await queryRows(db.url, 'SELECT oid FROM pg_database WHERE datname = current_database()'))[0]?.['oid'];
    const before = await oidOf();

    const { outcome, workDir } = await recover(source, db, { storage: false });

    expect(outcome).toEqual({ status: 'failed', errorCode: 'objects_storage_unavailable', database: 'untouched' });
    expect(await oidOf()).toBe(before);
    expect((await queryRows(db.url, `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname IN ('public', 'drizzle')`))[0]?.['n']).toBe(0);
    expect(await readdir(workDir)).toEqual([]);
  });

  it('[ops:recover-bad-copy] a missing, tampered, different-content or out-of-database copy fails the recovery with the right code and recreates the database empty', SLOW, async () => {
    const source = await setupSource();
    const file = await attach(source, randomBytes(3000));
    const fileName = await backup(source);
    await removeFromBucket([file]);
    const copy = join(source.folder, objectCopyName(file.key));
    const intact = await readFile(copy);
    const db = await target.createDatabase();

    const cited = await citeUnknownKey(source, fileName);
    expect((await recover(source, db)).outcome).toEqual({ status: 'failed', errorCode: 'invalid_manifest', database: 'recreated' });
    await writeFile(cited.path, cited.original);
    await removeFromBucket([file]);

    await rm(copy);
    expect((await recover(source, db)).outcome).toEqual({ status: 'failed', errorCode: 'backup_not_found', database: 'recreated' });

    await writeFile(copy, intact);
    await flipByte(copy, 50);
    expect((await recover(source, db)).outcome).toEqual({ status: 'failed', errorCode: 'tampered_file', database: 'recreated' });

    await replaceCopy(source, file, randomBytes(file.sizeBytes));
    expect((await recover(source, db)).outcome).toEqual({ status: 'failed', errorCode: 'checksum_mismatch', database: 'recreated' });

    await replaceCopy(source, file, randomBytes(file.sizeBytes + 5));
    expect((await recover(source, db)).outcome).toEqual({ status: 'failed', errorCode: 'checksum_mismatch', database: 'recreated' });

    await writeFile(copy, intact);
    expect((await recover(source, db)).outcome).toMatchObject({ status: 'ok', objectsRestored: 1 });
    expect(await readObject(storage, file.key)).toEqual(file.bytes);
  });
});
