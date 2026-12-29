import { randomBytes } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BackupError,
  deriveSubkeys,
  generateMasterKey,
  KEY_LABELS,
  MasterKey,
  MasterKeyError,
  MasterKeyExistsError,
  readMasterKey,
} from './index.ts';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'physalis-backup-key-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function catchError(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error('the operation should have failed');
}

function everyFormOf(error: unknown): string {
  return [String(error), inspect(error), JSON.stringify(error), error instanceof Error ? (error.stack ?? '') : ''].join('\n');
}

describe('generateMasterKey', () => {
  it('[backup:generated-key-0600] the file is created with mode 0600, with 32 bytes in base64 on one line, and does not overwrite one that already exists', async () => {
    const path = join(dir, 'key');
    const key = await generateMasterKey(path);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const text = await readFile(path, 'utf8');
    expect(text).toMatch(/^[A-Za-z0-9+/]{43}=\n$/);
    expect(deriveSubkeys(await readMasterKey(path))).toEqual(deriveSubkeys(key));

    const error = await catchError(() => generateMasterKey(path));
    expect(error).toBeInstanceOf(MasterKeyExistsError);
    expect(await readFile(path, 'utf8')).toBe(text);
  });

  it('each generated key is new', async () => {
    const first = await generateMasterKey(join(dir, 'a'));
    const second = await generateMasterKey(join(dir, 'b'));
    expect(deriveSubkeys(first).fileKey.equals(deriveSubkeys(second).fileKey)).toBe(false);
  });

  it('another failure when creating the file propagates as is', async () => {
    const error = await catchError(() => generateMasterKey(join(dir, 'does-not-exist', 'key')));
    expect(error).not.toBeInstanceOf(MasterKeyExistsError);
    expect(error).toMatchObject({ code: 'ENOENT' });
  });
});

describe('readMasterKey', () => {
  async function keyFile(content: string, mode = 0o600): Promise<string> {
    const path = join(dir, `key-${randomBytes(4).toString('hex')}`);
    await writeFile(path, content, { mode });
    await chmod(path, mode);
    return path;
  }

  it('[backup:key-open-permission] refuses a key readable by group or by others, stating the expected mode and without the key', async () => {
    const encoded = randomBytes(32).toString('base64');
    for (const mode of [0o640, 0o604, 0o644, 0o660, 0o606]) {
      const path = await keyFile(`${encoded}\n`, mode);
      const error = await catchError(() => readMasterKey(path));
      expect(error).toBeInstanceOf(MasterKeyError);
      expect(error).toMatchObject({ code: 'master_key_unreadable', problem: 'permissions' });
      expect(String(error)).toContain('0600');
      expect(String(error)).toContain(`0${mode.toString(8)}`);
      expect(everyFormOf(error)).not.toContain(encoded);
      expect(everyFormOf(error)).not.toContain(encoded.slice(0, 20));
    }
    const readOnly = await keyFile(`${encoded}\n`, 0o400);
    await expect(readMasterKey(readOnly)).resolves.toBeInstanceOf(MasterKey);
  });

  it('refuses the wrong size and invalid base64, without showing the content', async () => {
    const cases: [string, string][] = [
      [`${randomBytes(31).toString('base64')}\n`, 'size'],
      [`${randomBytes(33).toString('base64')}\n`, 'size'],
      [randomBytes(100).toString('base64'), 'size'],
      ['', 'encoding'],
      [`${randomBytes(32).toString('base64').slice(0, 43)}!\n`, 'encoding'],
      [`${randomBytes(32).toString('base64url').replace(/^./, '-')}\n`, 'encoding'],
      ['abc\n', 'encoding'],
    ];
    for (const [content, problem] of cases) {
      const error = await catchError(async () => readMasterKey(await keyFile(content)));
      expect(error, content).toMatchObject({ code: 'master_key_unreadable', problem });
      expect(error).toBeInstanceOf(BackupError);
      if (content.trim() !== '') expect(everyFormOf(error)).not.toContain(content.trim().slice(0, 16));
    }
  });

  it('accepts the line with a Windows line break', async () => {
    const bytes = randomBytes(32);
    const key = await readMasterKey(await keyFile(`${bytes.toString('base64')}\r\n`));
    expect(deriveSubkeys(key)).toEqual(deriveSubkeys(MasterKey.fromBytes(bytes)));
  });

  it('refuses a missing file and a path that is not a file', async () => {
    await expect(readMasterKey(join(dir, 'does-not-exist'))).rejects.toMatchObject({ code: 'master_key_unreadable', problem: 'missing' });
    const folder = join(dir, 'folder');
    await mkdir(folder, { mode: 0o700 });
    await expect(readMasterKey(folder)).rejects.toMatchObject({ code: 'master_key_unreadable', problem: 'not_a_file' });
  });
});

describe('MasterKey and subkeys', () => {
  it('[backup:distinct-subkeys] subkeys and id are deterministic and distinct from each other and between master keys', () => {
    const bytes = randomBytes(32);
    const first = deriveSubkeys(MasterKey.fromBytes(bytes));
    const again = deriveSubkeys(MasterKey.fromBytes(Buffer.from(bytes)));
    expect(again).toEqual(first);
    expect(first.fileKey).toHaveLength(32);
    expect(first.secretsSeed).toHaveLength(32);
    expect(first.keyId).toMatch(/^[0-9a-f]{8}$/);
    expect(first.fileKey.equals(first.secretsSeed)).toBe(false);
    expect(first.fileKey.equals(bytes)).toBe(false);
    expect(first.secretsSeed.equals(bytes)).toBe(false);
    expect(first.fileKey.subarray(0, 4).toString('hex')).not.toBe(first.keyId);

    const other = deriveSubkeys(MasterKey.fromBytes(randomBytes(32)));
    expect(other.fileKey.equals(first.fileKey)).toBe(false);
    expect(other.secretsSeed.equals(first.secretsSeed)).toBe(false);
    expect(other.keyId).not.toBe(first.keyId);
  });

  it('the HKDF labels are distinct and versioned', () => {
    const labels = Object.values(KEY_LABELS);
    expect(new Set(labels).size).toBe(labels.length);
    for (const label of labels) expect(label).toMatch(/^physalis\/backup\/[a-z-]+\/v1$/);
    expect(KEY_LABELS.file).toBe('physalis/backup/file/v1');
    expect(KEY_LABELS.secrets).toBe('physalis/backup/secrets/v1');
  });

  it('the master key does not appear when printed or serialized', () => {
    const bytes = randomBytes(32);
    const key = MasterKey.fromBytes(bytes);
    const shown = [String(key), inspect(key), JSON.stringify({ key }), JSON.stringify(Object.entries(key))].join('\n');
    expect(shown).not.toContain(bytes.toString('base64'));
    expect(shown).not.toContain(bytes.toString('hex'));
    expect(String(key)).toBe('MasterKey [hidden]');
  });

  it('copies the bytes and refuses a size other than 32', () => {
    const bytes = randomBytes(32);
    const key = MasterKey.fromBytes(bytes);
    const before = deriveSubkeys(key);
    bytes.fill(0);
    expect(deriveSubkeys(key)).toEqual(before);
    expect(() => MasterKey.fromBytes(randomBytes(16))).toThrow(RangeError);
  });
});
