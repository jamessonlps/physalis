import { attachFileTool, beginDownloadTool, beginUploadTool, detachFileTool, readAttachmentTool, uploadAttachmentTool } from './attachments.ts';
import { setTaskFieldsTool, setTaskParentTool, setTaskTagsTool, updateChecklistTool } from './content.ts';
import { archiveDocTool, deleteDocTool, restoreDocFromTrashTool, restoreDocTool } from './doc-lifecycle.ts';
import { getDocVersionTool, listDocVersionsTool } from './doc-versions.ts';
import { listCommentsTool, listDocsTool, getTaskActivityTool } from './docs-and-history.ts';
import { findTasksTool } from './find-tasks.ts';
import { getContextTool } from './get-context.ts';
import { getItemTool } from './get-item.ts';
import { beginImportTool, finishImportTool, recordImportNoteTool } from './imports.ts';
import { listTasksTool } from './list-tasks.ts';
import { moveDocTool, moveFolderTool, moveListTool, reorderSpaceTool } from './move-structure.ts';
import { getListTool, listActorsTool, listHierarchyTool, listTagsTool } from './navigation.ts';
import { getPlanTool, proposePlanTool } from './plans.ts';
import { renameDocTool, renameFolderTool, renameListTool, renameSpaceTool } from './rename.ts';
import { searchTool } from './search.ts';
import { getSessionTool } from './session.ts';
import { listReferencesTool } from './references.ts';
import { addReminderTool, linkDocTool, linkTasksTool, removeReminderTool, setTaskRecurrenceTool, unlinkDocTool, unlinkTasksTool } from './task-writes.ts';
import type { Tool } from './define.ts';
import {
  addCommentTool,
  appendToDocTool,
  createDocTool,
  createFolderTool,
  createListTool,
  createSpaceTool,
  createTaskTool,
  editDocTool,
  updateTaskTool,
} from './writes.ts';

export const TOOLS: readonly Tool[] = [
  searchTool,
  getItemTool,
  listTasksTool,
  createSpaceTool,
  createFolderTool,
  createListTool,
  createTaskTool,
  updateTaskTool,
  addCommentTool,
  createDocTool,
  appendToDocTool,
  getContextTool,
  proposePlanTool,
  getPlanTool,
  beginImportTool,
  recordImportNoteTool,
  finishImportTool,
  setTaskTagsTool,
  setTaskFieldsTool,
  updateChecklistTool,
  setTaskParentTool,
  getSessionTool,
  listHierarchyTool,
  listActorsTool,
  listTagsTool,
  getListTool,
  listDocsTool,
  listCommentsTool,
  getTaskActivityTool,
  linkTasksTool,
  unlinkTasksTool,
  setTaskRecurrenceTool,
  addReminderTool,
  removeReminderTool,
  findTasksTool,
  renameSpaceTool,
  renameFolderTool,
  renameListTool,
  renameDocTool,
  attachFileTool,
  detachFileTool,
  uploadAttachmentTool,
  beginUploadTool,
  editDocTool,
  archiveDocTool,
  deleteDocTool,
  restoreDocTool,
  restoreDocFromTrashTool,
  moveFolderTool,
  moveListTool,
  moveDocTool,
  reorderSpaceTool,
  listDocVersionsTool,
  getDocVersionTool,
  beginDownloadTool,
  readAttachmentTool,
  linkDocTool,
  unlinkDocTool,
  listReferencesTool,
];
