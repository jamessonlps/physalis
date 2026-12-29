import {
  conflict,
  DOC_VERSION_UNCHANGED,
  DocBlockDigest,
  DocId,
  DocOperationId,
  DocRestoreOutcome,
  DocVersionOutput,
  DocVersionSummary,
  DocVersionVia,
  JOB_PAYLOAD_VERSION,
  ListDocVersionsOutput,
  notFound,
  RESTORE_DOC_VERSION_OPERATION,
  RestoreDocVersionPayload,
  RestoreDocVersionResponse,
  validation,
  type DocVersionBlock,
  type DocVersionCompare,
  type DocVersionListItem,
  type ExecutionContext,
  type ExecutionContextInput,
  type ListDocVersionsInput,
  type ReadDocVersionInput,
  type RestoreDocVersionInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, actors, agentSessions, chatMessages, docOperations, docs, docVersionAuthors, docVersions, items, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, desc, eq, inArray, isNull, lt, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { compareFingerprints, planRestoreHunks } from '../domain/block-diff.ts';
import {
  brainMessageIdOf,
  docVersionCursor,
  normalizeListDocVersionsInput,
  normalizeReadDocVersionInput,
  normalizeRestoreDocVersionInput,
} from '../domain/doc-versions.ts';
import type { DocLocator } from '../domain/docs.ts';
import { DomainFailure, parseContext, type ReadScope } from '../../../shared/domain/index.ts';
import {
  assertActorInWorkspace,
  docInScope,
  executeIdempotentWrite,
  FEATURES,
  inTransaction,
  readTokenScope,
  spanAttributes,
  type Transaction,
} from '../../../shared/persistence/index.ts';
import { DOC_OPS, type JobQueueSource } from '../../../queue/index.ts';
import { lockDoc } from './docs-pending.ts';
import { readLastVersion } from './doc-version-capture.ts';

const VersionRow = z.object({
  id: z.uuid(),
  seq: z.int().min(1),
  via: DocVersionVia,
  createdAt: z.date(),
  updatedAt: z.date(),
  summary: DocVersionSummary,
  operationActorId: z.uuid().nullable(),
  operationKey: z.string(),
  sessionId: z.uuid().nullable(),
  sessionName: z.string().nullable(),
  undoneSessionId: z.uuid().nullable(),
  undoneSessionName: z.string().nullable(),
  undoneOperationKey: z.string().nullable(),
  restoredId: z.uuid().nullable(),
  restoredSeq: z.int().nullable(),
  restoredCreatedAt: z.date().nullable(),
});
type VersionRow = z.infer<typeof VersionRow>;
const AuthorRow = z.object({ versionId: z.uuid(), id: z.uuid(), name: z.string(), kind: z.enum(['user', 'agent']) });
const DigestRow = z.object({ id: z.uuid(), projectionMd: z.string(), blockDigest: z.array(DocBlockDigest), contentHash: z.string() });
const DocRow = z.object({ id: DocId });
const MessageRow = z.object({ id: z.uuid(), conversationId: z.uuid() });

const restored = alias(docVersions, 'restored');
const undoneSession = alias(agentSessions, 'undone_session');
const undoneOperation = alias(docOperations, 'undone_op');

const VERSION_COLUMNS = {
  id: docVersions.id,
  seq: docVersions.seq,
  via: docVersions.via,
  createdAt: docVersions.createdAt,
  updatedAt: docVersions.updatedAt,
  summary: docVersions.summary,
  operationActorId: docOperations.actorId,
  operationKey: sql<string>`coalesce(${docOperations.key}, '')`,
  sessionId: docOperations.sessionId,
  sessionName: agentSessions.name,
  undoneSessionId: undoneSession.id,
  undoneSessionName: undoneSession.name,
  undoneOperationKey: undoneOperation.key,
  restoredId: restored.id,
  restoredSeq: restored.seq,
  restoredCreatedAt: restored.createdAt,
};

function versionsQuery(tx: Transaction, workspaceId: string, docItemId: string) {
  return tx
    .select(VERSION_COLUMNS)
    .from(docVersions)
    .leftJoin(docOperations, and(eq(docOperations.workspaceId, docVersions.workspaceId), eq(docOperations.id, docVersions.operationId)))
    .leftJoin(agentSessions, and(eq(agentSessions.workspaceId, docOperations.workspaceId), eq(agentSessions.id, docOperations.sessionId)))
    .leftJoin(
      undoneSession,
      and(
        eq(docVersions.via, 'undo'),
        eq(undoneSession.workspaceId, docOperations.workspaceId),
        sql`${undoneSession.id}::text = ${docOperations.payload} ->> 'sessionId'`,
      ),
    )
    .leftJoin(
      undoneOperation,
      and(
        eq(docVersions.via, 'undo'),
        eq(undoneOperation.workspaceId, docOperations.workspaceId),
        sql`${undoneOperation.id}::text = ${docOperations.payload} ->> 'operationId'`,
      ),
    )
    .leftJoin(restored, and(eq(restored.workspaceId, docVersions.workspaceId), eq(restored.id, docVersions.restoredFromVersionId)))
    .where(and(eq(docVersions.workspaceId, workspaceId), eq(docVersions.docItemId, docItemId)))
    .$dynamic();
}

async function visibleDocId(tx: Transaction, ctx: ExecutionContext, locator: DocLocator, scope: ReadScope | null): Promise<DocId> {
  const [row] = await tx
    .select({ id: items.id })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(
      and(
        eq(items.workspaceId, ctx.workspaceId),
        eq(items.type, 'doc'),
        isNull(items.deletedAt),
        isNull(items.archivedAt),
        locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref),
        docInScope(ctx.workspaceId, scope),
      ),
    );
  if (row === undefined) throw new DomainFailure(notFound('doc'));
  return DocRow.parse(row).id;
}

async function readerConversations(tx: Transaction, ctx: ExecutionContext, messageIds: readonly string[]): Promise<Map<string, string>> {
  if (messageIds.length === 0) return new Map();
  const conversations = alias(items, 'conversation');
  const rows = await tx
    .select({ id: chatMessages.id, conversationId: chatMessages.conversationItemId })
    .from(chatMessages)
    .innerJoin(conversations, and(eq(conversations.workspaceId, chatMessages.workspaceId), eq(conversations.id, chatMessages.conversationItemId)))
    .where(
      and(
        eq(chatMessages.workspaceId, ctx.workspaceId),
        inArray(chatMessages.id, [...messageIds]),
        eq(conversations.authorActorId, ctx.actorId),
        isNull(conversations.deletedAt),
      ),
    );
  return new Map(rows.map((row) => MessageRow.parse(row)).map((row) => [row.id, row.conversationId]));
}

function originOf(row: VersionRow, conversations: Map<string, string>): unknown {
  if (row.via === 'restore' && row.restoredId !== null && row.restoredCreatedAt !== null) {
    return { kind: 'restore', versionId: row.restoredId, seq: row.restoredSeq, createdAt: row.restoredCreatedAt.toISOString() };
  }
  if (row.sessionId !== null) return { kind: 'session', sessionId: row.sessionId, sessionName: row.sessionName };
  if (row.undoneSessionId !== null) return { kind: 'session', sessionId: row.undoneSessionId, sessionName: row.undoneSessionName };
  if (row.via === 'brain') return brainOrigin(brainMessageIdOf(row.operationKey), conversations);
  const undoneMessageId = brainMessageIdOf(row.undoneOperationKey ?? '');
  if (row.via === 'undo' && undoneMessageId !== null) return brainOrigin(undoneMessageId, conversations);
  return { kind: 'none' };
}

function brainOrigin(messageId: string | null, conversations: Map<string, string>): unknown {
  const conversationId = messageId === null ? undefined : conversations.get(messageId);
  return conversationId === undefined ? { kind: 'brain', conversationId: null, messageId: null } : { kind: 'brain', conversationId, messageId };
}

function versionMessageId(row: VersionRow): string | null {
  if (row.via === 'brain') return brainMessageIdOf(row.operationKey);
  if (row.via === 'undo') return brainMessageIdOf(row.undoneOperationKey ?? '');
  return null;
}

async function listItems(tx: Transaction, ctx: ExecutionContext, rows: readonly VersionRow[], currentId: string | null): Promise<DocVersionListItem[]> {
  const ids = rows.map((row) => row.id);
  const authors =
    ids.length === 0
      ? []
      : (
          await tx
            .select({ versionId: docVersionAuthors.versionId, id: actors.id, name: actors.name, kind: actors.kind })
            .from(docVersionAuthors)
            .innerJoin(actors, and(eq(actors.workspaceId, docVersionAuthors.workspaceId), eq(actors.id, docVersionAuthors.actorId)))
            .where(and(eq(docVersionAuthors.workspaceId, ctx.workspaceId), inArray(docVersionAuthors.versionId, ids)))
            .orderBy(asc(actors.id))
        ).map((row) => AuthorRow.parse(row));
  const messageIds = rows.map(versionMessageId).filter((id) => id !== null);
  const conversations = await readerConversations(tx, ctx, messageIds);
  return rows.map((row) =>
    DocVersionOutput.shape.version.parse({
      id: row.id,
      seq: row.seq,
      via: row.via,
      authors: authors.filter((author) => author.versionId === row.id).map(({ id, name, kind }) => ({ id, name, kind })),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      summary: row.summary,
      origin: originOf(row, conversations),
      current: row.id === currentId,
    }),
  );
}

async function currentVersionId(tx: Transaction, workspaceId: WorkspaceId, docItemId: DocId): Promise<string | null> {
  return (await readLastVersion(tx, { workspaceId, docItemId }))?.id ?? null;
}

export async function listDocVersions(db: Database, context: ExecutionContextInput, doc: string, input: ListDocVersionsInput): Promise<z.infer<typeof ListDocVersionsOutput>> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.docVersionList, spanAttributes(ctx, FEATURES.docs), async () => {
    const query = normalizeListDocVersionsInput(doc, input);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const docItemId = await visibleDocId(tx, ctx, query.locator, await readTokenScope(tx, ctx));
      const rows = (
        await versionsQuery(tx, ctx.workspaceId, docItemId)
          .where(
            and(
              eq(docVersions.workspaceId, ctx.workspaceId),
              eq(docVersions.docItemId, docItemId),
              query.afterSeq === null ? undefined : lt(docVersions.seq, query.afterSeq),
            ),
          )
          .orderBy(desc(docVersions.seq))
          .limit(query.limit + 1)
      ).map((row) => VersionRow.parse(row));
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      const current = await currentVersionId(tx, ctx.workspaceId, docItemId);
      return ListDocVersionsOutput.parse({
        items: await listItems(tx, ctx, page, current),
        nextCursor: rows.length > query.limit && last !== undefined ? docVersionCursor(query.queryHash, last.seq) : null,
        current,
      });
    });
  });
}

async function digestOf(tx: Transaction, workspaceId: string, docItemId: string, where: SQL | undefined, order: 'desc' | 'none' = 'none') {
  const query = tx
    .select({ id: docVersions.id, projectionMd: docVersions.projectionMd, blockDigest: docVersions.blockDigest, contentHash: docVersions.contentHash })
    .from(docVersions)
    .where(and(eq(docVersions.workspaceId, workspaceId), eq(docVersions.docItemId, docItemId), where))
    .$dynamic();
  const [row] = order === 'desc' ? await query.orderBy(desc(docVersions.seq)).limit(1) : await query;
  return row === undefined ? undefined : DigestRow.parse(row);
}

const blocksOf = (digest: readonly DocBlockDigest[]): DocVersionBlock[] => digest.map((block) => ({ id: block.id, markdown: block.markdown }));
const fingerprintsOf = (digest: readonly DocBlockDigest[]): string[] => digest.map((block) => block.fingerprint);

export async function readDocVersion(db: Database, context: ExecutionContextInput, doc: string, versionId: string, input: ReadDocVersionInput): Promise<z.infer<typeof DocVersionOutput>> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.docVersionRead, spanAttributes(ctx, FEATURES.docs), async () => {
    const query = normalizeReadDocVersionInput(doc, versionId, input);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const docItemId = await visibleDocId(tx, ctx, query.locator, await readTokenScope(tx, ctx));
      const [found] = await versionsQuery(tx, ctx.workspaceId, docItemId).where(
        and(eq(docVersions.workspaceId, ctx.workspaceId), eq(docVersions.docItemId, docItemId), eq(docVersions.id, query.versionId)),
      );
      if (found === undefined) throw new DomainFailure(notFound('doc'));
      const row = VersionRow.parse(found);
      const content = DigestRow.parse(await digestOf(tx, ctx.workspaceId, docItemId, eq(docVersions.id, row.id)));
      const current = await currentVersionId(tx, ctx.workspaceId, docItemId);
      const other =
        query.compare === 'previous'
          ? ((await digestOf(tx, ctx.workspaceId, docItemId, lt(docVersions.seq, row.seq), 'desc')) ?? { id: null, blockDigest: [] })
          : DigestRow.parse(await digestOf(tx, ctx.workspaceId, docItemId, undefined, 'desc'));
      const [before, after] = query.compare === 'previous' ? [other.blockDigest, content.blockDigest] : [content.blockDigest, other.blockDigest];
      const hunks = comparison(query.compare, before, after);
      const [version] = await listItems(tx, ctx, [row], current);
      return DocVersionOutput.parse({
        version,
        contentMd: content.projectionMd,
        blocks: blocksOf(content.blockDigest),
        compare: query.compare,
        comparedWith: other.id,
        hunks,
      });
    });
  });
}

function comparison(compare: DocVersionCompare, before: readonly DocBlockDigest[], after: readonly DocBlockDigest[]) {
  return compareFingerprints(compare, fingerprintsOf(before), fingerprintsOf(after)).map((hunk) => ({
    id: hunk.id,
    kind: hunk.kind,
    before: blocksOf(before.slice(hunk.oldStart, hunk.oldStart + hunk.oldCount)),
    after: blocksOf(after.slice(hunk.newStart, hunk.newStart + hunk.newCount)),
  }));
}

export function restoreDocVersionOutcome(
  db: Database,
  jobQueue: JobQueueSource,
  context: ExecutionContextInput,
  doc: string,
  versionId: string,
  input: RestoreDocVersionInput,
  idempotencyKey: string,
): Promise<{ response: z.infer<typeof RestoreDocVersionResponse>; replayed: boolean }> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: SPAN_NAMES.docVersionRestore,
    feature: FEATURES.docs,
    operation: RESTORE_DOC_VERSION_OPERATION,
    normalize: () => normalizeRestoreDocVersionInput(doc, versionId, input),
    hash: (normalized) => normalized.request,
    storedSchema: RestoreDocVersionResponse,
    prepare: () => jobQueue(),
    run: async ({ tx, ctx, request: { locator, request }, traceId, prepared: queue, recordActivity }) => {
      const place = await lockDoc(tx, ctx.workspaceId, locator);
      const version = await digestOf(tx, ctx.workspaceId, place.id, eq(docVersions.id, request.versionId));
      if (version === undefined) throw new DomainFailure(notFound('doc'));
      const base = await digestOf(tx, ctx.workspaceId, place.id, undefined, 'desc');
      if (base === undefined || base.id !== request.baseVersionId) throw new DomainFailure(conflict('revision'));
      if (await hasPendingRestore(tx, ctx.workspaceId, place.id)) throw new DomainFailure(conflict('revision'));
      if (version.contentHash === base.contentHash) {
        throw new DomainFailure(validation([{ path: ['versionId'], code: DOC_VERSION_UNCHANGED }]));
      }
      const hunks = request.hunks === null ? null : planRestoreHunks(fingerprintsOf(version.blockDigest), fingerprintsOf(base.blockDigest), request.hunks);
      if (hunks === null && request.hunks !== null) throw new DomainFailure(conflict('revision'));
      const payload = RestoreDocVersionPayload.parse({ versionId: version.id, baseVersionId: base.id, baseContentHash: base.contentHash, hunks });
      const [inserted] = await tx
        .insert(docOperations)
        .values({ workspaceId: ctx.workspaceId, docItemId: place.id, actorId: ctx.actorId, sessionId: null, kind: 'restore', key: idempotencyKey, contentMd: '', payload, traceId })
        .returning({ id: docOperations.id });
      const operationId = DocOperationId.parse(inserted?.id);
      await queue.enqueueInTransaction(tx, DOC_OPS, { version: JOB_PAYLOAD_VERSION, workspaceId: ctx.workspaceId, docItemId: place.id, operationId });
      await recordActivity({
        operation: RESTORE_DOC_VERSION_OPERATION,
        itemId: place.id,
        before: { versionId: base.id },
        after: { fromVersionId: version.id, operationId },
        revision: null,
        sessionId: null,
      });
      const response = RestoreDocVersionResponse.parse({ kind: 'queued', operationId });
      return { stored: response, fresh: response };
    },
  });
}

async function hasPendingRestore(tx: Transaction, workspaceId: WorkspaceId, docItemId: string): Promise<boolean> {
  const [pending] = await tx
    .select({ id: docOperations.id })
    .from(docOperations)
    .where(
      and(
        eq(docOperations.workspaceId, workspaceId),
        eq(docOperations.docItemId, docItemId),
        inArray(docOperations.kind, ['restore', 'undo']),
        isNull(docOperations.appliedAt),
        isNull(docOperations.errorCode),
      ),
    )
    .limit(1);
  return pending !== undefined;
}

const OperationRow = z.object({ id: z.uuid(), appliedAt: z.date().nullable(), errorCode: z.string().nullable() });
const CreatedRow = z.object({ id: z.uuid(), previousId: z.uuid().nullable() });

export async function readDocRestore(db: Database, context: ExecutionContextInput, doc: string, operationId: string): Promise<z.infer<typeof DocRestoreOutcome>> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.docVersionRead, spanAttributes(ctx, FEATURES.docs), async () => {
    const query = normalizeReadDocVersionInput(doc, operationId, {});
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const docItemId = await visibleDocId(tx, ctx, query.locator, await readTokenScope(tx, ctx));
      const [found] = await tx
        .select({ id: docOperations.id, appliedAt: docOperations.appliedAt, errorCode: docOperations.errorCode })
        .from(docOperations)
        .where(
          and(
            eq(docOperations.workspaceId, ctx.workspaceId),
            eq(docOperations.docItemId, docItemId),
            eq(docOperations.id, query.versionId),
            eq(docOperations.kind, 'restore'),
          ),
        );
      if (found === undefined) throw new DomainFailure(notFound('doc'));
      const operation = OperationRow.parse(found);
      if (operation.errorCode !== null) return DocRestoreOutcome.parse({ state: 'failed', errorCode: operation.errorCode, versionId: null, previousVersionId: null });
      if (operation.appliedAt === null) return DocRestoreOutcome.parse({ state: 'pending', errorCode: null, versionId: null, previousVersionId: null });
      const [createdRow] = await tx
        .select({
          id: docVersions.id,
          previousId: sql<string | null>`(
            select p.id from doc_versions p
            where p.workspace_id = doc_versions.workspace_id and p.doc_item_id = doc_versions.doc_item_id and p.seq < doc_versions.seq
            order by p.seq desc
            limit 1
          )`,
        })
        .from(docVersions)
        .where(and(eq(docVersions.workspaceId, ctx.workspaceId), eq(docVersions.operationId, operation.id)));
      if (createdRow === undefined) return DocRestoreOutcome.parse({ state: 'applied', errorCode: null, versionId: null, previousVersionId: null });
      const created = CreatedRow.parse(createdRow);
      return DocRestoreOutcome.parse({ state: 'applied', errorCode: null, versionId: created.id, previousVersionId: created.previousId });
    });
  });
}

export const DOC_UPDATED_BY_ACTOR_ID = sql<string | null>`coalesce(
  (
    select ${activity.actorId}
    from ${activity}
    where ${activity.workspaceId} = ${items.workspaceId}
      and ${activity.itemId} = ${items.id}
      and ${activity.revision} = ${items.revision}
    order by ${activity.createdAt} desc, ${activity.id} desc
    limit 1
  ),
  (
    select coalesce(
      (select ${docOperations.actorId} from ${docOperations} where ${docOperations.workspaceId} = ${docVersions.workspaceId} and ${docOperations.id} = ${docVersions.operationId}),
      (select ${docVersionAuthors.actorId} from ${docVersionAuthors} where ${docVersionAuthors.workspaceId} = ${docVersions.workspaceId} and ${docVersionAuthors.versionId} = ${docVersions.id} order by ${docVersionAuthors.actorId} limit 1)
    )
    from ${docVersions}
    where ${docVersions.workspaceId} = ${items.workspaceId}
      and ${docVersions.docItemId} = ${items.id}
    order by ${docVersions.seq} desc
    limit 1
  )
)`;
