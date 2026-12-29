import { m } from '@physalis/i18n';
import { NotificationsScreen, toast } from '@physalis/ui';
import { createFileRoute, useNavigate } from '@tanstack/react-router';

import { failureDescription } from '../../containers/use-task-actions';
import { screenStateOf, useClock, useNotificationActions, useNotifications, useRetry, useUnreadCount } from '../../data/hooks';

export const Route = createFileRoute('/_app/notifications')({ component: NotificationsRoute });

function NotificationsRoute() {
  const notifications = useNotifications();
  const unread = useUnreadCount();
  const { now } = useClock();
  const actions = useNotificationActions();
  const navigate = useNavigate();
  const retry = useRetry();
  const more = notifications.data?.more;

  return (
    <NotificationsScreen
      state={screenStateOf(notifications)}
      notifications={notifications.data?.items ?? []}
      now={now}
      {...(more ? { unread, hasMore: more.hasMore, loadingMore: more.loading, loadMoreError: more.failed, onLoadMore: more.load } : {})}
      onMarkRead={(id) => {
        void actions.markRead(id).then((outcome) => {
          if (!outcome.ok) {
            toast.error(m.notifications.markFailedTitle, {
              description: outcome.reason === 'not-found' ? m.notifications.notificationGone : failureDescription(outcome.traceId),
            });
          }
        });
      }}
      onMarkAllRead={() => {
        void actions.markAllRead().then((outcome) => {
          if (!outcome.ok) {
            toast.error(m.notifications.markAllFailedTitle, {
              description: outcome.reason === 'not-found' ? m.notifications.workspaceGone : failureDescription(outcome.traceId),
            });
          }
        });
      }}
      onOpenTask={(ref) => {
        void actions.markTaskRead(ref);
        void navigate({ to: '/tasks/$ref', params: { ref } });
      }}
      onRetry={retry}
    />
  );
}
