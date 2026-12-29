import { it, expect, describe } from 'vitest';

import { keysAfterChatAnswer } from './chat-conversation';
import { keysAfterChatEdit } from './chat-edits';
import { queryKeys } from './index';
import { archivedKeys } from './archive';
import { archivedDocKeys } from './archived-docs';
import { trashKeys } from './trash';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';

describe('[web-api:chat-usage-and-export] what to re-read when a reply ends', () => {
  it('[web-api:chat-usage-and-export] only the usage of the conversation, if the reply did not edit anything', () => {
    expect(keysAfterChatAnswer(WS, CONVERSATION, false)).toEqual([queryKeys.chatUsage(WS, CONVERSATION)]);
  });

  it('[web-api:chat-usage-and-export] with an edit, the usage plus what the edit changes: the conversation, the lists, the tasks, "My work", the searches, the hierarchy and the favorites', () => {
    const keys = keysAfterChatAnswer(WS, CONVERSATION, true);
    expect(keys).toEqual([queryKeys.chatUsage(WS, CONVERSATION), ...keysAfterChatEdit(WS, CONVERSATION), archivedDocKeys.all(WS), trashKeys.all(WS), archivedKeys.all(WS)]);
    expect(keys).toContainEqual(queryKeys.chatConversation(WS, CONVERSATION));
    expect(keys).toContainEqual(queryKeys.myWorkAll(WS));
    expect(keys).toContainEqual(queryKeys.tasks(WS));
    expect(keys).toContainEqual(queryKeys.lists(WS));
  });

  it('[web-api:chat-usage-and-export] the usage key sits under the chat prefix, one per conversation', () => {
    expect(queryKeys.chatUsage(WS, CONVERSATION).slice(0, 3)).toEqual(queryKeys.chat(WS));
    expect(queryKeys.chatUsage(WS, CONVERSATION)).not.toEqual(queryKeys.chatUsage(WS, 'another'));
  });
});
