import { m } from '@physalis/i18n';
import { toast, type ChatFeedback, type ChatMessageData } from '@physalis/ui';
import { useNavigate } from '@tanstack/react-router';

import type { ChatActions } from '../../data/hook-types';
import { NOTHING_CHANGED } from './use-chat-conversation-actions';

export function useChatRating(actions: ChatActions, conversationId: string | null) {
  const navigate = useNavigate();
  return {
    onRateAnswer: (message: ChatMessageData, feedback: ChatFeedback | null) => {
      if (conversationId === null) return;
      void actions.rate(conversationId, message.id, feedback).then((rated) => {
        if (rated.ok) {
          if (feedback?.rating === 'down')
            toast(m.chat.feedbackSent, {
              description: m.chat.feedbackQueued,
              action: {
                label: m.chat.viewQueue,
                onClick: () => {
                  void navigate({ to: '/settings/golden-set' });
                },
              },
            });
          return;
        }
        if (rated.reason === 'reviewed') toast.error(m.chat.alreadyReviewed, { description: m.chat.cannotWithdraw });
        else toast.error(m.chat.rateFailed, NOTHING_CHANGED);
      });
    },
  };
}
