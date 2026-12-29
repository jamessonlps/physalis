import { agentRenameDocOutcome, createAgentDocOutcome, createDocOutcome, getDoc, listDocs, listDocsInState, renameDocOutcome } from './docs.ts';
import { agentArchiveDocOutcome, agentDeleteDocOutcome, agentRestoreDocFromTrashOutcome, agentRestoreDocOutcome } from './agent-doc-lifecycle.ts';
import { restoreDocOutcome } from './restore-doc.ts';
import { archiveDocOutcome, deleteDocOutcome, purgeTrashedDocOutcome, restoreDocFromTrashOutcome } from './doc-trash.ts';
import { listArchivedDocs } from './list-archived-docs.ts';
import { appendToDocOutcome } from './docs-append.ts';
import { editDocOutcome } from './docs-edit.ts';
import { agentMoveDocOutcome, moveDocOutcome } from './doc-move.ts';
import { listDocVersions, readDocRestore, readDocVersion, restoreDocVersionOutcome } from './doc-versions.ts';
import type { DocsCore } from '../domain/port.ts';
import { readTokenScope, type CoreDeps } from '../../../shared/persistence/index.ts';

export function createDocsCore({ db, indexing, jobQueue }: Pick<CoreDeps, 'db' | 'indexing' | 'jobQueue'>): DocsCore {
  return {
    createDoc: (context, input, idempotencyKey) => createDocOutcome(db, context, input, idempotencyKey, indexing),
    getDoc: (context, idOrRef) => getDoc(db, context, idOrRef),
    listDocs: (context, input) => listDocs(db, context, input, readTokenScope),
    listDocsInState: (context, input, state, order) => listDocsInState(db, context, input, readTokenScope, state, order),
    renameDoc: (context, doc, input, idempotencyKey) => renameDocOutcome(db, context, doc, input, idempotencyKey, indexing),
    moveDoc: (context, doc, input, idempotencyKey) => moveDocOutcome(db, context, doc, input, idempotencyKey, indexing),
    restoreDoc: (context, doc, idempotencyKey) => restoreDocOutcome(db, context, doc, idempotencyKey, indexing),
    listArchivedDocs: (context, input) => listArchivedDocs(db, context, input),
    archiveDoc: (context, doc, idempotencyKey) => archiveDocOutcome(db, jobQueue, context, doc, idempotencyKey),
    deleteDoc: (context, doc, idempotencyKey) => deleteDocOutcome(db, jobQueue, context, doc, idempotencyKey),
    restoreDocFromTrash: (context, doc, idempotencyKey) => restoreDocFromTrashOutcome(db, context, doc, idempotencyKey, indexing),
    purgeTrashedDoc: (context, doc, idempotencyKey) => purgeTrashedDocOutcome(db, context, doc, idempotencyKey),
    listDocVersions: (context, doc, input) => listDocVersions(db, context, doc, input),
    readDocVersion: (context, doc, versionId, input) => readDocVersion(db, context, doc, versionId, input),
    restoreDocVersion: (context, doc, versionId, input, idempotencyKey) => restoreDocVersionOutcome(db, jobQueue, context, doc, versionId, input, idempotencyKey),
    readDocRestore: (context, doc, operationId) => readDocRestore(db, context, doc, operationId),
    createAgentDoc: (context, input, idempotencyKey, now) => createAgentDocOutcome(db, context, input, idempotencyKey, now, indexing),
    agentRenameDoc: (context, doc, input, idempotencyKey, now) => agentRenameDocOutcome(db, context, doc, input, idempotencyKey, now, indexing),
    agentMoveDoc: (context, doc, input, idempotencyKey, now) => agentMoveDocOutcome(db, context, doc, input, idempotencyKey, now, indexing),
    appendToDoc: (context, doc, input, idempotencyKey, now) => appendToDocOutcome(db, jobQueue, context, doc, input, idempotencyKey, now),
    editDoc: (context, doc, input, idempotencyKey, now) => editDocOutcome(db, jobQueue, context, doc, input, idempotencyKey, now),
    agentArchiveDoc: (context, doc, idempotencyKey, now) => agentArchiveDocOutcome(db, jobQueue, context, doc, idempotencyKey, now),
    agentDeleteDoc: (context, doc, idempotencyKey, now) => agentDeleteDocOutcome(db, jobQueue, context, doc, idempotencyKey, now),
    agentRestoreDoc: (context, doc, idempotencyKey, now) => agentRestoreDocOutcome(db, context, doc, idempotencyKey, now, indexing),
    agentRestoreDocFromTrash: (context, doc, idempotencyKey, now) => agentRestoreDocFromTrashOutcome(db, context, doc, idempotencyKey, now, indexing),
  };
}
