import {
  CreateDocResponse,
  DocOutput,
  DocInState,
  DocSummary,
  ListDocsInStateOutput,
  ListDocsOutput,
  notFound,
  RenameDocResponse,
  DOC_REF_PREFIX,
  type DocAgentEditor,
  type DocListOrder,
  type DocListState,
  type DocLocation,
  type WorkspaceId,
  type ExecutionContext,
  type ExecutionContextInput,
  type CreateDocInput,
  type ListDocsInput,
  type RenameDocInput,
} from '@physalis/contracts';
import { activity, docs, items, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext, type ReadScope } from '../../../shared/domain/index.ts';
import type { CreateDocResult, RenameDocResult } from '../domain/results.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { DocCursorKey, DocManualCursorKey } from '../domain/cursor.ts';
import { docTrashDaysLeft } from '../domain/doc-trash.ts';
import {
  CREATE_DOC_OPERATION,
  docExcerpt,
  docWordCount,
  formatDocRef,
  normalizeCreateDocInput,
  normalizeListDocsInput,
  normalizeRenameDocInput,
  parseDocLocator,
  RENAME_DOC_OPERATION,
  type DocLocator,
  type NormalizedCreateDoc,
} from '../domain/docs.ts';
import { DomainFailure, SCOPE_OF_WRITE } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace, docInScope, readTokenScope } from '../../../shared/persistence/index.ts';
import { assertDocInScope, locateDocLocation } from './access.ts';
import { assertFolderExists, assertListExists, assertSpaceExists, locationInScope } from '../../hierarchy/index.ts';
import { agentEditorsFor } from './doc-agent-editors.ts';
import { docEndPosition } from './doc-positions.ts';
import { assertAgentDestination, chainOfItem, findDuplicate, sourceColumns } from '../../../shared/persistence/index.ts';
import { applyTagIds, ensureTagIdsByName } from '../../task-content/index.ts';
import { executeIdempotentWrite, NO_EXISTING_TARGET, personWrite, rootOnly, type AgentCharge, type WriteEffect } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { allocateRefNumber, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';
import { DOC_UPDATED_BY_ACTOR_ID } from './doc-versions.ts';
import { enqueueIndexing, resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';

const UPDATED_AT_MICROSECONDS = sql<string>`to_char(${items.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

function visibleDoc(workspaceId: string) {
  return and(eq(items.workspaceId, workspaceId), eq(items.type, 'doc'), isNull(items.deletedAt), isNull(items.archivedAt));
}

function locatorCondition(locator: DocLocator) {
  return locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref);
}

const LocationColumns = z
  .object({ spaceId: z.uuid().nullable(), folderId: z.uuid().nullable(), listId: z.uuid().nullable() })
  .transform((row): unknown => {
    if (row.spaceId !== null) return { kind: 'space', id: row.spaceId };
    if (row.folderId !== null) return { kind: 'folder', id: row.folderId };
    return { kind: 'list', id: row.listId };
  });

const DocRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  title: z.string(),
  revision: z.int(),
  createdAt: z.date(),
  updatedAt: z.date(),
  authorActorId: z.uuid(),
  updatedByActorId: z.uuid().nullable(),
  spaceId: z.uuid().nullable(),
  folderId: z.uuid().nullable(),
  listId: z.uuid().nullable(),
  projectionMd: z.string(),
});
type DocRow = z.infer<typeof DocRow>;

const DOC_COLUMNS = {
  id: items.id,
  ref: items.ref,
  title: items.title,
  revision: items.revision,
  createdAt: items.createdAt,
  updatedAt: items.updatedAt,
  authorActorId: items.authorActorId,
  updatedByActorId: DOC_UPDATED_BY_ACTOR_ID,
  spaceId: docs.spaceId,
  folderId: docs.folderId,
  listId: docs.listId,
  projectionMd: docs.projectionMd,
};

function toSummary(row: DocRow, editors: Map<string, DocAgentEditor[]>) {
  return {
    id: row.id,
    ref: row.ref,
    title: row.title,
    location: LocationColumns.parse(row),
    excerpt: docExcerpt(row.projectionMd),
    wordCount: docWordCount(row.projectionMd),
    revision: row.revision,
    updatedAt: row.updatedAt.toISOString(),
    updatedByActorId: row.updatedByActorId,
    agentEditors: editors.get(row.id) ?? [],
  };
}

async function assertLocationExists(tx: Transaction, workspaceId: WorkspaceId, location: DocLocation): Promise<void> {
  switch (location.kind) {
    case 'space':
      return assertSpaceExists(tx, workspaceId, location.id);
    case 'folder':
      return assertFolderExists(tx, workspaceId, location.id);
    case 'list':
      return assertListExists(tx, workspaceId, location.id);
  }
}

function locationColumns(location: DocLocation) {
  return {
    spaceId: location.kind === 'space' ? location.id : null,
    folderId: location.kind === 'folder' ? location.id : null,
    listId: location.kind === 'list' ? location.id : null,
  };
}

const InsertedItem = z.object({ id: z.uuid() });

async function insertDoc(
  tx: Transaction,
  ctx: ExecutionContext,
  request: NormalizedCreateDoc,
  traceId: string | null,
  sessionId: string | null,
  indexing: IndexingQueue | null,
): Promise<CreateDocResponse> {
  const ref = formatDocRef(await allocateRefNumber(tx, ctx.workspaceId, DOC_REF_PREFIX));
  const [item] = await tx
    .insert(items)
    .values({
      workspaceId: ctx.workspaceId,
      type: 'doc',
      title: request.title,
      ref,
      revision: 1,
      authorActorId: ctx.actorId,
      ...sourceColumns(request.source),
    })
    .returning({ id: items.id });
  const { id } = InsertedItem.parse(item);
  await tx.insert(docs).values({
    itemId: id,
    workspaceId: ctx.workspaceId,
    ...locationColumns(request.location),
    projectionMd: request.contentMd,
    position: await docEndPosition(tx, ctx.workspaceId, request.location),
  });
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: CREATE_DOC_OPERATION,
    itemId: id,
    before: null,
    after: { id, ref, title: request.title, location: request.location },
    revision: 1,
    traceId,
    sessionId,
  });
  await applyTagIds(tx, ctx, id, await ensureTagIdsByName(tx, ctx, request.tags, { traceId, sessionId }));
  await enqueueIndexing(tx, indexing, ctx.workspaceId, [id]);
  return CreateDocResponse.parse({ id, ref, revision: 1 });
}

function createDocAs(
  who: 'user' | 'agent',
  db: Database,
  context: ExecutionContextInput,
  input: CreateDocInput,
  idempotencyKey: string,
  now: Date,
  indexingSource: IndexingSource | null,
): Promise<CreateDocResult> {
  const description = {
    span: SPAN_NAMES.docCreate,
    feature: FEATURES.docs,
    operation: CREATE_DOC_OPERATION,
    normalize: () => normalizeCreateDocInput(input),
    hash: (request: NormalizedCreateDoc) => request,
    storedSchema: CreateDocResponse,
    prepare: () => resolveIndexingQueue(indexingSource),
  };
  if (who === 'user') {
    return executeIdempotentWrite(db, context, idempotencyKey, {
      ...description,
      access: 'person',
      run: ({ tx, ctx, request, traceId, prepared: indexing }) => createDocBody(tx, ctx, request, traceId, indexing, null),
    });
  }
  return executeIdempotentWrite(db, context, idempotencyKey, {
    ...description,
    access: 'agent',
    scopes: SCOPE_OF_WRITE.create_doc,
    now,
    tokenTargets: NO_EXISTING_TARGET,
    run: async ({ tx, ctx, request, traceId, gate, prepared: indexing }) => createDocBody(tx, ctx, request, traceId, indexing, await gate.authorize()),
  });
}

async function createDocBody(
  tx: Transaction,
  ctx: ExecutionContext,
  request: NormalizedCreateDoc,
  traceId: string | null,
  indexing: IndexingQueue | null,
  agent: AgentCharge | null,
): Promise<WriteEffect<CreateDocResponse, CreateDocResponse>> {
  await lockWorkspaceStructure(tx, ctx.workspaceId);
  const chain = await locateDocLocation(tx, ctx.workspaceId, request.location);
  if (request.source !== null) {
    const duplicate = await findDuplicate(tx, ctx, agent?.write ?? null, request.source, 'doc', chain);
    if (duplicate !== null) return { replay: CreateDocResponse.parse({ id: duplicate.id, ref: duplicate.ref, revision: duplicate.revision }) };
  }
  const sessionId = agent === null ? null : await agent.charge(() => Promise.resolve(chain));
  const response = await insertDoc(tx, ctx, request, traceId, sessionId, indexing);
  return { stored: response, fresh: response };
}

export function createDocOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: CreateDocInput,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<CreateDocResult> {
  return createDocAs('user', db, context, input, idempotencyKey, new Date(), indexingSource);
}

export function createAgentDocOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: CreateDocInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<CreateDocResult> {
  return createDocAs('agent', db, context, input, idempotencyKey, now, indexingSource);
}

const RenameRow = z.object({ id: z.uuid(), ref: z.string(), title: z.string(), revision: z.int() });

type NormalizedRename = { readonly doc: string; readonly title: string };

function normalizeRename(doc: string, input: RenameDocInput): NormalizedRename {
  const request = normalizeRenameDocInput(doc, input);
  return { doc: request.locator.by === 'id' ? request.locator.id : request.locator.ref, title: request.title };
}

async function renameDocBody(
  tx: Transaction,
  ctx: ExecutionContext,
  request: NormalizedRename,
  traceId: string | null,
  indexing: IndexingQueue | null,
  agent: AgentCharge | null,
): Promise<RenameDocResponse> {
  const [found] = await tx
    .select({ id: items.id, ref: items.ref, title: items.title, revision: items.revision })
    .from(items)
    .where(and(visibleDoc(ctx.workspaceId), locatorCondition(parseDocLocator(request.doc))))
    .for('no key update');
  if (found === undefined) throw new DomainFailure(notFound('doc'));
  const current = RenameRow.parse(found);
  const target = agent === null ? null : { agent, chain: await chainOfItem(tx, ctx, { id: current.id, type: 'doc' }) };
  if (target !== null) await assertAgentDestination(tx, target.agent.write, [target.chain]);
  if (current.title === request.title) return RenameDocResponse.parse(current);
  const sessionId = target === null ? null : await target.agent.charge(() => Promise.resolve(target.chain));
  const revision = current.revision + 1;
  await tx
    .update(items)
    .set({ title: request.title, revision, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, current.id)));
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: RENAME_DOC_OPERATION,
    itemId: current.id,
    before: { title: current.title },
    after: { title: request.title },
    revision,
    traceId,
    sessionId,
  });
  await enqueueIndexing(tx, indexing, ctx.workspaceId, [current.id]);
  return RenameDocResponse.parse({ ...current, title: request.title, revision });
}

export async function renameDocOutcome(
  db: Database,
  context: ExecutionContextInput,
  doc: string,
  input: RenameDocInput,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<RenameDocResult> {
  const indexing = await resolveIndexingQueue(indexingSource);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.docRename,
      operation: RENAME_DOC_OPERATION,
      normalize: () => normalizeRename(doc, input),
      responseSchema: RenameDocResponse,
      run: (tx, ctx, request, traceId) => renameDocBody(tx, ctx, request, traceId, indexing, null),
    },
    FEATURES.docs,
  );
}

export function agentRenameDocOutcome(
  db: Database,
  context: ExecutionContextInput,
  doc: string,
  input: RenameDocInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<RenameDocResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'agent',
    scopes: SCOPE_OF_WRITE.rename_doc,
    now,
    tokenTargets: (tx, ctx, request, scope) => assertDocInScope(tx, ctx.workspaceId, rootOnly(scope), parseDocLocator(request.doc)),
    span: SPAN_NAMES.docRename,
    feature: FEATURES.docs,
    operation: RENAME_DOC_OPERATION,
    normalize: () => normalizeRename(doc, input),
    hash: (request) => request,
    storedSchema: RenameDocResponse,
    prepare: () => resolveIndexingQueue(indexingSource),
    run: async ({ tx, ctx, request, traceId, gate, prepared: indexing }) => {
      const response = await renameDocBody(tx, ctx, request, traceId, indexing, await gate.authorize());
      return { stored: response, fresh: response };
    },
  });
}

export async function getDoc(db: Database, context: ExecutionContextInput, idOrRef: string): Promise<DocOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.docRead, spanAttributes(ctx, FEATURES.docs), async () => {
    const locator = parseDocLocator(idOrRef);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const [found] = await tx
        .select(DOC_COLUMNS)
        .from(items)
        .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
        .where(and(visibleDoc(ctx.workspaceId), locatorCondition(locator), docInScope(ctx.workspaceId, scope)));
      if (found === undefined) throw new DomainFailure(notFound('doc'));
      const row = DocRow.parse(found);
      return DocOutput.parse({
        ...toSummary(row, await agentEditorsFor(tx, ctx.workspaceId, [row.id])),
        contentMd: row.projectionMd,
        createdAt: row.createdAt.toISOString(),
        createdByActorId: row.authorActorId,
      });
    });
  });
}

export type DocsScopeSource = ReadScope | null | ((tx: Transaction, ctx: ExecutionContext) => Promise<ReadScope | null>);

function docsInState(workspaceId: string, state: DocListState) {
  const base = and(eq(items.workspaceId, workspaceId), eq(items.type, 'doc'));
  switch (state) {
    case 'active':
      return visibleDoc(workspaceId);
    case 'archived':
      return and(base, isNull(items.deletedAt), isNotNull(items.archivedAt));
    case 'trash':
      return and(base, isNotNull(items.deletedAt));
  }
}

const StateColumns = z.object({ archivedAt: z.date().nullable(), deletedAt: z.date().nullable(), now: z.coerce.date() });

async function docsPage(
  db: Database,
  context: ExecutionContextInput,
  input: ListDocsInput,
  source: DocsScopeSource,
  state: DocListState,
  order: DocListOrder = 'recent',
): Promise<{ items: DocInState[]; nextCursor: string | null }> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.docList, spanAttributes(ctx, FEATURES.docs), async () => {
    const query = normalizeListDocsInput(input, state, order);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = typeof source === 'function' ? await source(tx, ctx) : source;
      if (query.location !== null) {
        await assertLocationExists(tx, ctx.workspaceId, query.location);
        if (scope !== null && !(await locationInScope(tx, ctx.workspaceId, scope, query.location))) throw new DomainFailure(notFound(query.location.kind));
      }
      const place =
        query.location === null
          ? undefined
          : query.location.kind === 'space'
            ? eq(docs.spaceId, query.location.id)
            : query.location.kind === 'folder'
              ? eq(docs.folderId, query.location.id)
              : eq(docs.listId, query.location.id);
      const after =
        query.after === null
          ? undefined
          : query.order === 'recent'
            ? sql`(${items.updatedAt}, ${items.id}) < (${query.after.c}::timestamptz, ${query.after.id}::uuid)`
            : sql`(${docs.position}, ${items.id}) > (${query.after.p} collate "C", ${query.after.id}::uuid)`;
      const orderBy = query.order === 'recent' ? [desc(items.updatedAt), desc(items.id)] : [asc(docs.position), asc(items.id)];
      const rows = await tx
        .select({ ...DOC_COLUMNS, cursorAt: UPDATED_AT_MICROSECONDS, position: docs.position, archivedAt: items.archivedAt, deletedAt: items.deletedAt, now: sql<Date>`now()` })
        .from(items)
        .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
        .where(and(docsInState(ctx.workspaceId, state), place, after, docInScope(ctx.workspaceId, scope)))
        .orderBy(...orderBy)
        .limit(query.limit + 1);
      const page = rows
        .slice(0, query.limit)
        .map((row) => ({ row: DocRow.parse(row), extra: StateColumns.parse(row), cursorAt: z.string().parse(row.cursorAt), position: z.string().parse(row.position) }));
      const last = page.at(-1);
      const lastKey = (entry: (typeof page)[number]) =>
        query.order === 'recent' ? DocCursorKey.parse({ c: entry.cursorAt, id: entry.row.id }) : DocManualCursorKey.parse({ p: entry.position, id: entry.row.id });
      const nextCursor = rows.length > query.limit && last !== undefined ? encodeCursor(query.queryHash, lastKey(last)) : null;
      const editors = await agentEditorsFor(
        tx,
        ctx.workspaceId,
        page.map(({ row }) => row.id),
      );
      return {
        items: page.map(({ row, extra }) =>
          DocInState.parse({
            ...toSummary(row, editors),
            archivedAt: extra.archivedAt?.toISOString() ?? null,
            deletedAt: extra.deletedAt?.toISOString() ?? null,
            daysLeft: extra.deletedAt === null ? null : docTrashDaysLeft(extra.deletedAt, extra.now),
          }),
        ),
        nextCursor,
      };
    });
  });
}

export async function listDocs(db: Database, context: ExecutionContextInput, input: ListDocsInput, source: DocsScopeSource): Promise<ListDocsOutput> {
  const page = await docsPage(db, context, input, source, 'active');
  return ListDocsOutput.parse({ items: page.items.map((item) => DocSummary.parse(item)), nextCursor: page.nextCursor });
}

export async function listDocsInState(
  db: Database,
  context: ExecutionContextInput,
  input: ListDocsInput,
  source: DocsScopeSource,
  state: DocListState,
  order: DocListOrder = 'recent',
): Promise<ListDocsInStateOutput> {
  return ListDocsInStateOutput.parse(await docsPage(db, context, input, source, state, order));
}
