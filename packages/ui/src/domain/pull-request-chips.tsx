import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { GitPullRequestIcon, TriangleAlertIcon } from 'lucide-react';
import type { RefObject } from 'react';

import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import type { CategoryColor, PullRequestState, TaskPullRequestRow } from '#lib/domain';
import {
  PULL_REQUEST_CHIPS_MAX,
  PULL_REQUEST_STATE_COLOR,
  morePullRequestsLabel,
  pullRequestChipAlert,
  pullRequestChipLabel,
  pullRequestChipText,
  pullRequestMeta,
  pullRequestNumberLabel,
  pullRequestSyncNotice,
  pullRequestTitle,
  splitPullRequestChips,
} from '#lib/pull-requests';
import { focusRing } from '#lib/styles';

import { PULL_REQUEST_STATE_ICON } from './pull-request-list';

const ICON_COLOR_CLASS: Record<CategoryColor, string> = {
  gray: 'text-category-gray-foreground',
  brown: 'text-category-brown-foreground',
  orange: 'text-category-orange-foreground',
  yellow: 'text-category-yellow-foreground',
  green: 'text-category-green-foreground',
  teal: 'text-category-teal-foreground',
  blue: 'text-category-blue-foreground',
  purple: 'text-category-purple-foreground',
  pink: 'text-category-pink-foreground',
  red: 'text-category-red-foreground',
};

const ALERT_CLASS = { warning: 'text-warning', error: 'text-destructive' } as const;

function StateIcon({ state }: { state: PullRequestState | null }) {
  if (state === null) return <GitPullRequestIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  const Icon = PULL_REQUEST_STATE_ICON[state];
  return <Icon aria-hidden className={cn('size-3.5 shrink-0', ICON_COLOR_CLASS[PULL_REQUEST_STATE_COLOR[state]])} />;
}

function PullRequestChip({ item, now }: { item: TaskPullRequestRow; now: string }) {
  const notice = pullRequestSyncNotice(item.sync);
  const alert = pullRequestChipAlert(item.sync);
  const meta = pullRequestMeta(item, now);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={pullRequestChipLabel(item)}
          data-slot="pull-request-chip"
          data-state={item.state ?? 'unknown'}
          data-sync={item.sync}
          className={cn(
            'inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-sm border border-border bg-card px-1.5 text-xs transition-colors duration-fast hover:bg-accent',
            focusRing,
          )}
        >
          <StateIcon state={item.state} />
          <span className="font-mono text-muted-foreground tabular-nums">{pullRequestNumberLabel(item)}</span>
          <span className="max-w-48 min-w-0 truncate">{pullRequestChipText(item)}</span>
          {alert === null ? null : <TriangleAlertIcon aria-hidden data-slot="pull-request-chip-alert" data-tone={alert} className={cn('size-3 shrink-0', ALERT_CLASS[alert])} />}
        </a>
      </TooltipTrigger>
      <TooltipContent className="flex-col items-start gap-0.5">
        <span className="font-semibold">{pullRequestTitle(item)}</span>
        {meta === '' ? null : <span className="font-mono">{meta}</span>}
        {notice === null ? null : <span>{notice.text}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

interface PullRequestChipsProps {
  items: TaskPullRequestRow[];
  /** Now (ISO), for "read 5 min ago" in the tooltip. */
  now: string;
  /** How many chips appear before the "+N"; the default is three. */
  max?: number;
  /** With this function the "+N" is a button that calls it (it opens the popover). */
  onShowMore?: () => void;
  /** The "+N" button, for the focus to go back to it. */
  moreRef?: RefObject<HTMLButtonElement | null>;
  className?: string;
}

function PullRequestChips({ items, now, max = PULL_REQUEST_CHIPS_MAX, onShowMore, moreRef, className }: PullRequestChipsProps) {
  if (items.length === 0) return null;
  const { shown, hidden } = splitPullRequestChips(items, max);
  const more =
    hidden.length === 0 ? null : onShowMore ? (
      <button
        ref={moreRef}
        type="button"
        aria-label={morePullRequestsLabel(hidden.length)}
        data-slot="pull-request-more"
        onClick={onShowMore}
        className={cn(
          'h-6 min-w-6 cursor-pointer rounded-sm px-1 text-xs font-semibold text-muted-foreground tabular-nums transition-colors duration-fast hover:bg-accent hover:text-accent-foreground',
          focusRing,
        )}
      >
        +{hidden.length}
      </button>
    ) : (
      <span data-slot="pull-request-more" className="text-xs font-semibold text-muted-foreground tabular-nums">
        +{hidden.length}
        <span className="sr-only"> {m.github.hiddenList({ titles: hidden.map(pullRequestTitle).join(', ') })}</span>
      </span>
    );
  return (
    <span data-slot="pull-request-chips" className={cn('flex min-w-0 flex-wrap items-center gap-1', className)}>
      {shown.map((item) => (
        <PullRequestChip key={item.id} item={item} now={now} />
      ))}
      {more}
    </span>
  );
}

export { PullRequestChips, type PullRequestChipsProps };
