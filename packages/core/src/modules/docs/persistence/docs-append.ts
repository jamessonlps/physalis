import {
  AppendToDocResponse,
  DocId,
  DocOperationId,
  JOB_PAYLOAD_VERSION,
  utf8Bytes,
  validation,
  type AppendToDocInput,
  type ExecutionContextInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { docOperations, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import type { AppendToDocResult } from '../domain/results.ts';
import { APPEND_TO_DOC_OPERATION, docGrowthExceedsLimit, docLocatorText, normalizeAppendToDocInput } from '../domain/docs.ts';
import { DomainFailure, SCOPE_OF_WRITE } from '../../../shared/domain/index.ts';
import { assertDocInScope, locateDocLocation } from './access.ts';
import { docLocation, lockDoc, readPendingDocState } from './docs-pending.ts';
import { executeIdempotentWrite } from '../../../shared/persistence/index.ts';
import type { JobQueueSource } from '../../../queue/index.ts';
import { DOC_OPS } from '../../../queue/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

async function appendExceedsLimit(tx: Transaction, workspaceId: WorkspaceId, docId: DocId, addedBytes: number): Promise<boolean> {
  const { projectionMd, pending, effectiveMd } = await readPendingDocState(tx, workspaceId, docId);
  let pendingBytes = 0;
  let hasEdit = false;
  for (const op of pending) {
    if (op.kind === 'edit') hasEdit = true;
    else pendingBytes += utf8Bytes(op.contentMd);
  }
  return docGrowthExceedsLimit({
    projectionBytes: hasEdit ? utf8Bytes(effectiveMd) : utf8Bytes(projectionMd),
    pendingBytes: hasEdit ? 0 : pendingBytes,
    addedBytes,
  });
}

export function appendToDocOutcome(
  db: Database,
  jobQueue: JobQueueSource,
  context: ExecutionContextInput,
  doc: string,
  input: AppendToDocInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<AppendToDocResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'agent',
    scopes: SCOPE_OF_WRITE.append_to_doc,
    now,
    tokenTargets: (tx, ctx, request, scope) => assertDocInScope(tx, ctx.workspaceId, scope, request.locator),
    span: SPAN_NAMES.docAppend,
    feature: FEATURES.docs,
    operation: APPEND_TO_DOC_OPERATION,
    normalize: () => normalizeAppendToDocInput(doc, input),
    hash: (request) => ({ doc: docLocatorText(request.locator), contentMd: request.contentMd }),
    storedSchema: AppendToDocResponse,
    prepare: () => jobQueue(),
    run: async ({ tx, ctx, request, scope, traceId, gate, prepared: queue, recordActivity }) => {
      const agent = await gate.authorize();
      const place = await lockDoc(tx, ctx.workspaceId, request.locator);
      const sessionId = await agent.charge(() => locateDocLocation(tx, ctx.workspaceId, docLocation(place)));
      if (await appendExceedsLimit(tx, ctx.workspaceId, place.id, utf8Bytes(request.contentMd))) {
        throw new DomainFailure(validation([{ path: ['contentMd'], code: 'too_big' }]));
      }
      const [inserted] = await tx
        .insert(docOperations)
        .values({
          workspaceId: ctx.workspaceId,
          docItemId: place.id,
          actorId: ctx.actorId,
          sessionId,
          kind: 'append',
          key: scope.key,
          contentMd: request.contentMd,
          traceId,
        })
        .returning({ id: docOperations.id });
      const operationId = DocOperationId.parse(inserted?.id);
      await recordActivity({ operation: APPEND_TO_DOC_OPERATION, itemId: place.id, before: null, after: { operationId }, revision: null, sessionId });
      await queue.enqueueInTransaction(tx, DOC_OPS, {
        version: JOB_PAYLOAD_VERSION,
        workspaceId: ctx.workspaceId,
        docItemId: place.id,
        operationId,
      });
      const response = AppendToDocResponse.parse({ id: place.id, ref: place.ref, operationId, status: 'queued' });
      return { stored: response, fresh: response };
    },
  });
}
