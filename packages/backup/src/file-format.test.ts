import { createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BackupError,
  decryptFile,
  deriveSubkeys,
  encryptFile,
  ENCRYPTED_OVERHEAD_BYTES,
  encryptStream,
  FORMAT_MAGIC,
  HEADER_BYTES,
  MasterKey,
  readBackupFileHeader,
  sha256File,
} from './index.ts';

let dir: string;
const master = MasterKey.fromBytes(randomBytes(32));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'physalis-backup-cipher-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function encrypted(plain: Buffer = randomBytes(300_000)): Promise<string> {
  const input = join(dir, `text-${randomBytes(3).toString('hex')}`);
  await writeFile(input, plain);
  const output = `${input}.phsbk`;
  await encryptFile(master, input, output);
  return output;
}

async function flipByte(path: string, position: number): Promise<void> {
  const bytes = await readFile(path);
  bytes[position] = (bytes[position] ?? 0) ^ 0x01;
  await writeFile(path, bytes);
}

async function expectRefusal(path: string, code: string, key: MasterKey = master): Promise<void> {
  const output = join(dir, 'output.dump');
  await expect(decryptFile(key, path, output)).rejects.toMatchObject({ code });
  expect((await readdir(dir)).filter((name) => name.startsWith('output'))).toEqual([]);
}

describe('cipher overhead', () => {
  it('[backup:encrypt-fixed-overhead] the encrypted file is the plaintext size plus ENCRYPTED_OVERHEAD_BYTES (0, 1 byte and more than one block)', async () => {
    expect(ENCRYPTED_OVERHEAD_BYTES).toBe(HEADER_BYTES + 16);
    for (const size of [0, 1, 1024 * 1024 + 7]) {
      const input = join(dir, `light-${String(size)}`);
      await writeFile(input, randomBytes(size));
      const output = join(dir, `encrypted-${String(size)}`);
      const result = await encryptFile(master, input, output);
      expect(result.sizeBytes, `return with ${String(size)} bytes`).toBe(size + ENCRYPTED_OVERHEAD_BYTES);
      expect((await stat(output)).size, `file with ${String(size)} bytes`).toBe(size + ENCRYPTED_OVERHEAD_BYTES);
    }
  });
});

describe('encrypted file v1', () => {
  it('[backup:encrypt-round-trip] a file of a few MB comes back byte for byte identical, encrypted and decrypted as a stream', async () => {
    const plain = randomBytes(5 * 1024 * 1024 + 123);
    const input = join(dir, 'dump');
    await writeFile(input, plain);
    const cipherPath = join(dir, 'dump.phsbk');
    const result = await encryptFile(master, input, cipherPath);

    const cipherBytes = await readFile(cipherPath);
    expect(result.sizeBytes).toBe(cipherBytes.length);
    expect(result.sizeBytes).toBe(plain.length + HEADER_BYTES + 16);
    expect(result.sha256).toBe(createHash('sha256').update(cipherBytes).digest('hex'));
    expect(await sha256File(cipherPath)).toBe(result.sha256);
    expect(result.keyId).toBe(deriveSubkeys(master).keyId);
    expect(cipherBytes.subarray(0, 5).equals(FORMAT_MAGIC)).toBe(true);
    expect(cipherBytes.subarray(0, 5).toString('ascii')).toBe('PHSBK');
    expect(cipherBytes[5]).toBe(1);
    expect(cipherBytes.subarray(6, 10).toString('hex')).toBe(result.keyId);
    expect(cipherBytes.includes(plain.subarray(1000, 1064))).toBe(false);
    expect((await stat(cipherPath)).mode & 0o777).toBe(0o600);

    const output = join(dir, 'back.dump');
    await expect(decryptFile(master, cipherPath, output)).resolves.toEqual({ sizeBytes: plain.length });
    expect((await readFile(output)).equals(plain)).toBe(true);
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).not.toContain('back.dump.partial');
  });

  it('encrypts a stream in chunks (like the pg_dump output) and the empty file', async () => {
    const pieces = [randomBytes(10), randomBytes(70_000), randomBytes(1)];
    async function* source(): AsyncGenerator<Uint8Array> {
      await Promise.resolve();
      for (const piece of pieces) yield piece;
    }
    const path = join(dir, 'stream.phsbk');
    await encryptStream(master, source(), path);
    await decryptFile(master, path, join(dir, 'stream'));
    expect((await readFile(join(dir, 'stream'))).equals(Buffer.concat(pieces))).toBe(true);

    const empty = await encrypted(Buffer.alloc(0));
    await decryptFile(master, empty, join(dir, 'empty'));
    expect(await readFile(join(dir, 'empty'))).toHaveLength(0);
  });

  it('two files of the same text have different nonces', async () => {
    const plain = randomBytes(1000);
    const first = await readFile(await encrypted(plain));
    const second = await readFile(await encrypted(plain));
    expect(first.subarray(10, HEADER_BYTES).equals(second.subarray(10, HEADER_BYTES))).toBe(false);
    expect(first.equals(second)).toBe(false);
  });

  it('if the source fails midway, the partial file is deleted and nothing is left at the final path', async () => {
    async function* failing(): AsyncGenerator<Uint8Array> {
      await Promise.resolve();
      yield randomBytes(1000);
      throw new Error('pg_dump died');
    }
    await expect(encryptStream(master, failing(), join(dir, 'broken.phsbk'))).rejects.toThrow('pg_dump died');
    expect(await readdir(dir)).toEqual([]);
  });

  it('[backup:tampered-header] changing one byte of the header (nonce or id) is refused, because the header is the AAD', async () => {
    const path = await encrypted();
    const bytes = await readFile(path);
    const header = bytes.subarray(0, HEADER_BYTES);
    const decipher = (aad: Buffer | undefined) => {
      const gcm = createDecipheriv('aes-256-gcm', deriveSubkeys(master).fileKey, header.subarray(HEADER_BYTES - 12));
      if (aad !== undefined) gcm.setAAD(aad);
      gcm.setAuthTag(bytes.subarray(bytes.length - 16));
      gcm.update(bytes.subarray(HEADER_BYTES, bytes.length - 16));
      return gcm.final();
    };
    expect(() => decipher(header)).not.toThrow();
    expect(() => decipher(undefined)).toThrow();
    expect(() => decipher(header.subarray(0, 10))).toThrow();

    await flipByte(path, HEADER_BYTES - 1);
    await expectRefusal(path, 'tampered_file');

    const other = await encrypted();
    await flipByte(other, 6);
    await expectRefusal(other, 'wrong_key');
  });

  it('[backup:tampered-content] changing one byte in the middle is refused', async () => {
    const path = await encrypted();
    await flipByte(path, Math.floor((await stat(path)).size / 2));
    await expectRefusal(path, 'tampered_file');
  });

  it('[backup:truncated-file] a truncated file is refused, at any point', async () => {
    const size = (await stat(await encrypted())).size;
    for (const length of [size - 1, size - 16, Math.floor(size / 2), HEADER_BYTES + 16, HEADER_BYTES + 15, HEADER_BYTES]) {
      const path = await encrypted();
      await truncate(path, length);
      await expectRefusal(path, 'tampered_file');
    }
  });

  it('[backup:different-key] another master key gives the wrong-key error before decrypting', async () => {
    const path = await encrypted();
    const other = MasterKey.fromBytes(randomBytes(32));
    await expectRefusal(path, 'wrong_key', other);
    await expect(readBackupFileHeader(path)).resolves.toEqual({ version: 1, keyId: deriveSubkeys(master).keyId });
  });

  it('[backup:no-output-before-tag] with the wrong tag, the final path does not exist and the partial file was deleted', async () => {
    const path = await encrypted(randomBytes(3 * 1024 * 1024));
    await flipByte(path, (await stat(path)).size - 1);
    const output = join(dir, 'output.dump');
    const error = await decryptFile(master, path, output).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BackupError);
    expect(error).toMatchObject({ code: 'tampered_file' });
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(`${output}.partial`)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('unknown format and unsupported version have their own errors', async () => {
    const unknown = join(dir, 'other.bin');
    await writeFile(unknown, randomBytes(100));
    await expectRefusal(unknown, 'unknown_format');
    await expect(readBackupFileHeader(unknown)).rejects.toMatchObject({ code: 'unknown_format' });

    for (const content of [Buffer.alloc(0), Buffer.from('PHS'), Buffer.from('PHSBK')]) {
      const short = join(dir, 'brief.bin');
      await writeFile(short, content);
      await expectRefusal(short, 'unknown_format');
    }

    const future = await encrypted();
    const bytes = await readFile(future);
    bytes[5] = 2;
    await writeFile(future, bytes);
    await expectRefusal(future, 'unsupported_version');
  });
});
