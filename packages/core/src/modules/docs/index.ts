export type {
  CollabAuthorizeInput,
  CollabDocKey,
  CollabDocState,
  CollabFailOperationInput,
  CollabGrant,
  CollabMaterializeInput,
  CollabPendingOperation,
  CollabProjectionInput,
  CollabStaleSchemasInput,
  CollabStore,
  CollabStoreInput,
  CollabStoreResult,
  CollabBaselineInput,
  CollabBaselineResult,
  CollabOperationContent,
  CollabVersion,
  CollabVersionContent,
  SessionTextOperation,
  SessionTextVersion,
} from './domain/collab.ts';
export { compareFingerprints, computeBlockDiff, docContentHash, locateRestoreHunk, locateRestoreHunks, LCS_CELL_LIMIT, planRestoreHunks, shortBlockFingerprint } from './domain/block-diff.ts';
export { planSessionRevert } from './domain/session-revert.ts';
export type { SessionRevertOperation, SessionRevertPlan, SessionRevertStep, VersionedRevertOperation } from './domain/session-revert.ts';
export type { BlockDiff, BlockDiffHunk } from './domain/block-diff.ts';
export { APPEND_TO_DOC_OPERATION, CREATE_DOC_OPERATION, EDIT_DOC_OPERATION, docEditChangesNothing } from './domain/docs.ts';
export type { DocsCoreApi, DocsCoreBase } from './domain/port.ts';
export { locateDocLocation } from './persistence/access.ts';
export { appendToDocOutcome } from './persistence/docs-append.ts';
export { editDocOutcome } from './persistence/docs-edit.ts';
export { enqueueDocEditOperation, enqueueDocOperationUndo, enqueueDocUndoOperation, lockDoc, readPendingDocState } from './persistence/docs-pending.ts';
export {
  readOperationRevertInput,
  readOperationTextOperations,
  readSessionRevertInput,
  readSessionTextOperations,
  revertedMarkdown,
  revertOperationsOf,
} from './persistence/session-text-versions.ts';
export type { DigestRevertOperation, OperationTextQuery, SessionTextQuery } from './persistence/session-text-versions.ts';
export { agentRenameDocOutcome, createAgentDocOutcome, createDocOutcome, getDoc, listDocs, listDocsInState, renameDocOutcome } from './persistence/docs.ts';
export { assertDocInReach, findDocId } from './persistence/access.ts';
export { createDocsCore } from './persistence/factory.ts';
export { pruneDocVersions, workspacesWithPrunableDocVersions } from './persistence/doc-version-prune.ts';
export { listDocVersions, readDocRestore, readDocVersion, restoreDocVersionOutcome } from './persistence/doc-versions.ts';
export { agentMoveDocOutcome, docSiblings, locateDocMove, moveDocInTransaction } from './persistence/doc-move.ts';
export type { DocSnapshot, LocatedDocMove } from './persistence/doc-move.ts';
export { moveBackInTransaction, siblingsIn } from './persistence/move-back.ts';
export type { MoveBackOptions } from './persistence/move-back.ts';
export type { MoveBackRequest, MoveBackTarget } from './domain/move-back.ts';
export { MOVE_DOC_OPERATION, normalizeAgentMoveDocInput, normalizeMoveDocInput } from './domain/doc-move.ts';
export { listArchivedDocs } from './persistence/list-archived-docs.ts';
export { restoreDocInTransaction, restoreDocOutcome } from './persistence/restore-doc.ts';
export {
  archiveDocInTransaction,
  archiveDocOutcome,
  deleteDocInTransaction,
  deleteDocOutcome,
  purgeDocs,
  purgeExpiredTrashDocs,
  purgeTrashedDocInTransaction,
  purgeTrashedDocOutcome,
  resolveDocCloseQueue,
  restoreDocFromTrashInTransaction,
  restoreDocFromTrashOutcome,
} from './persistence/doc-trash.ts';
export type { DocLifecycleDone, DocLifecycleWriter } from './persistence/doc-lifecycle-writer.ts';
export { ARCHIVE_DOC_OPERATION, DELETE_DOC_OPERATION, docTrashDaysLeft, PURGE_DOC_OPERATION, RESTORE_DOC_FROM_TRASH_OPERATION } from './domain/doc-trash.ts';
export { normalizeRestoreDocInput, RESTORE_DOC_OPERATION } from './domain/archived-docs.ts';
