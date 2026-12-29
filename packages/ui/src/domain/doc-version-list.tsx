import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { LockIcon } from 'lucide-react';

import { Badge } from '#components/badge';
import { Button } from '#components/button';
import { Skeleton } from '#components/skeleton';
import { ActorAvatar } from '#domain/actor-avatar';
import { EmptyState } from '#domain/empty-state';
import {
  DOC_VERSION_CURRENT_BADGE,
  DOC_VERSION_LOAD_MORE_LABEL,
  DOC_VERSION_RETRY_LABEL,
  DOC_VERSIONS_EMPTY_DESCRIPTION,
  DOC_VERSIONS_EMPTY_TITLE,
  DOC_VERSIONS_ERROR_DESCRIPTION,
  DOC_VERSIONS_ERROR_TITLE,
  DOC_VERSIONS_READ_ONLY_NOTE,
  docVersionAccessibleName,
  docVersionChangesText,
  docVersionTime,
  groupVersionsByDay,
  showLoadMore,
} from '#lib/doc-versions';
import type { DocVersionEntry } from '#lib/domain';
import { focusRing } from '#lib/styles';

interface DocVersionListProps {
  state: 'loading' | 'ready' | 'error';
  entries: DocVersionEntry[];
  /** Now (ISO 8601), for the relative times and the days. */
  now: string;
  /** The reader's time zone for the days (default: the browser's). */
  timeZone?: string;
  selectedId?: string | null;
  onSelect: (id: string) => void;
  /** The server has more versions than the ones shown. */
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onRetry?: () => void;
  /** The doc cannot be edited now: the history is read-only (no restore). */
  readOnly?: boolean;
  /** Opens the Brain conversation of a version (only its author has the link). */
  onOpenConversation?: (conversationId: string) => void;
}

function ListSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-3">
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className="flex items-center gap-2.5">
          <Skeleton className="size-6 rounded-full" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
      <span className="sr-only">{m.docs.versionsLoading}</span>
    </div>
  );
}

function VersionRow({
  entry,
  now,
  selected,
  onSelect,
  onOpenConversation,
}: {
  entry: DocVersionEntry;
  now: string;
  selected: boolean;
  onSelect: (id: string) => void;
  onOpenConversation: ((conversationId: string) => void) | undefined;
}) {
  const time = docVersionTime(entry.createdAt, now);
  const [first] = entry.authors;
  const conversationId = entry.conversationId;
  return (
    <li data-slot="doc-version" data-source={entry.source} className="flex flex-col gap-1">
      <button
        type="button"
        aria-label={docVersionAccessibleName(entry)}
        aria-current={selected ? 'true' : undefined}
        onClick={() => {
          onSelect(entry.id);
        }}
        className={cn(
          'flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left transition-colors duration-fast hover:bg-accent/60',
          selected && 'bg-accent',
          focusRing,
        )}
      >
        <span className="flex w-5 shrink-0 pt-0.5">
          {first ? <ActorAvatar actor={first} size="xs" withTooltip={false} /> : <span aria-hidden className="size-5 rounded-full bg-muted" />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-sm font-medium text-foreground">{entry.label}</span>
            {entry.current ? <Badge variant="secondary">{DOC_VERSION_CURRENT_BADGE}</Badge> : null}
          </span>
          <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <time dateTime={entry.createdAt} title={time.absolute}>
              {time.relative}
            </time>
            <span aria-hidden>·</span>
            <span className="tabular-nums">{docVersionChangesText(entry.changes)}</span>
          </span>
        </span>
      </button>
      {conversationId !== null && onOpenConversation ? (
        <Button
          variant="link"
          size="xs"
          className="ml-9 w-fit text-xs"
          onClick={() => {
            onOpenConversation(conversationId);
          }}
        >
          {m.docs.versionConversation}
        </Button>
      ) : null}
    </li>
  );
}

function DocVersionList({
  state,
  entries,
  now,
  timeZone,
  selectedId = null,
  onSelect,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  onRetry,
  readOnly = false,
  onOpenConversation,
}: DocVersionListProps) {
  if (state === 'loading') return <ListSkeleton />;
  if (state === 'error') {
    return (
      <EmptyState
        kind="error"
        size="sm"
        title={DOC_VERSIONS_ERROR_TITLE}
        description={DOC_VERSIONS_ERROR_DESCRIPTION}
        action={
          onRetry ? (
            <Button variant="outline" size="sm" onClick={onRetry}>
              {DOC_VERSION_RETRY_LABEL}
            </Button>
          ) : null
        }
      />
    );
  }
  if (entries.length === 0) return <EmptyState size="sm" title={DOC_VERSIONS_EMPTY_TITLE} description={DOC_VERSIONS_EMPTY_DESCRIPTION} />;
  const days = groupVersionsByDay(entries, now, timeZone);
  return (
    <div className="flex flex-col gap-4">
      {readOnly ? (
        <p role="note" className="flex items-start gap-2 rounded-md border border-border bg-muted/50 px-2.5 py-1.5 text-sm text-muted-foreground">
          <LockIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          {DOC_VERSIONS_READ_ONLY_NOTE}
        </p>
      ) : null}
      {days.map((day) => (
        <section key={day.day} aria-label={day.label} className="flex flex-col gap-1">
          <h3 className="px-2 text-xs font-semibold text-muted-foreground">{day.label}</h3>
          <ul className="flex flex-col gap-0.5">
            {day.entries.map((entry) => (
              <VersionRow key={entry.id} entry={entry} now={now} selected={entry.id === selectedId} onSelect={onSelect} onOpenConversation={onOpenConversation} />
            ))}
          </ul>
        </section>
      ))}
      {showLoadMore({ hasMore, loadingMore }) && onLoadMore ? (
        <Button variant="outline" size="sm" className="self-center" onClick={onLoadMore}>
          {DOC_VERSION_LOAD_MORE_LABEL}
        </Button>
      ) : null}
      {loadingMore ? (
        <Button variant="outline" size="sm" className="self-center" loading disabled>
          {DOC_VERSION_LOAD_MORE_LABEL}
        </Button>
      ) : null}
    </div>
  );
}

export { DocVersionList, type DocVersionListProps };
