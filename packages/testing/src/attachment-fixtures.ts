import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { ObjectStorage } from '@physalis/core';
import { createConnection, files, type Database } from '@physalis/db';
import { insertItemRow } from './rows.ts';

export interface SeededAttachment {
  readonly fileId: string;
  readonly key: string;
  readonly bytes: Buffer;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface AttachmentSeedInput {
  readonly workspaceId: string;
  readonly actorId: string;
  readonly bytes?: Buffer;
  readonly state?: 'available' | 'pending';
}

export function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function putObject(storage: ObjectStorage, key: string, bytes: Uint8Array): Promise<void> {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  await storage.put(key, body, bytes.length);
}

export async function readObject(storage: ObjectStorage, key: string): Promise<Buffer | null> {
  if ((await storage.head(key)) === null) return null;
  const stored = await storage.get(key);
  return Buffer.from(await new Response(stored.body).arrayBuffer());
}

export async function seedAttachmentRow(db: Database, input: AttachmentSeedInput, storage?: ObjectStorage): Promise<SeededAttachment> {
  const bytes = input.bytes ?? randomBytes(2048);
  const sha256 = sha256Of(bytes);
  const available = (input.state ?? 'available') === 'available';
  const fileId = randomUUID();
  const key = `${input.workspaceId}/${fileId}`;
  await db.transaction(async (tx) => {
    await insertItemRow(tx, { id: fileId, workspaceId: input.workspaceId, authorActorId: input.actorId, type: 'file', title: 'attachment-of-test.bin' });
    await tx.insert(files).values({
      itemId: fileId,
      workspaceId: input.workspaceId,
      storageKey: key,
      mimeType: 'application/octet-stream',
      ...(available ? { state: 'available', sizeBytes: bytes.length, sha256, availableAt: new Date() } : {}),
    });
  });
  if (storage !== undefined) await putObject(storage, key, bytes);
  return { fileId, key, bytes, sizeBytes: bytes.length, sha256 };
}

export async function seedAttachment(databaseUrl: string, input: AttachmentSeedInput, storage?: ObjectStorage): Promise<SeededAttachment> {
  const connection = createConnection(databaseUrl, { max: 1 });
  try {
    return await seedAttachmentRow(connection.db, input, storage);
  } finally {
    await connection.close();
  }
}
