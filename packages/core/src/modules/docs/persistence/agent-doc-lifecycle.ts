import { AgentDocLifecycleResponse, type DocListState, type ExecutionContextInput } from '@physalis/contracts';
import type { Database } from '@physalis/db';
import { SPAN_NAMES, type SpanName } from '@physalis/telemetry';
import { SCOPE_OF_WRITE, type WriteScopes } from '../../../shared/domain/index.ts';
import {
  executeIdempotentWrite,
  FEATURES,
  resolveIndexingQueue,
  rootOnly,
  type IndexingQueue,
  type IndexingSource,
  type Transaction,
} from '../../../shared/persistence/index.ts';
import type { JobQueue, JobQueueSource } from '../../../queue/index.ts';
import { normalizeRestoreDocInput, restoreDocLocator, RESTORE_DOC_OPERATION, type NormalizedRestoreDoc } from '../domain/archived-docs.ts';
import { ARCHIVE_DOC_OPERATION, DELETE_DOC_OPERATION, RESTORE_DOC_FROM_TRASH_OPERATION } from '../domain/doc-trash.ts';
import type { AgentDocLifecycleResult } from '../domain/results.ts';
import { assertDocInReach } from './access.ts';
import type { DocLifecycleDone, DocLifecycleWriter } from './doc-lifecycle-writer.ts';
import { archiveDocInTransaction, deleteDocInTransaction, resolveDocCloseQueue, restoreDocFromTrashInTransaction } from './doc-trash.ts';
import { restoreDocInTransaction } from './restore-doc.ts';

type Body<Prepared> = (
  tx: Transaction,
  writer: DocLifecycleWriter,
  request: NormalizedRestoreDoc,
  prepared: Prepared,
) => Promise<DocLifecycleDone<{ readonly id: string; readonly ref: string; readonly revision: number }>>;

interface AgentDocLifecycle {
  readonly span: SpanName;
  readonly operation: string;
  readonly scopes: WriteScopes;
  readonly stateAfter: (archived: boolean) => DocListState;
}

const ARCHIVE: AgentDocLifecycle = { span: SPAN_NAMES.docArchive, operation: ARCHIVE_DOC_OPERATION, scopes: SCOPE_OF_WRITE.archive_doc, stateAfter: () => 'archived' };
const RESTORE: AgentDocLifecycle = { span: SPAN_NAMES.docRestore, operation: RESTORE_DOC_OPERATION, scopes: SCOPE_OF_WRITE.restore_doc, stateAfter: () => 'active' };
const DELETE: AgentDocLifecycle = { span: SPAN_NAMES.docDelete, operation: DELETE_DOC_OPERATION, scopes: SCOPE_OF_WRITE.delete_doc, stateAfter: () => 'trash' };
const RESTORE_FROM_TRASH: AgentDocLifecycle = {
  span: SPAN_NAMES.docRestoreFromTrash,
  operation: RESTORE_DOC_FROM_TRASH_OPERATION,
  scopes: SCOPE_OF_WRITE.restore_doc_from_trash,
  stateAfter: (archived) => (archived ? 'archived' : 'active'),
};

function agentDocWrite<Prepared>(
  db: Database,
  context: ExecutionContextInput,
  doc: string,
  idempotencyKey: string,
  now: Date,
  write: AgentDocLifecycle,
  prepare: () => Promise<Prepared>,
  body: Body<Prepared>,
): Promise<AgentDocLifecycleResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'agent',
    scopes: write.scopes,
    now,
    tokenTargets: (tx, ctx, request, scope) => assertDocInReach(tx, ctx.workspaceId, rootOnly(scope), restoreDocLocator(request)),
    span: write.span,
    feature: FEATURES.docs,
    operation: write.operation,
    normalize: () => normalizeRestoreDocInput(doc),
    hash: (request) => request,
    storedSchema: AgentDocLifecycleResponse,
    prepare,
    run: async ({ tx, ctx, request, traceId, prepared, gate }) => {
      const done = await body(tx, { ctx, traceId, sessionId: null, agent: await gate.authorize() }, request, prepared);
      const { id, ref, revision } = done.response;
      const response = AgentDocLifecycleResponse.parse({ id, ref, revision, state: write.stateAfter(done.archived) });
      return { stored: response, fresh: response };
    },
  });
}

export function agentArchiveDocOutcome(db: Database, jobQueue: JobQueueSource, context: ExecutionContextInput, doc: string, idempotencyKey: string, now: Date = new Date()): Promise<AgentDocLifecycleResult> {
  return agentDocWrite(db, context, doc, idempotencyKey, now, ARCHIVE, () => resolveDocCloseQueue(jobQueue), (tx, writer, request, queue: JobQueue | null) =>
    archiveDocInTransaction(tx, writer, request, queue),
  );
}

export function agentDeleteDocOutcome(db: Database, jobQueue: JobQueueSource, context: ExecutionContextInput, doc: string, idempotencyKey: string, now: Date = new Date()): Promise<AgentDocLifecycleResult> {
  return agentDocWrite(db, context, doc, idempotencyKey, now, DELETE, () => resolveDocCloseQueue(jobQueue), (tx, writer, request, queue: JobQueue | null) =>
    deleteDocInTransaction(tx, writer, request, queue),
  );
}

export function agentRestoreDocOutcome(
  db: Database,
  context: ExecutionContextInput,
  doc: string,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<AgentDocLifecycleResult> {
  return agentDocWrite(db, context, doc, idempotencyKey, now, RESTORE, () => resolveIndexingQueue(indexingSource), (tx, writer, request, indexing: IndexingQueue | null) =>
    restoreDocInTransaction(tx, writer, request, indexing),
  );
}

export function agentRestoreDocFromTrashOutcome(
  db: Database,
  context: ExecutionContextInput,
  doc: string,
  idempotencyKey: string,
  now: Date = new Date(),
  indexingSource: IndexingSource | null = null,
): Promise<AgentDocLifecycleResult> {
  return agentDocWrite(db, context, doc, idempotencyKey, now, RESTORE_FROM_TRASH, () => resolveIndexingQueue(indexingSource), (tx, writer, request, indexing: IndexingQueue | null) =>
    restoreDocFromTrashInTransaction(tx, writer, request, indexing),
  );
}
