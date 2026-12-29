import { useMemo } from 'react';

import { notificationsOf } from './selectors/lists';
import * as content from './engine/content';
import type { NotificationActions, NotificationsData, QueryResult, DataHooks } from '../hook-types';
import { useAppState, useSimulatedPending, failure, PENDING, success } from './shared';

function useNotifications(): QueryResult<NotificationsData> {
  const state = useAppState();
  const pending = useSimulatedPending('notifications', state.simulation.slow);
  const data = useMemo(() => ({ items: notificationsOf(state) }), [state]);
  if (state.simulation.listError) return failure("Notifications didn't load.");
  return pending ? PENDING : success(data);
}

function useUnreadCount(): number {
  const state = useAppState();
  return state.notifications.filter((item) => !item.read).length;
}

function useNotificationActions(): NotificationActions {
  return useMemo(
    () => ({
      markRead: (id) => {
        content.markNotificationRead(id);
        return Promise.resolve({ ok: true });
      },
      markAllRead: () => {
        content.markAllNotificationsRead();
        return Promise.resolve({ ok: true });
      },
      markTaskRead: (taskRef) => {
        content.markTaskNotificationsRead(taskRef);
        return Promise.resolve({ ok: true });
      },
    }),
    [],
  );
}

export const notificationHooks: Pick<DataHooks, 'useNotifications' | 'useUnreadCount' | 'useNotificationActions'> = {
  useNotifications,
  useUnreadCount,
  useNotificationActions,
};
