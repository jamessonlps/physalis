import type { Database } from '@physalis/db';
import { grantAgentSession } from './agent-fixtures.ts';
import {
  createChecklist,
  createField,
  createImportJob,
  createImportNote,
  createTag,
  insertDocRow,
  insertFileRow,
  insertReminderRow,
} from './content-factories.ts';
import { createAgentActor, createFolder, createList, createSpace, createUserActor, createWorkspace } from './factories.ts';
import { insertItemRow, insertTaskRow } from './rows.ts';

export interface ContentScope {
  readonly workspaceId: string;
  readonly actorId: string;
  readonly agentId: string;
  readonly spaceId: string;
  readonly folderId: string;
  readonly listId: string;
  readonly statusId: string;
  readonly taskId: string;
  readonly otherTaskId: string;
  readonly docId: string;
  readonly bareDocItemId: string;
  readonly bareFileItemId: string;
  readonly fileId: string;
  readonly tagId: string;
  readonly textFieldId: string;
  readonly dropdownFieldId: string;
  readonly optionId: string;
  readonly checklistId: string;
  readonly reminderId: string;
  readonly sessionId: string;
  readonly jobId: string;
  readonly noteId: string;
}

export async function createContentScope(db: Database): Promise<ContentScope> {
  const workspace = await createWorkspace(db);
  const workspaceId = workspace.id;
  const { actor } = await createUserActor(db, { workspaceId });
  const agent = await createAgentActor(db, { workspaceId });
  const space = await createSpace(db, { workspaceId });
  const folder = await createFolder(db, { workspaceId, spaceId: space.id });
  const { list, notStarted } = await createList(db, { workspaceId, spaceId: space.id, folderId: folder.id });
  const taskInput = { workspaceId, authorActorId: actor.id, listId: list.id, statusId: notStarted.id };
  const { item: task } = await insertTaskRow(db, taskInput);
  const { item: otherTask } = await insertTaskRow(db, taskInput);
  const { item: doc } = await insertDocRow(db, { workspaceId, authorActorId: actor.id, spaceId: space.id });
  const bareDoc = await insertItemRow(db, { workspaceId, authorActorId: actor.id, type: 'doc' });
  const bareFile = await insertItemRow(db, { workspaceId, authorActorId: actor.id, type: 'file' });
  const { item: file } = await insertFileRow(db, { workspaceId, authorActorId: actor.id });
  const tag = await createTag(db, { workspaceId });
  const textField = await createField(db, { workspaceId, listIds: [list.id] });
  const dropdownField = await createField(db, { workspaceId, type: 'dropdown', options: [{}] });
  const option = dropdownField.options[0];
  if (option === undefined) throw new Error('The dropdown field should have been created with one option.');
  const { checklist } = await createChecklist(db, { workspaceId, itemId: task.id });
  const reminder = await insertReminderRow(db, { workspaceId, itemId: task.id, authorActorId: actor.id });
  const grant = await grantAgentSession(db, { ctx: { workspaceId, actorId: actor.id }, agentActorId: agent.id });
  const job = await createImportJob(db, { workspaceId, sessionId: grant.sessionId, agentActorId: agent.id });
  const note = await createImportNote(db, { workspaceId, importJobId: job.id });
  return {
    workspaceId,
    actorId: actor.id,
    agentId: agent.id,
    spaceId: space.id,
    folderId: folder.id,
    listId: list.id,
    statusId: notStarted.id,
    taskId: task.id,
    otherTaskId: otherTask.id,
    docId: doc.id,
    bareDocItemId: bareDoc.id,
    bareFileItemId: bareFile.id,
    fileId: file.id,
    tagId: tag.id,
    textFieldId: textField.field.id,
    dropdownFieldId: dropdownField.field.id,
    optionId: option.id,
    checklistId: checklist.id,
    reminderId: reminder.id,
    sessionId: grant.sessionId,
    jobId: job.id,
    noteId: note.id,
  };
}
