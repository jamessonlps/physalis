import { skipToken, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { fetchUnreadCount, markAllNotificationsRead, markNotificationRead, markTaskNotificationsRead } from '../../api/endpoints/notifications';
import { fetchNotificationsPage, NOTIFICATIONS_LIST_POLL, UNREAD_COUNT_POLL } from '../../api/workflows/notifications';
import { keysAffectedByNotificationRead, queryKeys } from '../../api/query-keys/index';
import type { DataHooks, NotificationActions, NotificationsData, QueryResult, WriteResult } from '../hook-types';
import { api } from '../source';
import { failureOf, FIRST_PAGE, PENDING, requireWorkspace, success, useActiveWorkspaceId } from './shared';

export const notificationHooks: Pick<DataHooks, 'useNotifications' | 'useUnreadCount' | 'useNotificationActions'> = {
  useNotifications: () => {
    const workspaceId = useActiveWorkspaceId();
    const found = useInfiniteQuery({
      queryKey: queryKeys.notificationPages(workspaceId ?? ''),
      queryFn: workspaceId === null ? skipToken : ({ pageParam, signal }) => fetchNotificationsPage(api, workspaceId, pageParam, signal),
      initialPageParam: FIRST_PAGE,
      getNextPageParam: (last) => last.nextCursor,
      ...NOTIFICATIONS_LIST_POLL,
    });
    const { fetchNextPage } = found;
    const load = useCallback(() => {
      void fetchNextPage();
    }, [fetchNextPage]);
    const data = useMemo((): NotificationsData | null => {
      if (!found.data) return null;
      return {
        items: found.data.pages.flatMap((page) => page.items),
        more: { hasMore: found.hasNextPage, loading: found.isFetchingNextPage, failed: found.isFetchNextPageError, load },
      };
    }, [found.data, found.hasNextPage, found.isFetchingNextPage, found.isFetchNextPageError, load]);
    return useMemo((): QueryResult<NotificationsData> => {
      if (data !== null) return success(data);
      return found.status === 'error' ? { status: 'error', data: undefined, error: found.error } : PENDING;
    }, [data, found.status, found.error]);
  },
  useUnreadCount: () => {
    const workspaceId = useActiveWorkspaceId();
    const query = useQuery({
      queryKey: queryKeys.unreadCount(workspaceId ?? ''),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchUnreadCount(api, workspaceId, signal),
      ...UNREAD_COUNT_POLL,
    });
    return query.data ?? 0;
  },
  useNotificationActions: () => {
    const workspaceId = useActiveWorkspaceId();
    const queryClient = useQueryClient();
    const invalidate = useCallback(async () => {
      if (workspaceId === null) return;
      await Promise.all(keysAffectedByNotificationRead(workspaceId).map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    }, [queryClient, workspaceId]);
    const { mutateAsync: markRead } = useMutation({
      mutationFn: (id: string) => markNotificationRead(api, requireWorkspace(workspaceId), id),
      onSettled: invalidate,
    });
    const { mutateAsync: markAllRead } = useMutation({
      mutationFn: () => markAllNotificationsRead(api, requireWorkspace(workspaceId)),
      onSettled: invalidate,
    });
    const { mutateAsync: markTaskRead } = useMutation({
      mutationFn: (taskRef: string) => markTaskNotificationsRead(api, requireWorkspace(workspaceId), taskRef),
      onSuccess: (marked) => (marked > 0 ? invalidate() : undefined),
    });
    return useMemo(() => {
      const run = async (write: () => Promise<unknown>): Promise<WriteResult> => {
        try {
          await write();
          return { ok: true };
        } catch (error) {
          return failureOf(error);
        }
      };
      const actions: NotificationActions = {
        markRead: (id) => run(() => markRead(id)),
        markAllRead: () => run(() => markAllRead()),
        markTaskRead: (taskRef) => run(() => markTaskRead(taskRef)),
      };
      return actions;
    }, [markRead, markAllRead, markTaskRead]);
  },
};
