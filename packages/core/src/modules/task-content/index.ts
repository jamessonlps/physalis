export {
  ADD_CHECKLIST_ITEM_OPERATION,
  CREATE_CHECKLIST_OPERATION,
  DELETE_CHECKLIST_ITEM_OPERATION,
  DELETE_CHECKLIST_OPERATION,
  RENAME_CHECKLIST_OPERATION,
  REORDER_CHECKLIST_ITEMS_OPERATION,
  UPDATE_CHECKLIST_ITEM_OPERATION,
} from './domain/checklists.ts';
export { ADD_COMMENT_OPERATION } from './domain/comments.ts';
export { linkEnds, relationSeenFrom, type LinkEnds } from './domain/task-links.ts';
export type { TaskContentCoreApi, TaskContentCoreBase } from './domain/port.ts';
export type { AddCommentResult, CreateTaskDocLinkResult, DeleteTaskDocLinkResult } from './domain/results.ts';
export {
  ADD_TAG_OPERATION,
  CREATE_TAG_OPERATION,
  REMOVE_TAG_OPERATION,
  SET_TASK_TAGS_OPERATION,
} from './domain/tags.ts';
export {
  addAttachmentOutcome,
  linkFileToOwner,
  listAttachments,
  listItemAttachments,
  lockFileByIdOrRef,
  lockFileByRef,
  lockFileRow,
  readFileByIdOrRef,
  removeAttachmentOutcome,
  unlinkAttachmentFromOwner,
  type LockedFileInfo,
} from './persistence/attachments.ts';
export {
  addChecklistItemOutcome,
  deleteChecklistItemOutcome,
  reorderChecklistItemsOutcome,
  updateChecklistItemOutcome,
} from './persistence/checklist-items.ts';
export {
  checklistActivity,
  createChecklistOutcome,
  deleteChecklistOutcome,
  listChecklists,
  readChecklistsWhere,
  renameChecklistOutcome,
} from './persistence/checklists.ts';
export {
  addAgentCommentOutcome,
  addCommentOutcome,
  deleteCommentOutcome,
  editCommentOutcome,
  listComments,
} from './persistence/comments.ts';
export { createTaskContentCore } from './persistence/factory.ts';
export { createFieldOutcome, deleteFieldOutcome, listFields, updateFieldOutcome } from './persistence/fields.ts';
export { applyTagIds, ensureTagIdsByName } from './persistence/tag-names.ts';
export { createTagOutcome, deleteTagOutcome, listTags, updateTagOutcome } from './persistence/tags.ts';
export { getTaskContentSummary } from './persistence/task-content-summary.ts';
export {
  applyTaskFields,
  listTaskFields,
  resolveFieldWrites,
  setTaskFieldsOutcome,
  writtenValue,
} from './persistence/task-fields.ts';
export {
  createTaskLinkOutcome,
  deleteManualLink,
  deleteTaskLinkOutcome,
  insertManualLink,
  linkRefusal,
  listLinkCandidates,
  listTaskLinks,
  lockManualLink,
  visibleLinkedTasks,
  writeLinkActivity,
} from './persistence/task-links.ts';
export type { LinkRefusal } from './persistence/task-links.ts';
export {
  createTaskDocLinkOutcome,
  deleteTaskDocLinkOutcome,
  insertTaskDocLink,
  linkableDoc,
  lockTaskDocLink,
  lockTaskDocLinkOfPair,
  removeTaskDocLink,
  storeTaskDocLink,
  taskDocLinkRefusal,
} from './persistence/task-doc-links.ts';
export type { PendingTaskDocLink } from './persistence/task-doc-links.ts';
export { linkActivityPayloads, normalizeCreateTaskDocLinkInput, taskDocLinkRefusalOf, type TaskDocLinkRefusal } from './domain/task-doc-links.ts';
export { applyTaskTags, listTaskTags, setTaskTagsOutcome } from './persistence/task-tags.ts';
