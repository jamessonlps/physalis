import { m } from '@physalis/i18n';

import { TRASH_RETENTION_DAYS } from '#lib/trash';

export function docActionsLabel(docRef: string): string {
  return m.docs.actionsLabel({ ref: docRef });
}

export const DOC_ARCHIVE_LABEL = m.docs.archive;
export const DOC_DELETE_LABEL = m.docs.delete;

export const DELETE_DOC_TITLE = m.docs.deleteTitle;
export const DELETE_DOC_CONFIRM_LABEL = m.docs.delete;

export function deleteDocDescription(): string {
  return m.docs.deleteDescription({ days: TRASH_RETENTION_DAYS });
}

export const DOC_ARCHIVED_TOAST = m.docs.archivedToast;
export const DOC_TRASHED_TOAST = m.docs.trashedToast;

export const DOC_UNAVAILABLE_TITLE = m.docs.unavailableTitle;

export function docUnavailableDescription(requestedId?: string): string {
  return requestedId ? m.docs.unavailableDescription({ ref: requestedId }) : m.docs.unavailableDescriptionNoRef;
}

export const DOC_UNAVAILABLE_ARCHIVED_LINK = m.docs.openArchived;
export const DOC_UNAVAILABLE_TRASH_LINK = m.docs.openTrash;
