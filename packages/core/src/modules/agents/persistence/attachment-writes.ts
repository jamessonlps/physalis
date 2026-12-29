import {
  AgentAttachFileResponse,
  AgentDetachFileResponse,
  AgentUploadTicket,
  AttachmentTargetRef,
  conflict,
  DocRef,
  FolderId,
  forbidden,
  ListId,
  MCP_UPLOAD_TICKETS_LIMIT,
  MCP_UPLOAD_TICKETS_PER_TOKEN_MAX,
  missingScope,
  notFound,
  SpaceId,
  validation,
  type AgentAttachFileInput,
  type AgentBeginUploadInput,
  type AgentDetachFileInput,
  type AgentUploadAttachmentInput,
  type DocLocation,
  type ExecutionContext,
  type ExecutionContextInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { attachments, connections, docs, idempotencyKeys, items, mcpUploadTickets, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, count, eq, isNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  DomainFailure,
  parseContext,
  parseIdempotencyKey,
  parseOrFail,
  requestHash,
  resolveTraceId,
  missingScopeOf,
  SCOPE_OF_WRITE,
  StorageFailure,
  type TargetChain,
} from '../../../shared/domain/index.ts';
import {
  assertActorInWorkspace,
  assertAgentDestination,
  authorizeAgentWrite,
  chargeAgentWrite,
  docInScope,
  executeIdempotentWrite,
  FEATURES,
  findTask,
  inTransaction,
  itemLocatorCondition,
  lockAgentSession,
  readConnectionGrant,
  readReaderScope,
  readTokenScope,
  rootOnly,
  spanAttributes,
  taskInScope,
  taskLocatorCondition,
  type AgentGate,
  type AgentLock,
  type ConnectionGrant,
  type TokenTargets,
  type Transaction,
} from '../../../shared/persistence/index.ts';
import { locateDocLocation } from '../../docs/index.ts';
import {
  finalizePendingFile,
  insertPendingFile,
  markPendingFileDeleted,
  removeObjectQuietly,
  streamUploadFile,
  uploadDeclaredType,
  type ObjectStorage,
} from '../../files/index.ts';
import { locateList } from '../../hierarchy/index.ts';
import { linkFileToOwner, lockFileByIdOrRef, lockFileRow, unlinkAttachmentFromOwner } from '../../task-content/index.ts';
import {
  AGENT_ATTACH_FILE_OPERATION,
  AGENT_DETACH_FILE_OPERATION,
  AGENT_UPLOAD_ATTACHMENT_OPERATION,
  generateMcpTicket,
  hashMcpTicket,
  isMcpTicket,
  normalizeAgentAttachFileInput,
  normalizeAgentBeginUploadInput,
  normalizeAgentDetachFileInput,
  normalizeAgentUploadAttachmentInput,
  targetKindOfLocator,
  uploadTicketExpiresAt,
  type AgentUploadAttachmentStreamInput,
  type AgentUploadByTicketInput,
  type AttachmentTargetKind,
  type NormalizedAgentTarget,
} from '../domain/agent-attachments.ts';
import type { AgentContentResult } from '../domain/results.ts';
import { agentContentWrite, type AgentWriteEnv } from './content-writes.ts';
import { assertFileReachableByAgent } from './file-reach.ts';

interface ResolvedTarget {
  readonly kind: AttachmentTargetKind;
  readonly id: string;
  readonly ref: AttachmentTargetRef;
  readonly locate: () => Promise<TargetChain>;
}

const TARGET_IN_TOKEN_ROOT: TokenTargets<NormalizedAgentTarget> = async (tx, ctx, request, scope) => {
  const effective = rootOnly(scope);
  const locator = itemLocatorCondition(request.ref);
  if (request.kind !== 'doc') {
    const [row] = await tx
      .select({ id: items.id })
      .from(items)
      .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
      .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.type, 'task'), locator, isNull(items.deletedAt), taskInScope(ctx.workspaceId, effective)));
    if (row !== undefined) return;
    if (request.kind === 'task') throw new DomainFailure(notFound('task'));
  }
  const [row] = await tx
    .select({ id: items.id })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.type, 'doc'), locator, isNull(items.deletedAt), docInScope(ctx.workspaceId, effective)));
  if (row === undefined) throw new DomainFailure(notFound(request.kind === 'doc' ? 'doc' : 'task'));
};

function targetInTokenRoot<Request extends NormalizedAgentTarget>(): TokenTargets<Request> {
  return TARGET_IN_TOKEN_ROOT;
}

const DocTargetRow = z.object({
  id: z.uuid(),
  ref: DocRef,
  archived: z.boolean(),
  spaceId: SpaceId.nullable(),
  folderId: FolderId.nullable(),
  listId: ListId.nullable(),
});

async function resolveAgentTarget(tx: Transaction, ctx: ExecutionContext, request: NormalizedAgentTarget): Promise<ResolvedTarget> {
  if (request.kind !== 'doc') {
    const task = await findTask(tx, ctx.workspaceId, taskLocatorCondition(request.ref), 'share');
    if (task !== undefined) {
      if (task.archivedAt !== null) throw new DomainFailure(validation([{ path: ['ref'], code: 'owner_archived' }]));
      return { kind: 'task', id: task.id, ref: AttachmentTargetRef.parse(task.ref), locate: () => locateList(tx, ctx.workspaceId, task.listId) };
    }
    if (request.kind === 'task') throw new DomainFailure(notFound('task'));
  }
  const [row] = await tx
    .select({
      id: items.id,
      ref: items.ref,
      archived: sql<boolean>`${items.archivedAt} is not null`,
      spaceId: docs.spaceId,
      folderId: docs.folderId,
      listId: docs.listId,
    })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.type, 'doc'), itemLocatorCondition(request.ref), isNull(items.deletedAt)))
    .for('share', { of: items });
  if (row === undefined) throw new DomainFailure(notFound(request.kind === 'doc' ? 'doc' : 'task'));
  const doc = DocTargetRow.parse(row);
  if (doc.archived) throw new DomainFailure(validation([{ path: ['ref'], code: 'owner_archived' }]));
  const location: DocLocation =
    doc.listId !== null
      ? { kind: 'list', id: doc.listId }
      : doc.folderId !== null
        ? { kind: 'folder', id: doc.folderId }
        : { kind: 'space', id: SpaceId.parse(doc.spaceId) };
  return { kind: 'doc', id: doc.id, ref: doc.ref, locate: () => locateDocLocation(tx, ctx.workspaceId, location) };
}

async function authorizeAndResolveTarget(
  gate: AgentGate<NonNullable<AgentLock>>,
  resolveTarget: () => Promise<ResolvedTarget>,
): Promise<{ readonly target: ResolvedTarget; readonly sessionId: string | null }> {
  const agent = await gate.authorize();
  const target = await resolveTarget();
  const sessionId = await agent.charge(target.locate);
  return { target, sessionId };
}

export function agentAttachFileOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: AgentAttachFileInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<AgentContentResult<AgentAttachFileResponse>> {
  return agentContentWrite(db, context, idempotencyKey, now, null, {
    span: SPAN_NAMES.attachmentAdd,
    operation: AGENT_ATTACH_FILE_OPERATION,
    scopes: SCOPE_OF_WRITE.add_attachment,
    feature: FEATURES.attachments,
    normalize: () => normalizeAgentAttachFileInput(input),
    tokenTargets: targetInTokenRoot(),
    responseSchema: AgentAttachFileResponse,
    run: async (tx, ctx, request, env: AgentWriteEnv) => {
      const { target, sessionId } = await authorizeAndResolveTarget(env.gate, () => resolveAgentTarget(tx, ctx, request));
      const scope = await readReaderScope(tx, ctx);
      const file = await lockFileByIdOrRef(tx, ctx.workspaceId, request.fileRef);
      await assertFileReachableByAgent(tx, ctx, scope, file);
      const { attachment } = await linkFileToOwner(tx, ctx, {
        ownerId: target.id,
        ownerType: target.kind,
        fileId: file.id,
        fileName: file.name,
        traceId: env.traceId,
        sessionId,
        duplicatePath: 'fileRef',
        recordActivity: true,
      });
      return AgentAttachFileResponse.parse({ ownerId: target.id, ownerRef: target.ref, attachment });
    },
  });
}

const FoundAttachmentRow = z.object({ id: z.uuid(), fileId: z.uuid(), fileName: z.string() });

export function agentDetachFileOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: AgentDetachFileInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<AgentContentResult<AgentDetachFileResponse>> {
  return agentContentWrite(db, context, idempotencyKey, now, null, {
    span: SPAN_NAMES.attachmentRemove,
    operation: AGENT_DETACH_FILE_OPERATION,
    scopes: SCOPE_OF_WRITE.remove_attachment,
    feature: FEATURES.attachments,
    normalize: () => normalizeAgentDetachFileInput(input),
    tokenTargets: targetInTokenRoot(),
    responseSchema: AgentDetachFileResponse,
    run: async (tx, ctx, request, env: AgentWriteEnv) => {
      const { target, sessionId } = await authorizeAndResolveTarget(env.gate, () => resolveAgentTarget(tx, ctx, request));
      const [found] = await tx
        .select({ id: attachments.id, fileId: attachments.fileItemId, fileName: items.title })
        .from(attachments)
        .innerJoin(items, and(eq(items.workspaceId, attachments.workspaceId), eq(items.id, attachments.fileItemId)))
        .where(
          and(
            eq(attachments.workspaceId, ctx.workspaceId),
            eq(attachments.id, request.attachmentId),
            eq(attachments.ownerItemId, target.id),
            isNull(attachments.deletedAt),
          ),
        );
      if (found === undefined) throw new DomainFailure(notFound('attachment'));
      const parsed = FoundAttachmentRow.parse(found);
      await lockFileRow(tx, ctx.workspaceId, parsed.fileId);
      const [locked] = await tx
        .select({ id: attachments.id })
        .from(attachments)
        .where(
          and(
            eq(attachments.workspaceId, ctx.workspaceId),
            eq(attachments.id, parsed.id),
            eq(attachments.ownerItemId, target.id),
            isNull(attachments.deletedAt),
          ),
        )
        .for('update');
      if (locked === undefined) throw new DomainFailure(notFound('attachment'));
      await unlinkAttachmentFromOwner(tx, ctx, {
        ownerId: target.id,
        ownerType: target.kind,
        attachmentId: parsed.id,
        fileId: parsed.fileId,
        fileName: parsed.fileName,
        traceId: env.traceId,
        sessionId,
        recordActivity: true,
        keepFileAvailable: true,
      });
      return AgentDetachFileResponse.parse({ ownerId: target.id, ownerRef: target.ref, attachmentId: parsed.id });
    },
  });
}

function bytesStream(bytes: Buffer): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function cleanupPendingUpload(
  db: Database,
  storage: ObjectStorage,
  workspaceId: WorkspaceId,
  fileId: string,
  storageKey: string,
): Promise<void> {
  await removeObjectQuietly(storage, storageKey);
  await markPendingFileDeleted(db, workspaceId, fileId);
}

async function assertUploadScope(
  tx: Transaction,
  ctx: ExecutionContext,
  target: NormalizedAgentTarget,
  now: Date,
): Promise<{ readonly target: ResolvedTarget; readonly grant: ConnectionGrant }> {
  if ((await assertActorInWorkspace(tx, ctx)) !== 'agent') throw new DomainFailure(forbidden());
  const scope = await readTokenScope(tx, ctx);
  if (scope !== null) await TARGET_IN_TOKEN_ROOT(tx, ctx, target, scope);
  const grant = await readConnectionGrant(tx, ctx, now);
  const missing = missingScopeOf(grant.scopes, SCOPE_OF_WRITE.add_attachment);
  if (missing !== null) throw new DomainFailure(missingScope(missing));
  const resolved = await resolveAgentTarget(tx, ctx, target);
  await assertAgentDestination(tx, { grant }, [await resolved.locate()]);
  return { target: resolved, grant };
}

export function agentBeginUpload(
  db: Database,
  storage: ObjectStorage | undefined,
  context: ExecutionContextInput,
  input: AgentBeginUploadInput,
  now: Date = new Date(),
): Promise<AgentUploadTicket> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.attachmentAdd, spanAttributes(ctx, FEATURES.attachments), async () => {
    const request = normalizeAgentBeginUploadInput(input);
    return inTransaction(db, async (tx) => {
      const { target, grant } = await assertUploadScope(tx, ctx, request, now);
      if (storage === undefined) throw new StorageFailure('unavailable');
      const tokenId = grant.id;
      await tx
        .select({ id: connections.id })
        .from(connections)
        .where(and(eq(connections.workspaceId, ctx.workspaceId), eq(connections.id, tokenId)))
        .for('no key update');
      const ofToken = and(eq(mcpUploadTickets.workspaceId, ctx.workspaceId), eq(mcpUploadTickets.tokenId, tokenId));
      await tx.delete(mcpUploadTickets).where(and(ofToken, lte(mcpUploadTickets.expiresAt, now)));
      const [pending] = await tx.select({ total: count() }).from(mcpUploadTickets).where(ofToken);
      if (z.number().parse(pending?.total) >= MCP_UPLOAD_TICKETS_PER_TOKEN_MAX) {
        throw new DomainFailure(validation([{ path: ['ref'], code: MCP_UPLOAD_TICKETS_LIMIT }]));
      }
      const ticket = generateMcpTicket();
      const expiresAt = uploadTicketExpiresAt(now);
      await tx.insert(mcpUploadTickets).values({
        workspaceId: ctx.workspaceId,
        tokenId,
        agentActorId: ctx.actorId,
        ownerItemId: target.id,
        ticketHash: hashMcpTicket(ticket),
        fileName: request.name,
        contentType: request.contentType,
        createdAt: now,
        expiresAt,
      });
      return AgentUploadTicket.parse({
        ticket,
        expiresAt: expiresAt.toISOString(),
        ownerId: target.id,
        ownerRef: target.ref,
        name: request.name,
        contentType: request.contentType,
      });
    });
  });
}

const ClaimedTicketRow = z.object({
  workspaceId: z.uuid(),
  tokenId: z.uuid(),
  agentActorId: z.uuid(),
  ownerItemId: z.uuid(),
  fileName: z.string(),
  contentType: z.string().nullable(),
  expiresAt: z.date(),
});

export async function agentUploadByTicket(
  db: Database,
  storage: ObjectStorage | undefined,
  ticket: string,
  input: AgentUploadByTicketInput,
  options: { readonly traceId: string | null; readonly now: Date },
): Promise<AgentAttachFileResponse | null> {
  const now = options.now;
  if (!isMcpTicket(ticket)) return null;
  const claimed = await inTransaction(db, async (tx) => {
    const [row] = await tx
      .delete(mcpUploadTickets)
      .where(eq(mcpUploadTickets.ticketHash, hashMcpTicket(ticket)))
      .returning({
        workspaceId: mcpUploadTickets.workspaceId,
        tokenId: mcpUploadTickets.tokenId,
        agentActorId: mcpUploadTickets.agentActorId,
        ownerItemId: mcpUploadTickets.ownerItemId,
        fileName: mcpUploadTickets.fileName,
        contentType: mcpUploadTickets.contentType,
        expiresAt: mcpUploadTickets.expiresAt,
      });
    if (row === undefined) return null;
    const parsed = ClaimedTicketRow.parse(row);
    if (parsed.expiresAt.getTime() <= now.getTime()) return null;
    const [owner] = await tx
      .select({ ref: items.ref })
      .from(items)
      .where(and(eq(items.workspaceId, parsed.workspaceId), eq(items.id, parsed.ownerItemId)));
    return { ...parsed, ref: AttachmentTargetRef.parse(owner?.ref) };
  });
  if (claimed === null) return null;
  return agentUploadAttachmentStream(
    db,
    storage,
    { workspaceId: claimed.workspaceId, actorId: claimed.agentActorId, tokenId: claimed.tokenId, ...(options.traceId === null ? {} : { traceId: options.traceId }) },
    {
      ref: claimed.ref,
      name: claimed.fileName,
      contentType: uploadDeclaredType(input.contentType, claimed.contentType, claimed.fileName),
      contentLength: input.contentLength,
      body: input.body,
    },
    now,
  );
}

export async function agentUploadAttachmentOutcome(
  db: Database,
  storage: ObjectStorage | undefined,
  context: ExecutionContextInput,
  input: AgentUploadAttachmentInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<AgentContentResult<AgentAttachFileResponse>> {
  const ctx = parseContext(context);
  const request = normalizeAgentUploadAttachmentInput(input);
  const parsedKey = parseIdempotencyKey(idempotencyKey);
  const reqHash = requestHash(AGENT_UPLOAD_ATTACHMENT_OPERATION, {
    ref: request.ref,
    name: request.name,
    mimeType: request.mimeType,
    sizeBytes: request.sizeBytes,
    sha256: request.sha256,
  });

  const prep = await inTransaction(db, async (tx) => {
    if ((await assertActorInWorkspace(tx, ctx)) === 'user') throw new DomainFailure(forbidden());
    const scope = await readTokenScope(tx, ctx);
    if (scope !== null) await TARGET_IN_TOKEN_ROOT(tx, ctx, request, scope);
    const [existing] = await tx
      .select({ requestHash: idempotencyKeys.requestHash, response: idempotencyKeys.response })
      .from(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.workspaceId, ctx.workspaceId),
          eq(idempotencyKeys.actorId, ctx.actorId),
          eq(idempotencyKeys.operation, AGENT_UPLOAD_ATTACHMENT_OPERATION),
          eq(idempotencyKeys.key, parsedKey),
        ),
      );
    if (existing !== undefined) {
      if (existing.requestHash !== reqHash) throw new DomainFailure(conflict('idempotency'));
      return { kind: 'replay' as const, response: AgentAttachFileResponse.parse(existing.response) };
    }
    await assertUploadScope(tx, ctx, request, now);
    if (storage === undefined) throw new StorageFailure('unavailable');
    const created = await insertPendingFile(tx, ctx, { name: request.name, mimeType: request.mimeType });
    return { kind: 'pending' as const, created, objectStorage: storage };
  });

  if (prep.kind === 'replay') {
    return withSpan(SPAN_NAMES.attachmentAdd, spanAttributes(ctx, FEATURES.attachments), () =>
      Promise.resolve({ replayed: true as const, response: prep.response }),
    );
  }

  const { created, objectStorage } = prep;
  try {
    await objectStorage.put(created.storageKey, bytesStream(request.bytes), request.sizeBytes);
    if ((await objectStorage.head(created.storageKey)) !== request.sizeBytes) {
      throw new StorageFailure('unavailable');
    }
  } catch {
    await cleanupPendingUpload(db, objectStorage, ctx.workspaceId, created.id, created.storageKey);
    throw new StorageFailure('unavailable');
  }

  try {
    const outcome = await executeIdempotentWrite(db, context, idempotencyKey, {
      access: 'agent',
      scopes: SCOPE_OF_WRITE.add_attachment,
      now,
      tokenTargets: targetInTokenRoot(),
      span: SPAN_NAMES.attachmentAdd,
      feature: FEATURES.attachments,
      operation: AGENT_UPLOAD_ATTACHMENT_OPERATION,
      normalize: () => request,
      hash: ({ ref, name, mimeType, sizeBytes, sha256 }) => ({ ref, name, mimeType, sizeBytes, sha256 }),
      storedSchema: AgentAttachFileResponse,
      prepare: () => Promise.resolve(undefined),
      run: async ({ tx, ctx: writeCtx, traceId, gate }) => {
        const { target, sessionId } = await authorizeAndResolveTarget(gate, () => resolveAgentTarget(tx, writeCtx, request));
        await finalizePendingFile(tx, writeCtx.workspaceId, created.id, {
          sizeBytes: request.sizeBytes,
          sha256: request.sha256,
        });
        const { attachment } = await linkFileToOwner(tx, writeCtx, {
          ownerId: target.id,
          ownerType: target.kind,
          fileId: created.id,
          fileName: request.name,
          traceId,
          sessionId,
          recordActivity: true,
        });
        const response = AgentAttachFileResponse.parse({ ownerId: target.id, ownerRef: target.ref, attachment });
        return { stored: response, fresh: response };
      },
    });
    if (outcome.replayed) {
      await cleanupPendingUpload(db, objectStorage, ctx.workspaceId, created.id, created.storageKey);
    }
    return outcome;
  } catch (error) {
    await cleanupPendingUpload(db, objectStorage, ctx.workspaceId, created.id, created.storageKey);
    throw error;
  }
}

export function agentUploadAttachmentStream(
  db: Database,
  storage: ObjectStorage | undefined,
  context: ExecutionContextInput,
  input: AgentUploadAttachmentStreamInput,
  now: Date = new Date(),
): Promise<AgentAttachFileResponse> {
  const ref = parseOrFail(AttachmentTargetRef, input.ref, ['ref']);
  const target: NormalizedAgentTarget = { ref, kind: targetKindOfLocator(ref) };
  return streamUploadFile(db, storage, context, input, {
    beforeInsert: async (tx, ctx) => {
      await assertUploadScope(tx, ctx, target, now);
    },
    beforeFinalize: async (tx, ctx, span) => {
      const { target: resolved } = await assertUploadScope(tx, ctx, target, now);
      const write = authorizeAgentWrite(await lockAgentSession(tx, ctx, 'agent', now), SCOPE_OF_WRITE.add_attachment, span);
      const sessionId = await chargeAgentWrite(tx, write, resolved.locate);
      return { target: resolved, sessionId };
    },
    afterAvailable: async (tx, ctx, file, span, { target, sessionId }) => {
      const { attachment } = await linkFileToOwner(tx, ctx, {
        ownerId: target.id,
        ownerType: target.kind,
        fileId: file.id,
        fileName: file.name,
        traceId: resolveTraceId(ctx.traceId, span.spanContext().traceId),
        sessionId,
        recordActivity: true,
      });
      return AgentAttachFileResponse.parse({ ownerId: target.id, ownerRef: target.ref, attachment });
    },
  });
}
