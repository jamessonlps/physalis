import { m } from '@physalis/i18n';
import { CircleAlertIcon } from 'lucide-react';

import { Button } from '#components/button';
import { RichMessage } from '#components/rich-message';
import { CommentComposer, type RefOption } from '#domain/comment-composer';
import { CommentThread } from '#domain/comment-thread';
import type { MentionSearch } from '#domain/mention-textarea';
import type { Actor, TaskDetail, TaskSection } from '#lib/domain';

import { SectionHeading } from './shared';

export interface TaskActivitySectionProps {
  task: TaskDetail;
  assignees: Actor[];
  currentUser?: Actor | undefined;
  now: string;
  shows: (section: TaskSection) => boolean;
  refOptions: RefOption[];
  commentError: string | null;
  commentPending: boolean;
  commentsFailed: boolean;
  onRefQueryChange?: ((query: string) => void) | undefined;
  onAddComment?: ((markdown: string) => boolean | Promise<boolean> | undefined) | undefined;
  onEditComment?: ((id: string, markdown: string) => void) | undefined;
  onDeleteComment?: ((id: string) => void) | undefined;
  onRetryComments?: (() => void) | undefined;
  onOpenRef?: ((ref: string) => void) | undefined;
  mentions?: MentionSearch | undefined;
  refTitles?: Readonly<Record<string, string>> | undefined;
}

export function TaskActivitySection({
  task,
  assignees,
  currentUser,
  now,
  shows,
  refOptions,
  commentError,
  commentPending,
  commentsFailed,
  onRefQueryChange,
  onAddComment,
  onEditComment,
  onDeleteComment,
  onRetryComments,
  onOpenRef,
  mentions,
  refTitles,
}: TaskActivitySectionProps) {
  return (
    <section aria-labelledby="panel-activity" className="flex flex-col gap-4">
      <SectionHeading>
        <span id="panel-activity">{shows('comments') ? m.tasks.commentsAndActivity : m.tasks.activity}</span>
      </SectionHeading>
      {shows('comments') && onAddComment ? (
        <CommentComposer
          author={currentUser ?? assignees.find((person) => person.isCurrentUser === true) ?? task.createdBy}
          refs={refOptions}
          error={commentError}
          pending={commentPending}
          onSubmit={onAddComment}
          {...(mentions ? { mentions } : {})}
          {...(refTitles ? { refTitles } : {})}
          {...(onRefQueryChange ? { onQueryChange: onRefQueryChange } : {})}
        />
      ) : null}
      {shows('comments') && commentsFailed ? (
        <p role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-destructive/40 bg-destructive/8 px-2.5 py-2 text-sm text-foreground">
          <span className="flex min-w-0 flex-1 gap-2">
            <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
            <span>
              <RichMessage text={m.tasks.commentsDidNotLoad} marks={{ strong: (children) => <span className="font-bold">{children}</span> }} />
            </span>
          </span>
          {onRetryComments ? (
            <Button variant="outline" size="sm" onClick={onRetryComments}>
              {m.common.tryAgain}
            </Button>
          ) : null}
        </p>
      ) : null}
      <CommentThread
        comments={task.comments}
        activity={task.activity}
        now={now}
        {...(shows('comments') ? {} : { activityOnly: true })}
        {...(onEditComment ? { onEditComment } : {})}
        {...(onDeleteComment ? { onDeleteComment } : {})}
        {...(onOpenRef ? { onOpenRef } : {})}
        {...(refTitles ? { refTitles } : {})}
      />
    </section>
  );
}
