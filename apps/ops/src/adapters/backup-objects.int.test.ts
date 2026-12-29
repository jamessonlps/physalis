import {
  decryptFile,
  ENCRYPTED_OVERHEAD_BYTES,
  generateMasterKey,
  objectCopyName,
  parseBackupManifestJson,
  S3Destination,
  type BackupDestination,
  type MasterKey,
} from '@physalis/backup';
import type { BackupManifest } from '@physalis/contracts';
import { createObjectStorage, migrateDatabase, type ObjectStorage } from '@physalis/core';
import {
  backupRunRowsFor,
  closedPortEndpoint,
  createMemoryLog,
  putObject,
  readObject,
  seedAttachment,
  seedWorkspace,
  startOpsWorld,
  startTestS3,
  type MemoryLog,
  type OpsWorld,
  type RunningTestS3,
  type SeededAttachment,
  type SeededData,
  type ServerDatabase,
} from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile, stat, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readOpsConfig } from '../config.ts';
import { openOpsContext, type OpsContext } from './context.ts';
import { runBackup } from './run-backup.ts';

let world: OpsWorld;
let masterKey: MasterKey;
let s3: RunningTestS3;
let storage: ObjectStorage;
const toClose: (() => Promise<void>)[] = [];

beforeAll(async () => {
  world = await startOpsWorld('attachments-backup');
  masterKey = await generateMasterKey(world.keyFile);
  s3 = await startTestS3();
  storage = createObjectStorage({ endpoint: s3.endpoint, bucket: s3.bucket, region: s3.region, ...s3.app });
}, 240_000);

afterAll(async () => {
  for (const close of toClose.reverse()) await close();
  await s3.stop();
  await world.stop();
});

const SLOW = { timeout: 180_000 };
const neverAborted = () => new AbortController().signal;
let sequence = 0;

interface Env {
  readonly db: ServerDatabase;
  readonly data: SeededData;
  readonly folder: string;
  readonly workDir: string;
  readonly log: MemoryLog;
  readonly ctx: OpsContext;
}

function s3Env(extra: Record<string, string> = {}): Record<string, string> {
  return { S3_ENDPOINT: s3.endpoint, S3_BUCKET: s3.bucket, S3_REGION: s3.region, S3_ACCESS_KEY_ID: s3.app.accessKeyId, S3_SECRET_ACCESS_KEY: s3.app.secretAccessKey, ...extra };
}

async function setup(options: { storage?: boolean; env?: Record<string, string>; destination?: () => BackupDestination } = {}): Promise<Env> {
  sequence += 1;
  const db = await world.server.createDatabase();
  await migrateDatabase(db.url);
  const data = await seedWorkspace(db.url, 1);
  const folder = await world.newDir(`destination-${String(sequence)}`);
  const workDir = await world.newDir(`work-${String(sequence)}`);
  const log = createMemoryLog();
  const env = { BACKUP_FOLDER: folder, OPS_WORK_DIR: workDir, ...((options.storage ?? true) ? s3Env() : {}), ...options.env };
  const destination = options.destination;
  const opened = await openOpsContext(readOpsConfig(world.envFor(db, env)), log, destination === undefined ? {} : { openDestination: destination });
  toClose.push(() => opened.close());
  return { db, data, folder, workDir, log, ctx: opened.context };
}

function attach(env: Env, bytes: Buffer = randomBytes(3000)): Promise<SeededAttachment> {
  return seedAttachment(env.db.url, { workspaceId: env.data.workspaceId, actorId: env.data.ctx.actorId, bytes }, storage);
}

async function backup(env: Env) {
  return runBackup(env.ctx, { trigger: 'manual', signal: neverAborted() });
}

async function okBackup(env: Env) {
  const outcome = await backup(env);
  if (outcome.status !== 'ok') throw new Error(`the test backup failed: ${outcome.status === 'failed' ? outcome.errorCode : outcome.status}`);
  return outcome;
}

async function manifestOf(folder: string, fileName: string): Promise<BackupManifest> {
  return parseBackupManifestJson(await readFile(join(folder, fileName.replace(/\.phsbk$/, '.json')), 'utf8'));
}

const copiesIn = async (folder: string): Promise<string[]> => (await readdir(folder)).filter((name) => name.endsWith('.phsobj')).sort();
const byKey = (a: { key: string }, b: { key: string }): number => (a.key < b.key ? -1 : 1);

describe('[ops:backup-objects] attachments in the backup to the folder', () => {
  it('[ops:backup-incremental-objects] the first backup copies everything and writes the index; the second copies none; a new file copies only that one; a truncated copy is redone', SLOW, async () => {
    const env = await setup();
    const small = await attach(env, Buffer.from('x'));
    const medium = await attach(env);
    const large = await attach(env, randomBytes(1024 * 1024 + 321));
    const all = [small, medium, large];

    const first = await okBackup(env);

    expect(first.details).toMatchObject({ objects_total: 3, objects_copied: 3, objects_reused: 0, objects_missing: 0, objects_copied_bytes: small.sizeBytes + medium.sizeBytes + large.sizeBytes, objects_deleted: 0 });
    expect(await copiesIn(env.folder)).toEqual(all.map((file) => objectCopyName(file.key)).sort());
    for (const file of all) {
      expect((await stat(join(env.folder, objectCopyName(file.key)))).size).toBe(file.sizeBytes + ENCRYPTED_OVERHEAD_BYTES);
      const plain = join(world.root, `${randomUUID()}.plain`);
      await decryptFile(masterKey, join(env.folder, objectCopyName(file.key)), plain);
      expect(await readFile(plain)).toEqual(file.bytes);
    }
    const manifest = await manifestOf(env.folder, first.fileName);
    expect(manifest.objects).toEqual(all.map((file) => ({ key: file.key, sizeBytes: file.sizeBytes })).sort(byKey));
    expect(JSON.stringify(manifest.objects)).not.toContain(medium.sha256);
    const [run] = await backupRunRowsFor(env.db.url);
    expect(run?.['details']).toMatchObject({ objects_total: 3, objects_copied: 3 });

    const before = await Promise.all((await copiesIn(env.folder)).map(async (name) => ({ name, info: await stat(join(env.folder, name)) })));
    const second = await okBackup(env);
    expect(second.details).toMatchObject({ objects_total: 3, objects_copied: 0, objects_reused: 3, objects_missing: 0, objects_copied_bytes: 0 });
    for (const { name, info } of before) {
      const now = await stat(join(env.folder, name));
      expect([now.size, now.mtimeMs, now.ino]).toEqual([info.size, info.mtimeMs, info.ino]);
    }
    expect((await manifestOf(env.folder, second.fileName)).objects).toEqual(manifest.objects);

    const added = await attach(env, randomBytes(777));
    const third = await okBackup(env);
    expect(third.details).toMatchObject({ objects_total: 4, objects_copied: 1, objects_reused: 3, objects_copied_bytes: added.sizeBytes });
    expect((await manifestOf(env.folder, third.fileName)).objects).toHaveLength(4);

    const damagedPath = join(env.folder, objectCopyName(medium.key));
    await truncate(damagedPath, ENCRYPTED_OVERHEAD_BYTES + medium.sizeBytes - 1);
    const fourth = await okBackup(env);
    expect(fourth).toMatchObject({ status: 'ok', details: { objects_copied: 1, objects_reused: 3 } });
    expect((await stat(damagedPath)).size).toBe(medium.sizeBytes + ENCRYPTED_OVERHEAD_BYTES);
    const plain = join(world.root, `${randomUUID()}.plain`);
    await decryptFile(masterKey, damagedPath, plain);
    expect(await readFile(plain)).toEqual(medium.bytes);

    expect(await readdir(env.workDir)).toEqual([]);
    const logged = JSON.stringify(env.log.entries);
    for (const file of all) expect(logged).not.toContain(file.key);
    expect(logged).not.toContain(s3.app.secretAccessKey);
    const copiedLines = env.log.entries.filter((entry) => entry.message === 'backup attachments copied').map((entry) => entry.fields);
    expect(copiedLines).toHaveLength(4);
    expect(copiedLines[0]).toEqual({ objects_total: 3, objects_copied: 3, objects_reused: 0, objects_missing: 0 });
    expect(copiedLines[1]).toEqual({ objects_total: 3, objects_copied: 0, objects_reused: 3, objects_missing: 0 });
  });

  it('[ops:backup-corrupted-object-at-source] an object whose bytes differ from the row fails the backup with checksum_mismatch, with no file, no manifest and no copy of it', SLOW, async () => {
    for (const damage of [(bytes: Buffer) => Buffer.from(bytes).fill(1, 10, 11), (bytes: Buffer) => bytes.subarray(0, bytes.length - 1), (bytes: Buffer) => Buffer.concat([bytes, Buffer.from('one more')])]) {
      const env = await setup();
      const good = await attach(env);
      const bad = await attach(env, Buffer.alloc(4096, 5));
      await putObject(storage, bad.key, damage(bad.bytes));

      const outcome = await backup(env);

      expect(outcome).toEqual({ status: 'failed', errorCode: 'checksum_mismatch' });
      const names = await readdir(env.folder);
      expect(names.filter((name) => name.endsWith('.phsbk') || name.endsWith('.json'))).toEqual([]);
      expect(names).not.toContain(objectCopyName(bad.key));
      expect(names.filter((name) => name.endsWith('.partial'))).toEqual([]);
      expect(names.every((name) => name === objectCopyName(good.key))).toBe(true);
      expect(await readdir(env.workDir)).toEqual([]);
      expect((await backupRunRowsFor(env.db.url))[0]).toMatchObject({ status: 'failed', error_code: 'checksum_mismatch' });
    }
  });

  it('[ops:backup-missing-object-at-source] an object that vanished from the bucket does not fail the backup: it counts in objects_missing and stays out of the index', SLOW, async () => {
    const env = await setup();
    const kept = await attach(env);
    const gone = await attach(env);
    await storage.remove(gone.key);

    const outcome = await okBackup(env);

    expect(outcome.details).toMatchObject({ objects_total: 2, objects_copied: 1, objects_reused: 0, objects_missing: 1 });
    expect((await manifestOf(env.folder, outcome.fileName)).objects).toEqual([{ key: kept.key, sizeBytes: kept.sizeBytes }]);
    expect(await copiesIn(env.folder)).toEqual([objectCopyName(kept.key)]);
    expect(env.log.entries.find((entry) => entry.message === 'backup attachments copied')?.fields).toMatchObject({ objects_missing: 1 });
  });

  it('[ops:backup-no-storage] without S3_* and without files the backup passes with empty objects; with available files it fails with objects_storage_unavailable and nothing is written', SLOW, async () => {
    const empty = await setup({ storage: false });
    expect(empty.ctx.storage).toBeUndefined();

    const outcome = await okBackup(empty);

    expect((await manifestOf(empty.folder, outcome.fileName)).objects).toEqual([]);
    expect(outcome.details).toMatchObject({ objects_total: 0, objects_copied: 0, objects_reused: 0, objects_missing: 0 });

    const withFiles = await setup({ storage: false });
    await attach(withFiles);
    expect(await backup(withFiles)).toEqual({ status: 'failed', errorCode: 'objects_storage_unavailable' });
    expect(await readdir(withFiles.folder)).toEqual([]);
    expect(await readdir(withFiles.workDir)).toEqual([]);
    expect((await backupRunRowsFor(withFiles.db.url))[0]).toMatchObject({ status: 'failed', error_code: 'objects_storage_unavailable' });
  });

  it('[ops:backup-no-storage] the storage being down fails with the same code, without an address or credential in the log', SLOW, async () => {
    const env = await setup({ env: { S3_ENDPOINT: await closedPortEndpoint() } });
    await attach(env);

    expect(await backup(env)).toEqual({ status: 'failed', errorCode: 'objects_storage_unavailable' });

    expect(await readdir(env.folder)).toEqual([]);
    const logged = JSON.stringify(env.log.entries);
    expect(logged).not.toContain('127.0.0.1');
    expect(logged).not.toContain(s3.app.secretAccessKey);
  });
});

async function fabricateBackup(folder: string, day: number, objects: { key: string; sizeBytes: number }[] | undefined): Promise<string> {
  const fileName = `physalis-manual-202601${String(day).padStart(2, '0')}T030000Z-00${String(day).padStart(2, '0')}.phsbk`;
  const manifest = {
    formatVersion: 1,
    kind: 'manual',
    createdAt: `2026-01-${String(day).padStart(2, '0')}T03:00:00.000Z`,
    fileName,
    sizeBytes: 10,
    sha256: 'c'.repeat(64),
    keyId: '0badcafe',
    postgres: { serverVersion: '18.4', pgDumpVersion: 'pg_dump (PostgreSQL) 18.4' },
    lastMigration: { hash: 'b'.repeat(64), createdAt: 1_793_000_000_000 },
    counts: { 'public.tasks': 1 },
    ...(objects === undefined ? {} : { objects }),
  };
  await writeFile(join(folder, fileName), 'fake content');
  await writeFile(join(folder, fileName.replace(/\.phsbk$/, '.json')), JSON.stringify(manifest));
  return fileName;
}

function fakeKey(): string {
  return `${randomUUID()}/${randomUUID()}`;
}

describe('[ops:retention-objects] retention of the attachment copies', () => {
  it('[ops:retention-keeps-referenced-object] deletes the copy that only the removed backups cited and the one nobody cites, and keeps the one a remaining manifest cites', SLOW, async () => {
    const env = await setup();
    const onlyOld = { key: fakeKey(), sizeBytes: 10 };
    const stillCited = { key: fakeKey(), sizeBytes: 20 };
    const nobody = { key: fakeKey(), sizeBytes: 30 };
    const oldest = await fabricateBackup(env.folder, 1, [onlyOld, stillCited].sort(byKey));
    const oldBackups = [oldest];
    for (let day = 2; day <= 10; day += 1) oldBackups.push(await fabricateBackup(env.folder, day, day === 2 ? [stillCited] : day === 3 ? undefined : []));
    for (const entry of [onlyOld, stillCited, nobody]) await writeFile(join(env.folder, objectCopyName(entry.key)), 'copy');
    await writeFile(join(env.folder, 'user-notes.txt'), 'do not touch');
    const real = await attach(env);

    const outcome = await okBackup(env);

    expect(outcome.details).toMatchObject({ retention_deleted: 1, objects_deleted: 2, objects_copied: 1 });
    const names = await readdir(env.folder);
    expect(names).not.toContain(oldest);
    expect(names).not.toContain(oldest.replace(/\.phsbk$/, '.json'));
    expect(names).not.toContain(objectCopyName(onlyOld.key));
    expect(names).not.toContain(objectCopyName(nobody.key));
    expect(names).toContain(objectCopyName(stillCited.key));
    expect(names).toContain(objectCopyName(real.key));
    expect(names).toContain('user-notes.txt');
    for (const kept of oldBackups.slice(1)) expect(names).toContain(kept);
    expect(names).toContain(outcome.fileName);
  });

  it('[ops:retention-objects-unreadable-manifest] with an unreadable manifest no copy is deleted and the backup stays ok with objects_retention_error', SLOW, async () => {
    const env = await setup();
    const orphan = fakeKey();
    await writeFile(join(env.folder, objectCopyName(orphan)), 'orphan copy');
    await writeFile(join(env.folder, 'physalis-manual-20260105T030000Z-0005.json'), '{ this is not a manifest');
    await attach(env);

    const outcome = await okBackup(env);

    expect(outcome.details).toMatchObject({ objects_retention_error: 'invalid_manifest', objects_copied: 1 });
    expect(outcome.details).not.toHaveProperty('objects_deleted');
    expect(await copiesIn(env.folder)).toContain(objectCopyName(orphan));
    expect((await backupRunRowsFor(env.db.url))[0]).toMatchObject({ status: 'ok' });
    expect(await manifestOf(env.folder, outcome.fileName)).toMatchObject({ kind: 'manual' });
  });

  it('[ops:retention-objects-unreadable-manifest] a manifest outside the schema (repeated index) also suspends the cleanup of the copies', SLOW, async () => {
    const env = await setup();
    const orphan = fakeKey();
    const dup = { key: fakeKey(), sizeBytes: 5 };
    await writeFile(join(env.folder, objectCopyName(orphan)), 'orphan copy');
    await fabricateBackup(env.folder, 6, [dup, dup]);

    const outcome = await okBackup(env);

    expect(outcome.details).toMatchObject({ objects_retention_error: 'invalid_manifest' });
    expect(await copiesIn(env.folder)).toEqual([objectCopyName(orphan)]);
  });
});

describe('[ops:backup-objects-on-s3] attachments in the backup to the S3 destination', () => {
  it('[ops:backup-objects-on-s3] the same cycle with the S3 destination: copies, reuses, copies the new one and redoes the truncated copy', SLOW, async () => {
    const prefix = `attachments-${randomUUID().slice(0, 8)}/`;
    const destination = new S3Destination({ endpoint: s3.endpoint, region: s3.region, bucket: s3.bucket, prefix, forcePathStyle: true, ...s3.app });
    const env = await setup({ destination: () => destination });
    const first = await attach(env, randomBytes(2048));
    const second = await attach(env, randomBytes(9000));

    const one = await okBackup(env);
    expect(one.details).toMatchObject({ objects_total: 2, objects_copied: 2, objects_reused: 0 });
    const listed = await destination.list();
    for (const file of [first, second]) {
      expect(listed.find((object) => object.name === objectCopyName(file.key))?.sizeBytes).toBe(file.sizeBytes + ENCRYPTED_OVERHEAD_BYTES);
    }
    const manifestPath = join(world.root, `${randomUUID()}.json`);
    await destination.get(one.fileName.replace(/\.phsbk$/, '.json'), manifestPath);
    expect(parseBackupManifestJson(await readFile(manifestPath, 'utf8')).objects).toEqual([first, second].map((file) => ({ key: file.key, sizeBytes: file.sizeBytes })).sort(byKey));

    const two = await okBackup(env);
    expect(two.details).toMatchObject({ objects_copied: 0, objects_reused: 2 });

    const added = await attach(env, randomBytes(500));
    const three = await okBackup(env);
    expect(three.details).toMatchObject({ objects_total: 3, objects_copied: 1, objects_reused: 2, objects_copied_bytes: added.sizeBytes });

    const truncated = join(world.root, `${randomUUID()}.truncated`);
    await writeFile(truncated, randomBytes(second.sizeBytes + ENCRYPTED_OVERHEAD_BYTES - 1));
    await destination.put(objectCopyName(second.key), truncated);
    const four = await okBackup(env);
    expect(four.details).toMatchObject({ objects_copied: 1, objects_reused: 2 });
    expect((await destination.list()).find((object) => object.name === objectCopyName(second.key))?.sizeBytes).toBe(second.sizeBytes + ENCRYPTED_OVERHEAD_BYTES);
    const plain = join(world.root, `${randomUUID()}.plain`);
    const cipher = join(world.root, `${randomUUID()}.encrypted`);
    await destination.get(objectCopyName(second.key), cipher);
    await decryptFile(masterKey, cipher, plain);
    expect(await readFile(plain)).toEqual(second.bytes);
    expect(await readObject(storage, second.key)).toEqual(second.bytes);
  });
});
