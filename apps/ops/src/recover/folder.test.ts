import { randomBytes } from 'node:crypto';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { locateRecoverSource } from './folder.ts';

let sandbox: string;
let root: string;

const OLD = 'physalis-manual-20261101T080000Z-ab12';
const NEW = 'physalis-daily-20261120T030000Z-cd34';

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'physalis-recover-'));
  root = join(sandbox, 'root');
  await mkdir(root);
});

afterEach(async () => {
  await chmod(root, 0o700);
  await rm(sandbox, { recursive: true, force: true });
});

async function backupIn(dir: string, base = NEW): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${base}.phsbk`), randomBytes(16));
  await writeFile(join(dir, `${base}.json`), '{}');
}

const realRoot = (): Promise<string> => realpath(root);

const locate = (subfolder: string | null = null, fileName: string | null = null) => locateRecoverSource({ kind: 'folder', folder: root }, { subfolder, fileName });

describe('[ops:recover-subfolder] where the recovery looks for the backup in the folder', () => {
  it('[ops:recover-subfolder] with a backup at the root, uses the root, even with a backup also in a subfolder', async () => {
    await backupIn(root);
    await backupIn(join(root, 'sub'));

    expect(await locate()).toEqual({ kind: 'source', source: { kind: 'folder', folder: await realRoot() } });
  });

  it('[ops:recover-subfolder] without a backup at the root and with it in just one subfolder, uses the subfolder; the hidden one, the loose file and the partial one do not count', async () => {
    await backupIn(join(root, 'Physalis backups'));
    await backupIn(join(root, '.hidden'));
    await mkdir(join(root, 'empty'));
    await mkdir(join(root, 'only-file'));
    await writeFile(join(root, 'only-file', `${OLD}.phsbk`), 'no manifest');
    await writeFile(join(root, 'loose.txt'), 'x');

    expect(await locate()).toEqual({ kind: 'source', source: { kind: 'folder', folder: join(await realRoot(), 'Physalis backups') } });
  });

  it('[ops:recover-subfolder] with a backup in several subfolders, lists them in order and asks for --subfolder; the link out of the root does not go into the list', async () => {
    await backupIn(join(root, 'b'));
    await backupIn(join(root, 'a'));
    await backupIn(join(sandbox, 'outside'));
    await symlink(join(sandbox, 'outside'), join(root, 'escapes'));

    expect(await locate()).toEqual({ kind: 'ambiguous', subfolders: ['a', 'b'] });
  });

  it('[ops:recover-subfolder] with --subfolder, searches only there (also a nested one), even when there is a backup at the root', async () => {
    await backupIn(root);
    await backupIn(join(root, 'a', 'b'));

    expect(await locate('a/b')).toEqual({ kind: 'source', source: { kind: 'folder', folder: join(await realRoot(), 'a', 'b') } });
  });

  it('[ops:recover-subfolder] the requested --file decides which subfolder has the backup', async () => {
    await backupIn(join(root, 'old'), OLD);
    await backupIn(join(root, 'new'), NEW);

    expect(await locate(null, `${OLD}.phsbk`)).toEqual({ kind: 'source', source: { kind: 'folder', folder: join(await realRoot(), 'old') } });
    expect(await locate()).toEqual({ kind: 'ambiguous', subfolders: ['new', 'old'] });
  });

  it('[ops:recover-subfolder] no folder has a backup: the root stays (the recovery gives no_backup_found afterwards)', async () => {
    await mkdir(join(root, 'empty'));

    expect(await locate()).toEqual({ kind: 'source', source: { kind: 'folder', folder: await realRoot() } });
  });

  it('[ops:recover-subfolder] --subfolder that does not exist or escapes the root, and the root that does not exist, are folder_unavailable, without creating anything', async () => {
    await symlink(join(sandbox), join(root, 'escapes'));

    expect(await locate('does-not-exist')).toEqual({ kind: 'failed', errorCode: 'folder_unavailable' });
    expect(await locate('escapes')).toEqual({ kind: 'failed', errorCode: 'folder_unavailable' });
    expect(await locateRecoverSource({ kind: 'folder', folder: join(sandbox, 'no-root') }, { subfolder: null, fileName: null })).toEqual({
      kind: 'failed',
      errorCode: 'folder_unavailable',
    });
  });

  it('[ops:recover-subfolder] a folder without read permission has no backup: the subfolder is skipped and the unreadable root stays as it is', async () => {
    await backupIn(join(root, 'locked'));
    await chmod(join(root, 'locked'), 0o000);
    try {
      expect(await locate()).toEqual({ kind: 'source', source: { kind: 'folder', folder: await realRoot() } });
    } finally {
      await chmod(join(root, 'locked'), 0o700);
    }
    await chmod(root, 0o000);
    expect(await locate()).toEqual({ kind: 'source', source: { kind: 'folder', folder: await realRoot() } });
  });

  it('[ops:recover-subfolder] S3 passes straight through, without looking at any folder', async () => {
    const s3 = {
      kind: 's3',
      s3: { endpoint: 'https://s3.example.test', region: 'us-east-1', bucket: 'b-1', prefix: '', forcePathStyle: true, accessKeyId: 'AK', secretAccessKey: `s${randomBytes(8).toString('hex')}` },
    } as const;

    expect(await locateRecoverSource(s3, { subfolder: null, fileName: null })).toEqual({ kind: 'source', source: s3 });
  });
});
