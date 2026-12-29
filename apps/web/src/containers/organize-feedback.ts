import { toast } from '@physalis/ui';
import { m } from '@physalis/i18n';

import type { ArchiveResult, RestoreResult } from '../api/endpoints/archive';
import { archiveRefusalText, restoreRefusalText } from '../api/presenters/archive';
import type { RestoreDocResult } from '../api/endpoints/archived-docs';
import { restoreDocRefusalText } from '../api/presenters/archived-docs';
import type { MoveResult, UndoMoveResult } from '../api/endpoints/organize';
import { moveRefusalText, undoMoveText } from '../api/presenters/organize';
import type { DeleteResult, RestoreFromTrashResult } from '../api/endpoints/trash';
import { deleteRefusalText, restoreFromTrashRefusalText } from '../api/presenters/trash';
import { failureDescription } from './use-task-actions';

function traceOf(result: { reason: string; traceId?: string | null }): string | null {
  return result.reason === 'failed' ? (result.traceId ?? null) : null;
}

export function announceArchiveFailure(ref: string, result: Exclude<ArchiveResult, { ok: true }>) {
  toast.error(m.organize.archiveFailed({ ref }), { description: archiveRefusalText(result) ?? failureDescription(traceOf(result)) });
}

export function announceRestoreFailure(ref: string, result: Exclude<RestoreResult, { ok: true }>) {
  toast.error(m.organize.restoreFailed({ ref }), { description: restoreRefusalText(result) ?? failureDescription(traceOf(result)) });
}

export function announceRestoreDocFailure(ref: string, result: Exclude<RestoreDocResult, { ok: true }>) {
  toast.error(m.organize.restoreFailed({ ref }), { description: restoreDocRefusalText(result) ?? failureDescription(traceOf(result)) });
}

export function moveFailureText(result: Exclude<MoveResult, { ok: true }>): string {
  return moveRefusalText(result) ?? failureDescription(traceOf(result));
}

export function announceMoveFailure(subject: string, result: Exclude<MoveResult, { ok: true }>) {
  toast.error(m.organize.moveFailed({ subject }), { description: moveFailureText(result) });
}

export function announceUndoMove(result: UndoMoveResult, subject: string | null) {
  if (!result.ok) {
    toast.error(m.organize.undoMoveFailed, { description: result.reason === 'not-found' ? m.organize.taskGone : failureDescription(result.traceId) });
    return;
  }
  const text = undoMoveText(result);
  const description = text.description ?? subject;
  toast(text.title, description === null ? {} : { description });
}

export function announceDeleteFailure(ref: string, result: Exclude<DeleteResult, { ok: true }>) {
  toast.error(m.organize.deleteFailed({ ref }), { description: deleteRefusalText(result) ?? failureDescription(traceOf(result)) });
}

export function announceUndoDeleteFailure(ref: string, result: Exclude<RestoreFromTrashResult, { ok: true }>) {
  toast.error(m.organize.undoDeleteFailed({ ref }), { description: restoreFromTrashRefusalText(result) ?? failureDescription(traceOf(result)) });
}
