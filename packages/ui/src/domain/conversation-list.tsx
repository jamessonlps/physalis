import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { DownloadIcon, MessageSquarePlusIcon, MoreHorizontalIcon, PencilIcon, SearchIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '#components/button';
import { ConfirmDialog } from '#components/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#components/dropdown-menu';
import { Input } from '#components/input';
import { Skeleton } from '#components/skeleton';
import {
  CONVERSATION_DAY_GROUP_LABEL,
  filterConversations,
  groupConversations,
  moreConversationsText,
  type ChatConversationSummary,
  type ChatPageLoadState,
} from '#lib/chat';
import type { ScreenState } from '#lib/domain';
import { formatRelativeTime } from '#lib/format';
import { focusRing } from '#lib/styles';

import { EmptyState } from './empty-state';

interface ConversationRowProps {
  conversation: ChatConversationSummary;
  active: boolean;
  now: string;
  renaming: boolean;
  onOpen: () => void;
  onStartRename: () => void;
  onFinishRename: (title: string | null) => void;
  onAskDelete: () => void;
  onExport?: () => void;
  defaultMenuOpen?: boolean;
}

function RenameField({ initial, onFinish }: { initial: string; onFinish: (title: string | null) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <form
      className="px-1.5 py-1"
      onSubmit={(event) => {
        event.preventDefault();
        onFinish(value.trim() === '' ? null : value.trim());
      }}
    >
      <Input
        autoFocus
        aria-label={m.chat.renameLabel}
        value={value}
        onFocus={(event) => {
          event.currentTarget.select();
        }}
        onChange={(event) => {
          setValue(event.target.value);
        }}
        onBlur={() => {
          onFinish(value.trim() === '' || value.trim() === initial ? null : value.trim());
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onFinish(null);
          }
        }}
      />
    </form>
  );
}

function ConversationRow({
  conversation,
  active,
  now,
  renaming,
  onOpen,
  onStartRename,
  onFinishRename,
  onAskDelete,
  onExport,
  defaultMenuOpen = false,
}: ConversationRowProps) {
  if (renaming) return <RenameField initial={conversation.title} onFinish={onFinishRename} />;
  return (
    <div
      data-active={active || undefined}
      className={cn(
        'group/row relative flex items-center rounded-md transition-colors duration-fast hover:bg-accent',
        active && 'bg-primary/8 hover:bg-primary/12',
      )}
    >
      <button
        type="button"
        aria-current={active ? 'true' : undefined}
        className={cn('flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 rounded-md py-1.5 pr-9 pl-2.5 text-left', focusRing)}
        onClick={onOpen}
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span className={cn('min-w-0 flex-1 truncate text-sm', active ? 'font-bold' : 'font-semibold')}>{conversation.title}</span>
          <time dateTime={conversation.updatedAt} className="shrink-0 text-2xs text-muted-foreground group-hover/row:invisible group-focus-within/row:invisible">
            {formatRelativeTime(conversation.updatedAt, now)}
          </time>
        </span>
        <span className="truncate text-xs text-muted-foreground">{conversation.preview}</span>
      </button>
      <DropdownMenu modal={false} defaultOpen={defaultMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.chat.moreActions({ title: conversation.title })}
            className="absolute top-1.5 right-1.5 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100 data-[state=open]:opacity-100"
          >
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem onSelect={onStartRename}>
            <PencilIcon />
            {m.chat.rename}
          </DropdownMenuItem>
          {onExport ? (
            <DropdownMenuItem onSelect={onExport}>
              <DownloadIcon />
              {m.chat.exportMarkdown}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onAskDelete}>
            <Trash2Icon />
            {m.chat.deleteConversation}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function ConversationsSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-1 px-2.5">
      {[0, 1, 2, 3, 4].map((row) => (
        <div key={row} className="flex flex-col gap-1.5 py-1.5">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-3 w-11/12" />
        </div>
      ))}
      <span className="sr-only">{m.chat.loadingHistory}</span>
    </div>
  );
}

interface ConversationListProps {
  conversations: ChatConversationSummary[];
  /** State of the history: loading (skeleton), ready or failed to load. */
  state?: ScreenState;
  /** Reads the history again after an error. */
  onReload?: () => void;
  /** Open conversation; null when the current one has not been saved yet. */
  activeId: string | null;
  /** Now (ISO 8601), to group by day and to write "5 min ago". */
  now: string;
  onOpen: (id: string) => void;
  /** With this function, the "New conversation" button appears. */
  onNew?: () => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
  /** With this function, each conversation's menu gets "Export as Markdown"; without it, the item does not appear. */
  onExport?: (id: string) => void;
  /** Search already filled in (for stories). */
  defaultQuery?: string;
  /** Conversation with the action menu open on mount (for stories). */
  defaultMenuFor?: string;
  /** Conversation already in rename (for stories). */
  defaultRenamingId?: string;
  /** Conversation already with the delete confirmation open (for stories). */
  defaultDeletingId?: string;
  /** There are older conversations on the server: "Show more conversations" appears at the end of the list (search filters only the loaded ones). */
  hasMore?: boolean;
  /** The next page: idle, loading or with an error. */
  moreState?: ChatPageLoadState;
  /** Fetches the next page (and retries after an error). */
  onLoadMore?: () => void;
  className?: string;
}

function MoreConversations({ state, onLoadMore }: { state: ChatPageLoadState; onLoadMore: () => void }) {
  if (state === 'error') {
    return (
      <div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5">
        <span className="text-xs text-muted-foreground">{moreConversationsText('error')}</span>
        <Button variant="outline" size="sm" onClick={onLoadMore}>
          {m.common.tryAgain}
        </Button>
      </div>
    );
  }
  return (
    <Button variant="ghost" size="sm" className="self-center" loading={state === 'loading'} onClick={onLoadMore}>
      {moreConversationsText(state)}
    </Button>
  );
}

function ConversationList({
  conversations,
  state = 'ready',
  onReload,
  activeId,
  now,
  onOpen,
  onNew,
  onRename,
  onDelete,
  onExport,
  defaultQuery = '',
  defaultMenuFor,
  defaultRenamingId,
  defaultDeletingId,
  hasMore = false,
  moreState = 'idle',
  onLoadMore,
  className,
}: ConversationListProps) {
  const [query, setQuery] = useState(defaultQuery);
  const [renamingId, setRenamingId] = useState<string | null>(defaultRenamingId ?? null);
  const [deletingId, setDeletingId] = useState<string | null>(defaultDeletingId ?? null);
  const filtered = filterConversations(conversations, query);
  const groups = groupConversations(filtered, now);
  const deleting = conversations.find((item) => item.id === deletingId);
  const more = hasMore && onLoadMore ? <MoreConversations state={moreState} onLoadMore={onLoadMore} /> : null;

  return (
    <div data-slot="conversation-list" className={cn('flex min-h-0 flex-col gap-3', className)}>
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <SearchIcon aria-hidden className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" />
          <Input
            type="search"
            aria-label={m.chat.searchConversations}
            placeholder={m.chat.searchConversations}
            className="pl-8"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </div>
        {onNew ? (
          <Button variant="outline" size="default" onClick={onNew}>
            <MessageSquarePlusIcon />
            {m.chat.newConversation}
          </Button>
        ) : null}
      </div>

      {state === 'loading' ? (
        <ConversationsSkeleton />
      ) : state === 'error' ? (
        <EmptyState
          kind="error"
          size="sm"
          title={m.chat.historyFailedTitle}
          description={m.common.nothingChangedTryAgain}
          action={
            onReload ? (
              <Button variant="outline" size="sm" onClick={onReload}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : conversations.length === 0 ? (
        <EmptyState
          size="sm"
          title={m.chat.noConversationsTitle}
          description={m.chat.noConversationsDescription}
        />
      ) : filtered.length === 0 ? (
        <div className="flex flex-col gap-3">
          <EmptyState
            kind="no-results"
            size="sm"
            title={m.chat.noConversationsMatch({ query: query.trim() })}
            description={hasMore ? m.chat.searchLoadedOnly : m.chat.checkSpelling}
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setQuery('');
                }}
              >
                {m.chat.clearSearch}
              </Button>
            }
          />
          {more}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
          {groups.map(({ group, items }) => (
            <section key={group} aria-label={CONVERSATION_DAY_GROUP_LABEL[group]} className="flex flex-col gap-0.5">
              <h3 className="px-2.5 pb-1 text-xs font-semibold text-muted-foreground">{CONVERSATION_DAY_GROUP_LABEL[group]}</h3>
              {items.map((item) => (
                <ConversationRow
                  key={item.id}
                  conversation={item}
                  active={item.id === activeId}
                  now={now}
                  renaming={item.id === renamingId}
                  defaultMenuOpen={item.id === defaultMenuFor}
                  onOpen={() => {
                    onOpen(item.id);
                  }}
                  onStartRename={() => {
                    setRenamingId(item.id);
                  }}
                  onFinishRename={(title) => {
                    setRenamingId(null);
                    if (title !== null && title !== item.title) onRename(item.id, title);
                  }}
                  onAskDelete={() => {
                    setDeletingId(item.id);
                  }}
                  {...(onExport
                    ? {
                        onExport: () => {
                          onExport(item.id);
                        },
                      }
                    : {})}
                />
              ))}
            </section>
          ))}
          {more}
        </div>
      )}

      <ConfirmDialog
        open={deleting !== undefined}
        onOpenChange={(open) => {
          if (!open) setDeletingId(null);
        }}
        title={deleting ? m.chat.deleteTitle({ title: deleting.title }) : m.chat.deleteTitleUnknown}
        description={m.chat.deleteDescription}
        confirmLabel={m.chat.deleteConversation}
        cancelLabel={m.chat.keepConversation}
        onConfirm={() => {
          if (deleting) onDelete(deleting.id);
          setDeletingId(null);
        }}
      />
    </div>
  );
}

export { ConversationList, type ConversationListProps };
