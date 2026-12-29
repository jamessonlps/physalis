import type { Notification as ApiNotification } from '@physalis/contracts';
import type { NotificationItem } from '@physalis/ui';

export function toNotificationItem(notification: ApiNotification): NotificationItem {
  return {
    id: notification.id,
    taskRef: notification.taskRef,
    taskTitle: notification.taskTitle,
    fireAt: notification.fireAt,
    sentAt: notification.sentAt,
    recovered: notification.recovered,
    read: notification.readAt !== null,
  };
}
