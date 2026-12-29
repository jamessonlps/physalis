import { it, expect, describe } from 'vitest';

import { keysAfterChatEdit } from './chat-edits';
import { queryKeys, keysAffectedByTaskWrite } from './index';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';

describe('[web-api:chat-edit-client] undoing a Brain edit', () => {

  it('[web-api:chat-edit-client] after an edit or an undo, re-reads the conversation, attachments, docs and what a task write changes', () => {
    expect(keysAfterChatEdit(WS, CONVERSATION)).toEqual([
      queryKeys.chatConversation(WS, CONVERSATION),
      queryKeys.attachmentsAll(WS),
      queryKeys.docs(WS),
      ...keysAffectedByTaskWrite(WS),
    ]);
    expect(keysAfterChatEdit(WS, CONVERSATION)).toContainEqual(queryKeys.tasks(WS));
  });
});
