import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  decryptFile,
  deriveSubkeys,
  ENCRYPTED_OVERHEAD_BYTES,
  encryptFile,
  MasterKey,
  plaintextDigest,
  readBackupFileHeader,
  rekeyFile,
  sha256File,
} from './index.ts';

let dir: string;
const oldKey = MasterKey.fromBytes(randomBytes(32));
const newKey = MasterKey.fromBytes(randomBytes(32));
const thirdKey = MasterKey.fromBytes(randomBytes(32));
const sha256Of = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'physalis-backup-rekey-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function encrypted(plain: Buffer, key: MasterKey = oldKey): Promise<string> {
  const input = join(dir, `light-${randomBytes(3).toString('hex')}`);
  await writeFile(input, plain);
  const output = join(dir, `encrypted-${randomBytes(3).toString('hex')}.phsbk`);
  await encryptFile(key, input, output);
  await rm(input);
  return output;
}

async function flipByte(path: string, position: number): Promise<void> {
  const bytes = await readFile(path);
  bytes[position] = (bytes[position] ?? 0) ^ 0x01;
  await writeFile(path, bytes);
}

async function expectRekeyRefused(input: string, code: string): Promise<void> {
  const before = (await readdir(dir)).sort();
  const output = join(dir, 'new.phsbk');
  await expect(rekeyFile(oldKey, newKey, input, output)).rejects.toMatchObject({ code });
  expect((await readdir(dir)).sort()).toEqual(before);
}

describe('[backup:rotation-rekey-no-plaintext-on-disk] re-encrypts from the old key to the new one', () => {
  it('[backup:rotation-rekey-no-plaintext-on-disk] 0, 1 byte and more than one block: the new file opens only with the new key, gives the same text and the folder gets no plaintext', { timeout: 60_000 }, async () => {
    for (const size of [0, 1, 1024 * 1024 + 7]) {
      const plain = randomBytes(size);
      const input = await encrypted(plain);
      const output = join(dir, `new-${String(size)}.phsbk`);

      const result = await rekeyFile(oldKey, newKey, input, output);

      expect(result.plaintext).toEqual({ sizeBytes: size, sha256: sha256Of(plain) });
      expect(result.encrypted).toEqual({ sizeBytes: size + ENCRYPTED_OVERHEAD_BYTES, sha256: await sha256File(output), keyId: deriveSubkeys(newKey).keyId });
      expect((await stat(output)).size).toBe(size + ENCRYPTED_OVERHEAD_BYTES);
      expect((await stat(output)).mode & 0o777).toBe(0o600);
      expect(await readBackupFileHeader(output)).toEqual({ version: 1, keyId: deriveSubkeys(newKey).keyId });
      expect((await readdir(dir)).sort()).toEqual([input, output].map((path) => path.slice(dir.length + 1)).sort());
      await expect(decryptFile(oldKey, output, join(dir, 'with-the-old'))).rejects.toMatchObject({ code: 'wrong_key' });
      const back = join(dir, `back-${String(size)}`);
      await decryptFile(newKey, output, back);
      expect(await readFile(back)).toEqual(plain);
      await rm(back);
      await rm(input);
      await rm(output);
    }
  });

  it('[backup:rotation-rekey-no-plaintext-on-disk] tampered tag or tail and truncated file: tampered_file, with no output and no partial file', { timeout: 60_000 }, async () => {
    const plain = randomBytes(1024 * 1024 + 99);
    const tag = await encrypted(plain);
    await flipByte(tag, (await stat(tag)).size - 1);
    await expectRekeyRefused(tag, 'tampered_file');

    const tail = await encrypted(plain);
    await flipByte(tail, (await stat(tail)).size - 20);
    await expectRekeyRefused(tail, 'tampered_file');

    const cut = await encrypted(plain);
    await truncate(cut, (await stat(cut)).size - 5);
    await expectRekeyRefused(cut, 'tampered_file');

    const tooShort = await encrypted(plain);
    await truncate(tooShort, ENCRYPTED_OVERHEAD_BYTES - 1);
    await expectRekeyRefused(tooShort, 'tampered_file');
  });

  it('[backup:rotation-rekey-no-plaintext-on-disk] a file from another key: wrong_key; another format: unknown_format; nothing is left', async () => {
    await expectRekeyRefused(await encrypted(randomBytes(500), thirdKey), 'wrong_key');
    const alien = join(dir, 'foreign.phsbk');
    await writeFile(alien, 'not a backup');
    await expectRekeyRefused(alien, 'unknown_format');
  });
});

describe('[backup:rotation-plaintext-summary] summary of the plaintext of an encrypted file', () => {
  it('[backup:rotation-plaintext-summary] returns the sha256 and the size of the plaintext without writing anything', { timeout: 60_000 }, async () => {
    for (const size of [0, 1024 * 1024 + 3]) {
      const plain = randomBytes(size);
      const path = await encrypted(plain, newKey);
      const before = (await readdir(dir)).sort();

      expect(await plaintextDigest(newKey, path)).toEqual({ sizeBytes: size, sha256: sha256Of(plain) });
      expect((await readdir(dir)).sort()).toEqual(before);
    }
  });

  it('[backup:rotation-plaintext-summary] checks the key (wrong_key) and the tag (tampered_file)', async () => {
    const path = await encrypted(randomBytes(2048), newKey);
    await expect(plaintextDigest(oldKey, path)).rejects.toMatchObject({ code: 'wrong_key' });
    await flipByte(path, (await stat(path)).size - 3);
    await expect(plaintextDigest(newKey, path)).rejects.toMatchObject({ code: 'tampered_file' });
  });
});
