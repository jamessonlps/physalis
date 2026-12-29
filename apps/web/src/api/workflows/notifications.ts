import type { NotificationItem } from '@physalis/ui';
import { ListNotificationsOutput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';
import { toNotificationItem } from '../mappers/notifications';

export interface NotificationsPage {
  readonly items: NotificationItem[];
  readonly nextCursor: string | null;
}

export const NOTIFICATIONS_PAGE_SIZE = 20;

export const NOTIFICATIONS_POLL_MS = 60_000;

export const UNREAD_COUNT_POLL = {
  refetchInterval: NOTIFICATIONS_POLL_MS,
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: true,
  meta: { routeOnError: false },
} as const;

export const NOTIFICATIONS_LIST_POLL = {
  refetchInterval: NOTIFICATIONS_POLL_MS,
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: true,
} as const;

export async function fetchNotificationsPage(client: ApiClient, workspaceId: string, cursor: string | null, signal?: AbortSignal): Promise<NotificationsPage> {
  const page = await client.read({
    path: workspacePath(workspaceId, 'notifications'),
    query: { limit: NOTIFICATIONS_PAGE_SIZE, cursor },
    schema: ListNotificationsOutput,
    ...withSignal(signal),
  });
  return { items: page.items.map(toNotificationItem), nextCursor: page.nextCursor };
}

export function shouldMarkTaskRead(unread: number, taskRef: string, lastMarkedRef: string | null): boolean {
  return unread > 0 && taskRef !== lastMarkedRef;
}
