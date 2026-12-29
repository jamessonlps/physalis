import { UndoAgentSessionPreview, UndoAgentSessionResponse, type UndoDoc } from '@physalis/contracts';
import type { UndoImportItem } from '@physalis/ui';

import { undoPhrase, undoDocPhrase, undoContainerPhrase, undoDetailPhrase, undoMoveNote, undoMovePhrase, undoRenamePhrase } from '../presenters/undo';

const LIFECYCLE_REASONS: ReadonlySet<UndoDoc['reason']> = new Set(['archived_by_session', 'deleted_by_session', 'restored_by_session', 'changed_after_session', 'deleted_after_session']);

function isLifecycle(doc: UndoDoc): boolean {
  return LIFECYCLE_REASONS.has(doc.reason) || (doc.reason === 'doc_gone' && doc.effect === 'preserve');
}

const TEXT_REASONS: ReadonlySet<UndoDoc['reason']> = new Set(['doc_text_by_session', 'doc_text_changed_after']);

function docGrouping(doc: UndoDoc): Pick<UndoImportItem, 'kind' | 'variant'> {
  if (isLifecycle(doc)) return { kind: 'doc', variant: 'lifecycle' };
  if (TEXT_REASONS.has(doc.reason)) return { kind: 'doc', variant: 'text' };
  return doc.effect === 'archive' || doc.effect === 'preserve' ? { kind: 'doc' } : {};
}

export function toUndoItems(preview: UndoAgentSessionPreview): UndoImportItem[] {
  return [
    ...preview.items.map(
      (item): UndoImportItem => ({
        kind: 'task',
        ...(item.reason === 'reminder_past' ? { variant: 'reminder-past' as const } : {}),
        ref: item.ref,
        title: item.title,
        effect: item.effect,
        detail: undoPhrase(item.reason),
        ...(item.detail === null ? {} : { note: undoDetailPhrase(item.detail) }),
      }),
    ),
    ...preview.comments.map(
      (comment): UndoImportItem => ({ kind: 'comment', ref: comment.taskRef, title: comment.excerpt, effect: comment.effect, detail: undoPhrase(comment.reason) }),
    ),
    ...preview.docs.map(
      (doc): UndoImportItem => ({
        ...docGrouping(doc),
        ref: doc.ref,
        title: doc.title,
        effect: doc.effect,
        detail: undoDocPhrase(doc),
        ...(doc.detail?.kind === 'attachment' ? { note: undoDetailPhrase(doc.detail) } : {}),
      }),
    ),
    ...preview.containers.map(
      (container): UndoImportItem => ({ kind: container.kind, ref: container.id, title: container.name, effect: container.effect, detail: undoContainerPhrase(container) }),
    ),
    ...preview.renames.map(
      (rename): UndoImportItem => ({
        kind: rename.kind,
        variant: 'rename',
        ref: rename.ref ?? rename.id,
        title: rename.detail.to,
        effect: rename.effect,
        detail: undoRenamePhrase(rename),
        note: undoDetailPhrase(rename.detail),
      }),
    ),
    ...preview.moves.map(
      (move): UndoImportItem => ({
        kind: move.kind,
        variant: 'move',
        ref: move.ref ?? move.id,
        title: move.name,
        effect: move.effect,
        detail: undoMovePhrase(move),
        note: undoMoveNote(move),
      }),
    ),
  ];
}

const UNDOING = new Set(['archive', 'restore', 'delete']);

export function undoableCount(preview: UndoAgentSessionPreview): number {
  return toUndoItems(preview).filter((item) => UNDOING.has(item.effect)).length;
}

export function toUndoOutcome(response: UndoAgentSessionResponse): { changed: number; kept: number; docTextSoon: boolean } {
  const changed = undoableCount(response);
  return { changed, kept: toUndoItems(response).length - changed, docTextSoon: response.docs.some((doc) => doc.reason === 'doc_text_by_session') };
}
