import { BackupError, decryptFile, generateMasterKey, plaintextDigest, publicKeyFromMasterKey, sealSecret, type MasterKey } from '@physalis/backup';
import { BACKUP_S3_SECRET_AAD } from '@physalis/contracts';
import { createObjectStorage, migrateDatabase, openCore, type ObjectStorage } from '@physalis/core';
import {
  backupKeyState,
  createMemoryLog,
  queryRows,
  seedAttachment,
  seedRestoreData,
  startOpsWorld,
  startTestS3,
  storeBackupS3Settings,
  type OpsWorld,
  type RunningTestS3,
} from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readOpsConfig, readRotateConfig } from '../config.ts';
import { keyIdOf, openOpsContext, openRotationContext } from './context.ts';
import { runRotateKey } from './rotate-key.ts';
import { runBackup } from './run-backup.ts';

let world: OpsWorld;
let s3: RunningTestS3;
let storage: ObjectStorage;
const toClose: (() => Promise<void>)[] = [];

beforeAll(async () => {
  world = await startOpsWorld('text-light');
  s3 = await startTestS3();
  storage = createObjectStorage({ endpoint: s3.endpoint, bucket: s3.bucket, region: s3.region, ...s3.app });
}, 240_000);

afterAll(async () => {
  for (const close of toClose.reverse()) await close();
  await s3.stop();
  await world.stop();
});

const neverAborted = () => new AbortController().signal;

async function openWrong(key: MasterKey, path: string): Promise<string> {
  try {
    await plaintextDigest(key, path);
    return 'opened';
  } catch (error) {
    if (error instanceof BackupError) return error.code;
    throw error;
  }
}

describe('[ops:destination-no-plaintext] the destination folder never has plaintext', () => {
  it('[ops:destination-no-plaintext] after the backup with attachments and the rotation, no file in the destination has the marker or the secret, and the old key does not open the re-encrypted data', { timeout: 480_000 }, async () => {
    const MARK = `LightMark${randomUUID().replaceAll('-', '')}`;
    const SECRET = `SecretS3${randomBytes(18).toString('hex')}`;
    const db = await world.server.createDatabase();
    await migrateDatabase(db.url);
    const seed = await seedRestoreData(db.url);
    const workspaceId = String(seed.workspaceIds[0]);
    const [actor] = await queryRows(db.url, `SELECT id FROM actors WHERE workspace_id = $1 AND kind = 'user'`, [workspaceId]);
    const actorId = String(actor?.['id']);

    const opened = openCore(db.url, { max: 2 });
    try {
      const ctx = { workspaceId, actorId };
      const [space] = (await opened.core.getHierarchy(ctx)).spaces;
      const list = space?.lists[0] ?? space?.folders[0]?.lists[0];
      if (space === undefined || list === undefined) throw new Error('the seed should have a space with a list');
      await opened.core.createTask(ctx, { listId: list.id, title: `Task ${MARK}` }, randomUUID());
      await opened.core.createDoc(ctx, { title: `Doc ${MARK}`, location: { kind: 'space', id: space.id }, contentMd: `Text ${MARK} do doc.` }, randomUUID());
    } finally {
      await opened.close();
    }
    const attachmentBytes = Buffer.concat([Buffer.from(`Body of the attachment ${MARK} `), randomBytes(2000), Buffer.from(` ${MARK} at the end`)]);
    await seedAttachment(db.url, { workspaceId, actorId, bytes: attachmentBytes }, storage);

    const folder = await world.newDir('destination-light');
    const keys = await world.newDir('keys-light');
    const [oldKeyFile, newKeyFile] = [join(keys, 'old'), join(keys, 'new')];
    const oldKey = await generateMasterKey(oldKeyFile);
    const newKey = await generateMasterKey(newKeyFile);
    const workDir = await world.newDir('work-light');
    const vars = {
      BACKUP_FOLDER: folder,
      OPS_WORK_DIR: workDir,
      S3_ENDPOINT: s3.endpoint,
      S3_BUCKET: s3.bucket,
      S3_REGION: s3.region,
      S3_ACCESS_KEY_ID: s3.app.accessKeyId,
      S3_SECRET_ACCESS_KEY: s3.app.secretAccessKey,
    };
    const log = createMemoryLog();
    const openWith = async (keyFile: string) => {
      const opened = await openOpsContext(readOpsConfig(world.envFor(db, { ...vars, BACKUP_MASTER_KEY_FILE: keyFile })), log);
      toClose.push(() => opened.close());
      return opened.context;
    };
    const ctx = await openWith(oldKeyFile);
    await ctx.ops.publishOpsKey(publicKeyFromMasterKey(oldKey), keyIdOf(oldKey), new Date());
    await storeBackupS3Settings(db.url, {
      kind: 'folder',
      endpoint: 'https://s3.example.test',
      region: 'us-east-1',
      bucket: 'bucket-of-the-test',
      prefix: 'physalis/',
      accessKeyId: 'AKIAPLAINTEXT',
      secretSealed: sealSecret(publicKeyFromMasterKey(oldKey), SECRET, BACKUP_S3_SECRET_AAD),
    });

    const first = await runBackup(ctx, { trigger: 'manual', signal: neverAborted() });
    expect(first.status).toBe('ok');

    const rotation = await openRotationContext(readRotateConfig(world.envFor(db, { ...vars, BACKUP_MASTER_KEY_FILE: oldKeyFile, BACKUP_NEW_MASTER_KEY_FILE: newKeyFile })), log);
    toClose.push(() => rotation.close());
    const rotated = await runRotateKey(rotation.context, { newMasterKey: rotation.newMasterKey, signal: neverAborted() });
    expect(rotated.status).toBe('ok');
    expect((await backupKeyState(db.url)).keyId).toBe(keyIdOf(newKey));

    const second = await runBackup(await openWith(newKeyFile), { trigger: 'manual', signal: neverAborted() });
    expect(second.status).toBe('ok');

    const names = (await readdir(folder)).sort();
    expect(names.some((name) => name.endsWith('.phsbk'))).toBe(true);
    expect(names.some((name) => name.endsWith('.phsobj'))).toBe(true);
    const forbidden = [MARK, SECRET, Buffer.from(MARK).toString('base64'), Buffer.from(SECRET).toString('base64')];
    for (const name of names) {
      const bytes = await readFile(join(folder, name));
      for (const text of forbidden) expect(bytes.includes(Buffer.from(text)), `${name} has light text`).toBe(false);
    }

    let attachmentOpened = false;
    for (const name of names.filter((found) => found.endsWith('.phsbk') || found.endsWith('.phsobj'))) {
      expect(await openWrong(oldKey, join(folder, name)), name).toBe('wrong_key');
      const plain = join(workDir, `${name}.plain`);
      await decryptFile(newKey, join(folder, name), plain);
      if (name.endsWith('.phsobj') && (await readFile(plain)).equals(attachmentBytes)) attachmentOpened = true;
    }
    expect(attachmentOpened).toBe(true);
    expect(JSON.stringify(log.entries)).not.toContain(MARK);
    expect(JSON.stringify(log.entries)).not.toContain(SECRET);
  });
});
