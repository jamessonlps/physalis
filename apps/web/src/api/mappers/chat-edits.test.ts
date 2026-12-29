import { it, expect, describe } from 'vitest';
import { ChatMessageOutput, type ChatTaskEdit } from '@physalis/contracts';

import { chatTaskEditOf, chatMessageOf } from './chat';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const MESSAGE = '019a0000-0000-7000-8000-000000000c03';
const EDIT_ID = '019a0000-0000-7000-8000-000000000e01';
const TASK = '019a0000-0000-7000-8000-000000000e02';

const EDIT: ChatTaskEdit = {
  editId: EDIT_ID,
  taskId: TASK,
  ref: 'TASK-12',
  title: 'Review the contract',
  changes: [
    { field: 'status', label: 'Status', before: 'To do', after: 'In progress' },
    { field: 'dueDate', label: 'Due date', before: '—', after: '27/11/2026' },
  ],
  state: 'applied',
};

describe('[web-api:chat-edit-client] undo the Brain edit', () => {

  it('[web-api:chat-edit-client] the task_edit part becomes the card ChatTaskEditItem, and the message carries the edits only when it has any', () => {
    expect(chatTaskEditOf(EDIT)).toEqual({
      editId: EDIT_ID,
      taskId: TASK,
      ref: 'TASK-12',
      title: 'Review the contract',
      changes: [
        { field: 'status', label: 'Status', before: 'To do', after: 'In progress' },
        { field: 'dueDate', label: 'Due date', before: '—', after: '27/11/2026' },
      ],
      state: 'applied',
    });
    const base = { id: MESSAGE, role: 'assistant', status: 'done', markdown: 'I changed it.', createdAt: '2026-11-21T12:00:00.000Z', feedback: null } as const;
    expect(chatMessageOf(ChatMessageOutput.parse({ ...base, edits: [EDIT, { ...EDIT, editId: TASK, state: 'undone' }] }), { workspaceId: WS }).edits).toEqual([
      chatTaskEditOf(EDIT),
      { ...chatTaskEditOf(EDIT), editId: TASK, state: 'undone' },
    ]);
    expect(chatMessageOf(ChatMessageOutput.parse(base), { workspaceId: WS })).not.toHaveProperty('edits');
  });
});
