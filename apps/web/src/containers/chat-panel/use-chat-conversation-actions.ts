import { m } from '@physalis/i18n';
import { NEW_CHAT, toast } from '@physalis/ui';

import type { ChatActions } from '../../data/hook-types';
import type { useChatNavigation } from '../use-chat-navigation';

export const NOTHING_CHANGED = { description: m.common.nothingChangedTryAgain };

export function useChatConversationActions(
  actions: ChatActions,
  conversationId: string | null,
  openChat: ReturnType<typeof useChatNavigation>['openChat'],
) {
  return {
    onNewConversation: () => {
      openChat(NEW_CHAT);
    },
    onOpenConversation: (id: string) => {
      openChat(id);
    },
    onRenameConversation: (id: string, title: string) => {
      void actions.rename(id, title).then((renamed) => {
        if (renamed.ok) toast.success(m.chat.conversationRenamed);
        else toast.error(m.chat.renameFailed, NOTHING_CHANGED);
      });
    },
    onDeleteConversation: (id: string) => {
      void actions.remove(id).then((removed) => {
        if (!removed.ok) {
          toast.error(m.chat.deleteFailed, NOTHING_CHANGED);
          return;
        }
        if (id === conversationId) openChat(NEW_CHAT);
        toast(m.chat.conversationDeleted);
      });
    },
    onExportConversation: (id: string) => {
      actions.exportConversation(id);
    },
  };
}
