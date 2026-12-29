import { createHash } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { BackupError } from './errors.ts';

export const CHUNK_BYTES = 1024 * 1024;

export async function* handleChunks(handle: FileHandle): AsyncGenerator<Buffer> {
  for (;;) {
    const buffer = Buffer.alloc(CHUNK_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, CHUNK_BYTES, null);
    if (bytesRead === 0) return;
    yield buffer.subarray(0, bytesRead);
  }
}

export async function* fileChunks(path: string): AsyncGenerator<Buffer> {
  const handle = await open(path, 'r');
  try {
    yield* handleChunks(handle);
  } finally {
    await handle.close();
  }
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of fileChunks(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function sha256Range(path: string, start: number, end: number): Promise<string> {
  const hash = createHash('sha256');
  const handle = await open(path, 'r');
  try {
    for (let position = start; position <= end; ) {
      const buffer = Buffer.alloc(Math.min(CHUNK_BYTES, end - position + 1));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

export interface WrittenFile {
  sizeBytes: number;
  sha256: string;
}

export async function writeFileFrom(path: string, source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<WrittenFile> {
  const target = await open(path, 'w', 0o600);
  const hash = createHash('sha256');
  let sizeBytes = 0;
  try {
    for await (const chunk of source) {
      hash.update(chunk);
      sizeBytes += chunk.length;
      await target.write(chunk);
    }
    await target.sync();
  } catch (error) {
    await target.close();
    await rm(path, { force: true });
    throw error;
  }
  await target.close();
  return { sizeBytes, sha256: hash.digest('hex') };
}

export async function finishDownload(partial: string, outputPath: string, read: WrittenFile, expectedSha256: string | undefined): Promise<WrittenFile> {
  if (expectedSha256 !== undefined && expectedSha256 !== read.sha256) {
    await rm(partial, { force: true });
    throw new BackupError('checksum_mismatch');
  }
  await rename(partial, outputPath);
  return read;
}
