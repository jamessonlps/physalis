import {
  BackupError,
  backupFileName,
  encryptFile,
  FolderDestination,
  generateMasterKey,
  manifestNameOf,
  MasterKey,
  objectCopyName,
  openSealedSecret,
  parseBackupManifestJson,
  plaintextDigest,
  publicKeyFromMasterKey,
  readBackupFileHeader,
  rekeyFile,
  S3Destination,
  sealSecret,
  serializeBackupManifest,
  sha256File,
  type BackupDestination,
} from '@physalis/backup';
import { BACKUP_S3_SECRET_AAD } from '@physalis/contracts';
import { createObjectStorage, migrateDatabase, type ObjectStorage } from '@physalis/core';
import {
  backupKeyState,
  backupRunRowsFor,
  createMemoryLog,
  queryRows,
  replaceBackupSealedSecret,
  seedAttachment,
  seedRestoreData,
  startOpsWorld,
  startTestS3,
  storeBackupS3Settings,
  waitFor,
  type MemoryLog,
  type OpsWorld,
  type RunningTestS3,
  type ServerDatabase,
} from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFile, readdir, readFile, rename, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readOpsConfig, readRotateConfig } from '../config.ts';
import type { RotateKeyOutcome } from '../rotate-key/command.ts';
import { keyIdOf, openOpsContext, openRotationContext, rotationDestinationOpener, type OpsContext, type OpsContextOverrides } from './context.ts';
import { runRotateKey } from './rotate-key.ts';
import { runBackup } from './run-backup.ts';

let world: OpsWorld;
let s3: RunningTestS3;
let storage: ObjectStorage;
const toClose: (() => Promise<void>)[] = [];

beforeAll(async () => {
  world = await startOpsWorld('rotation-guards');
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
  const opened = await openOpsContext(readOpsConfig(world.envFor(db, { ...vars, BACKUP_MASTER_KEY_FILE: oldKeyFile })), log);
  toClose.push(() => opened.close());
  await opened.context.ops.publishOpsKey(publicKeyFromMasterKey(oldKey), keyIdOf(oldKey), new Date());
  return { db, folder, vars, log, oldKey, newKey, oldKeyFile, newKeyFile, workspaceId, actorId: String(actor?.['id']), ctx: opened.context };
}

function rotateConfig(env: Env, extra: Record<string, string> = {}) {
  return readRotateConfig(world.envFor(env.db, { ...env.vars, BACKUP_MASTER_KEY_FILE: env.oldKeyFile, BACKUP_NEW_MASTER_KEY_FILE: env.newKeyFile, ...extra }));
}

async function rotationContext(env: Env, overrides: OpsContextOverrides = {}) {
  const opened = await openRotationContext(rotateConfig(env), env.log, overrides);
  toClose.push(() => opened.close());
  return opened;
}

async function rotate(env: Env, overrides: OpsContextOverrides = {}): Promise<RotateKeyOutcome> {
  const opened = await rotationContext(env, overrides);
  return runRotateKey(opened.context, { newMasterKey: opened.newMasterKey, signal: neverAborted() });
}

async function backup(ctx: OpsContext, trigger: 'scheduled' | 'manual' | 'pre_migration' = 'manual'): Promise<string> {
  const outcome = await runBackup(ctx, { trigger, signal: neverAborted() });
  if (outcome.status !== 'ok') throw new Error(`the test backup failed: ${outcome.status === 'failed' ? outcome.errorCode : outcome.status}`);
  return outcome.fileName;
}

const minutesAgo = (ctx: OpsContext, minutes: number): OpsContext => ({ ...ctx, clock: { now: () => new Date(Date.now() - minutes * 60_000) } });

const attach = (env: Env) => seedAttachment(env.db.url, { workspaceId: env.workspaceId, actorId: env.actorId, bytes: randomBytes(2500) }, storage);
const namesIn = async (folder: string): Promise<string[]> => (await readdir(folder)).sort();

async function shasIn(folder: string): Promise<Map<string, string>> {
  const shas = new Map<string, string>();
  for (const name of await namesIn(folder)) shas.set(name, await sha256File(join(folder, name)));
  return shas;
}

async function opensWith(key: MasterKey, path: string): Promise<boolean> {
  try {
    await plaintextDigest(key, path);
    return true;
  } catch (error) {
    if (error instanceof BackupError) return false;
    throw error;
  }
}

function storeS3(env: Env, kind: 'folder' | 's3', secretSealed: string, prefix = `rotation-${randomUUID().slice(0, 8)}/`) {
  return storeBackupS3Settings(env.db.url, { kind, endpoint: s3.endpoint, region: s3.region, bucket: s3.bucket, prefix, accessKeyId: s3.app.accessKeyId, secretSealed });
}

const sealFor = (key: MasterKey, secret: string): string => sealSecret(publicKeyFromMasterKey(key), secret, BACKUP_S3_SECRET_AAD);
const backupRuns = async (env: Env) => (await backupRunRowsFor(env.db.url)).filter((run) => run['operation'] === 'backup');

describe('[ops:rotation] key rotation guards', () => {
  it('[ops:rotation-backup-refuses-old-key] with another key published, the backup fails with wrong_key without writing; with the same one or with no key published, it passes', SLOW, async () => {
    const env = await setup();
    const other = MasterKey.fromBytes(randomBytes(32));
    await env.ctx.ops.publishOpsKey(publicKeyFromMasterKey(other), keyIdOf(other), new Date());

    expect(await runBackup(env.ctx, { trigger: 'scheduled', signal: neverAborted() })).toEqual({ status: 'failed', errorCode: 'wrong_key' });
    expect(await readdir(env.folder)).toEqual([]);
    expect(await backupRuns(env)).toEqual([expect.objectContaining({ status: 'failed', error_code: 'wrong_key', trigger: 'scheduled' })]);

    await env.ctx.ops.publishOpsKey(publicKeyFromMasterKey(env.oldKey), keyIdOf(env.oldKey), new Date());
    const same = await backup(env.ctx);
    expect((await readBackupFileHeader(join(env.folder, same))).keyId).toBe(keyIdOf(env.oldKey));

    await queryRows(env.db.url, 'UPDATE backup_settings SET ops_public_key = NULL, ops_key_id = NULL');
    expect((await env.ctx.ops.readKeyStateForOps()).publishedKeyId).toBeNull();
    await backup(env.ctx);
    expect((await backupRuns(env)).map((run) => run['status'])).toEqual(['failed', 'ok', 'ok']);
  });

  it('[ops:rotation-blocks-unreadable] third key, tampered tag and truncated copy: failed at rekey with names and codes, nothing deleted, key and seal intact; without the bad ones, repeating concludes', SLOW, async () => {
    const env = await setup();
    const seal = sealFor(env.oldKey, randomBytes(24).toString('base64url'));
    await storeS3(env, 'folder', seal);
    await attach(env);
    const oldest = await backup(minutesAgo(env.ctx, 120));
    const middle = await backup(minutesAgo(env.ctx, 60));
    const newest = await backup(env.ctx);
    const third = MasterKey.fromBytes(randomBytes(32));
    const scratch = await world.newDir(`draft-${String(sequence)}`);
    const thirdPath = join(scratch, oldest);
    const thirdFile = await rekeyFile(env.oldKey, third, join(env.folder, oldest), thirdPath);
    await rename(thirdPath, join(env.folder, oldest));
    const oldestManifest = parseBackupManifestJson(await readFile(join(env.folder, manifestNameOf(oldest)), 'utf8'));
    await writeFile(join(env.folder, manifestNameOf(oldest)), serializeBackupManifest({ ...oldestManifest, ...thirdFile.encrypted }));
    const middlePath = join(env.folder, middle);
    const bytes = await readFile(middlePath);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0x01;
    await writeFile(middlePath, bytes);
    const middleManifest = parseBackupManifestJson(await readFile(join(env.folder, manifestNameOf(middle)), 'utf8'));
    await writeFile(join(env.folder, manifestNameOf(middle)), serializeBackupManifest({ ...middleManifest, sha256: await sha256File(middlePath) }));
    const truncatedCopy = objectCopyName(`${env.workspaceId}/${randomUUID()}`);
    const plain = join(scratch, 'light');
    await writeFile(plain, randomBytes(4000));
    await encryptFile(env.oldKey, plain, join(env.folder, truncatedCopy));
    await truncate(join(env.folder, truncatedCopy), 3000);
    const foreignCopy = objectCopyName(`${env.workspaceId}/${randomUUID()}`);
    await encryptFile(third, plain, join(env.folder, foreignCopy));
    const namesBefore = await namesIn(env.folder);
    const shasBefore = await shasIn(env.folder);
    const bad = [oldest, manifestNameOf(oldest), middle, manifestNameOf(middle), truncatedCopy, foreignCopy];

    const outcome = await rotate(env);

    const badCopies = [
      { name: truncatedCopy, errorCode: 'tampered_file' },
      { name: foreignCopy, errorCode: 'wrong_key' },
    ].sort((a, b) => (a.name < b.name ? -1 : 1));
    expect(outcome).toEqual({
      status: 'failed',
      stage: 'rekey',
      errorCode: badCopies[0]?.errorCode,
      blocked: [...badCopies, { name: middle, errorCode: 'tampered_file' }, { name: oldest, errorCode: 'wrong_key' }],
    });
    expect(await namesIn(env.folder)).toEqual(namesBefore);
    for (const name of bad) expect(await sha256File(join(env.folder, name))).toBe(shasBefore.get(name));
    expect(await backupKeyState(env.db.url)).toEqual({ keyId: keyIdOf(env.oldKey), publicKey: publicKeyFromMasterKey(env.oldKey), secretSealed: seal });
    const legible = namesBefore.filter((name) => (name.endsWith('.phsbk') || name.endsWith('.phsobj')) && !bad.includes(name));
    expect(legible).toContain(newest);
    for (const name of legible) {
      expect(await opensWith(env.newKey, join(env.folder, name))).toBe(true);
      expect(await opensWith(env.oldKey, join(env.folder, name))).toBe(false);
    }
    expect(JSON.stringify(env.log.entries)).not.toContain(truncatedCopy);
    expect(JSON.stringify(env.log.entries)).not.toContain(oldest);

    for (const name of bad) await rm(join(env.folder, name));
    expect(await rotate(env)).toMatchObject({ status: 'ok', pairsRekeyed: 0, pairsAlready: 1, objectsRekeyed: 0, objectsAlready: 1, secret: 'resealed', drill: { status: 'ok', fileName: newest } });
  });

  it('[ops:rotation-ignores-incomplete] .phsbk without a manifest, .json without a file, a foreign file and a partial file left by a crash do not block and are not touched', SLOW, async () => {
    const env = await setup();
    const fileName = await backup(env.ctx);
    const orphanFile = backupFileName('daily', new Date('2026-11-01T02:00:00Z'), 'beef');
    await copyFile(join(env.folder, fileName), join(env.folder, orphanFile));
    const orphanManifest = manifestNameOf(backupFileName('manual', new Date('2026-11-02T08:00:00Z'), 'cafe'));
    await copyFile(join(env.folder, manifestNameOf(fileName)), join(env.folder, orphanManifest));
    await writeFile(join(env.folder, 'read-me.txt'), 'file of the person');
    await writeFile(join(env.folder, `${orphanFile}.partial`), randomBytes(100));
    const untouched = [orphanFile, orphanManifest, 'read-me.txt', `${orphanFile}.partial`];
    const shasBefore = await shasIn(env.folder);

    const outcome = await rotate(env);

    expect(outcome).toMatchObject({ status: 'ok', pairsRekeyed: 1, pairsAlready: 0, objectsRekeyed: 0, ignored: 3, drill: { status: 'ok', fileName } });
    const shasAfter = await shasIn(env.folder);
    for (const name of untouched) expect(shasAfter.get(name)).toBe(shasBefore.get(name));
    expect([...shasAfter.keys()]).toEqual([...shasBefore.keys()]);
    expect((await readBackupFileHeader(join(env.folder, orphanFile))).keyId).toBe(keyIdOf(env.oldKey));
  });

  it('[ops:rotation-lock-busy] with the backup lock busy: busy and nothing changes in the destination or in the database', SLOW, async () => {
    const env = await setup();
    await backup(env.ctx);
    const shasBefore = await shasIn(env.folder);
    const keyBefore = await backupKeyState(env.db.url);
    const runsBefore = await backupRunRowsFor(env.db.url);
    let release = (): void => undefined;
    const held = env.ctx.ops.withBackupLock(() => new Promise<void>((resolve) => { release = resolve; }));
    await waitFor(async () => (await queryRows(env.db.url, `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted`)).length > 0, { timeoutMs: 10_000, intervalMs: 50, description: 'the lock is taken' });
    try {
      expect(await rotate(env)).toEqual({ status: 'busy' });
    } finally {
      release();
      await held;
    }
    expect(await shasIn(env.folder)).toEqual(shasBefore);
    expect(await backupKeyState(env.db.url)).toEqual(keyBefore);
    expect(await backupRunRowsFor(env.db.url)).toEqual(runsBefore);
    expect(env.log.entries.some((entry) => entry.level === 'warn' && entry.message === 'key rotation did not run: another process holds the backup lock')).toBe(true);
  });

  it('[ops:rotation-seal-changed-at-commit] the seal swapped in the database during the rotation makes the commit reread and conclude, with the new secret sealed with the new key', SLOW, async () => {
    const env = await setup();
    await storeS3(env, 'folder', sealFor(env.oldKey, 'secret-from-before'));
    await backup(env.ctx);
    const newSecret = randomBytes(24).toString('base64url');
    let changed = false;
    const openSaving = (): BackupDestination => {
      const inner = new FolderDestination(env.folder);
      return {
        put: async (name, localPath) => {
          if (!changed) {
            changed = true;
            await replaceBackupSealedSecret(env.db.url, sealFor(env.oldKey, newSecret));
          }
          return inner.put(name, localPath);
        },
        get: (name, localPath, options) => inner.get(name, localPath, options),
        list: () => inner.list(),
        delete: (name) => inner.delete(name),
        check: () => inner.check(),
      };
    };

    expect(await rotate(env, { openDestination: openSaving })).toMatchObject({ status: 'ok', secret: 'resealed' });

    const sealed = String((await backupKeyState(env.db.url)).secretSealed);
    expect(openSealedSecret(env.newKey, sealed, BACKUP_S3_SECRET_AAD)).toBe(newSecret);
    expect(() => openSealedSecret(env.oldKey, sealed, BACKUP_S3_SECRET_AAD)).toThrow(expect.objectContaining({ code: 'wrong_key' }));
  });

  it('[ops:rotation-seal-changed-at-commit] the seal that changes on every commit exhausts the three attempts: failed at commit with internal and the new key is not published', SLOW, async () => {
    const env = await setup();
    await storeS3(env, 'folder', sealFor(env.oldKey, 'secret'));
    await backup(env.ctx);
    const opened = await rotationContext(env);
    const ops = opened.context.ops;
    let commits = 0;
    const racing: OpsContext = {
      ...opened.context,
      ops: {
        ...ops,
        commitKeyRotation: async (input, now) => {
          commits += 1;
          await replaceBackupSealedSecret(env.db.url, sealFor(env.oldKey, `secret-${String(commits)}`));
          return ops.commitKeyRotation(input, now);
        },
      },
    };

    expect(await runRotateKey(racing, { newMasterKey: opened.newMasterKey, signal: neverAborted() })).toEqual({ status: 'failed', stage: 'commit', errorCode: 'internal', blocked: [] });
    expect(commits).toBe(3);
    expect((await backupKeyState(env.db.url)).keyId).toBe(keyIdOf(env.oldKey));
  });

  it('[ops:rotation-seal-retained-in-folder] seal retained with the folder: resealed; seal that no key opens: warning and concludes without touching it; with S3 active, wrong_key before re-encrypting', SLOW, async () => {
    const retained = await setup();
    const secret = randomBytes(24).toString('base64url');
    await storeS3(retained, 'folder', sealFor(retained.oldKey, secret));
    await backup(retained.ctx);
    expect(await rotate(retained)).toMatchObject({ status: 'ok', secret: 'resealed' });
    expect(openSealedSecret(retained.newKey, String((await backupKeyState(retained.db.url)).secretSealed), BACKUP_S3_SECRET_AAD)).toBe(secret);

    const unreadable = await setup();
    const foreign = sealFor(MasterKey.fromBytes(randomBytes(32)), secret);
    await storeS3(unreadable, 'folder', foreign);
    await backup(unreadable.ctx);
    expect(await rotate(unreadable)).toMatchObject({ status: 'ok', secret: 'unreadable', pairsRekeyed: 1 });
    expect(await backupKeyState(unreadable.db.url)).toEqual({ keyId: keyIdOf(unreadable.newKey), publicKey: publicKeyFromMasterKey(unreadable.newKey), secretSealed: foreign });

    const active = await setup();
    const prefix = `rotation-${randomUUID().slice(0, 8)}/`;
    await storeS3(active, 's3', sealFor(active.oldKey, s3.app.secretAccessKey), prefix);
    await backup(active.ctx);
    await replaceBackupSealedSecret(active.db.url, sealFor(MasterKey.fromBytes(randomBytes(32)), s3.app.secretAccessKey));
    const remote = new S3Destination({ endpoint: s3.endpoint, region: s3.region, bucket: s3.bucket, prefix, forcePathStyle: true, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey });
    const before = await remote.list();

    expect(await rotate(active)).toEqual({ status: 'failed', stage: 'preflight', errorCode: 'wrong_key', blocked: [] });
    expect(await remote.list()).toEqual(before);
    const local = await world.newDir(`downloaded-${String(sequence)}`);
    for (const object of before.filter((item) => item.name.endsWith('.phsbk') || item.name.endsWith('.phsobj'))) {
      await remote.get(object.name, join(local, object.name));
      expect((await readBackupFileHeader(join(local, object.name))).keyId).toBe(keyIdOf(active.oldKey));
    }
    expect((await backupKeyState(active.db.url)).keyId).toBe(keyIdOf(active.oldKey));
  });

  it('[ops:rotation-context] the new key equal to the old one, or absent, does not open the rotation context; nothing stays open', SLOW, async () => {
    const env = await setup();
    await expect(openRotationContext(rotateConfig(env, { BACKUP_NEW_MASTER_KEY_FILE: env.oldKeyFile }), env.log)).rejects.toThrow('BACKUP_NEW_MASTER_KEY_FILE');
    const missing = join(await world.newDir(`no-key-${String(sequence)}`), 'new');
    await expect(openRotationContext(rotateConfig(env, { BACKUP_NEW_MASTER_KEY_FILE: missing }), env.log)).rejects.toMatchObject({ code: 'master_key_unreadable' });
    const opener = rotationDestinationOpener(env.oldKey, env.newKey, env.folder);
    const s3Settings = { kind: 's3', endpoint: s3.endpoint, region: s3.region, bucket: s3.bucket, prefix: '', forcePathStyle: true, accessKeyId: s3.app.accessKeyId } as const;
    expect(opener({ ...s3Settings, secretSealed: sealFor(env.newKey, s3.app.secretAccessKey) })).toBeInstanceOf(S3Destination);
    expect(() => opener({ ...s3Settings, secretSealed: sealFor(MasterKey.fromBytes(randomBytes(32)), s3.app.secretAccessKey) })).toThrow(expect.objectContaining({ code: 'wrong_key' }));
    expect((await stat(env.newKeyFile)).mode & 0o777).toBe(0o600);
  });
});
