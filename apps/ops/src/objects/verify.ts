import { BackupError } from '@physalis/backup';
import { createHash } from 'node:crypto';

export async function* guardObjectBody(
  body: AsyncIterable<Uint8Array>,
  expected: { readonly sizeBytes: number; readonly sha256: string },
): AsyncGenerator<Uint8Array> {
  const hash = createHash('sha256');
  let read = 0;
  try {
    for await (const chunk of body) {
      read += chunk.length;
      if (read > expected.sizeBytes) throw new BackupError('checksum_mismatch');
      hash.update(chunk);
      yield chunk;
    }
  } catch (error) {
    if (error instanceof BackupError) throw error;
    throw new BackupError('objects_storage_unavailable');
  }
  if (read !== expected.sizeBytes || hash.digest('hex') !== expected.sha256) throw new BackupError('checksum_mismatch');
}
