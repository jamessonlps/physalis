import { m } from '@physalis/i18n';
import { toast } from '@physalis/ui';

import type { useChatNavigation } from '../use-chat-navigation';

const START_FAILED = { description: m.chat.nothingSent };

export function useChatFollow(chatParam: string, openChat: ReturnType<typeof useChatNavigation>['openChat']) {
  const follow = (id: string | null) => {
    if (id !== null && id !== chatParam) openChat(id, true);
  };

  const followAttach = (id: string | null) => {
    if (id === null) {
      toast.error(m.chat.startFailed, START_FAILED);
      return;
    }
    if (id !== chatParam) openChat(id, true);
  };

  return { follow, followAttach };
}
