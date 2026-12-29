import type {
  AddAttachmentInput,
  AddChecklistItemInput,
  CreateChecklistInput,
  CreateCommentInput,
  CreateFieldInput,
  CreateTagInput,
  CreateTaskDocLinkInput,
  CreateTaskLinkInput,
  ExecutionContextInput,
  LinkCandidatesInput,
  LinkCandidatesOutput,
  ListAttachmentsOutput,
  ListChecklistsOutput,
  ListCommentsInput,
  ListCommentsOutput,
  ListFieldsOutput,
  ListTagsOutput,
  RenameChecklistInput,
  ReorderChecklistItemsInput,
  SetTaskFieldsInput,
  SetTaskTagsInput,
  TaskContentSummary,
  TaskFieldsOutput,
  TaskLinksOutput,
  TaskTagsOutput,
  UpdateChecklistItemInput,
  UpdateCommentInput,
  UpdateFieldInput,
  UpdateTagInput,
} from '@physalis/contracts';

import type { AddAttachmentResult, AddCommentResult, ChecklistResult, CreateFieldResult, CreateTagResult, CreateTaskDocLinkResult, CreateTaskLinkResult, DeleteChecklistResult, DeleteCommentResult, DeleteFieldResult, DeleteTagResult, DeleteTaskDocLinkResult, DeleteTaskLinkResult, EditCommentResult, RemoveAttachmentResult, SetTaskFieldsResult, SetTaskTagsResult, UpdateFieldResult, UpdateTagResult } from './results.ts';

export interface TaskContentCoreBase {
  listTaskTags(context: ExecutionContextInput, idOrRef: string): Promise<TaskTagsOutput>;
  getTaskContentSummary(context: ExecutionContextInput, idOrRef: string): Promise<TaskContentSummary>;
  listTaskLinks(context: ExecutionContextInput, idOrRef: string): Promise<TaskLinksOutput>;
  listTags(context: ExecutionContextInput): Promise<ListTagsOutput>;
  listFields(context: ExecutionContextInput): Promise<ListFieldsOutput>;
  listComments(context: ExecutionContextInput, taskId: string, input: ListCommentsInput): Promise<ListCommentsOutput>;
  listItemAttachments(context: ExecutionContextInput, ownerId: string): Promise<ListAttachmentsOutput>;
}

export interface TaskContentCoreApi {
  listAttachments(context: ExecutionContextInput, ownerId: string): Promise<ListAttachmentsOutput>;
  addAttachment(context: ExecutionContextInput, ownerId: string, input: AddAttachmentInput, idempotencyKey: string): Promise<AddAttachmentResult>;
  removeAttachment(context: ExecutionContextInput, ownerId: string, attachmentId: string, idempotencyKey: string): Promise<RemoveAttachmentResult>;
  createTag(context: ExecutionContextInput, input: CreateTagInput, idempotencyKey: string): Promise<CreateTagResult>;
  updateTag(context: ExecutionContextInput, tagId: string, input: UpdateTagInput, idempotencyKey: string): Promise<UpdateTagResult>;
  deleteTag(context: ExecutionContextInput, tagId: string, idempotencyKey: string): Promise<DeleteTagResult>;
  createField(context: ExecutionContextInput, input: CreateFieldInput, idempotencyKey: string): Promise<CreateFieldResult>;
  updateField(context: ExecutionContextInput, fieldId: string, input: UpdateFieldInput, idempotencyKey: string): Promise<UpdateFieldResult>;
  deleteField(context: ExecutionContextInput, fieldId: string, idempotencyKey: string): Promise<DeleteFieldResult>;
  addComment(context: ExecutionContextInput, taskId: string, input: CreateCommentInput, idempotencyKey: string): Promise<AddCommentResult>;
  editComment(context: ExecutionContextInput, taskId: string, commentId: string, input: UpdateCommentInput, idempotencyKey: string): Promise<EditCommentResult>;
  deleteComment(context: ExecutionContextInput, taskId: string, commentId: string, idempotencyKey: string): Promise<DeleteCommentResult>;
  listChecklists(context: ExecutionContextInput, idOrRef: string): Promise<ListChecklistsOutput>;
  createChecklist(context: ExecutionContextInput, taskId: string, input: CreateChecklistInput, idempotencyKey: string): Promise<ChecklistResult>;
  renameChecklist(context: ExecutionContextInput, checklistId: string, input: RenameChecklistInput, idempotencyKey: string): Promise<ChecklistResult>;
  deleteChecklist(context: ExecutionContextInput, checklistId: string, idempotencyKey: string): Promise<DeleteChecklistResult>;
  addChecklistItem(context: ExecutionContextInput, checklistId: string, input: AddChecklistItemInput, idempotencyKey: string): Promise<ChecklistResult>;
  updateChecklistItem(context: ExecutionContextInput, checklistId: string, itemId: string, input: UpdateChecklistItemInput, idempotencyKey: string): Promise<ChecklistResult>;
  deleteChecklistItem(context: ExecutionContextInput, checklistId: string, itemId: string, idempotencyKey: string): Promise<ChecklistResult>;
  reorderChecklistItems(context: ExecutionContextInput, checklistId: string, input: ReorderChecklistItemsInput, idempotencyKey: string): Promise<ChecklistResult>;
  setTaskTags(context: ExecutionContextInput, taskId: string, input: SetTaskTagsInput, idempotencyKey: string): Promise<SetTaskTagsResult>;
  listTaskFields(context: ExecutionContextInput, idOrRef: string): Promise<TaskFieldsOutput>;
  setTaskFields(context: ExecutionContextInput, taskId: string, input: SetTaskFieldsInput, idempotencyKey: string): Promise<SetTaskFieldsResult>;
  listLinkCandidates(context: ExecutionContextInput, idOrRef: string, input: LinkCandidatesInput): Promise<LinkCandidatesOutput>;
  createTaskLink(context: ExecutionContextInput, taskId: string, input: CreateTaskLinkInput, idempotencyKey: string): Promise<CreateTaskLinkResult>;
  deleteTaskLink(context: ExecutionContextInput, taskId: string, linkId: string, idempotencyKey: string): Promise<DeleteTaskLinkResult>;
  createTaskDocLink(context: ExecutionContextInput, taskId: string, input: CreateTaskDocLinkInput, idempotencyKey: string): Promise<CreateTaskDocLinkResult>;
  deleteTaskDocLink(context: ExecutionContextInput, taskId: string, linkId: string, idempotencyKey: string): Promise<DeleteTaskDocLinkResult>;
}

export interface TaskContentCore extends TaskContentCoreBase, TaskContentCoreApi {}
