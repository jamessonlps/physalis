import { UnreadCountOutput, MarkNotificationsReadResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchUnreadCount(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<number> {
  const output = await client.read({ path: workspacePath(workspaceId, 'notifications', 'unread-count'), schema: UnreadCountOutput, ...withSignal(signal) });
  return output.unread;
}

export async function markNotificationRead(client: ApiClient, workspaceId: string, notificationId: string): Promise<number> {
  const result = await client.write({ method: 'POST', path: workspacePath(workspaceId, 'notifications', notificationId, 'read'), schema: MarkNotificationsReadResponse });
  return result.marked;
}

export async function markAllNotificationsRead(client: ApiClient, workspaceId: string): Promise<number> {
  const result = await client.write({ method: 'POST', path: workspacePath(workspaceId, 'notifications', 'read-all'), schema: MarkNotificationsReadResponse });
  return result.marked;
}

export async function markTaskNotificationsRead(client: ApiClient, workspaceId: string, taskRef: string): Promise<number> {
  const result = await client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'tasks', taskRef, 'notifications', 'read'),
    schema: MarkNotificationsReadResponse,
  });
  return result.marked;
}
