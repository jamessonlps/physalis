import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { CHUNK_BYTES, fileChunks } from './chunks.ts';
import { BackupError } from './errors.ts';
import { deriveSubkeys } from './keys.ts';
import type { MasterKey } from './keys.ts';

export const FORMAT_MAGIC = Buffer.from('PHSBK', 'ascii');
export const FORMAT_VERSION = 1;
const KEY_ID_BYTES = 4;
export const NONCE_BYTES = 12;
export const TAG_BYTES = 16;
export const HEADER_BYTES = FORMAT_MAGIC.length + 1 + KEY_ID_BYTES + NONCE_BYTES;
export const ENCRYPTED_OVERHEAD_BYTES = HEADER_BYTES + TAG_BYTES;
const OUTPUT_MODE = 0o600;

export const PARTIAL_SUFFIX = '.partial';

export interface EncryptedFile {
  sizeBytes: number;
  sha256: string;
  keyId: string;
}

async function discard(path: string): Promise<void> {
  await rm(path, { force: true });
}

export async function encryptStream(
  masterKey: MasterKey,
  source: AsyncIterable<Uint8Array>,
  outputPath: string,
): Promise<EncryptedFile> {
  const { fileKey, keyId } = deriveSubkeys(masterKey);
  const header = Buffer.concat([FORMAT_MAGIC, Buffer.of(FORMAT_VERSION), Buffer.from(keyId, 'hex'), randomBytes(NONCE_BYTES)]);
  const cipher = createCipheriv('aes-256-gcm', fileKey, header.subarray(HEADER_BYTES - NONCE_BYTES), { authTagLength: TAG_BYTES });
  cipher.setAAD(header);
  const hash = createHash('sha256');
  const partial = `${outputPath}${PARTIAL_SUFFIX}`;
  let sizeBytes = 0;
  const out = await open(partial, 'w', OUTPUT_MODE);
  const write = async (bytes: Buffer): Promise<void> => {
    hash.update(bytes);
    sizeBytes += bytes.length;
    await out.write(bytes);
  };
  try {
    await write(header);
    for await (const chunk of source) await write(cipher.update(chunk));
    await write(cipher.final());
    await write(cipher.getAuthTag());
    await out.sync();
  } catch (error) {
    await out.close();
    await discard(partial);
    throw error;
  }
  await out.close();
  await rename(partial, outputPath);
  return { sizeBytes, sha256: hash.digest('hex'), keyId };
}

export async function encryptFile(masterKey: MasterKey, inputPath: string, outputPath: string): Promise<EncryptedFile> {
  return encryptStream(masterKey, fileChunks(inputPath), outputPath);
}

export async function readAt(handle: FileHandle, length: number, position: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

export interface BackupFileHeader {
  version: number;
  keyId: string;
}

export async function readHeader(handle: FileHandle, size: number): Promise<{ header: Buffer; keyId: string }> {
  const header = await readAt(handle, HEADER_BYTES, 0);
  if (header.length <= FORMAT_MAGIC.length || !header.subarray(0, FORMAT_MAGIC.length).equals(FORMAT_MAGIC)) {
    throw new BackupError('unknown_format');
  }
  if (header[FORMAT_MAGIC.length] !== FORMAT_VERSION) throw new BackupError('unsupported_version');
  if (size < HEADER_BYTES + TAG_BYTES) throw new BackupError('tampered_file');
  return { header, keyId: header.subarray(FORMAT_MAGIC.length + 1, FORMAT_MAGIC.length + 1 + KEY_ID_BYTES).toString('hex') };
}

export async function readBackupFileHeader(path: string): Promise<BackupFileHeader> {
  const handle = await open(path, 'r');
  try {
    const { keyId } = await readHeader(handle, (await handle.stat()).size);
    return { version: FORMAT_VERSION, keyId };
  } finally {
    await handle.close();
  }
}

export async function decryptFile(masterKey: MasterKey, inputPath: string, outputPath: string): Promise<{ sizeBytes: number }> {
  const { fileKey, keyId } = deriveSubkeys(masterKey);
  const input = await open(inputPath, 'r');
  const partial = `${outputPath}${PARTIAL_SUFFIX}`;
  let sizeBytes = 0;
  try {
    const size = (await input.stat()).size;
    const { header, keyId: fileKeyId } = await readHeader(input, size);
    if (!timingSafeEqual(Buffer.from(fileKeyId, 'hex'), Buffer.from(keyId, 'hex'))) throw new BackupError('wrong_key');
    const tag = await readAt(input, TAG_BYTES, size - TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', fileKey, header.subarray(HEADER_BYTES - NONCE_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    const out = await open(partial, 'w', OUTPUT_MODE);
    try {
      const end = size - TAG_BYTES;
      for (let position = HEADER_BYTES; position < end; position += CHUNK_BYTES) {
        const plain = decipher.update(await readAt(input, Math.min(CHUNK_BYTES, end - position), position));
        sizeBytes += plain.length;
        await out.write(plain);
      }
      try {
        await out.write(decipher.final());
      } catch {
        throw new BackupError('tampered_file');
      }
      await out.sync();
    } catch (error) {
      await out.close();
      await discard(partial);
      throw error;
    }
    await out.close();
  } finally {
    await input.close();
  }
  await rename(partial, outputPath);
  return { sizeBytes };
}
