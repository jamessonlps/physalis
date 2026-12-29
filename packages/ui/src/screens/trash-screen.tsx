import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ArchiveIcon, ArchiveRestoreIcon, FileTextIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '#components/button';
import { ConfirmDialog } from '#components/confirm-dialog';
import { Skeleton } from '#components/skeleton';
import { ActorAvatar } from '#domain/actor-avatar';
import { EmptyState } from '#domain/empty-state';
import { RefChip } from '#domain/ref-chip';
import { StatusBadge } from '#domain/status-badge';
import type { ScreenState, TrashAction, TrashItem, TrashedDocItem, TrashedTaskItem } from '#lib/domain';
import {
  PURGE_DOC_DESCRIPTION,
  PURGE_TASK_CONFIRM_LABEL,
  PURGE_TASK_TITLE,
  TRASH_DESCRIPTION,
  TRASH_DOC_ARCHIVED_TEXT,
  TRASH_EMPTY_DESCRIPTION,
  TRASH_EMPTY_TITLE,
  isTrashExpiringSoon,
  purgeTaskDescription,
  trashCountdownText,
  trashItemKey,
  trashedByText,
} from '#lib/trash';
import { Page } from '#patterns/page';
import { PageHeader } from '#patterns/page-header';

export interface TrashScreenProps {
  state: ScreenState;
  /** Tasks and docs deleted less than 30 days ago; the screen shows them together, from the most recent deletion to the oldest. */
  items: TrashItem[];
  /**
   * Restores the item: the task (and the subtasks deleted with it) to its source list, the doc to its place (archived, if it
   * was). The container shows the toast with the result.
   */
  onRestore: (item: TrashItem) => void;
  /** Deletes the item for good, after the confirmation the screen opens. There is no way back. */
  onPurge: (item: TrashItem) => void;
  /** Rows with an action in progress, by key (the task id or the doc ref, `trashItemKey`): only that row shows loading and is locked. */
  pending?: Record<string, TrashAction>;
  /** A row's failure, by key, such as "The source list no longer exists."; the other rows stay free. */
  errors?: Record<string, string>;
  onRetry?: () => void;
}

function Countdown({ daysLeft }: { daysLeft: number }) {
  return (
    <p data-expiring={isTrashExpiringSoon(daysLeft) || undefined} className="text-xs font-medium text-muted-foreground data-[expiring]:text-priority-urgent">
      {trashCountdownText(daysLeft)}
    </p>
  );
}

function RowActions({
  itemRef,
  action,
  errorId,
  hasError,
  onRestore,
  onPurge,
}: {
  itemRef: string;
  action: TrashAction | undefined;
  errorId: string;
  hasError: boolean;
  onRestore: () => void;
  onPurge: () => void;
}) {
  const busy = action !== undefined;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        loading={action === 'restore'}
        disabled={busy && action !== 'restore'}
        aria-label={m.trash.restoreAria({ ref: itemRef })}
        aria-describedby={hasError ? errorId : undefined}
        onClick={onRestore}
      >
        <ArchiveRestoreIcon />
        {m.trash.restore}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        loading={action === 'purge'}
        disabled={busy && action !== 'purge'}
        aria-label={m.trash.deleteForGoodAria({ ref: itemRef })}
        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
        onClick={onPurge}
      >
        <Trash2Icon />
        {m.trash.deleteForGood}
      </Button>
    </div>
  );
}

const titleStyle = 'min-w-0 text-base font-semibold break-words text-muted-foreground line-through decoration-muted-foreground/40';

function TaskRowBody({ item }: { item: TrashedTaskItem }) {
  const { task, location } = item.located;
  return (
    <>
      <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <RefChip code={task.ref} />
          <span className={titleStyle}>{task.title}</span>
        </p>
        <p className="truncate text-xs text-muted-foreground">{location}</p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <ActorAvatar actor={item.deletedBy} size="xs" withTooltip={false} />
          <span>{trashedByText(item.deletedBy, item.deletedAt)}</span>
          {item.subtaskCount > 0 ? <span>{m.trash.withSubtasks({ count: item.subtaskCount })}</span> : null}
        </p>
        <Countdown daysLeft={item.daysLeft} />
      </div>
      <StatusBadge status={task.status} variant="inline" className="shrink-0 text-muted-foreground" />
    </>
  );
}

function DocRowBody({ item }: { item: TrashedDocItem }) {
  return (
    <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <RefChip code={item.id} />
        <span className={titleStyle}>{item.title}</span>
      </p>
      <p className="truncate text-xs text-muted-foreground">{item.location}</p>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        <ActorAvatar actor={item.deletedBy} size="xs" withTooltip={false} />
        <span>{trashedByText(item.deletedBy, item.deletedAt, 'doc')}</span>
        {item.archived ? (
          <span className="inline-flex items-center gap-1">
            {m.trash.separator} <ArchiveIcon aria-hidden className="size-3.5" />
            {TRASH_DOC_ARCHIVED_TEXT}
          </span>
        ) : null}
      </p>
      <Countdown daysLeft={item.daysLeft} />
    </div>
  );
}

function TrashRow({
  item,
  action,
  error,
  onRestore,
  onPurge,
}: {
  item: TrashItem;
  action: TrashAction | undefined;
  error: string | undefined;
  onRestore: () => void;
  onPurge: () => void;
}) {
  const key = trashItemKey(item);
  const itemRef = item.kind === 'task' ? item.located.task.ref : item.id;
  const errorId = `trash-error-${key}`;
  return (
    <li data-slot="trash-row" data-kind={item.kind} className="flex flex-col gap-2 border-b border-border py-3 pl-1">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {item.kind === 'task' ? <TaskRowBody item={item} /> : <DocRowBody item={item} />}
        <RowActions itemRef={itemRef} action={action} errorId={errorId} hasError={error !== undefined} onRestore={onRestore} onPurge={onPurge} />
      </div>
      {error ? (
        <p id={errorId} role="alert" className={cn('text-sm text-destructive')}>
          {error}
        </p>
      ) : null}
    </li>
  );
}

function LoadingRows() {
  return (
    <ul className="border-t border-border" aria-busy>
      {Array.from({ length: 5 }, (_, index) => (
        <li key={index} className="flex items-center gap-4 border-b border-border py-3">
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3.5 w-1/2" />
            <Skeleton className="h-3.5 w-1/3" />
          </div>
          <Skeleton className="h-7 w-24" />
          <Skeleton className="h-7 w-44" />
        </li>
      ))}
      <span className="sr-only">{m.trash.loadingLabel}</span>
    </ul>
  );
}

export function TrashScreen({ state, items, onRestore, onPurge, pending = {}, errors = {}, onRetry }: TrashScreenProps) {
  const [purging, setPurging] = useState<TrashItem | null>(null);
  const sorted = [...items].sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : 0));

  return (
    <Page
      width="content"
      busy={state === 'loading'}
      header={
        <PageHeader
          title={m.trash.title}
          meta={state === 'ready' && items.length > 0 ? m.trash.itemCount({ count: items.length }) : undefined}
          description={TRASH_DESCRIPTION}
        />
      }
    >
      {state === 'loading' ? <LoadingRows /> : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.trash.errorTitle}
          description={m.trash.errorDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'ready' && items.length === 0 ? (
        <EmptyState
          kind="done"
          title={TRASH_EMPTY_TITLE}
          description={TRASH_EMPTY_DESCRIPTION}
        />
      ) : null}

      {state === 'ready' && sorted.length > 0 ? (
        <ul className="border-t border-border">
          {sorted.map((item) => (
            <TrashRow
              key={trashItemKey(item)}
              item={item}
              action={pending[trashItemKey(item)]}
              error={errors[trashItemKey(item)]}
              onRestore={() => {
                onRestore(item);
              }}
              onPurge={() => {
                setPurging(item);
              }}
            />
          ))}
        </ul>
      ) : null}

      <ConfirmDialog
        open={purging !== null}
        onOpenChange={(open) => {
          if (!open) setPurging(null);
        }}
        title={PURGE_TASK_TITLE}
        description={purging?.kind === 'doc' ? PURGE_DOC_DESCRIPTION : purgeTaskDescription(purging?.subtaskCount ?? 0)}
        confirmLabel={PURGE_TASK_CONFIRM_LABEL}
        onConfirm={() => {
          if (purging) onPurge(purging);
          setPurging(null);
        }}
      />
    </Page>
  );
}
