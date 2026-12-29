import { m } from '@physalis/i18n';
import { ArchiveRestoreIcon, SearchIcon, XIcon } from 'lucide-react';

import { Button } from '#components/button';
import { Input } from '#components/input';
import { Skeleton } from '#components/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/tabs';
import { ActorAvatar } from '#domain/actor-avatar';
import { EmptyState } from '#domain/empty-state';
import { HighlightedText } from '#domain/highlighted-text';
import { RefChip } from '#domain/ref-chip';
import { StatusBadge } from '#domain/status-badge';
import type { ArchivedDocItem, ArchivedItem, ScreenState } from '#lib/domain';
import { formatDateTime, lowerCase } from '#lib/format';
import { Callout } from '#patterns/callout';
import { Page } from '#patterns/page';
import { PageHeader } from '#patterns/page-header';
import { RichMessage } from '#components/rich-message';

export type ArchivedTab = 'tasks' | 'docs';

export interface ArchivedDocsPanel {
  state: ScreenState;
  items: ArchivedDocItem[];
  total: number;
  onRestore: (ref: string) => void;
  /** Ref being restored right now. */
  restoringRef?: string | null;
  onRetry?: () => void;
  hasMore?: boolean;
  /** Next page in progress. */
  loadingMore?: boolean;
  /** The next page did not load; the ones already here remain valid. */
  loadMoreError?: boolean;
  onLoadMore?: () => void;
}

export interface ArchivedScreenProps {
  state: ScreenState;
  /** Archived tasks, already filtered by the search; the screen shows from the most recent archiving to the oldest. */
  items: ArchivedItem[];
  /** How many tasks exist archived, without the search, to tell "nothing archived" apart from "nothing found". */
  total: number;
  query: string;
  onQueryChange: (query: string) => void;
  /** Restores the task (and the subtasks archived with it). */
  onRestore: (ref: string) => void;
  /** Ref being restored right now. */
  restoringRef?: string | null;
  onRetry?: () => void;
  /** There are more archived ones beyond the ones shown (the list is paginated on the server): "Load more archived tasks" appears. */
  hasMore?: boolean;
  /** Next page in progress. */
  loadingMore?: boolean;
  /** The next page did not load; the ones already here remain valid. */
  loadMoreError?: boolean;
  onLoadMore?: () => void;
  /**
   * With `docs`, the screen gains the "Tasks" and "Docs" tabs; without it, it keeps only the tasks. The search is a
   * single one and applies to the open tab.
   */
  docs?: ArchivedDocsPanel;
  /** The open tab (default: "Tasks"). Only applies with `docs`. */
  tab?: ArchivedTab;
  onTabChange?: (tab: ArchivedTab) => void;
}

function isArchivedTab(value: string): value is ArchivedTab {
  return value === 'tasks' || value === 'docs';
}

function highlightParts(text: string, query: string) {
  const term = query.trim();
  if (term === '') return [{ text, match: false }];
  const index = lowerCase(text).indexOf(lowerCase(term));
  if (index < 0) return [{ text, match: false }];
  return [
    { text: text.slice(0, index), match: false },
    { text: text.slice(index, index + term.length), match: true },
    { text: text.slice(index + term.length), match: false },
  ].filter((part) => part.text !== '');
}

function ArchivedRow({
  item,
  query,
  restoring,
  onRestore,
}: {
  item: ArchivedItem;
  query: string;
  restoring: boolean;
  onRestore: () => void;
}) {
  const { task, location } = item.located;
  return (
    <li data-slot="archived-row" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-3 pl-1">
      <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <RefChip code={task.ref} />
          <span className="min-w-0 text-base font-semibold break-words text-muted-foreground line-through decoration-muted-foreground/40">
            <HighlightedText parts={highlightParts(task.title, query)} />
          </span>
        </p>
        <p className="truncate text-xs text-muted-foreground">{location}</p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <ActorAvatar actor={item.archivedBy} size="xs" withTooltip={false} />
          <span>
            <RichMessage
              text={m.trash.archivedTaskBy}
              marks={{
                when: () => <time dateTime={item.archivedAt}>{formatDateTime(item.archivedAt)}</time>,
                who: () => (item.archivedBy.isCurrentUser ? m.trash.youLower : item.archivedBy.name),
              }}
            />
          </span>
          {item.subtaskCount > 0 ? <span>{m.trash.withSubtasks({ count: item.subtaskCount })}</span> : null}
        </p>
      </div>
      <StatusBadge status={task.status} variant="inline" className="shrink-0 text-muted-foreground" />
      <Button
        variant="outline"
        size="sm"
        loading={restoring}
        aria-label={m.trash.restoreAria({ ref: task.ref })}
        onClick={onRestore}
      >
        <ArchiveRestoreIcon />
        {m.trash.restore}
      </Button>
    </li>
  );
}

function ArchivedDocRow({
  item,
  query,
  restoring,
  onRestore,
}: {
  item: ArchivedDocItem;
  query: string;
  restoring: boolean;
  onRestore: () => void;
}) {
  const location = item.location.map((segment) => segment.name).join(' › ');
  return (
    <li data-slot="archived-doc-row" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-3 pl-1">
      <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <RefChip code={item.id} />
          <span className="min-w-0 text-base font-semibold break-words text-muted-foreground line-through decoration-muted-foreground/40">
            <HighlightedText parts={highlightParts(item.title, query)} />
          </span>
        </p>
        <p className="truncate text-xs text-muted-foreground">{location === '' ? m.trash.archivedLocationUnknown : location}</p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <ActorAvatar actor={item.archivedBy} size="xs" withTooltip={false} />
          <span>
            <RichMessage
              text={m.trash.archivedDocBy}
              marks={{
                when: () => <time dateTime={item.archivedAt}>{formatDateTime(item.archivedAt)}</time>,
                who: () => (item.archivedBy.isCurrentUser ? m.trash.youLower : item.archivedBy.name),
              }}
            />
          </span>
        </p>
      </div>
      <Button variant="outline" size="sm" loading={restoring} aria-label={m.trash.restoreAria({ ref: item.id })} onClick={onRestore}>
        <ArchiveRestoreIcon />
        {m.trash.restore}
      </Button>
    </li>
  );
}

function LoadingRows({ label }: { label: string }) {
  return (
    <ul className="border-t border-border" aria-busy>
      {Array.from({ length: 5 }, (_, index) => (
        <li key={index} className="flex items-center gap-4 border-b border-border py-3">
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3.5 w-1/2" />
          </div>
          <Skeleton className="h-7 w-24" />
        </li>
      ))}
      <span className="sr-only">{label}</span>
    </ul>
  );
}

function TabCount({ state, total }: { state: ScreenState; total: number }) {
  if (state !== 'ready') return null;
  return <span className="text-xs font-medium text-muted-foreground tabular-nums">{total}</span>;
}

function DocsBody({ docs, query, onQueryChange }: { docs: ArchivedDocsPanel; query: string; onQueryChange: (query: string) => void }) {
  const { state, items, total, onRestore, restoringRef = null, onRetry, hasMore = false, loadingMore = false, loadMoreError = false, onLoadMore } = docs;
  const sorted = [...items].sort((a, b) => (a.archivedAt < b.archivedAt ? 1 : a.archivedAt > b.archivedAt ? -1 : 0));
  return (
    <>
      {state === 'loading' ? <LoadingRows label={m.trash.loadingDocs} /> : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.trash.docsErrorTitle}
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

      {state === 'ready' && total === 0 ? (
        <EmptyState
          kind="empty"
          title={m.trash.noDocsTitle}
          description={m.trash.noDocsDescription}
        />
      ) : null}

      {state === 'ready' && total > 0 && sorted.length === 0 ? (
        <EmptyState
          kind="no-results"
          title={m.trash.noDocsMatchTitle}
          description={m.trash.noDocsMatchDescription}
          action={
            <Button
              variant="outline"
              onClick={() => {
                onQueryChange('');
              }}
            >
              {m.trash.clearSearch}
            </Button>
          }
        />
      ) : null}

      {state === 'ready' && sorted.length > 0 ? (
        <div className="flex flex-col gap-4">
          <ul className="border-t border-border">
            {sorted.map((item) => (
              <ArchivedDocRow
                key={item.id}
                item={item}
                query={query}
                restoring={restoringRef === item.id}
                onRestore={() => {
                  onRestore(item.id);
                }}
              />
            ))}
          </ul>
          {hasMore || loadMoreError ? (
            loadMoreError ? (
              <Callout
                tone="error"
                title={m.trash.loadMoreDocsErrorTitle}
                actions={
                  onLoadMore ? (
                    <Button size="sm" variant="outline" onClick={onLoadMore}>
                      {m.common.tryAgain}
                    </Button>
                  ) : null
                }
              >
                {m.trash.loadMoreDocsErrorDescription}
              </Callout>
            ) : (
              <div>
                <Button variant="outline" size="sm" loading={loadingMore} onClick={onLoadMore} disabled={!onLoadMore}>
                  {loadingMore ? m.common.loading : m.trash.loadMoreDocs}
                </Button>
              </div>
            )
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export function ArchivedScreen({
  state,
  items,
  total,
  query,
  onQueryChange,
  onRestore,
  restoringRef = null,
  onRetry,
  hasMore = false,
  loadingMore = false,
  loadMoreError = false,
  onLoadMore,
  docs,
  tab = 'tasks',
  onTabChange,
}: ArchivedScreenProps) {
  const sorted = [...items].sort((a, b) => (a.archivedAt < b.archivedAt ? 1 : a.archivedAt > b.archivedAt ? -1 : 0));
  const showDocs = docs !== undefined && tab === 'docs';
  const activeState = showDocs ? docs.state : state;
  const body = showDocs ? (
    <DocsBody docs={docs} query={query} onQueryChange={onQueryChange} />
  ) : (
    <>
      {state === 'loading' ? <LoadingRows label={m.trash.loadingTasks} /> : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.trash.tasksErrorTitle}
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

      {state === 'ready' && total === 0 ? (
        <EmptyState
          kind="empty"
          title={m.trash.noTasksTitle}
          description={m.trash.noTasksDescription}
        />
      ) : null}

      {state === 'ready' && total > 0 && sorted.length === 0 ? (
        <EmptyState
          kind="no-results"
          title={m.trash.noTasksMatchTitle}
          description={m.trash.noTasksMatchDescription}
          action={
            <Button
              variant="outline"
              onClick={() => {
                onQueryChange('');
              }}
            >
              {m.trash.clearSearch}
            </Button>
          }
        />
      ) : null}

      {state === 'ready' && sorted.length > 0 ? (
        <div className="flex flex-col gap-4">
          <ul className="border-t border-border">
            {sorted.map((item) => (
              <ArchivedRow
                key={item.located.task.id}
                item={item}
                query={query}
                restoring={restoringRef === item.located.task.ref}
                onRestore={() => {
                  onRestore(item.located.task.ref);
                }}
              />
            ))}
          </ul>
          {hasMore || loadMoreError ? (
            loadMoreError ? (
              <Callout
                tone="error"
                title={m.trash.loadMoreTasksErrorTitle}
                actions={
                  onLoadMore ? (
                    <Button size="sm" variant="outline" onClick={onLoadMore}>
                      {m.common.tryAgain}
                    </Button>
                  ) : null
                }
              >
                {m.trash.loadMoreTasksErrorDescription}
              </Callout>
            ) : (
              <div>
                <Button variant="outline" size="sm" loading={loadingMore} onClick={onLoadMore} disabled={!onLoadMore}>
                  {loadingMore ? m.common.loading : m.trash.loadMoreTasks}
                </Button>
              </div>
            )
          ) : null}
        </div>
      ) : null}
    </>
  );

  const page = (
    <Page
      width="content"
      busy={activeState === 'loading'}
      header={
        <PageHeader
          title={m.trash.archivedTitle}
          meta={
            showDocs
              ? docs.state === 'ready' && docs.total > 0
                ? m.trash.archivedDocCount({ count: docs.total })
                : undefined
              : state === 'ready' && total > 0
                ? m.trash.archivedTaskCount({ count: total })
                : undefined
          }
          description={
            showDocs
              ? m.trash.archivedDocsDescription
              : m.trash.archivedTasksDescription
          }
        >
          {docs ? (
            <TabsList variant="line" aria-label={m.trash.tabsLabel}>
              <TabsTrigger value="tasks">
                {m.trash.tasksTab}
                <TabCount state={state} total={total} />
              </TabsTrigger>
              <TabsTrigger value="docs">
                {m.trash.docsTab}
                <TabCount state={docs.state} total={docs.total} />
              </TabsTrigger>
            </TabsList>
          ) : null}
          <div className="relative max-w-sm">
            <SearchIcon aria-hidden className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" />
            <Input
              aria-label={showDocs ? m.trash.searchArchivedDocs : m.trash.searchArchivedTasks}
              placeholder={m.trash.searchPlaceholder}
              className="pr-8 pl-8"
              value={query}
              disabled={activeState !== 'ready' && query === ''}
              onChange={(event) => {
                onQueryChange(event.target.value);
              }}
            />
            {query !== '' ? (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.trash.clearSearch}
                className="absolute top-1 right-1 text-muted-foreground"
                onClick={() => {
                  onQueryChange('');
                }}
              >
                <XIcon />
              </Button>
            ) : null}
          </div>
        </PageHeader>
      }
    >
      {docs ? <TabsContent value={tab}>{body}</TabsContent> : body}
    </Page>
  );

  if (!docs) return page;
  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        if (isArchivedTab(next)) onTabChange?.(next);
      }}
      className="contents"
    >
      {page}
    </Tabs>
  );
}
