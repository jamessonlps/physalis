import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { MoreHorizontalIcon, PencilIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '#components/button';
import { ConfirmDialog } from '#components/confirm-dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '#components/dropdown-menu';
import { RichMessage } from '#components/rich-message';
import { Tabs, TabsList, TabsTrigger } from '#components/tabs';
import { Textarea } from '#components/textarea';
import {
  COMMENT_FILTER_LABEL,
  type ActivityEntry,
  type Comment,
  type CommentFilter,
} from '#lib/domain';
import { formatDateTime, formatRelativeTime } from '#lib/format';

import { ActorAvatar, actorLabel } from './actor-avatar';
import { MarkdownText } from './markdown';

const FILTERS: readonly CommentFilter[] = ['all', 'comments', 'activity'];

function isCommentFilter(value: string): value is CommentFilter {
  return FILTERS.some((filter) => filter === value);
}

function ActivityItem({ entry, now }: { entry: ActivityEntry; now: string }) {
  return (
    <li className="group/activity relative flex gap-3 pb-4 last:pb-0">
      <span aria-hidden className="absolute top-6 bottom-0 left-2.5 w-px bg-border group-last/activity:hidden" />
      <ActorAvatar actor={entry.actor} size="xs" withTooltip={false} className="relative mt-0.5" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="text-foreground">
          <span className="font-bold">{actorLabel(entry.actor)}</span>
          {entry.actor.kind === 'agent' ? <span className="font-semibold text-actor-agent">{m.tasks.agentSuffix}</span> : null}{' '}
          {entry.from !== null && entry.to !== null ? (
            <RichMessage
              text={m.tasks.activityChange}
              marks={{
                action: () => entry.action,
                from: () => <span className="font-semibold">{entry.from}</span>,
                to: () => <span className="font-semibold">{entry.to}</span>,
              }}
            />
          ) : (
            entry.action
          )}
          {entry.from === null && entry.to !== null ? (
            <>
              : <span className="font-semibold">{entry.to}</span>
            </>
          ) : null}
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <time dateTime={entry.at} title={formatDateTime(entry.at)}>
            {formatRelativeTime(entry.at, now)}
          </time>
          {entry.session !== null ? <span>{m.tasks.viaConnection({ name: entry.session })}</span> : null}
        </p>
      </div>
    </li>
  );
}

function CommentItem({
  comment,
  now,
  onEdit,
  onDelete,
  onOpenRef,
  refTitles,
}: {
  comment: Comment;
  now: string;
  onEdit?: ((id: string, markdown: string) => void) | undefined;
  onDelete?: ((id: string) => void) | undefined;
  onOpenRef?: ((ref: string) => void) | undefined;
  refTitles?: Readonly<Record<string, string>> | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(comment.bodyMd);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const own = comment.author.isCurrentUser === true;
  const isAgent = comment.author.kind === 'agent';
  const canManage = own && (onEdit !== undefined || onDelete !== undefined);

  function save() {
    const text = draft.trim();
    if (text !== '' && text !== comment.bodyMd) onEdit?.(comment.id, text);
    setEditing(false);
  }

  return (
    <li className="flex gap-3 pb-4 last:pb-0">
      <ActorAvatar actor={comment.author} size="sm" withTooltip={false} className="mt-0.5" />
      <article
        aria-label={m.tasks.commentBy({ name: actorLabel(comment.author) })}
        data-author={comment.author.kind}
        className={cn(
          'group/comment min-w-0 flex-1 rounded-lg border bg-card px-3 py-2',
          isAgent ? 'border-actor-agent/40' : 'border-border',
        )}
      >
        <header className="flex min-h-6 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span className="text-sm font-bold text-foreground">{actorLabel(comment.author)}</span>
          {isAgent ? <span className="font-semibold text-actor-agent">{m.tasks.agent}</span> : null}
          <time dateTime={comment.at} title={formatDateTime(comment.at)}>
            {formatRelativeTime(comment.at, now)}
          </time>
          {comment.editedAt !== null ? <span title={formatDateTime(comment.editedAt)}>{m.tasks.edited}</span> : null}
          {comment.session !== null ? <span>{m.tasks.viaConnection({ name: comment.session })}</span> : null}
          <span className="flex-1" />
          {canManage && !editing ? (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.tasks.commentActions}
                  className="opacity-0 group-hover/comment:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                >
                  <MoreHorizontalIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                {onEdit ? (
                  <DropdownMenuItem
                    onSelect={() => {
                      setDraft(comment.bodyMd);
                      setEditing(true);
                    }}
                  >
                    <PencilIcon />
                    {m.common.edit}
                  </DropdownMenuItem>
                ) : null}
                {onDelete ? (
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => {
                      setConfirmDelete(true);
                    }}
                  >
                    <Trash2Icon />
                    {m.tasks.delete}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </header>
        {editing ? (
          <div className="mt-1.5 flex flex-col gap-2">
            <Textarea
              autoFocus
              aria-label={m.tasks.editComment}
              className="min-h-16"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  setEditing(false);
                }
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  save();
                }
              }}
            />
            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setEditing(false);
                }}
              >
                {m.common.cancel}
              </Button>
              <Button size="sm" disabled={draft.trim() === ''} onClick={save}>
                {m.tasks.saveComment}
              </Button>
            </div>
          </div>
        ) : (
          <MarkdownText refs docRefs refTitles={refTitles} {...(onOpenRef ? { onOpenRef } : {})} className="text-sm">
            {comment.bodyMd}
          </MarkdownText>
        )}
        {onDelete ? (
          <ConfirmDialog
            open={confirmDelete}
            onOpenChange={setConfirmDelete}
            title={m.tasks.deleteCommentQuestion}
            description={m.tasks.deleteCommentDescription}
            confirmLabel={m.tasks.deleteComment}
            cancelLabel={m.tasks.keepComment}
            onConfirm={() => {
              setConfirmDelete(false);
              onDelete(comment.id);
            }}
          />
        ) : null}
      </article>
    </li>
  );
}

interface CommentThreadProps {
  comments: Comment[];
  activity: ActivityEntry[];
  now: string;
  /** Filter open on mount. */
  defaultFilter?: CommentFilter;
  /** Edit one's own comments; without this function, the "Edit" item does not appear. */
  onEditComment?: (id: string, markdown: string) => void;
  /** Deletes one's own comments, with confirmation. */
  onDeleteComment?: (id: string) => void;
  /** Opens the task or the doc of a ref cited in a comment (by the ref's prefix). */
  onOpenRef?: (ref: string) => void;
  /** Known titles of the refs (DOC-n) the comments cite, for their chips. */
  refTitles?: Readonly<Record<string, string>>;
  /** Only the task's history: no comments, no filter and no comment count. */
  activityOnly?: boolean;
  className?: string;
}

type TimelineEntry = { kind: 'comment'; at: string; comment: Comment } | { kind: 'activity'; at: string; entry: ActivityEntry };

function CommentThread({
  comments,
  activity,
  now,
  defaultFilter = 'all',
  onEditComment,
  onDeleteComment,
  onOpenRef,
  refTitles,
  activityOnly = false,
  className,
}: CommentThreadProps) {
  const [chosen, setFilter] = useState<CommentFilter>(defaultFilter);
  const filter: CommentFilter = activityOnly ? 'activity' : chosen;
  const entries: TimelineEntry[] = [
    ...(filter === 'activity' ? [] : comments.map((comment): TimelineEntry => ({ kind: 'comment', at: comment.at, comment }))),
    ...(filter === 'comments' ? [] : activity.map((entry): TimelineEntry => ({ kind: 'activity', at: entry.at, entry }))),
  ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const emptyText = filter === 'comments' ? m.tasks.noComments : filter === 'activity' ? m.tasks.noActivity : m.tasks.nothingYet;

  return (
    <div data-slot="comment-thread" className={cn('flex flex-col gap-3', className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {activityOnly ? null : (
          <Tabs
            value={filter}
            onValueChange={(value) => {
              if (isCommentFilter(value)) setFilter(value);
            }}
          >
            <TabsList aria-label={m.tasks.showFilter}>
              {FILTERS.map((item) => (
                <TabsTrigger key={item} value={item}>
                  {COMMENT_FILTER_LABEL[item]}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )}
        <span className="text-xs text-muted-foreground">
          {activityOnly
            ? m.tasks.entriesNewestFirst({ entries: activity.length })
            : m.tasks.commentsAndEntriesNewestFirst({ comments: comments.length, entries: activity.length })}
        </span>
      </div>
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{emptyText}</p>
      ) : (
        <ol className="flex flex-col">
          {entries.map((item) =>
            item.kind === 'comment' ? (
              <CommentItem
                key={item.comment.id}
                comment={item.comment}
                now={now}
                onEdit={onEditComment}
                onDelete={onDeleteComment}
                onOpenRef={onOpenRef}
                refTitles={refTitles}
              />
            ) : (
              <ActivityItem key={item.entry.id} entry={item.entry} now={now} />
            ),
          )}
        </ol>
      )}
    </div>
  );
}

export { CommentThread, type CommentThreadProps };
