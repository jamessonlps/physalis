import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { GitMergeIcon, GitPullRequestClosedIcon, GitPullRequestDraftIcon, GitPullRequestIcon, XIcon, type LucideIcon } from 'lucide-react';

import { Button } from '#components/button';
import { AppLink } from '#components/link';
import type { PullRequestState, TaskPullRequestRow } from '#lib/domain';
import {
  PULL_REQUEST_STATE_COLOR,
  PULL_REQUEST_STATE_LABEL,
  pullRequestLabel,
  pullRequestMeta,
  pullRequestSyncNotice,
  pullRequestTitle,
  unlinkPullRequestLabel,
} from '#lib/pull-requests';
import { focusRing } from '#lib/styles';

import { CategoryBadge } from './category-badge';

export const PULL_REQUEST_STATE_ICON: Record<PullRequestState, LucideIcon> = {
  draft: GitPullRequestDraftIcon,
  open: GitPullRequestIcon,
  merged: GitMergeIcon,
  closed: GitPullRequestClosedIcon,
};

const NOTICE_TONE = { muted: 'text-muted-foreground', warning: 'text-foreground', error: 'text-destructive' } as const;

function PullRequestStateBadge({ state }: { state: PullRequestState }) {
  const Icon = PULL_REQUEST_STATE_ICON[state];
  return (
    <CategoryBadge color={PULL_REQUEST_STATE_COLOR[state]} data-state={state} className="gap-1 [&>span]:inline-flex [&>span]:items-center [&>span]:gap-1">
      <Icon aria-hidden className="size-3" />
      {PULL_REQUEST_STATE_LABEL[state]}
    </CategoryBadge>
  );
}

interface PullRequestListProps {
  items: TaskPullRequestRow[];
  /** Now (ISO), for "read 5 min ago". */
  now: string;
  /** Unlinks a pull request (its id and its short name); without it the rows have no button. */
  onUnlink?: ((id: string, label: string) => void) | undefined;
  className?: string;
}

function Row({ item, now, onUnlink }: { item: TaskPullRequestRow; now: string; onUnlink: PullRequestListProps['onUnlink'] }) {
  const notice = pullRequestSyncNotice(item.sync);
  const title = pullRequestTitle(item);
  const meta = pullRequestMeta(item, now);
  return (
    <li data-slot="pull-request" data-state={item.state ?? 'unknown'} data-sync={item.sync} className="flex min-h-11 items-start gap-2 border-b border-border py-2">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          {item.state === null ? null : <PullRequestStateBadge state={item.state} />}
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`${title} ${m.github.opensInNewTab}`}
            className={cn('min-w-0 truncate rounded-xs text-base hover:underline', focusRing)}
          >
            {title}
          </a>
        </span>
        {meta === '' ? null : <span className="truncate font-mono text-xs text-muted-foreground">{meta}</span>}
        {notice === null ? null : (
          <span data-slot="pull-request-notice" data-tone={notice.tone} className={cn('text-xs', NOTICE_TONE[notice.tone])}>
            {notice.text}
            {notice.action === null ? null : (
              <>
                {' '}
                <AppLink to={{ kind: 'settings', section: 'github' }} className={cn('rounded-xs font-semibold underline', focusRing)}>
                  {notice.action}
                </AppLink>
              </>
            )}
          </span>
        )}
      </span>
      {onUnlink ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={unlinkPullRequestLabel(item)}
          className="shrink-0 text-muted-foreground"
          onClick={() => {
            onUnlink(item.id, pullRequestLabel(item));
          }}
        >
          <XIcon />
        </Button>
      ) : null}
    </li>
  );
}

function PullRequestList({ items, now, onUnlink, className }: PullRequestListProps) {
  return (
    <ul data-slot="pull-request-list" className={cn('flex flex-col border-t border-border', className)}>
      {items.map((item) => (
        <Row key={item.id} item={item} now={now} onUnlink={onUnlink} />
      ))}
    </ul>
  );
}

export { PullRequestList, PullRequestStateBadge, type PullRequestListProps };
