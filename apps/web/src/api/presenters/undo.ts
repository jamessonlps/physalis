import { m } from '@physalis/i18n';
import type { UndoContainer, UndoDetail, UndoDoc, UndoMove, UndoReason, UndoRename } from '@physalis/contracts';
import { describeRecurrence, describeReminderTrigger, lowerFirst } from '@physalis/ui';

import { toRecurrence } from '../mappers/recurrence';
import { toReminderTrigger } from '../mappers/reminders';
import { fromToText, joinPath } from './paths';

const REASON_PHRASE: Record<UndoReason, string> = {
  created_by_session: m.connections.reasonCreatedBySession,
  changed_by_session: m.connections.reasonChangedBySession,
  changed_after_session: m.connections.reasonChangedAfterSession,
  child_created_after: m.connections.reasonChildCreatedAfter,
  child_kept: m.connections.reasonChildKept,
  dates_out_of_order: m.connections.reasonDatesOutOfOrder,
  comment_by_session: m.connections.reasonCommentBySession,
  container_not_empty: m.connections.reasonContainerNotEmpty,
  occurrence_by_recurrence: m.connections.reasonOccurrenceByRecurrence,
  doc_text_kept: m.connections.reasonDocTextKept,
  link_added_by_session: m.connections.reasonLinkAddedBySession,
  link_removed_by_session: m.connections.reasonLinkRemovedBySession,
  recurrence_by_session: m.connections.reasonRecurrenceBySession,
  reminder_added_by_session: m.connections.reasonReminderAddedBySession,
  reminder_removed_by_session: m.connections.reasonReminderRemovedBySession,
  reminder_past: m.connections.reasonReminderPast,
  would_cycle: m.connections.reasonWouldCycle,
  opposite_link: m.connections.reasonOppositeLink,
  links_limit: m.connections.reasonLinksLimit,
  task_gone: m.connections.reasonTaskGone,
  renamed_by_session: m.connections.reasonRenamedBySession,
  attachment_added_by_session: m.connections.reasonAttachmentAddedBySession,
  attachment_removed_by_session: m.connections.reasonAttachmentRemovedBySession,
  file_gone: m.connections.reasonFileGone,
  doc_gone: m.connections.reasonDocGone,
  archived_by_session: m.connections.reasonArchivedBySession,
  deleted_by_session: m.connections.reasonDeletedBySession,
  restored_by_session: m.connections.reasonRestoredBySession,
  deleted_after_session: m.connections.reasonDeletedAfterSession,
  place_gone: m.connections.reasonPlaceGone,
  policy_changed: m.connections.reasonPolicyChanged,
  too_deep: m.connections.reasonTooDeep,
  doc_text_by_session: m.connections.reasonDocTextBySession,
  doc_text_changed_after: m.connections.reasonDocTextChangedAfter,
};

export const UNDO_DOC_TEXT_SOON = m.connections.docTextSoon;

function textHunks(doc: UndoDoc): number | null {
  return doc.detail?.kind === 'doc_text' ? doc.detail.hunks : null;
}

export function undoPhrase(reason: UndoReason): string {
  return REASON_PHRASE[reason];
}

export function undoDocPhrase(doc: UndoDoc): string {
  switch (doc.reason) {
    case 'created_by_session':
      return m.connections.docCreatedBySession;
    case 'restored_by_session':
      return doc.effect === 'delete' ? m.connections.docRestoredBySession : undoPhrase(doc.reason);
    case 'changed_after_session':
      return m.connections.docChangedAfterSession;
    case 'deleted_after_session':
      return m.connections.docDeletedAfterSession;
    case 'doc_gone':
      return doc.effect === 'preserve' ? m.connections.docGonePreserved : undoPhrase(doc.reason);
    case 'doc_text_by_session': {
      const hunks = textHunks(doc);
      if (hunks === null) return undoPhrase(doc.reason);
      return m.connections.docTextRestore({ count: hunks });
    }
    case 'doc_text_changed_after': {
      const hunks = textHunks(doc);
      if (hunks === null) return undoPhrase(doc.reason);
      return m.connections.docTextKept({ count: hunks });
    }
    case 'doc_text_kept':
    case 'attachment_added_by_session':
    case 'attachment_removed_by_session':
    case 'file_gone':
    case 'archived_by_session':
    case 'deleted_by_session':
      return undoPhrase(doc.reason);
  }
}

const EMPTY_CONTAINER_PHRASE: Record<UndoContainer['kind'], string> = {
  space: m.connections.emptySpace,
  folder: m.connections.emptyFolder,
  list: m.connections.emptyList,
};

export function undoContainerPhrase(container: UndoContainer): string {
  return container.reason === 'created_by_session' ? EMPTY_CONTAINER_PHRASE[container.kind] : undoPhrase(container.reason);
}

const LINK_RELATION: Record<Extract<UndoDetail, { kind: 'link' }>['relation'], string> = {
  blocks: m.connections.linkBlocks,
  blocked_by: m.connections.linkBlockedBy,
  related: m.connections.linkRelated,
};

export function undoDetailPhrase(detail: UndoDetail): string {
  switch (detail.kind) {
    case 'link':
      return `${LINK_RELATION[detail.relation]} ${detail.otherRef ?? m.connections.unseenTask}`;
    case 'reminder':
      return m.connections.reminderDetail({ trigger: lowerFirst(describeReminderTrigger(toReminderTrigger(detail.trigger))) });
    case 'recurrence': {
      const before = toRecurrence(detail.before);
      return before === null ? m.connections.didNotRepeat : m.connections.ruleBefore({ rule: lowerFirst(describeRecurrence(before)) });
    }
    case 'rename':
      return m.connections.renameDetail({ from: detail.from, to: detail.to });
    case 'attachment':
      return detail.name;
  }
}

export function undoRenamePhrase(rename: UndoRename): string {
  return rename.reason === 'renamed_by_session' ? undoPhrase(rename.reason) : m.connections.renameKept;
}

export function undoMovePhrase(move: Pick<UndoMove, 'kind' | 'effect' | 'reason'>): string {
  switch (move.reason) {
    case 'changed_by_session':
      if (move.kind === 'space') return m.connections.moveSpaceBack;
      return move.kind === 'folder' ? m.connections.moveFolderBack : m.connections.moveBack;
    case 'changed_after_session':
      return m.connections.moveChangedAfter;
    case 'would_cycle':
      return m.connections.moveWouldCycle;
    case 'place_gone':
    case 'policy_changed':
    case 'too_deep':
      return undoPhrase(move.reason);
  }
}

export function undoMoveNote(move: Pick<UndoMove, 'effect' | 'detail'>): string | null {
  const { detail } = move;
  if (move.effect === 'preserve') return null;
  if (move.effect === 'conflict') return detail.to === null ? null : m.connections.moveIsAt({ path: joinPath(detail.to) });
  if (detail.from === null || detail.to === null || detail.from.join('\u0000') === detail.to.join('\u0000')) return m.connections.moveOrderBack;
  return fromToText(detail.to, detail.from);
}
