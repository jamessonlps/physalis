import { createDecipheriv, createHash, timingSafeEqual, type Hash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { CHUNK_BYTES } from './chunks.ts';
import { BackupError } from './errors.ts';
import { encryptStream, HEADER_BYTES, NONCE_BYTES, readAt, readHeader, TAG_BYTES, type EncryptedFile } from './file-format.ts';
import { deriveSubkeys } from './keys.ts';
import type { MasterKey } from './keys.ts';

export interface PlaintextDigest {
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface RekeyedFile {
  readonly plaintext: PlaintextDigest;
  readonly encrypted: EncryptedFile;
}

interface OpenedCipherFile {
  chunks(): AsyncGenerator<Buffer>;
  close(): Promise<void>;
}

async function openCipherFile(masterKey: MasterKey, path: string): Promise<OpenedCipherFile> {
  const { fileKey, keyId } = deriveSubkeys(masterKey);
  const handle = await open(path, 'r');
  const close = (): Promise<void> => handle.close();
  try {
    const size = (await handle.stat()).size;
    const { header, keyId: fileKeyId } = await readHeader(handle, size);
    if (!timingSafeEqual(Buffer.from(fileKeyId, 'hex'), Buffer.from(keyId, 'hex'))) throw new BackupError('wrong_key');
    const tag = await readAt(handle, TAG_BYTES, size - TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', fileKey, header.subarray(HEADER_BYTES - NONCE_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    const end = size - TAG_BYTES;
    return {
      async *chunks() {
        for (let position = HEADER_BYTES; position < end; position += CHUNK_BYTES) {
          yield decipher.update(await readAt(handle, Math.min(CHUNK_BYTES, end - position), position));
        }
        let last: Buffer;
        try {
          last = decipher.final();
        } catch {
          throw new BackupError('tampered_file');
        }
        yield last;
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

async function* measured(source: AsyncIterable<Buffer>, digest: { sizeBytes: number; readonly hash: Hash }): AsyncGenerator<Buffer> {
  for await (const chunk of source) {
    digest.hash.update(chunk);
    digest.sizeBytes += chunk.length;
    yield chunk;
  }
}

export async function rekeyFile(oldKey: MasterKey, newKey: MasterKey, inputPath: string, outputPath: string): Promise<RekeyedFile> {
  const opened = await openCipherFile(oldKey, inputPath);
  const digest = { sizeBytes: 0, hash: createHash('sha256') };
  try {
    const encrypted = await encryptStream(newKey, measured(opened.chunks(), digest), outputPath);
    return { plaintext: { sizeBytes: digest.sizeBytes, sha256: digest.hash.digest('hex') }, encrypted };
  } finally {
    await opened.close();
  }
}

export async function plaintextDigest(masterKey: MasterKey, path: string): Promise<PlaintextDigest> {
  const opened = await openCipherFile(masterKey, path);
  const hash = createHash('sha256');
  let sizeBytes = 0;
  try {
    for await (const chunk of opened.chunks()) {
      hash.update(chunk);
      sizeBytes += chunk.length;
    }
  } finally {
    await opened.close();
  }
  return { sizeBytes, sha256: hash.digest('hex') };
}
