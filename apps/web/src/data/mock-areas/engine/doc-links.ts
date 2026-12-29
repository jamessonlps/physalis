import { DOC_TASK_LINKS_MAX, TASK_DOC_LINKS_MAX } from '@physalis/contracts';

import { LINKED_DOC_ACTION, UNLINKED_DOC_ACTION } from '../../../api/presenters/activity';
import type { DocLinkResult } from '../../../api/presenters/item-references';
import { docByIdOrRef, docRefOf } from '../selectors/docs';
import { appendActivity, getState, mutate } from './store';
import type { AppState } from './types';

function noted(current: AppState, taskId: string, action: string, docRef: string): AppState {
  return appendActivity(current, {
    taskId,
    actorId: current.currentActorId,
    at: current.now,
    kind: 'content',
    changes: [],
    sessionId: null,
    relatedTaskId: null,
    note: { action, to: docRef },
  });
}

export function linkDocToTask(taskId: string, docIdOrRef: string): DocLinkResult {
  const current = getState();
  const task = current.tasks[taskId];
  if (!task) return 'missing';
  if (task.archived) return 'task-archived';
  const doc = docByIdOrRef(current, docIdOrRef);
  if (!doc) return 'missing';
  if (current.docLinks.some((link) => link.taskId === task.id && link.docId === doc.id)) return 'already-linked';
  if (current.docLinks.filter((link) => link.taskId === task.id).length >= TASK_DOC_LINKS_MAX) return 'limit';
  if (current.docLinks.filter((link) => link.docId === doc.id).length >= DOC_TASK_LINKS_MAX) return 'limit';
  mutate((state) => {
    const id = `dl-n${String(state.nextId)}`;
    const next: AppState = {
      ...state,
      nextId: state.nextId + 1,
      docLinks: [...state.docLinks, { id, taskId: task.id, docId: doc.id, authorId: state.currentActorId, at: state.now }],
    };
    return noted(next, task.id, LINKED_DOC_ACTION, docRefOf(doc));
  });
  return 'ok';
}

export function linkTaskToDoc(docIdOrRef: string, taskRef: string): DocLinkResult {
  const task = Object.values(getState().tasks).find((item) => item.ref === taskRef);
  if (!task) return 'missing';
  return linkDocToTask(task.id, docIdOrRef);
}

export function unlinkDoc(linkId: string): DocLinkResult {
  const link = getState().docLinks.find((item) => item.id === linkId);
  if (!link) return 'missing';
  mutate((state) => {
    const next: AppState = { ...state, docLinks: state.docLinks.filter((item) => item.id !== linkId) };
    const doc = state.docs.find((item) => item.id === link.docId);
    return doc ? noted(next, link.taskId, UNLINKED_DOC_ACTION, docRefOf(doc)) : next;
  });
  return 'ok';
}
