import { CreateTaskDocLinkInput, DOC_TASK_LINKS_MAX, TASK_DOC_LINKS_MAX, TaskId, type DocId, type LinkOtherKind, type TaskLinkRelation } from '@physalis/contracts';
import { parseOrFail } from '../../../shared/domain/index.ts';

export type NormalizedCreateTaskDocLink = { readonly taskId: TaskId; readonly docId: DocId };

export function normalizeCreateTaskDocLinkInput(taskId: unknown, value: unknown): NormalizedCreateTaskDocLink {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  const parsed = parseOrFail(CreateTaskDocLinkInput, value);
  return { taskId: id, docId: parsed.docId };
}

export interface TaskDocLinkFacts {
  readonly alreadyLinked: boolean;
  readonly docsOfTask: number;
  readonly tasksOfDoc: number;
}

export type TaskDocLinkRefusal = 'already_linked' | 'links_limit';

export function taskDocLinkRefusalOf(facts: TaskDocLinkFacts): TaskDocLinkRefusal | null {
  if (facts.alreadyLinked) return 'already_linked';
  if (facts.docsOfTask >= TASK_DOC_LINKS_MAX || facts.tasksOfDoc >= DOC_TASK_LINKS_MAX) return 'links_limit';
  return null;
}

export interface LinkActivityPayload {
  readonly linkId: string;
  readonly relation: TaskLinkRelation;
  readonly otherKind?: LinkOtherKind;
  readonly ref: string;
}

export function linkActivityPayloads(link: {
  readonly linkId: string;
  readonly relation: TaskLinkRelation;
  readonly inverse: TaskLinkRelation;
  readonly taskRef: string;
  readonly otherRef: string;
  readonly otherKind?: LinkOtherKind;
}): { readonly own: LinkActivityPayload; readonly theirs: LinkActivityPayload } {
  if (link.otherKind === undefined || link.otherKind === 'task') {
    return { own: { linkId: link.linkId, relation: link.relation, ref: link.otherRef }, theirs: { linkId: link.linkId, relation: link.inverse, ref: link.taskRef } };
  }
  return {
    own: { linkId: link.linkId, relation: link.relation, otherKind: link.otherKind, ref: link.otherRef },
    theirs: { linkId: link.linkId, relation: link.inverse, otherKind: 'task', ref: link.taskRef },
  };
}
