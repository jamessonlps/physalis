import {
  AddAttachmentResponse,
  Attachment,
  AttachmentId,
  forbidden,
  ListAttachmentsOutput,
  notFound,
  RemoveAttachmentResponse,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
  type AddAttachmentInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, actors, attachments, docs, files, items, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import type { AddAttachmentResult, RemoveAttachmentResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  ADD_ATTACHMENT_OPERATION,
  isOtherPersonChatFile,
  markFilesDeletedIfUnlinked,
  normalizeAddAttachment,
  normalizeRemoveAttachment,
  parseOwnerId,
  REMOVE_ATTACHMENT_OPERATION,
} from '../../files/index.ts';
import {
  assertActorInWorkspace,
  assertTaskInReadScope,
  docInScope,
  FEATURES,
  inTransaction,
  personWrite,
  readTokenScope,
  spanAttributes,
  type Transaction,
} from '../../../shared/persistence/index.ts';

const AttachmentRow = z.object({
  id: z.uuid(),
  ownerId: z.uuid(),
  fileId: z.uuid(),
  fileRef: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number(),
  authorId: z.uuid(),
  authorKind: z.string(),
  authorName: z.string(),
  createdAt: z.date(),
});

const ATTACHMENT_COLUMNS = {
  id: attachments.id,
  ownerId: attachments.ownerItemId,
  fileId: files.itemId,
  fileRef: items.ref,
  fileName: items.title,
  mimeType: files.mimeType,
  sizeBytes: files.sizeBytes,
  authorId: actors.id,
  authorKind: actors.kind,
  authorName: actors.name,
  createdAt: attachments.createdAt,
};

function attachmentQuery(tx: Transaction) {
  return tx
    .select(ATTACHMENT_COLUMNS)
    .from(attachments)
    .innerJoin(files, and(eq(files.workspaceId, attachments.workspaceId), eq(files.itemId, attachments.fileItemId)))
    .innerJoin(items, and(eq(items.workspaceId, files.workspaceId), eq(items.id, files.itemId)))
    .innerJoin(actors, and(eq(actors.workspaceId, attachments.workspaceId), eq(actors.id, attachments.authorActorId)));
}

function toAttachment(row: z.infer<typeof AttachmentRow>): Attachment {
  return Attachment.parse({
    id: row.id,
    ownerId: row.ownerId,
    file: { id: row.fileId, ref: row.fileRef, name: row.fileName, mimeType: row.mimeType, sizeBytes: row.sizeBytes },
    author: { id: row.authorId, kind: row.authorKind, name: row.authorName },
    createdAt: row.createdAt.toISOString(),
  });
}

async function readAttachment(tx: Transaction, workspaceId: WorkspaceId, attachmentId: AttachmentId): Promise<Attachment> {
  const [row] = await attachmentQuery(tx).where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.id, attachmentId)));
  return toAttachment(AttachmentRow.parse(row));
}

async function readOwnerAttachments(tx: Transaction, workspaceId: WorkspaceId, ownerId: string): Promise<ListAttachmentsOutput> {
  const rows = await attachmentQuery(tx)
    .where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.ownerItemId, ownerId), isNull(attachments.deletedAt)))
    .orderBy(asc(attachments.createdAt), asc(attachments.id));
  return ListAttachmentsOutput.parse({ items: rows.map((row) => toAttachment(AttachmentRow.parse(row))) });
}

const OwnerRow = z.object({ type: z.enum(['task', 'doc', 'chat', 'other']), archived: z.boolean(), mine: z.boolean() });

async function findOwner(tx: Transaction, ctx: ExecutionContext, ownerId: string, allowChat = true) {
  const [row] = await tx
    .select({
      type: sql<string>`case when ${items.type} in ('task', 'doc', 'chat') then ${items.type}::text else 'other' end`,
      archived: sql<boolean>`${items.archivedAt} is not null`,
      mine: sql<boolean>`${items.authorActorId} = ${ctx.actorId}`,
    })
    .from(items)
    .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, ownerId), isNull(items.deletedAt)));
  if (row === undefined) throw new DomainFailure(notFound('task'));
  const owner = OwnerRow.parse(row);
  if (owner.type === 'other') throw new DomainFailure(validation([{ path: ['ownerId'], code: 'owner_not_supported' }]));
  if (owner.type === 'chat' && (!allowChat || !owner.mine)) throw new DomainFailure(notFound('task'));
  return { type: owner.type, archived: owner.archived };
}

function attachmentActivity(
  ctx: ExecutionContext,
  traceId: string | null,
  taskId: string,
  operation: string,
  detail: { readonly attachmentId: string; readonly fileId: string; readonly name: string },
  shape: { readonly before: boolean; readonly after: boolean },
  options: { readonly sessionId: string | null; readonly compensatedActivityId?: string },
) {
  return {
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation,
    itemId: taskId,
    before: shape.before ? detail : null,
    after: shape.after ? detail : null,
    revision: null,
    compensatedActivityId: options.compensatedActivityId ?? null,
    traceId,
    sessionId: options.sessionId,
  };
}

const LockedFileSchema = z.object({
  id: z.uuid(),
  ref: z.string(),
  state: z.enum(['pending', 'available', 'deleted']),
  name: z.string(),
});
export type LockedFileInfo = z.infer<typeof LockedFileSchema>;

function selectFileWhere(tx: Transaction, workspaceId: WorkspaceId, predicate: SQL | undefined) {
  return tx
    .select({ id: files.itemId, ref: items.ref, state: files.state, name: items.title })
    .from(files)
    .innerJoin(items, and(eq(items.workspaceId, files.workspaceId), eq(items.id, files.itemId)))
    .where(and(eq(files.workspaceId, workspaceId), predicate));
}

async function lockFileWhere(tx: Transaction, workspaceId: WorkspaceId, predicate: SQL | undefined): Promise<LockedFileInfo> {
  const [row] = await selectFileWhere(tx, workspaceId, predicate).for('update', { of: files });
  if (row === undefined) throw new DomainFailure(notFound('file'));
  return LockedFileSchema.parse(row);
}

export function lockFileRow(tx: Transaction, workspaceId: WorkspaceId, fileId: string): Promise<LockedFileInfo> {
  return lockFileWhere(tx, workspaceId, eq(files.itemId, fileId));
}

export function lockFileByRef(tx: Transaction, workspaceId: WorkspaceId, fileRef: string): Promise<LockedFileInfo> {
  return lockFileWhere(tx, workspaceId, eq(items.ref, fileRef));
}

export function lockFileByIdOrRef(tx: Transaction, workspaceId: WorkspaceId, locator: string): Promise<LockedFileInfo> {
  return lockFileWhere(tx, workspaceId, z.uuid().safeParse(locator).success ? eq(files.itemId, locator.toLowerCase()) : eq(items.ref, locator));
}

export async function readFileByIdOrRef(tx: Transaction, workspaceId: WorkspaceId, locator: string): Promise<LockedFileInfo> {
  const [row] = await selectFileWhere(tx, workspaceId, z.uuid().safeParse(locator).success ? eq(files.itemId, locator.toLowerCase()) : eq(items.ref, locator));
  if (row === undefined) throw new DomainFailure(notFound('file'));
  return LockedFileSchema.parse(row);
}

export interface LinkFileOptions {
  readonly ownerId: string;
  readonly ownerType: 'task' | 'doc' | 'chat';
  readonly fileId: string;
  readonly fileName: string;
  readonly traceId: string | null;
  readonly sessionId: string | null;
  readonly compensatedActivityId?: string;
  readonly duplicatePath?: 'fileId' | 'fileRef';
  readonly recordActivity?: boolean;
}

export async function linkFileToOwner(
  tx: Transaction,
  ctx: ExecutionContext,
  options: LinkFileOptions,
): Promise<{ readonly attachment: Attachment; readonly activityId: string | null }> {
  const [linked] = await tx
    .select({ id: attachments.id })
    .from(attachments)
    .where(
      and(
        eq(attachments.workspaceId, ctx.workspaceId),
        eq(attachments.ownerItemId, options.ownerId),
        eq(attachments.fileItemId, options.fileId),
        isNull(attachments.deletedAt),
      ),
    );
  if (linked !== undefined) throw new DomainFailure(validation([{ path: [options.duplicatePath ?? 'fileId'], code: 'file_already_attached' }]));
  const [inserted] = await tx
    .insert(attachments)
    .values({
      workspaceId: ctx.workspaceId,
      ownerItemId: options.ownerId,
      ownerItemType: options.ownerType,
      fileItemId: options.fileId,
      authorActorId: ctx.actorId,
    })
    .returning({ id: attachments.id });
  const attachmentId = AttachmentId.parse(inserted?.id);
  const attachment = await readAttachment(tx, ctx.workspaceId, attachmentId);
  const writeActivity = options.recordActivity ?? options.ownerType === 'task';
  if (!writeActivity) return { attachment, activityId: null };
  const [act] = await tx
    .insert(activity)
    .values(
      attachmentActivity(
        ctx,
        options.traceId,
        options.ownerId,
        ADD_ATTACHMENT_OPERATION,
        { attachmentId, fileId: options.fileId, name: options.fileName },
        { before: false, after: true },
        {
          sessionId: options.sessionId,
          ...(options.compensatedActivityId === undefined ? {} : { compensatedActivityId: options.compensatedActivityId }),
        },
      ),
    )
    .returning({ id: activity.id });
  return { attachment, activityId: z.uuid().parse(act?.id) };
}

export interface UnlinkAttachmentOptions {
  readonly ownerId: string;
  readonly ownerType: 'task' | 'doc' | 'chat';
  readonly attachmentId: string;
  readonly fileId: string;
  readonly fileName: string;
  readonly traceId: string | null;
  readonly sessionId: string | null;
  readonly compensatedActivityId?: string;
  readonly recordActivity?: boolean;
  readonly keepFileAvailable?: boolean;
}

export async function unlinkAttachmentFromOwner(tx: Transaction, ctx: ExecutionContext, options: UnlinkAttachmentOptions): Promise<void> {
  await tx
    .update(attachments)
    .set({ deletedAt: sql`clock_timestamp()` })
    .where(and(eq(attachments.workspaceId, ctx.workspaceId), eq(attachments.id, options.attachmentId)));
  if (options.keepFileAvailable !== true) {
    await markFilesDeletedIfUnlinked(tx, ctx.workspaceId, [options.fileId]);
  }
  const writeActivity = options.recordActivity ?? options.ownerType === 'task';
  if (writeActivity) {
    await tx
      .insert(activity)
      .values(
        attachmentActivity(
          ctx,
          options.traceId,
          options.ownerId,
          REMOVE_ATTACHMENT_OPERATION,
          { attachmentId: options.attachmentId, fileId: options.fileId, name: options.fileName },
          { before: true, after: false },
          {
            sessionId: options.sessionId,
            ...(options.compensatedActivityId === undefined ? {} : { compensatedActivityId: options.compensatedActivityId }),
          },
        ),
      );
  }
}

export function listAttachments(db: Database, context: ExecutionContextInput, ownerId: string): Promise<ListAttachmentsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.attachmentList, spanAttributes(ctx, FEATURES.attachments), async () => {
    const owner = parseOwnerId(ownerId);
    return inTransaction(db, async (tx) => {
      if ((await assertActorInWorkspace(tx, ctx)) === 'agent') throw new DomainFailure(forbidden());
      const found = await findOwner(tx, ctx, owner);
      if (found.archived) throw new DomainFailure(notFound('task'));
      return readOwnerAttachments(tx, ctx.workspaceId, owner);
    });
  });
}

export function listItemAttachments(db: Database, context: ExecutionContextInput, ownerId: string): Promise<ListAttachmentsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.attachmentList, spanAttributes(ctx, FEATURES.attachments), async () => {
    const owner = parseOwnerId(ownerId);
    return inTransaction(db, async (tx) => {
      const actorKind = await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const found = await findOwner(tx, ctx, owner, actorKind === 'user');
      if (found.archived) throw new DomainFailure(notFound(found.type === 'doc' ? 'doc' : 'task'));
      if (scope !== null) {
        if (found.type === 'task') {
          await assertTaskInReadScope(tx, ctx.workspaceId, scope, owner);
        } else {
          const [visibleDoc] = await tx
            .select({ id: docs.itemId })
            .from(docs)
            .where(and(eq(docs.workspaceId, ctx.workspaceId), eq(docs.itemId, owner), docInScope(ctx.workspaceId, scope)));
          if (visibleDoc === undefined) throw new DomainFailure(notFound('doc'));
        }
      }
      return readOwnerAttachments(tx, ctx.workspaceId, owner);
    });
  });
}

export function addAttachmentOutcome(
  db: Database,
  context: ExecutionContextInput,
  ownerId: string,
  input: AddAttachmentInput,
  idempotencyKey: string,
): Promise<AddAttachmentResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.attachmentAdd,
      operation: ADD_ATTACHMENT_OPERATION,
      normalize: () => normalizeAddAttachment(ownerId, input),
      responseSchema: AddAttachmentResponse,
      run: async (tx, ctx, request, traceId) => {
        const file = await lockFileRow(tx, ctx.workspaceId, request.fileId);
        if (await isOtherPersonChatFile(tx, ctx, request.fileId)) throw new DomainFailure(notFound('file'));
        if (file.state !== 'available') throw new DomainFailure(validation([{ path: ['fileId'], code: 'file_not_available' }]));
        const owner = await findOwner(tx, ctx, request.ownerId);
        if (owner.archived) throw new DomainFailure(validation([{ path: ['ownerId'], code: 'owner_archived' }]));
        const { attachment } = await linkFileToOwner(tx, ctx, {
          ownerId: request.ownerId,
          ownerType: owner.type,
          fileId: request.fileId,
          fileName: file.name,
          traceId,
          sessionId: null,
        });
        return attachment;
      },
    },
    FEATURES.attachments,
  );
}

const LinkSeenSchema = z.object({ fileId: z.uuid(), ownerType: z.enum(['task', 'doc', 'chat']), ownerAuthorId: z.uuid() });

export function removeAttachmentOutcome(
  db: Database,
  context: ExecutionContextInput,
  ownerId: string,
  attachmentId: string,
  idempotencyKey: string,
): Promise<RemoveAttachmentResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.attachmentRemove,
      operation: REMOVE_ATTACHMENT_OPERATION,
      normalize: () => normalizeRemoveAttachment(ownerId, attachmentId),
      responseSchema: RemoveAttachmentResponse,
      run: async (tx, ctx, request, traceId) => {
        const linkOf = () =>
          tx
            .select({ fileId: attachments.fileItemId, ownerType: attachments.ownerItemType, ownerAuthorId: items.authorActorId })
            .from(attachments)
            .innerJoin(items, and(eq(items.workspaceId, attachments.workspaceId), eq(items.id, attachments.ownerItemId)))
            .where(
              and(
                eq(attachments.workspaceId, ctx.workspaceId),
                eq(attachments.id, request.attachmentId),
                eq(attachments.ownerItemId, request.ownerId),
                isNull(attachments.deletedAt),
              ),
            );
        const [seenRaw] = await linkOf();
        const seen = seenRaw === undefined ? undefined : LinkSeenSchema.parse(seenRaw);
        if (seen === undefined || (seen.ownerType === 'chat' && seen.ownerAuthorId !== ctx.actorId)) {
          throw new DomainFailure(notFound('attachment'));
        }
        const file = await lockFileRow(tx, ctx.workspaceId, seen.fileId);
        const [link] = await linkOf().for('update', { of: attachments });
        if (link === undefined) throw new DomainFailure(notFound('attachment'));
        await unlinkAttachmentFromOwner(tx, ctx, {
          ownerId: request.ownerId,
          ownerType: seen.ownerType,
          attachmentId: request.attachmentId,
          fileId: seen.fileId,
          fileName: file.name,
          traceId,
          sessionId: null,
        });
        return RemoveAttachmentResponse.parse({ id: request.attachmentId });
      },
    },
    FEATURES.attachments,
  );
}
