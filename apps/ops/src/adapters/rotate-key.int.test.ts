import {
  BackupError,
  FolderDestination,
  generateMasterKey,
  NODE_FILE_SYSTEM,
  parseBackupManifestJson,
  plaintextDigest,
  publicKeyFromMasterKey,
  readBackupFileHeader,
  S3Destination,
  sealSecret,
  sha256File,
  openSealedSecret,
  type BackupDestination,
  type MasterKey,
  type PlaintextDigest,
} from '@physalis/backup';
import { BACKUP_S3_SECRET_AAD, type BackupManifest } from '@physalis/contracts';
import { createObjectStorage, migrateDatabase, type ObjectStorage } from '@physalis/core';
import {
  backupKeyState,
  backupRunRowsFor,
  createMemoryLog,
  queryRows,
  seedAttachment,
  seedRestoreData,
  startOpsWorld,
  startTestS3,
  storeBackupS3Settings,
  type MemoryLog,
  type OpsWorld,
  type RunningTestS3,
  type SeededAttachment,
  type ServerDatabase,
} from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readOpsConfig, readRotateConfig } from '../config.ts';
import { runRotateKeyNow, type RotateKeyOutcome } from '../rotate-key/command.ts';
import { keyIdOf, openOpsContext, openRotationContext, type OpsContext, type OpsContextOverrides } from './context.ts';
import { runRotateKey } from './rotate-key.ts';
import { runBackup } from './run-backup.ts';

let world: OpsWorld;
let s3: RunningTestS3;
let storage: ObjectStorage;
const toClose: (() => Promise<void>)[] = [];

beforeAll(async () => {
  world = await startOpsWorld('rotation');
  s3 = await startTestS3();
  storage = createObjectStorage({ endpoint: s3.endpoint, bucket: s3.bucket, region: s3.region, ...s3.app });
}, 240_000);

afterAll(async () => {
  for (const close of toClose.reverse()) await close();
  await s3.stop();
  await world.stop();
});

const SLOW = { timeout: 480_000 };
const neverAborted = () => new AbortController().signal;
let sequence = 0;

interface Env {
  readonly db: ServerDatabase;
  readonly folder: string;
  readonly vars: Record<string, string>;
  readonly log: MemoryLog;
  readonly oldKey: MasterKey;
  readonly newKey: MasterKey;
  readonly oldKeyFile: string;
  readonly newKeyFile: string;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly ctx: OpsContext;
}

async function setup(): Promise<Env> {
  sequence += 1;
  const db = await world.server.createDatabase();
  await migrateDatabase(db.url);
  const seed = await seedRestoreData(db.url);
  const workspaceId = String(seed.workspaceIds[0]);
  const [actor] = await queryRows(db.url, `SELECT id FROM actors WHERE workspace_id = $1 AND kind = 'user'`, [workspaceId]);
  const folder = await world.newDir(`destination-${String(sequence)}`);
  const keys = await world.newDir(`keys-${String(sequence)}`);
  const oldKeyFile = join(keys, 'old');
  const newKeyFile = join(keys, 'new');
  const oldKey = await generateMasterKey(oldKeyFile);
  const newKey = await generateMasterKey(newKeyFile);
  const vars = {
    BACKUP_FOLDER: folder,
    OPS_WORK_DIR: await world.newDir(`work-${String(sequence)}`),
    S3_ENDPOINT: s3.endpoint,
    S3_BUCKET: s3.bucket,
    S3_REGION: s3.region,
    S3_ACCESS_KEY_ID: s3.app.accessKeyId,
    S3_SECRET_ACCESS_KEY: s3.app.secretAccessKey,
  };
  const log = createMemoryLog();
  const env = { db, folder, vars, log, oldKey, newKey, oldKeyFile, newKeyFile, workspaceId, actorId: String(actor?.['id']) };
  const ctx = await contextWith(env, oldKeyFile);
  await ctx.ops.publishOpsKey(publicKeyFromMasterKey(oldKey), keyIdOf(oldKey), new Date());
  return { ...env, ctx };
}

async function contextWith(env: Pick<Env, 'db' | 'vars' | 'log'>, keyFile: string, overrides: OpsContextOverrides = {}): Promise<OpsContext> {
  const opened = await openOpsContext(readOpsConfig(world.envFor(env.db, { ...env.vars, BACKUP_MASTER_KEY_FILE: keyFile })), env.log, overrides);
  toClose.push(() => opened.close());
  return opened.context;
}

async function rotate(env: Env, overrides: OpsContextOverrides = {}): Promise<RotateKeyOutcome> {
  const config = readRotateConfig(world.envFor(env.db, { ...env.vars, BACKUP_MASTER_KEY_FILE: env.oldKeyFile, BACKUP_NEW_MASTER_KEY_FILE: env.newKeyFile }));
  const opened = await openRotationContext(config, env.log, overrides);
  toClose.push(() => opened.close());
  return runRotateKey(opened.context, { newMasterKey: opened.newMasterKey, signal: neverAborted() });
}

async function backup(ctx: OpsContext, trigger: 'scheduled' | 'manual' | 'pre_migration' = 'manual'): Promise<string> {
  const outcome = await runBackup(ctx, { trigger, signal: neverAborted() });
  if (outcome.status !== 'ok') throw new Error(`the test backup failed: ${outcome.status === 'failed' ? outcome.errorCode : outcome.status}`);
  return outcome.fileName;
}

const minutesAgo = (ctx: OpsContext, minutes: number): OpsContext => ({ ...ctx, clock: { now: () => new Date(Date.now() - minutes * 60_000) } });

function attach(env: Env, bytes: Buffer = randomBytes(3000)): Promise<SeededAttachment> {
  return seedAttachment(env.db.url, { workspaceId: env.workspaceId, actorId: env.actorId, bytes }, storage);
}

const isEncrypted = (name: string): boolean => name.endsWith('.phsbk') || name.endsWith('.phsobj');
const namesIn = async (folder: string): Promise<string[]> => (await readdir(folder)).sort();
const encryptedIn = async (folder: string): Promise<string[]> => (await namesIn(folder)).filter(isEncrypted);
const manifestOf = async (folder: string, fileName: string): Promise<BackupManifest> => parseBackupManifestJson(await readFile(join(folder, fileName.replace(/\.phsbk$/, '.json')), 'utf8'));

async function digestOrCode(key: MasterKey, path: string): Promise<PlaintextDigest | string> {
  try {
    return await plaintextDigest(key, path);
  } catch (error) {
    if (error instanceof BackupError) return error.code;
    throw error;
  }
}

async function digestsWith(key: MasterKey, folder: string): Promise<Map<string, PlaintextDigest | string>> {
  const digests = new Map<string, PlaintextDigest | string>();
  for (const name of await encryptedIn(folder)) digests.set(name, await digestOrCode(key, join(folder, name)));
  return digests;
}

async function shasIn(folder: string): Promise<Map<string, string>> {
  const shas = new Map<string, string>();
  for (const name of await namesIn(folder)) shas.set(name, await sha256File(join(folder, name)));
  return shas;
}

async function expectAllOnNewKey(env: Env, before: Map<string, PlaintextDigest | string>): Promise<void> {
  expect(await digestsWith(env.newKey, env.folder)).toEqual(before);
  for (const name of await encryptedIn(env.folder)) {
    expect(await readBackupFileHeader(join(env.folder, name))).toEqual({ version: 1, keyId: keyIdOf(env.newKey) });
    expect(await digestOrCode(env.oldKey, join(env.folder, name))).toBe('wrong_key');
  }
}

function hooked(inner: BackupDestination, hooks: { put?: (name: string) => Promise<void>; list?: () => Promise<void> }): BackupDestination {
  return {
    put: async (name, localPath) => {
      await hooks.put?.(name);
      return inner.put(name, localPath);
    },
    get: (name, localPath, options) => inner.get(name, localPath, options),
    list: async () => {
      await hooks.list?.();
      return inner.list();
    },
    delete: (name) => inner.delete(name),
    check: () => inner.check(),
  };
}

const drillRuns = async (env: Env) => (await backupRunRowsFor(env.db.url)).filter((run) => run['operation'] === 'restore_drill');

describe('[ops:rotation] master key rotation', () => {
  it('[ops:rotation-folder] three backups and the attachment copies in the folder: everything moves to the new key, nothing is deleted and the tested restore closes it', SLOW, async () => {
    const env = await setup();
    const files = [await attach(env, Buffer.from('x')), await attach(env), await attach(env, randomBytes(1024 * 1024 + 77))];
    const daily = await backup(minutesAgo(env.ctx, 120), 'scheduled');
    files.push(await attach(env));
    const manual = await backup(minutesAgo(env.ctx, 60), 'manual');
    const preMigration = await backup(env.ctx, 'pre_migration');
    await writeFile(join(env.folder, 'notes-of-the-person.txt'), 'is not a backup');
    const namesBefore = await namesIn(env.folder);
    const digestsBefore = await digestsWith(env.oldKey, env.folder);
    const manifestsBefore = new Map<string, BackupManifest>();
    for (const fileName of [daily, manual, preMigration]) manifestsBefore.set(fileName, await manifestOf(env.folder, fileName));

    const outcome = await rotate(env);

    expect(outcome).toMatchObject({
      status: 'ok',
      keyId: keyIdOf(env.newKey),
      pairsRekeyed: 3,
      pairsAlready: 0,
      objectsRekeyed: 4,
      objectsAlready: 0,
      ignored: 1,
      secret: 'none',
      drill: { status: 'ok', fileName: preMigration, objectsOpened: 4, objectsTotal: 4 },
    });
    expect(await namesIn(env.folder)).toEqual(namesBefore);
    expect(await readFile(join(env.folder, 'notes-of-the-person.txt'), 'utf8')).toBe('is not a backup');
    await expectAllOnNewKey(env, digestsBefore);
    for (const [fileName, before] of manifestsBefore) {
      const path = join(env.folder, fileName);
      const after = await manifestOf(env.folder, fileName);
      expect(after).toEqual({ ...before, keyId: keyIdOf(env.newKey), sha256: await sha256File(path), sizeBytes: (await stat(path)).size });
      expect(after.sizeBytes).toBe(before.sizeBytes);
    }
    expect((await backupKeyState(env.db.url)).keyId).toBe(keyIdOf(env.newKey));
    expect((await backupKeyState(env.db.url)).publicKey).toBe(publicKeyFromMasterKey(env.newKey));
    expect(await drillRuns(env)).toEqual([expect.objectContaining({ status: 'ok', trigger: 'manual' })]);

    const next = await backup(await contextWith(env, env.newKeyFile));
    expect(await readBackupFileHeader(join(env.folder, next))).toEqual({ version: 1, keyId: keyIdOf(env.newKey) });
    expect(await runBackup(env.ctx, { trigger: 'scheduled', signal: neverAborted() })).toEqual({ status: 'failed', errorCode: 'wrong_key' });

    const logged = JSON.stringify(env.log.entries);
    for (const keyFile of [env.oldKeyFile, env.newKeyFile]) expect(logged).not.toContain((await readFile(keyFile, 'utf8')).trim());
    expect(env.log.entries.find((entry) => entry.message === 'key rotation pass finished')?.fields).toEqual({
      rotation_pairs_rekeyed: 3,
      rotation_pairs_already: 0,
      rotation_objects_rekeyed: 4,
      rotation_objects_already: 0,
      rotation_ignored: 1,
      rotation_blocked: 0,
    });
  });

  it('[ops:rotation-s3] S3 destination with the secret really sealed: everything moves to the new key, the seal only opens with the new one and the destination keeps opening', SLOW, async () => {
    const env = await setup();
    const prefix = `rotation-${randomUUID().slice(0, 8)}/`;
    const settings = { endpoint: s3.endpoint, region: s3.region, bucket: s3.bucket, prefix, accessKeyId: s3.app.accessKeyId };
    await storeBackupS3Settings(env.db.url, { kind: 's3', ...settings, secretSealed: sealSecret(publicKeyFromMasterKey(env.oldKey), s3.app.secretAccessKey, BACKUP_S3_SECRET_AAD) });
    await attach(env);
    await attach(env);
    await backup(env.ctx, 'scheduled');
    await backup(env.ctx, 'manual');
    const remote = new S3Destination({ ...settings, forcePathStyle: true, secretAccessKey: s3.app.secretAccessKey });
    const remoteNames = async () => (await remote.list()).map((object) => object.name).sort();
    const namesBefore = await remoteNames();

    const outcome = await rotate(env);

    expect(outcome).toMatchObject({ status: 'ok', pairsRekeyed: 2, pairsAlready: 0, objectsRekeyed: 2, objectsAlready: 0, ignored: 0, secret: 'resealed', drill: { status: 'ok', objectsOpened: 2 } });
    expect(await remoteNames()).toEqual(namesBefore);
    expect(await readdir(env.folder)).toEqual([]);
    const local = await world.newDir(`downloaded-${String(sequence)}`);
    for (const name of namesBefore.filter(isEncrypted)) {
      const path = join(local, name);
      await remote.get(name, path);
      expect((await readBackupFileHeader(path)).keyId).toBe(keyIdOf(env.newKey));
      expect(await digestOrCode(env.oldKey, path)).toBe('wrong_key');
      expect(typeof (await digestOrCode(env.newKey, path))).toBe('object');
    }
    const sealed = String((await backupKeyState(env.db.url)).secretSealed);
    expect(openSealedSecret(env.newKey, sealed, BACKUP_S3_SECRET_AAD)).toBe(s3.app.secretAccessKey);
    expect(() => openSealedSecret(env.oldKey, sealed, BACKUP_S3_SECRET_AAD)).toThrow(expect.objectContaining({ code: 'wrong_key' }));

    await backup(await contextWith(env, env.newKeyFile));
    expect((await remote.list()).length).toBe(namesBefore.length + 2);
    expect(JSON.stringify(env.log.entries)).not.toContain(s3.app.secretAccessKey);
  });

  it('[ops:rotation-resume-midway] a write that stops midway gives failed; each item opens with one of the keys and repeating concludes without re-encrypting what was already ready', SLOW, async () => {
    const env = await setup();
    await attach(env);
    await attach(env);
    await backup(minutesAgo(env.ctx, 60), 'scheduled');
    const newest = await backup(env.ctx, 'manual');
    const digestsBefore = await digestsWith(env.oldKey, env.folder);
    const newestSha = await sha256File(join(env.folder, newest));
    let renames = 0;
    const faulty = {
      ...NODE_FILE_SYSTEM,
      rename: async (from: string, to: string) => {
        renames += 1;
        if (renames === 3) {
          await truncate(from, Math.floor((await stat(from)).size / 2));
          throw Object.assign(new Error('simulated crash'), { code: 'EIO' });
        }
        await NODE_FILE_SYSTEM.rename(from, to);
      },
      unlink: async (path: string) => {
        if (renames === 3 && path.endsWith('.partial')) throw Object.assign(new Error('simulated crash'), { code: 'EIO' });
        await NODE_FILE_SYSTEM.unlink(path);
      },
    };
    const openFaulty = (): BackupDestination => new FolderDestination(env.folder, { fileSystem: faulty });

    expect(await rotate(env, { openDestination: openFaulty })).toEqual({ status: 'failed', stage: 'rekey', errorCode: 'folder_unavailable', blocked: [] });

    expect(await sha256File(join(env.folder, newest))).toBe(newestSha);
    expect(await digestOrCode(env.oldKey, join(env.folder, newest))).toEqual(digestsBefore.get(newest));
    expect((await stat(join(env.folder, `${newest}.partial`))).size).toBeLessThan((await stat(join(env.folder, newest))).size);
    const copies = (await encryptedIn(env.folder)).filter((name) => name.endsWith('.phsobj'));
    for (const name of await encryptedIn(env.folder)) {
      const withNew = await digestOrCode(env.newKey, join(env.folder, name));
      const withOld = await digestOrCode(env.oldKey, join(env.folder, name));
      expect([withNew, withOld].filter((digest) => typeof digest === 'object')).toEqual([digestsBefore.get(name)]);
      expect(typeof withNew === 'object').toBe(copies.includes(name));
    }
    expect((await backupKeyState(env.db.url)).keyId).toBe(keyIdOf(env.oldKey));
    const copiesSha = await shasIn(env.folder);

    const outcome = await rotate(env);

    expect(outcome).toMatchObject({ status: 'ok', objectsAlready: 2, objectsRekeyed: 0, pairsRekeyed: 2, pairsAlready: 0, ignored: 0 });
    for (const name of copies) expect(await sha256File(join(env.folder, name))).toBe(copiesSha.get(name));
    expect((await readdir(env.folder)).filter((name) => name.endsWith('.partial'))).toEqual([]);
    await expectAllOnNewKey(env, digestsBefore);
  });

  it('[ops:rotation-resume-between-file-and-manifest] a crash between the file and the manifest: repeating recognizes the pair, writes only the manifest and does not touch the file; with the file tampered, it blocks without writing the manifest', SLOW, async () => {
    const env = await setup();
    const anHourAgo = await contextWith(env, env.oldKeyFile, { clock: { now: () => new Date(Date.now() - 60 * 60 * 1000) } });
    const older = await backup(anHourAgo, 'manual');
    const fileName = await backup(env.ctx, 'manual');
    const digestsBefore = await digestsWith(env.oldKey, env.folder);
    const manifestBefore = await manifestOf(env.folder, fileName);
    let failedOnce = false;
    const openCrashing = (): BackupDestination =>
      hooked(new FolderDestination(env.folder), {
        put: (name) => {
          if (name.endsWith('.json') && !failedOnce) {
            failedOnce = true;
            return Promise.reject(new BackupError('network_error'));
          }
          return Promise.resolve();
        },
      });

    expect(await rotate(env, { openDestination: openCrashing })).toEqual({ status: 'failed', stage: 'rekey', errorCode: 'network_error', blocked: [] });

    const filePath = join(env.folder, fileName);
    const manifestPath = join(env.folder, fileName.replace(/\.phsbk$/, '.json'));
    expect((await readBackupFileHeader(filePath)).keyId).toBe(keyIdOf(env.newKey));
    expect((await readBackupFileHeader(join(env.folder, older))).keyId).toBe(keyIdOf(env.oldKey));
    expect(await manifestOf(env.folder, fileName)).toEqual(manifestBefore);

    const goodBytes = await readFile(filePath);
    const tampered = Buffer.from(goodBytes);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0x01;
    await writeFile(filePath, tampered);
    const manifestBytes = await readFile(manifestPath);
    const olderSha = await sha256File(join(env.folder, older));
    const openFailingOnOlder = (): BackupDestination =>
      hooked(new FolderDestination(env.folder), { put: (name) => (name === older ? Promise.reject(new BackupError('network_error')) : Promise.resolve()) });

    expect(await rotate(env, { openDestination: openFailingOnOlder })).toEqual({
      status: 'failed',
      stage: 'rekey',
      errorCode: 'network_error',
      blocked: [{ name: fileName, errorCode: 'tampered_file' }],
    });
    expect(await readFile(manifestPath)).toEqual(manifestBytes);
    expect(await sha256File(join(env.folder, older))).toBe(olderSha);
    expect((await backupKeyState(env.db.url)).keyId).toBe(keyIdOf(env.oldKey));

    const blockedOnly = await rotate(env);
    expect(blockedOnly).toEqual({ status: 'failed', stage: 'rekey', errorCode: 'tampered_file', blocked: [{ name: fileName, errorCode: 'tampered_file' }] });
    expect(await readFile(manifestPath)).toEqual(manifestBytes);
    expect((await backupKeyState(env.db.url)).keyId).toBe(keyIdOf(env.oldKey));

    await writeFile(filePath, goodBytes);
    const fileAfterCrash = { sha256: await sha256File(filePath), mtimeMs: (await stat(filePath)).mtimeMs, ino: (await stat(filePath)).ino };

    const outcome = await rotate(env);

    expect(outcome).toMatchObject({ status: 'ok', pairsRekeyed: 1, pairsAlready: 1, drill: { status: 'ok', fileName } });
    expect({ sha256: await sha256File(filePath), mtimeMs: (await stat(filePath)).mtimeMs, ino: (await stat(filePath)).ino }).toEqual(fileAfterCrash);
    expect(await manifestOf(env.folder, fileName)).toEqual({ ...manifestBefore, keyId: keyIdOf(env.newKey), sha256: fileAfterCrash.sha256 });
    await expectAllOnNewKey(env, digestsBefore);
  });

  it('[ops:rotation-resume-with-new-seal] resuming after the commit recognizes the seal already swapped, does not seal again and only redoes the check', SLOW, async () => {
    const env = await setup();
    const secret = randomBytes(24).toString('base64url');
    await storeBackupS3Settings(env.db.url, {
      kind: 'folder',
      endpoint: 'https://s3.example.test',
      region: 'us-east-1',
      bucket: 'physalis-backup',
      prefix: '',
      accessKeyId: 'AKEXAMPLE',
      secretSealed: sealSecret(publicKeyFromMasterKey(env.oldKey), secret, BACKUP_S3_SECRET_AAD),
    });
    await attach(env);
    await backup(env.ctx, 'manual');

    expect(await rotate(env)).toMatchObject({ status: 'ok', secret: 'resealed', pairsRekeyed: 1, objectsRekeyed: 1 });
    const after = await backupKeyState(env.db.url);
    const shas = await shasIn(env.folder);

    const again = await rotate(env);

    expect(again).toMatchObject({ status: 'ok', secret: 'already', pairsRekeyed: 0, pairsAlready: 1, objectsRekeyed: 0, objectsAlready: 1, drill: { status: 'ok' } });
    expect(await backupKeyState(env.db.url)).toEqual(after);
    expect(openSealedSecret(env.newKey, String(after.secretSealed), BACKUP_S3_SECRET_AAD)).toBe(secret);
    expect(await shasIn(env.folder)).toEqual(shas);
    expect((await drillRuns(env)).map((run) => run['status'])).toEqual(['ok', 'ok']);
  });

  it('[ops:rotation-restore-fails] the final tested restore that fails gives failed at verification, with the new key published and the message telling to keep the old one', SLOW, async () => {
    const env = await setup();
    await attach(env);
    await backup(env.ctx, 'manual');
    const copy = (await encryptedIn(env.folder)).find((name) => name.endsWith('.phsobj'));
    expect(copy).toBeDefined();
    let lists = 0;
    const openLosing = (): BackupDestination =>
      hooked(new FolderDestination(env.folder), {
        list: async () => {
          lists += 1;
          if (lists === 2) await rm(join(env.folder, String(copy)));
        },
      });

    const outcome = await rotate(env, { openDestination: openLosing });

    expect(outcome).toEqual({ status: 'failed', stage: 'verification', errorCode: 'backup_not_found', blocked: [] });
    expect((await backupKeyState(env.db.url)).keyId).toBe(keyIdOf(env.newKey));
    expect(await drillRuns(env)).toEqual([expect.objectContaining({ status: 'failed', error_code: 'backup_not_found' })]);
    let err = '';
    const code = await runRotateKeyNow({
      runRotateKey: () => Promise.resolve(outcome),
      print: () => undefined,
      printError: (text) => {
        err += text;
      },
    });
    expect(code).toBe(1);
    expect(err).toContain('the new key is already published: keep the old one');
    expect(env.log.entries.find((entry) => entry.message === 'key rotation failed')).toMatchObject({ level: 'error', fields: { 'backup.error_code': 'backup_not_found' } });
  });
});
