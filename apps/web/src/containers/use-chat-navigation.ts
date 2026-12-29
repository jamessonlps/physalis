import { useNavigate, useSearch } from '@tanstack/react-router';
import { useCallback } from 'react';

import { useChatActions } from '../data/hooks';

export function useChatNavigation() {
  const navigate = useNavigate();
  const { chat } = useSearch({ from: '__root__' });
  const { rememberOpened, rememberClosed } = useChatActions();

  const openChat = useCallback(
    (id: string, replace = false) => {
      rememberOpened(id);
      void navigate({ to: '.', replace, search: (prev) => ({ ...prev, chat: id }) });
    },
    [navigate, rememberOpened],
  );

  const closeChat = useCallback(() => {
    rememberClosed();
    void navigate({ to: '.', search: (prev) => ({ ...prev, chat: undefined }) });
  }, [navigate, rememberClosed]);

  return { chat, openChat, closeChat };
}
