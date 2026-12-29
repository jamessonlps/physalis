import {
  AgentSessionId,
  EditDocResponse,
  applyDocMarkdownEdit,
  validation,
  type EditDocInput,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { SPAN_NAMES } from '@physalis/telemetry';
import { DomainFailure, SCOPE_OF_WRITE } from '../../../shared/domain/index.ts';
import type { JobQueueSource } from '../../../queue/index.ts';
import { FEATURES, executeIdempotentWrite } from '../../../shared/persistence/index.ts';
import {
  EDIT_DOC_OPERATION,
  docEditChangesNothing,
  docEditFailureIssues,
  docEditField,
  docLocatorText,
  normalizeEditDocInput,
} from '../domain/docs.ts';
import type { EditDocResult } from '../domain/results.ts';
import { assertDocInScope, locateDocLocation } from './access.ts';
import { docLocation, enqueueDocEditOperation, lockDoc, readPendingDocState } from './docs-pending.ts';

export function editDocOutcome(
  db: Parameters<typeof executeIdempotentWrite>[0],
  jobQueue: JobQueueSource,
  context: ExecutionContextInput,
  doc: string,
  input: EditDocInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<EditDocResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'agent',
    scopes: SCOPE_OF_WRITE.edit_doc,
    now,
    tokenTargets: (tx, ctx, request, scope) => assertDocInScope(tx, ctx.workspaceId, scope, request.locator),
    span: SPAN_NAMES.docEdit,
    feature: FEATURES.docs,
    operation: EDIT_DOC_OPERATION,
    normalize: () => normalizeEditDocInput(doc, input),
    hash: (request) => ({ doc: docLocatorText(request.locator), payload: request.payload }),
    storedSchema: EditDocResponse,
    prepare: () => jobQueue(),
    run: async ({ tx, ctx, request, scope, traceId, gate, prepared: queue, recordActivity }) => {
      const agent = await gate.authorize();
      const place = await lockDoc(tx, ctx.workspaceId, request.locator);
      const sessionId = await agent.charge(() => locateDocLocation(tx, ctx.workspaceId, docLocation(place)));
      const { effectiveMd } = await readPendingDocState(tx, ctx.workspaceId, place.id);
      const applied = applyDocMarkdownEdit(effectiveMd, request.payload);
      if (!applied.ok) {
        throw new DomainFailure(validation(docEditFailureIssues(applied, request.payload.mode)));
      }
      if (docEditChangesNothing(effectiveMd, applied.markdown)) {
        throw new DomainFailure(validation([{ path: [docEditField(request.payload.mode)], code: 'no_change' }]));
      }
      const operationId = await enqueueDocEditOperation(tx, queue, {
        workspaceId: ctx.workspaceId,
        docItemId: place.id,
        actorId: ctx.actorId,
        sessionId: AgentSessionId.parse(sessionId),
        key: scope.key,
        payload: request.payload,
        traceId,
      });
      await recordActivity({ operation: EDIT_DOC_OPERATION, itemId: place.id, before: null, after: { operationId }, revision: null, sessionId });
      const response = EditDocResponse.parse({ id: place.id, ref: place.ref, operationId, status: 'queued' });
      return { stored: response, fresh: response };
    },
  });
}
