import { listTaskTags, setTaskTagsOutcome } from './task-tags.ts';
import { createTagOutcome, deleteTagOutcome, listTags, updateTagOutcome } from './tags.ts';
import { createFieldOutcome, deleteFieldOutcome, listFields, updateFieldOutcome } from './fields.ts';
import { listTaskFields, setTaskFieldsOutcome } from './task-fields.ts';
import { createTaskLinkOutcome, deleteTaskLinkOutcome, listLinkCandidates, listTaskLinks } from './task-links.ts';
import { createTaskDocLinkOutcome, deleteTaskDocLinkOutcome } from './task-doc-links.ts';
import { createChecklistOutcome, deleteChecklistOutcome, listChecklists, renameChecklistOutcome } from './checklists.ts';
import { addChecklistItemOutcome, deleteChecklistItemOutcome, reorderChecklistItemsOutcome, updateChecklistItemOutcome } from './checklist-items.ts';
import { addCommentOutcome, deleteCommentOutcome, editCommentOutcome, listComments } from './comments.ts';
import { getTaskContentSummary } from './task-content-summary.ts';
import { addAttachmentOutcome, listAttachments, listItemAttachments, removeAttachmentOutcome } from './attachments.ts';
import type { TaskContentCore } from '../domain/port.ts';
import type { CoreDeps } from '../../../shared/persistence/index.ts';

export function createTaskContentCore({ db, indexing }: Pick<CoreDeps, 'db' | 'indexing'>): TaskContentCore {
  return {
    listTaskTags: (context, idOrRef) => listTaskTags(db, context, idOrRef),
    listTags: (context) => listTags(db, context),
    createTag: (context, input, idempotencyKey) => createTagOutcome(db, context, input, idempotencyKey),
    updateTag: (context, tagId, input, idempotencyKey) => updateTagOutcome(db, context, tagId, input, idempotencyKey),
    deleteTag: (context, tagId, idempotencyKey) => deleteTagOutcome(db, context, tagId, idempotencyKey),
    listFields: (context) => listFields(db, context),
    createField: (context, input, idempotencyKey) => createFieldOutcome(db, context, input, idempotencyKey),
    updateField: (context, fieldId, input, idempotencyKey) => updateFieldOutcome(db, context, fieldId, input, idempotencyKey),
    deleteField: (context, fieldId, idempotencyKey) => deleteFieldOutcome(db, context, fieldId, idempotencyKey),
    setTaskTags: (context, taskId, input, idempotencyKey) => setTaskTagsOutcome(db, context, taskId, input, idempotencyKey),
    listTaskFields: (context, idOrRef) => listTaskFields(db, context, idOrRef),
    setTaskFields: (context, taskId, input, idempotencyKey) => setTaskFieldsOutcome(db, context, taskId, input, idempotencyKey),
    listTaskLinks: (context, idOrRef) => listTaskLinks(db, context, idOrRef),
    listLinkCandidates: (context, idOrRef, input) => listLinkCandidates(db, context, idOrRef, input),
    createTaskLink: (context, taskId, input, idempotencyKey) => createTaskLinkOutcome(db, context, taskId, input, idempotencyKey),
    deleteTaskLink: (context, taskId, linkId, idempotencyKey) => deleteTaskLinkOutcome(db, context, taskId, linkId, idempotencyKey),
    createTaskDocLink: (context, taskId, input, idempotencyKey) => createTaskDocLinkOutcome(db, context, taskId, input, idempotencyKey),
    deleteTaskDocLink: (context, taskId, linkId, idempotencyKey) => deleteTaskDocLinkOutcome(db, context, taskId, linkId, idempotencyKey),
    listChecklists: (context, idOrRef) => listChecklists(db, context, idOrRef),
    createChecklist: (context, taskId, input, idempotencyKey) => createChecklistOutcome(db, context, taskId, input, idempotencyKey),
    renameChecklist: (context, checklistId, input, idempotencyKey) => renameChecklistOutcome(db, context, checklistId, input, idempotencyKey),
    deleteChecklist: (context, checklistId, idempotencyKey) => deleteChecklistOutcome(db, context, checklistId, idempotencyKey),
    addChecklistItem: (context, checklistId, input, idempotencyKey) => addChecklistItemOutcome(db, context, checklistId, input, idempotencyKey),
    updateChecklistItem: (context, checklistId, itemId, input, idempotencyKey) =>
      updateChecklistItemOutcome(db, context, checklistId, itemId, input, idempotencyKey),
    deleteChecklistItem: (context, checklistId, itemId, idempotencyKey) => deleteChecklistItemOutcome(db, context, checklistId, itemId, idempotencyKey),
    reorderChecklistItems: (context, checklistId, input, idempotencyKey) => reorderChecklistItemsOutcome(db, context, checklistId, input, idempotencyKey),
    listComments: (context, taskId, input) => listComments(db, context, taskId, input),
    addComment: (context, taskId, input, idempotencyKey) => addCommentOutcome(db, context, taskId, input, idempotencyKey, indexing),
    editComment: (context, taskId, commentId, input, idempotencyKey) => editCommentOutcome(db, context, taskId, commentId, input, idempotencyKey, indexing),
    deleteComment: (context, taskId, commentId, idempotencyKey) => deleteCommentOutcome(db, context, taskId, commentId, idempotencyKey, indexing),
    getTaskContentSummary: (context, idOrRef) => getTaskContentSummary(db, context, idOrRef),
    listAttachments: (context, ownerId) => listAttachments(db, context, ownerId),
    listItemAttachments: (context, ownerId) => listItemAttachments(db, context, ownerId),
    addAttachment: (context, ownerId, input, idempotencyKey) => addAttachmentOutcome(db, context, ownerId, input, idempotencyKey),
    removeAttachment: (context, ownerId, attachmentId, idempotencyKey) => removeAttachmentOutcome(db, context, ownerId, attachmentId, idempotencyKey),
  };
}
