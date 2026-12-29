import {
  DOC_OPERATION_KINDS,
  DocBlockDigest,
  DocEditPayload,
  DocId,
  RestoreDocVersionPayload,
  DocLocation,
  DocOperationId,
  DocUndoPayload,
  JOB_PAYLOAD_VERSION,
  notFound,
  type ActorId,
  type AgentSessionId,
  type WorkspaceId,
} from '@physalis/contracts';
import { docOperations, docs, docVersions, items } from '@physalis/db';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { DOC_OPS, type JobQueue } from '../../../queue/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { projectPendingDocMarkdown, type DocLocator, type PendingDocMarkdownOp } from '../domain/docs.ts';
import { planSessionRevert } from '../domain/session-revert.ts';
import { readOperationRevertInput, readSessionRevertInput, revertedMarkdown } from './session-text-versions.ts';

const DocPlace = z.object({
  id: DocId,
  ref: z.string(),
  spaceId: z.uuid().nullable(),
  folderId: z.uuid().nullable(),
  listId: z.uuid().nullable(),
});
const ProjectionRow = z.object({ projectionMd: z.string() });
const PendingRow = z.object({
  id: DocOperationId,
  kind: z.enum(DOC_OPERATION_KINDS),
  contentMd: z.string(),
  payload: z.unknown(),
  sessionId: z.uuid().nullable(),
});
const RestoreSource = z.object({ projectionMd: z.string(), blockDigest: z.array(DocBlockDigest) });

export function docLocation(place: z.infer<typeof DocPlace>): DocLocation {
  if (place.spaceId !== null) return DocLocation.parse({ kind: 'space', id: place.spaceId });
  if (place.folderId !== null) return DocLocation.parse({ kind: 'folder', id: place.folderId });
  return DocLocation.parse({ kind: 'list', id: place.listId });
}

export async function lockDoc(tx: Transaction, workspaceId: string, locator: DocLocator) {
  const [row] = await tx
    .select({ id: items.id, ref: items.ref, spaceId: docs.spaceId, folderId: docs.folderId, listId: docs.listId })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(
      and(
        eq(items.workspaceId, workspaceId),
        eq(items.type, 'doc'),
        isNull(items.deletedAt),
        isNull(items.archivedAt),
        locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref),
      ),
    )
    .for('no key update', { of: items });
  if (row === undefined) throw new DomainFailure(notFound('doc'));
  return DocPlace.parse(row);
}

export async function readPendingDocState(
  tx: Transaction,
  workspaceId: WorkspaceId,
  docId: DocId,
): Promise<{ readonly projectionMd: string; readonly pending: readonly PendingDocMarkdownOp[]; readonly effectiveMd: string }> {
  const [docRow] = await tx
    .select({ projectionMd: docs.projectionMd })
    .from(docs)
    .where(and(eq(docs.workspaceId, workspaceId), eq(docs.itemId, docId)));
  const projectionMd = ProjectionRow.parse(docRow).projectionMd;
  const rows = await tx
    .select({ id: docOperations.id, kind: docOperations.kind, contentMd: docOperations.contentMd, payload: docOperations.payload, sessionId: docOperations.sessionId })
    .from(docOperations)
    .where(and(eq(docOperations.workspaceId, workspaceId), eq(docOperations.docItemId, docId), isNull(docOperations.appliedAt), isNull(docOperations.errorCode)))
    .orderBy(asc(docOperations.createdAt), asc(docOperations.id));
  const pending: PendingDocMarkdownOp[] = [];
  const earlier: z.infer<typeof PendingRow>[] = [];
  for (const raw of rows) {
    const row = PendingRow.parse(raw);
    if (row.kind === 'append') pending.push({ kind: 'append', contentMd: row.contentMd });
    else if (row.kind === 'edit') pending.push({ kind: 'edit', payload: DocEditPayload.parse(row.payload) });
    else if (row.kind === 'restore') {
      const contentMd = await pendingRestoreMarkdown(tx, workspaceId, docId, RestoreDocVersionPayload.parse(row.payload));
      if (contentMd !== null) pending.push({ kind: 'edit', payload: { mode: 'replace_doc', contentMd } });
    } else {
      const contentMd = await pendingUndoMarkdown(tx, workspaceId, docId, row, earlier);
      if (contentMd !== null) pending.push({ kind: 'edit', payload: { mode: 'replace_doc', contentMd } });
    }
    earlier.push(row);
  }
  return { projectionMd, pending, effectiveMd: projectPendingDocMarkdown(projectionMd, pending) };
}

async function pendingUndoMarkdown(
  tx: Transaction,
  workspaceId: WorkspaceId,
  docId: DocId,
  row: z.infer<typeof PendingRow>,
  earlier: readonly z.infer<typeof PendingRow>[],
): Promise<string | null> {
  const payload = DocUndoPayload.safeParse(row.payload);
  if (!payload.success) return null;
  const doc = { workspaceId, docItemId: docId };
  let input: Awaited<ReturnType<typeof readSessionRevertInput>>;
  if ('sessionId' in payload.data) {
    const { sessionId } = payload.data;
    if (earlier.some((operation) => operation.sessionId !== sessionId)) return null;
    input = await readSessionRevertInput(tx, { ...doc, sessionId, createdBefore: row.id });
  } else {
    if (earlier.length > 0) return null;
    input = await readOperationRevertInput(tx, { ...doc, operationId: payload.data.operationId });
  }
  const plan = planSessionRevert(
    input.working.map((block) => block.fingerprint),
    input.operations,
  );
  return plan.restored === 0 ? null : revertedMarkdown(input.working, plan);
}

async function pendingRestoreMarkdown(tx: Transaction, workspaceId: WorkspaceId, docId: DocId, payload: RestoreDocVersionPayload): Promise<string | null> {
  const read = async (versionId: string) => {
    const [row] = await tx
      .select({ projectionMd: docVersions.projectionMd, blockDigest: docVersions.blockDigest })
      .from(docVersions)
      .where(and(eq(docVersions.workspaceId, workspaceId), eq(docVersions.docItemId, docId), eq(docVersions.id, versionId)));
    return row === undefined ? null : RestoreSource.parse(row);
  };
  const version = await read(payload.versionId);
  if (version === null) return null;
  if (payload.hunks === null) return version.projectionMd;
  const base = await read(payload.baseVersionId);
  if (base === null) return null;
  const blocks = base.blockDigest.map((block) => block.markdown);
  for (const hunk of [...payload.hunks].sort((left, right) => right.baseStart - left.baseStart)) {
    const restored = version.blockDigest.slice(hunk.versionStart, hunk.versionStart + hunk.versionCount).map((block) => block.markdown);
    blocks.splice(hunk.baseStart, hunk.baseCount, ...restored);
  }
  return blocks.join('\n\n');
}

export async function enqueueDocEditOperation(
  tx: Transaction,
  queue: JobQueue,
  input: {
    readonly workspaceId: WorkspaceId;
    readonly docItemId: DocId;
    readonly actorId: ActorId;
    readonly sessionId: AgentSessionId | null;
    readonly key: string;
    readonly payload: DocEditPayload;
    readonly traceId: string | null;
  },
): Promise<DocOperationId> {
  const [inserted] = await tx
    .insert(docOperations)
    .values({
      workspaceId: input.workspaceId,
      docItemId: input.docItemId,
      actorId: input.actorId,
      sessionId: input.sessionId,
      kind: 'edit',
      key: input.key,
      contentMd: '',
      payload: input.payload,
      traceId: input.traceId,
    })
    .returning({ id: docOperations.id });
  const operationId = DocOperationId.parse(inserted?.id);
  await queue.enqueueInTransaction(tx, DOC_OPS, {
    version: JOB_PAYLOAD_VERSION,
    workspaceId: input.workspaceId,
    docItemId: input.docItemId,
    operationId,
  });
  return operationId;
}

export async function enqueueDocUndoOperation(
  tx: Transaction,
  queue: JobQueue,
  input: {
    readonly workspaceId: WorkspaceId;
    readonly docItemId: DocId;
    readonly actorId: ActorId;
    readonly sessionId: AgentSessionId;
    readonly traceId: string | null;
  },
): Promise<DocOperationId> {
  return insertUndoOperation(tx, queue, input, { sessionId: input.sessionId }, `undo:${input.sessionId}`);
}

export async function enqueueDocOperationUndo(
  tx: Transaction,
  queue: JobQueue,
  input: {
    readonly workspaceId: WorkspaceId;
    readonly docItemId: DocId;
    readonly actorId: ActorId;
    readonly operationId: DocOperationId;
    readonly traceId: string | null;
  },
): Promise<DocOperationId> {
  return insertUndoOperation(tx, queue, input, { operationId: input.operationId }, `undo-op:${input.operationId}`);
}

async function insertUndoOperation(
  tx: Transaction,
  queue: JobQueue,
  input: { readonly workspaceId: WorkspaceId; readonly docItemId: DocId; readonly actorId: ActorId; readonly traceId: string | null },
  payload: DocUndoPayload,
  key: string,
): Promise<DocOperationId> {
  const [inserted] = await tx
    .insert(docOperations)
    .values({
      workspaceId: input.workspaceId,
      docItemId: input.docItemId,
      actorId: input.actorId,
      sessionId: null,
      kind: 'undo',
      key,
      contentMd: '',
      payload,
      traceId: input.traceId,
    })
    .returning({ id: docOperations.id });
  const operationId = DocOperationId.parse(inserted?.id);
  await queue.enqueueInTransaction(tx, DOC_OPS, {
    version: JOB_PAYLOAD_VERSION,
    workspaceId: input.workspaceId,
    docItemId: input.docItemId,
    operationId,
  });
  return operationId;
}
