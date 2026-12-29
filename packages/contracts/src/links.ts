import './zod-runtime.ts';
import { z } from 'zod';
import { StatusGroup } from './enums.ts';
import { DocId, LinkId, ListId, StatusId, TaskId, TaskRef } from './ids.ts';

export const TASK_LINKS_MAX = 200;
export const LINK_CANDIDATES_MAX = 500;
export const LINK_CANDIDATES_QUERY_MAX = 200;

export const CREATE_TASK_LINK_OPERATION = 'create_task_link';
export const DELETE_TASK_LINK_OPERATION = 'delete_task_link';
export const ADD_LINK_OPERATION = 'add_link';
export const REMOVE_LINK_OPERATION = 'remove_link';

export const TASK_LINK_RELATIONS = ['blocked_by', 'blocks', 'related'] as const;
export const TaskLinkRelation = z.enum(TASK_LINK_RELATIONS);
export type TaskLinkRelation = z.infer<typeof TaskLinkRelation>;

export const LinkedTask = z.object({
  id: TaskId,
  ref: TaskRef,
  title: z.string(),
  listId: ListId,
  statusId: StatusId,
  statusGroup: StatusGroup,
});
export type LinkedTask = z.infer<typeof LinkedTask>;

export const TaskLink = z.object({ id: LinkId, relation: TaskLinkRelation, task: LinkedTask });
export type TaskLink = z.infer<typeof TaskLink>;

export const TaskLinksOutput = z.object({ taskId: TaskId, items: z.array(TaskLink).max(TASK_LINKS_MAX) });
export type TaskLinksOutput = z.infer<typeof TaskLinksOutput>;

export const LinkCandidatesInput = z.object({
  q: z.string().min(1).max(LINK_CANDIDATES_QUERY_MAX).optional(),
  limit: z.int().min(1).max(LINK_CANDIDATES_MAX).default(100),
});
export type LinkCandidatesInput = z.input<typeof LinkCandidatesInput>;
export type ParsedLinkCandidatesInput = z.output<typeof LinkCandidatesInput>;

export const LinkCandidatesOutput = z.object({ items: z.array(LinkedTask).max(LINK_CANDIDATES_MAX) });
export type LinkCandidatesOutput = z.infer<typeof LinkCandidatesOutput>;

export const CreateTaskLinkInput = z.object({ relation: TaskLinkRelation, otherTaskId: TaskId });
export type CreateTaskLinkInput = z.input<typeof CreateTaskLinkInput>;
export type ParsedCreateTaskLinkInput = z.output<typeof CreateTaskLinkInput>;

export const CreateTaskLinkResponse = TaskLink;
export type CreateTaskLinkResponse = TaskLink;

export const DeleteTaskLinkResponse = z.object({ id: LinkId });
export type DeleteTaskLinkResponse = z.infer<typeof DeleteTaskLinkResponse>;

export const TASK_DOC_LINKS_MAX = 100;
export const DOC_TASK_LINKS_MAX = 1000;

export const LINK_OTHER_KINDS = ['task', 'doc'] as const;
export const LinkOtherKind = z.enum(LINK_OTHER_KINDS);
export type LinkOtherKind = z.infer<typeof LinkOtherKind>;

export const CREATE_TASK_DOC_LINK_OPERATION = 'create_task_doc_link';
export const DELETE_TASK_DOC_LINK_OPERATION = 'delete_task_doc_link';

export const CreateTaskDocLinkInput = z.object({ docId: DocId.describe('The id (UUID) of the doc; the ref is not accepted.') });
export type CreateTaskDocLinkInput = z.input<typeof CreateTaskDocLinkInput>;
export type ParsedCreateTaskDocLinkInput = z.output<typeof CreateTaskDocLinkInput>;
