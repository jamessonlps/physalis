import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CheckCheckIcon, LaptopMinimalIcon } from 'lucide-react';

import { Button } from '#components/button';
import { Skeleton } from '#components/skeleton';
import { EmptyState } from '#domain/empty-state';
import { RefChip } from '#domain/ref-chip';
import type { NotificationItem, ScreenState } from '#lib/domain';
import { formatDateTime, formatRelativeTime, formatTime } from '#lib/format';
import { focusRing } from '#lib/styles';
import { Callout } from '#patterns/callout';
import { Page } from '#patterns/page';
import { PageHeader } from '#patterns/page-header';

export interface NotificationsScreenProps {
  state: ScreenState;
  /** Reminders that fired; the screen sorts them from the most recent to the oldest. */
  notifications: NotificationItem[];
  /** Now (ISO 8601), for "5 min ago". */
  now: string;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onOpenTask: (ref: string) => void;
  onRetry?: () => void;
  /** How many unread notifications there are in total (the server count); without this prop, the count of the loaded rows applies. */
  unread?: number;
  /** There are more notifications beyond the ones shown (the list is paginated on the server): "Load more" appears. */
  hasMore?: boolean;
  /** Next page in progress. */
  loadingMore?: boolean;
  /** The next page did not load; the ones already here remain valid. */
  loadMoreError?: boolean;
  onLoadMore?: () => void;
}

function sameDay(a: string, b: string): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

function NotificationRow({
  item,
  now,
  onMarkRead,
  onOpenTask,
}: {
  item: NotificationItem;
  now: string;
  onMarkRead: () => void;
  onOpenTask: () => void;
}) {
  return (
    <li
      data-read={item.read || undefined}
      className="flex items-start gap-3 border-b border-border py-3 pl-1 sm:items-center"
    >
      <span
        aria-hidden={item.read}
        className={cn('mt-2 size-2 shrink-0 rounded-full sm:mt-0', item.read ? 'bg-transparent' : 'bg-primary')}
      >
        {item.read ? null : <span className="sr-only">{m.notifications.unreadLabel}</span>}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <RefChip code={item.taskRef} />
          <button
            type="button"
            onClick={onOpenTask}
            className={cn(
              'min-w-0 cursor-pointer rounded-xs text-left text-base break-words hover:underline hover:decoration-border hover:underline-offset-4',
              item.read ? 'text-muted-foreground' : 'font-semibold text-foreground',
              focusRing,
            )}
          >
            {item.taskTitle}
          </button>
        </p>
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <time dateTime={item.sentAt} title={formatDateTime(item.sentAt)}>
            {m.notifications.sentAt({ when: formatRelativeTime(item.sentAt, now) })}
          </time>
          {item.recovered ? (
            <span className="inline-flex items-center gap-1 font-semibold text-foreground">
              <LaptopMinimalIcon aria-hidden className="size-3.5 text-warning" />
              {sameDay(item.fireAt, item.sentAt)
                ? m.notifications.recoveredSameDay({ time: formatTime(item.fireAt) })
                : m.notifications.recoveredOtherDay({ date: formatDateTime(item.fireAt) })}
            </span>
          ) : null}
        </p>
      </div>
      {item.read ? null : (
        <Button variant="ghost" size="sm" onClick={onMarkRead}>
          {m.notifications.markRead}
        </Button>
      )}
    </li>
  );
}

export function NotificationsScreen({
  state,
  notifications,
  now,
  onMarkRead,
  onMarkAllRead,
  onOpenTask,
  onRetry,
  unread: unreadTotal,
  hasMore = false,
  loadingMore = false,
  loadMoreError = false,
  onLoadMore,
}: NotificationsScreenProps) {
  const sorted = [...notifications].sort((a, b) => (a.sentAt < b.sentAt ? 1 : a.sentAt > b.sentAt ? -1 : 0));
  const unread = unreadTotal ?? notifications.filter((item) => !item.read).length;
  const recovered = notifications.filter((item) => item.recovered && !item.read);

  return (
    <Page
      width="content"
      busy={state === 'loading'}
      header={
        <PageHeader
          title={m.notifications.title}
          meta={state === 'ready' ? (unread === 0 ? m.notifications.allRead : m.notifications.unreadCount({ count: unread })) : undefined}
          actions={
            state === 'ready' && unread > 0 ? (
              <Button variant="outline" size="sm" onClick={onMarkAllRead}>
                <CheckCheckIcon />
                {m.notifications.markAllRead}
              </Button>
            ) : null
          }
        />
      }
    >
      {state === 'loading' ? (
        <ul className="border-t border-border" aria-busy>
          {Array.from({ length: 4 }, (_, index) => (
            <li key={index} className="flex items-center gap-3 border-b border-border py-3">
              <Skeleton className="size-2 rounded-full" />
              <div className="flex flex-1 flex-col gap-1.5">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-3.5 w-40" />
              </div>
              <Skeleton className="h-7 w-32" />
            </li>
          ))}
          <span className="sr-only">{m.notifications.loading}</span>
        </ul>
      ) : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.notifications.errorTitle}
          description={m.notifications.errorDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'ready' && sorted.length === 0 ? (
        <EmptyState
          kind="empty"
          title={m.notifications.emptyTitle}
          description={m.notifications.emptyDescription}
        />
      ) : null}

      {state === 'ready' && sorted.length > 0 ? (
        <div className="flex flex-col gap-5">
          {recovered.length > 0 ? (
            <Callout
              tone="warning"
              title={m.notifications.recoveredTitle({ count: recovered.length })}
            >
              {m.notifications.recoveredBody({ count: recovered.length })}
            </Callout>
          ) : null}
          <ul aria-label={m.notifications.listLabel} className="border-t border-border">
            {sorted.map((item) => (
              <NotificationRow
                key={item.id}
                item={item}
                now={now}
                onMarkRead={() => {
                  onMarkRead(item.id);
                }}
                onOpenTask={() => {
                  onOpenTask(item.taskRef);
                }}
              />
            ))}
          </ul>
          {hasMore || loadMoreError ? (
            <div className="flex flex-col gap-3">
              {loadMoreError ? (
                <Callout
                  tone="error"
                  title={m.notifications.loadMoreErrorTitle}
                  actions={
                    onLoadMore ? (
                      <Button size="sm" variant="outline" onClick={onLoadMore}>
                        {m.common.tryAgain}
                      </Button>
                    ) : null
                  }
                >
                  {m.notifications.loadMoreErrorDescription}
                </Callout>
              ) : (
                <div>
                  <Button variant="outline" size="sm" loading={loadingMore} onClick={onLoadMore} disabled={!onLoadMore}>
                    {loadingMore ? m.common.loading : m.notifications.loadMore}
                  </Button>
                </div>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </Page>
  );
}
