import { DOC_TASK_LINKS_MAX, TASK_DOC_LINKS_MAX } from '@physalis/contracts';

import { m } from '@physalis/i18n';

import { isApiError } from '../core/errors';

export type DocLinkResult = 'ok' | 'already-linked' | 'limit' | 'task-archived' | 'missing' | 'failed';

export type DocLinkSide = 'task' | 'doc';

export function docLinkFailureOf(error: unknown): DocLinkResult {
  if (!isApiError(error)) return 'failed';
  if (error.kind === 'not-found') return 'missing';
  if (error.kind !== 'validation') return 'failed';
  if (error.issues.some((issue) => issue.code === 'already_linked')) return 'already-linked';
  if (error.issues.some((issue) => issue.code === 'links_limit')) return 'limit';
  if (error.issues.some((issue) => issue.code === 'task_archived')) return 'task-archived';
  return 'failed';
}

const LINKED_TITLE: Record<DocLinkSide, string> = { task: m.docs.linkedDocToast, doc: m.docs.linkedTaskToast };
const UNLINKED_TITLE: Record<DocLinkSide, string> = { task: m.docs.unlinkedDocToast, doc: m.docs.unlinkedTaskToast };

export function docLinkedToast(side: DocLinkSide, ref: string): { title: string; description: string } {
  return { title: LINKED_TITLE[side], description: ref };
}

export function docUnlinkedToast(side: DocLinkSide, ref: string): { title: string; description: string } {
  return { title: UNLINKED_TITLE[side], description: ref };
}

export function docLinkRefusalText(result: Exclude<DocLinkResult, 'ok' | 'failed'>, side: DocLinkSide): string {
  switch (result) {
    case 'already-linked':
      return side === 'task' ? m.docs.alreadyLinkedDoc : m.docs.alreadyLinkedTask;
    case 'limit':
      return side === 'task'
        ? m.docs.limitDocs({ count: TASK_DOC_LINKS_MAX })
        : m.docs.limitTasks({ count: DOC_TASK_LINKS_MAX });
    case 'task-archived':
      return m.docs.taskArchived;
    case 'missing':
      return side === 'task' ? m.docs.docMissing : m.docs.taskMissing;
  }
}

export const DOC_LINK_FAILED_TITLE = m.docs.linkNotSaved;
export const DOC_UNLINK_FAILED_TITLE = m.docs.unlinkNotSaved;
