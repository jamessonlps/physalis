import { useEffect, useRef } from 'react';

import { shouldMarkTaskRead } from '../../api/workflows/notifications';
import { useAppMutations, useNotificationActions, useUnreadCount, type TaskView } from '../../data/hooks';

export function useMarkTaskRead(taskRef: string, found: boolean) {
  const unread = useUnreadCount();
  const notificationActions = useNotificationActions();
  const lastMarked = useRef<string | null>(null);
  const { markTaskRead } = notificationActions;
  useEffect(() => {
    if (!found || !shouldMarkTaskRead(unread, taskRef, lastMarked.current)) return;
    lastMarked.current = taskRef;
    void markTaskRead(taskRef);
  }, [found, unread, taskRef, markTaskRead]);
}

export function useTaskRecents(view: TaskView | null, taskRef: string, gone: boolean) {
  const { pushRecent, forgetRecent } = useAppMutations();
  const recentRef = view?.detail.ref;
  const recentTitle = view?.detail.title;
  const recentStatus = view?.detail.status;
  const recentPath = view?.path;
  useEffect(() => {
    if (recentRef === undefined || recentTitle === undefined || recentStatus === undefined || recentPath === undefined) return;
    pushRecent({ kind: 'task', ref: recentRef, title: recentTitle, status: recentStatus, location: recentPath.map((segment) => segment.name).join(' › ') });
  }, [recentRef, recentTitle, recentStatus, recentPath, pushRecent]);
  useEffect(() => {
    if (gone) forgetRecent(taskRef);
  }, [gone, taskRef, forgetRecent]);
}
