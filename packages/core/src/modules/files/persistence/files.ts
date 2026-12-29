import {
  DiscardFileResponse,
  FILE_REF_PREFIX,
  FileResponse,
  forbidden,
  notFound,
  validation,
  DISCARD_FILE_OPERATION,
  type ExecutionContext,
  type ExecutionContextInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { attachments, files, items, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import type { Span } from '@opentelemetry/api';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import type { DiscardFileResult, OpenedFile } from '../domain/results.ts';
import { DomainFailure, StorageFailure } from '../../../shared/domain/index.ts';
import {
  createBodyGuard,
  detectFileType,
  FILE_PEEK_BYTES,
  normalizeFileId,
  normalizeUpload,
  peekBody,
  storageKeyOf,
  type BodyDigest,
  type UploadFileInput,
} from '../domain/files.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { isOtherPersonChatFile } from './file-access.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { allocateRefNumber } from '../../../shared/persistence/index.ts';
import type { ObjectStorage } from './storage/object-storage.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

type UploadOutcome = 'completed' | 'too_large' | 'length_mismatch' | 'storage_error' | 'aborted' | 'rejected';

const FILE_COLUMNS = {
  id: files.itemId,
  ref: items.ref,
  name: items.title,
  mimeType: files.mimeType,
  sizeBytes: files.sizeBytes,
  sha256: files.sha256,
  createdAt: files.createdAt,
};

const FileRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  name: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number(),
  sha256: z.string(),
  createdAt: z.date(),
});

function toFileResponse(row: z.infer<typeof FileRow>): FileResponse {
  return FileResponse.parse({ ...row, createdAt: row.createdAt.toISOString() });
}

async function readAvailableFile(tx: Transaction, workspaceId: WorkspaceId, fileId: string) {
  const [row] = await tx
    .select({ ...FILE_COLUMNS, storageKey: files.storageKey })
    .from(files)
    .innerJoin(items, and(eq(items.workspaceId, files.workspaceId), eq(items.id, files.itemId)))
    .where(and(eq(files.workspaceId, workspaceId), eq(files.itemId, fileId), eq(files.state, 'available')));
  return row === undefined ? undefined : { file: toFileResponse(FileRow.parse(row)), storageKey: z.string().parse(row.storageKey) };
}

export async function markPendingFileDeleted(db: Database, workspaceId: WorkspaceId, fileId: string): Promise<void> {
  await inTransaction(db, async (tx) => {
    await tx
      .update(files)
      .set({ state: 'deleted' })
      .where(and(eq(files.workspaceId, workspaceId), eq(files.itemId, fileId), eq(files.state, 'pending')));
  });
}

export async function removeObjectQuietly(storage: ObjectStorage, key: string): Promise<void> {
  try {
    await storage.remove(key);
  } catch {
    return;
  }
}

export async function insertPendingFile(
  tx: Transaction,
  ctx: ExecutionContext,
  input: { readonly name: string; readonly mimeType: string },
): Promise<{ readonly id: string; readonly ref: string; readonly storageKey: string }> {
  const ref = `${FILE_REF_PREFIX}-${String(await allocateRefNumber(tx, ctx.workspaceId, FILE_REF_PREFIX))}`;
  const [item] = await tx
    .insert(items)
    .values({ workspaceId: ctx.workspaceId, type: 'file', title: input.name, ref, revision: 1, authorActorId: ctx.actorId })
    .returning({ id: items.id });
  const id = z.uuid().parse(item?.id);
  const storageKey = storageKeyOf(ctx.workspaceId, id);
  await tx.insert(files).values({ itemId: id, workspaceId: ctx.workspaceId, storageKey, mimeType: input.mimeType });
  return { id, ref, storageKey };
}

export async function finalizePendingFile(
  tx: Transaction,
  workspaceId: WorkspaceId,
  fileId: string,
  digest: BodyDigest,
): Promise<FileResponse> {
  const [row] = await tx
    .select({ state: files.state })
    .from(files)
    .where(and(eq(files.workspaceId, workspaceId), eq(files.itemId, fileId)))
    .for('update');
  if (row?.state !== 'pending') throw new DomainFailure(notFound('file'));
  await tx
    .update(files)
    .set({ sizeBytes: digest.sizeBytes, sha256: digest.sha256, availableAt: sql`now()`, state: 'available' })
    .where(and(eq(files.workspaceId, workspaceId), eq(files.itemId, fileId)));
  const [done] = await tx
    .select(FILE_COLUMNS)
    .from(files)
    .innerJoin(items, and(eq(items.workspaceId, files.workspaceId), eq(items.id, files.itemId)))
    .where(and(eq(files.workspaceId, workspaceId), eq(files.itemId, fileId)));
  return toFileResponse(FileRow.parse(done));
}

export interface StreamUploadHooks<Result, State = void> {
  readonly beforeInsert: (tx: Transaction, ctx: ExecutionContext, span: Span) => Promise<void>;
  readonly beforeFinalize: (tx: Transaction, ctx: ExecutionContext, span: Span) => Promise<State>;
  readonly afterAvailable: (tx: Transaction, ctx: ExecutionContext, file: FileResponse, span: Span, state: State) => Promise<Result>;
}

export function streamUploadFile<Result, State = void>(
  db: Database,
  storage: ObjectStorage | undefined,
  context: ExecutionContextInput,
  input: UploadFileInput,
  hooks: StreamUploadHooks<Result, State>,
): Promise<Result> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.fileUpload, spanAttributes(ctx, FEATURES.attachments), async (span) => {
    const request = normalizeUpload(input);
    if (storage === undefined) {
      span.setAttribute(ATTRIBUTES.fileUploadOutcome, 'storage_error');
      throw new StorageFailure('unavailable');
    }
    const peeked = await peekBody(input.body, FILE_PEEK_BYTES);
    const mimeType = detectFileType(peeked.head, input.contentType);
    const created = await inTransaction(db, async (tx) => {
      await hooks.beforeInsert(tx, ctx, span);
      return insertPendingFile(tx, ctx, { name: request.name, mimeType });
    });
    span.setAttribute(ATTRIBUTES.fileId, created.id);
    span.setAttribute(ATTRIBUTES.fileMimeType, mimeType);

    const cleanupFailure = async (outcome: UploadOutcome): Promise<void> => {
      span.setAttribute(ATTRIBUTES.fileUploadOutcome, outcome);
      await removeObjectQuietly(storage, created.storageKey);
      await markPendingFileDeleted(db, ctx.workspaceId, created.id);
    };

    const guard = createBodyGuard({ declaredBytes: request.contentLength });
    let digest: BodyDigest;
    try {
      await storage.put(created.storageKey, peeked.body.pipeThrough(guard.stream), request.contentLength);
      digest = guard.digest();
      if ((await storage.head(created.storageKey)) !== digest.sizeBytes) throw new StorageFailure('unavailable');
    } catch {
      const cut = guard.failure();
      await cleanupFailure(cut ?? (peeked.sourceFailed() ? 'aborted' : 'storage_error'));
      throw new StorageFailure(cut ?? 'unavailable');
    }
    span.setAttribute(ATTRIBUTES.fileSizeBytes, digest.sizeBytes);

    try {
      const outcome = await inTransaction(db, async (tx) => {
        const state = await hooks.beforeFinalize(tx, ctx, span);
        const file = await finalizePendingFile(tx, ctx.workspaceId, created.id, digest);
        return hooks.afterAvailable(tx, ctx, file, span, state);
      });
      span.setAttribute(ATTRIBUTES.fileUploadOutcome, 'completed');
      return outcome;
    } catch (error) {
      await cleanupFailure(error instanceof DomainFailure ? 'rejected' : 'storage_error');
      throw error;
    }
  });
}

export function uploadFile(
  db: Database,
  storage: ObjectStorage | undefined,
  context: ExecutionContextInput,
  input: UploadFileInput,
): Promise<FileResponse> {
  return streamUploadFile(db, storage, context, input, {
    beforeInsert: async (tx, ctx) => {
      if ((await assertActorInWorkspace(tx, ctx)) === 'agent') throw new DomainFailure(forbidden());
    },
    beforeFinalize: () => Promise.resolve(undefined),
    afterAvailable: (_tx, _ctx, file) => Promise.resolve(file),
  });
}

export function openFile(db: Database, storage: ObjectStorage | undefined, context: ExecutionContextInput, fileId: string): Promise<OpenedFile> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.fileOpen, spanAttributes(ctx, FEATURES.attachments), async (span) => {
    const request = normalizeFileId(fileId);
    const found = await inTransaction(db, async (tx) => {
      if ((await assertActorInWorkspace(tx, ctx)) === 'agent') throw new DomainFailure(forbidden());
      if (await isOtherPersonChatFile(tx, ctx, request.fileId)) return undefined;
      return readAvailableFile(tx, ctx.workspaceId, request.fileId);
    });
    if (found === undefined) throw new DomainFailure(notFound('file'));
    span.setAttribute(ATTRIBUTES.fileId, found.file.id);
    span.setAttribute(ATTRIBUTES.fileSizeBytes, found.file.sizeBytes);
    span.setAttribute(ATTRIBUTES.fileMimeType, found.file.mimeType);
    if (storage === undefined) throw new StorageFailure('unavailable');
    const object = await storage.get(found.storageKey);
    if (object.sizeBytes !== found.file.sizeBytes) {
      await object.body.cancel();
      throw new StorageFailure('unavailable');
    }
    return { file: found.file, body: object.body };
  });
}

export function discardFileOutcome(db: Database, context: ExecutionContextInput, fileId: string, idempotencyKey: string): Promise<DiscardFileResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.fileDiscard,
      operation: DISCARD_FILE_OPERATION,
      normalize: () => normalizeFileId(fileId),
      responseSchema: DiscardFileResponse,
      run: async (tx, ctx, request) => {
        const [row] = await tx
          .select({ state: files.state })
          .from(files)
          .where(and(eq(files.workspaceId, ctx.workspaceId), eq(files.itemId, request.fileId)))
          .for('update');
        if (row === undefined || row.state === 'deleted' || (await isOtherPersonChatFile(tx, ctx, request.fileId))) throw new DomainFailure(notFound('file'));
        const [linked] = await tx
          .select({ id: attachments.id })
          .from(attachments)
          .where(and(eq(attachments.workspaceId, ctx.workspaceId), eq(attachments.fileItemId, request.fileId), isNull(attachments.deletedAt)));
        if (linked !== undefined) throw new DomainFailure(validation([{ path: ['fileId'], code: 'file_in_use' }]));
        await tx.update(files).set({ state: 'deleted' }).where(and(eq(files.workspaceId, ctx.workspaceId), eq(files.itemId, request.fileId)));
        return DiscardFileResponse.parse({ id: request.fileId });
      },
    },
    FEATURES.attachments,
  );
}
