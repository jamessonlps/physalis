import type { DocOperationError, DocOperationId } from '@physalis/contracts';
import { createJobHandler, DOC_OPS, type CollabDocKey, type CollabStore, type JobHandler } from '@physalis/core';
import { NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { errorTypeOf, type CollabLog } from './log.ts';
import { recordDocOperation } from './metrics.ts';
import type { CollabServer } from './server.ts';

export interface DocOpsHandlerDeps {
  readonly store: CollabStore;
  readonly server: Pick<CollabServer, 'applyOperation' | 'closeDoc'>;
  readonly log: CollabLog;
}

export function createDocOpsHandler(deps: DocOpsHandlerDeps): JobHandler {
  const { store, server, log } = deps;

  async function fail(doc: CollabDocKey, operationId: DocOperationId, code: DocOperationError): Promise<void> {
    await store.failOperation({ ...doc, operationId, code });
    recordDocOperation('failed');
  }

  return createJobHandler(DOC_OPS, {
    handle: (payload, ctx) =>
      withSpan(SPAN_NAMES.collabApplyOperation, { workspace_id: payload.workspaceId, session_id: NO_SESSION, feature: 'docs' }, async () => {
        const doc: CollabDocKey = { workspaceId: payload.workspaceId, docItemId: payload.docItemId };
        const operationId = payload.operationId;
        if (operationId === null) {
          if ((await store.load(doc)) !== null) return;
          await server.closeDoc(doc);
          for (const operation of await store.pendingOperations(doc)) await fail(doc, operation.id, 'doc_not_found');
          return;
        }
        try {
          const pending = await store.pendingOperations(doc);
          const index = pending.findIndex((operation) => operation.id === operationId);
          if (index < 0) return;
          const batch = pending.slice(0, index + 1);
          if ((await store.load(doc)) === null) {
            for (const operation of batch) await fail(doc, operation.id, 'doc_not_found');
            return;
          }
          for (const operation of batch) {
            const outcome = await server.applyOperation(doc, operation);
            if (outcome.kind === 'failed') await fail(doc, operation.id, outcome.code);
            else recordDocOperation('applied');
          }
        } catch (error) {
          if (ctx.lastAttempt) {
            log.error({ job_queue: ctx.queue, job_attempt: ctx.attempt, error_type: errorTypeOf(error) }, 'doc operation was not applied');
            await fail(doc, operationId, 'apply_failed').catch((failure: unknown) => {
              log.error({ error_type: errorTypeOf(failure) }, 'operation failure was not stored');
            });
          }
          throw error;
        }
      }),
  });
}
