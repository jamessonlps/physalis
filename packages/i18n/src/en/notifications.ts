import type { MessageTools } from '../tools.ts';

export default (t: MessageTools) => ({
  title: 'Notifications',
  unreadCount: (p: { count: number }) => `${t.number(p.count)} unread`,
  allRead: 'All read',
  markAllRead: 'Mark all as read',
  markRead: 'Mark as read',
  unreadLabel: 'Unread',
  listLabel: 'Fired reminders',
  sentAt: (p: { when: string }) => `Reminder sent ${p.when}`,
  recoveredSameDay: (p: { time: string }) => `Recovered: was due at ${p.time}`,
  recoveredOtherDay: (p: { date: string }) => `Recovered: was due ${p.date}`,
  recoveredTitle: (p: { count: number }) =>
    `${t.number(p.count)} ${t.plural(p.count, { one: 'reminder was recovered', other: 'reminders were recovered' })} after the laptop woke up`,
  recoveredBody: (p: { count: number }) =>
    t.plural(p.count, {
      one: 'The laptop was suspended when it was due to alert. Nothing was lost: the alert went out when Physalis came back, and the original time shows on each item.',
      other:
        'The laptop was suspended when they were due to alert. Nothing was lost: the alerts went out when Physalis came back, and the original time shows on each item.',
    }),
  loading: 'Loading notifications',
  errorTitle: "Notifications didn't load",
  errorDescription: 'Nothing was changed, and your reminders are still scheduled. Try again.',
  emptyTitle: 'No notifications',
  emptyDescription: 'Reminders you create on tasks show up here when they fire.',
  loadMore: 'Load more notifications',
  loadMoreErrorTitle: "The next notifications didn't load",
  loadMoreErrorDescription: 'The ones already here are still valid. Nothing was changed.',
  markFailedTitle: "Couldn't mark the notification as read",
  markAllFailedTitle: "Couldn't mark the notifications as read",
  notificationGone: 'This notification no longer exists.',
  workspaceGone: 'The workspace no longer exists.',
});
