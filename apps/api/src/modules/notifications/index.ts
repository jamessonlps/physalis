import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import { listRemindersRoute, listRemindersHandler, createReminderRoute, createReminderHandler, deleteReminderRoute, deleteReminderHandler, retryReminderRoute, retryReminderHandler } from './reminders.ts';
import { listNotificationsRoute, listNotificationsHandler, unreadCountRoute, unreadCountHandler, markAllNotificationsReadRoute, markAllNotificationsReadHandler, markNotificationReadRoute, markNotificationReadHandler, markTaskNotificationsReadRoute, markTaskNotificationsReadHandler } from './notifications.ts';

export function registerNotificationsModule(app: AppOpenApi, deps: AppDeps): void {
  const session = sessionMiddleware(deps);
  app.openapi({ ...listRemindersRoute, middleware: session }, listRemindersHandler(deps));
  app.openapi({ ...createReminderRoute, middleware: session }, createReminderHandler(deps));
  app.openapi({ ...deleteReminderRoute, middleware: session }, deleteReminderHandler(deps));
  app.openapi({ ...retryReminderRoute, middleware: session }, retryReminderHandler(deps));
  app.openapi({ ...listNotificationsRoute, middleware: session }, listNotificationsHandler(deps));
  app.openapi({ ...unreadCountRoute, middleware: session }, unreadCountHandler(deps));
  app.openapi({ ...markAllNotificationsReadRoute, middleware: session }, markAllNotificationsReadHandler(deps));
  app.openapi({ ...markNotificationReadRoute, middleware: session }, markNotificationReadHandler(deps));
  app.openapi({ ...markTaskNotificationsReadRoute, middleware: session }, markTaskNotificationsReadHandler(deps));
}
