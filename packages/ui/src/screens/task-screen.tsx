import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { useMemo, useState } from 'react';

import { Button } from '#components/button';
import { RichMessage } from '#components/rich-message';
import { AttachmentDropzone } from '#domain/attachment-dropzone';
import { AttachmentList } from '#domain/attachment-list';
import { CloseBlockingDialog } from '#domain/close-blocking-dialog';
import type { RefOption } from '#domain/comment-composer';
import { DependencyList } from '#domain/dependency-list';
import type { DependencySearch } from '#domain/dependency-picker';
import { EmptyState } from '#domain/empty-state';
import type { MentionSearch } from '#domain/mention-textarea';
import { RefChip } from '#domain/ref-chip';
import { ReminderList } from '#domain/reminder-list';
import { ReminderPicker } from '#domain/reminder-picker';
import type {
  Actor,
  ChecklistChange,
  CustomFieldDef,
  DependencyChange,
  NewTagInput,
  PathSegment,
  ReminderTrigger,
  RevisionConflict,
  Status,
  Tag,
  TaskAi,
  TaskSection,
  TaskDetail,
  TaskLinkTarget,
  TaskPatch,
} from '#lib/domain';

import { openRefBy } from '#lib/markdown-refs';
import { showPullRequestsProperty } from '#lib/pull-requests';
import { showTaskDocsSection } from '#lib/references';

import { ChecklistsSection } from './task/checklists-section';
import type { ConflictChoice } from './task/conflict-notice';
import { PanelHeader } from './task/panel-header';
import { PanelSkeleton } from './task/panel-skeleton';
import { Empty, SectionHeading } from './task/shared';
import { SubtaskList } from './task/subtask-list';
import { TaskActivitySection } from './task/task-activity-section';
import { TaskDocsSection, type TaskDocsSectionProps } from './task/task-docs-section';
import { TaskDescriptionSection } from './task/task-description-section';
import { TaskFieldsSection } from './task/task-fields-section';
import { TaskHeading } from './task/task-heading';
import { TaskProperties, type TaskPullRequestsPropertyProps } from './task/task-properties';
import { useEscapeToClose } from './task/use-escape-to-close';

export type TaskScreenState = 'loading' | 'ready' | 'not-found' | 'error';

export type { ConflictChoice } from './task/conflict-notice';

export interface TaskScreenConflict {
  current?: RevisionConflict | null;
  onResolve?: (choice: ConflictChoice) => void;
  onSimulate?: () => void;
}

export interface TaskScreenSubtasks {
  onChange?: (ref: string, patch: TaskPatch) => void;
  onCreate?: (title: string) => void;
  onCreateMany?: (titles: string[]) => void;
}

export interface TaskScreenActions {
  onCopyRef?: (ref: string) => void;
  onCopyLink?: () => void;
  onToggleFavorite?: (favorite: boolean) => void;
  onMove?: () => void;
  onReparent?: (mode: 'attach' | 'promote') => void;
  onArchive?: () => void;
  onDelete?: (taskId: string) => void;
}

export interface TaskScreenTags {
  items?: Tag[];
  onCreate?: (input: NewTagInput) => void;
}

export interface TaskScreenComments {
  refOptions?: RefOption[];
  onRefQueryChange?: (query: string) => void;
  onAdd?: (markdown: string) => boolean | Promise<boolean> | undefined;
  onEdit?: (id: string, markdown: string) => void;
  onDelete?: (id: string) => void;
  error?: string | null;
  pending?: boolean;
  failed?: boolean;
  onRetry?: () => void;
}

export interface TaskScreenReminders {
  onAdd?: (trigger: ReminderTrigger) => void;
  onRemove?: (id: string) => void;
  onRetry?: (id: string) => void;
}

export interface TaskScreenDependencies {
  candidates?: TaskLinkTarget[];
  search?: DependencySearch;
  onChange?: (change: DependencyChange) => void;
}

export interface TaskScreenAttachments {
  onUpload?: (files: File[]) => void;
  onRetry?: (id: string) => void;
  onRemove?: (id: string) => void;
}

export type TaskScreenDocs = TaskDocsSectionProps;

export type TaskScreenPullRequests = Omit<TaskPullRequestsPropertyProps, 'now'>;

export type TaskScreenMentions = MentionSearch;

export interface TaskScreenProps {
  state: TaskScreenState;
  /** Required when state is ready. */
  task?: TaskDetail | null;
  /** Ref requested in the URL, used in the error messages and for a missing task. */
  requestedRef?: string;
  path?: PathSegment[];
  statuses?: Status[];
  /** Who can be assigned: you and the agents of the workspace. */
  assignees?: Actor[];
  today: string;
  now: string;
  /**
   * Field change, with the revision in which the edit started. Title and description
   * keep the revision from when the edit opened, so the data layer can detect a
   * conflict if another write happened in between.
   */
  onChange?: (patch: TaskPatch, baseRevision: number) => void;
  onOpenTask?: (ref: string) => void;
  onClose: () => void;
  onRetry?: () => void;
  /** Custom fields active on the task's list; the values come from task.fields and change through onChange. */
  fields?: CustomFieldDef[];
  /** Create, rename, check, delete and reorder checklists and items; without this function, the checklists are read-only. */
  onChecklistChange?: (change: ChecklistChange) => void;
  /** The "Move to Trash?" dialog open on mount (for stories). */
  defaultDeleteOpen?: boolean;
  /** The description editor open on mount (for stories). */
  defaultDescriptionEditing?: boolean;
  /** Who is using the app, shown in the comment field; without it, the person tagged in assignees is used. */
  currentUser?: Actor;
  conflict?: TaskScreenConflict;
  subtasks?: TaskScreenSubtasks;
  actions?: TaskScreenActions;
  tags?: TaskScreenTags;
  comments?: TaskScreenComments;
  reminders?: TaskScreenReminders;
  dependencies?: TaskScreenDependencies;
  attachments?: TaskScreenAttachments;
  docs?: TaskScreenDocs;
  pullRequests?: TaskScreenPullRequests;
  mentions?: TaskScreenMentions;
  /** AI actions: writing the description and suggesting subtasks, each with generating, preview, accept, discard and error states. */
  ai?: TaskAi;
  /**
   * The optional sections to show (recurrence, tags, fields, checklists, reminders and comments). Without this prop,
   * all of them appear; with `[]`, only the basic fields and "Activity" do.
   */
  sections?: readonly TaskSection[];
  className?: string;
}

export function TaskScreen({
  state,
  task = null,
  requestedRef,
  path = [],
  statuses = [],
  assignees = [],
  today,
  now,
  conflict: { current: conflict = null, onResolve: onResolveConflict, onSimulate: onSimulateConflict } = {},
  onChange,
  subtasks: { onChange: onSubtaskChange, onCreate: onCreateSubtask, onCreateMany: onCreateSubtasks } = {},
  onOpenTask,
  onClose,
  actions: { onCopyRef, onCopyLink, onToggleFavorite, onMove, onReparent, onArchive, onDelete: onDeleteTask } = {},
  onRetry,
  tags: { items: tags = [], onCreate: onCreateTag } = {},
  fields = [],
  onChecklistChange,
  comments: {
    refOptions = [],
    onRefQueryChange,
    onAdd: onAddComment,
    onEdit: onEditComment,
    onDelete: onDeleteComment,
    error: commentError = null,
    pending: commentPending = false,
    failed: commentsFailed = false,
    onRetry: onRetryComments,
  } = {},
  reminders: { onAdd: onAddReminder, onRemove: onRemoveReminder, onRetry: onRetryReminder } = {},
  defaultDeleteOpen,
  defaultDescriptionEditing,
  currentUser,
  dependencies: { candidates: dependencyCandidates, search: dependencySearch, onChange: onDependencyChange } = {},
  attachments: { onUpload: onUploadFiles, onRetry: onRetryUpload, onRemove: onRemoveAttachment } = {},
  docs,
  pullRequests,
  mentions,
  ai,
  sections,
  className,
}: TaskScreenProps) {
  const ready = state === 'ready' && task !== null;
  const shows = (section: TaskSection) => sections === undefined || sections.includes(section);
  useEscapeToClose(onClose);
  const onOpenDoc = docs?.onOpen;
  const openRef = useMemo(() => openRefBy(onOpenTask, onOpenDoc), [onOpenTask, onOpenDoc]);
  const [closing, setClosing] = useState<{ patch: TaskPatch; baseRevision: number } | null>(null);

  function change(patch: TaskPatch, baseRevision: number) {
    const target = statuses.find((status) => status.id === patch.statusId);
    if (ready && target?.group === 'closed' && task.status.group !== 'closed' && task.blocking > 0) {
      setClosing({ patch, baseRevision });
      return;
    }
    onChange?.(patch, baseRevision);
  }

  return (
    <article
      data-slot="task-panel"
      aria-label={ready ? `${task.ref}: ${task.title}` : m.tasks.task}
      className={cn('@container flex h-full min-h-0 flex-col bg-card text-card-foreground', className)}
    >
      <PanelHeader
        task={ready ? task : null}
        path={ready ? path : []}
        onClose={onClose}
        onCopyRef={onCopyRef}
        onCopyLink={onCopyLink}
        onSimulateConflict={onSimulateConflict}
        onToggleFavorite={onToggleFavorite}
        onMove={onMove}
        onReparent={onReparent}
        onArchive={onArchive}
        onDeleteTask={onDeleteTask}
        defaultDeleteOpen={defaultDeleteOpen}
      />

      <div className="min-h-0 flex-1 overflow-y-auto">
        {state === 'loading' ? <PanelSkeleton /> : null}

        {state === 'not-found' ? (
          <EmptyState
            kind="no-results"
            title={m.tasks.taskNotFound}
            description={
              requestedRef ? (
                <RichMessage text={m.tasks.taskNotFoundRef} marks={{ ref: () => <RefChip code={requestedRef} /> }} />
              ) : (
                m.tasks.taskNotFoundNoRef
              )
            }
            action={
              <Button variant="outline" onClick={onClose}>
                {m.tasks.closePanel}
              </Button>
            }
          />
        ) : null}

        {state === 'error' ? (
          <EmptyState
            kind="error"
            title={m.tasks.taskDidNotOpen}
            description={m.tasks.taskDidNotLoad}
            action={
              onRetry ? (
                <Button variant="outline" onClick={onRetry}>
                  {m.common.tryAgain}
                </Button>
              ) : null
            }
          />
        ) : null}

        {ready ? (
          <div className="flex flex-col gap-7 px-6 pt-5 pb-10">
            <TaskHeading
              task={task}
              conflict={conflict}
              onResolveConflict={onResolveConflict}
              onOpenTask={onOpenTask}
              onChange={onChange}
            />

            <TaskProperties
              task={task}
              statuses={statuses}
              assignees={assignees}
              tags={tags}
              today={today}
              now={now}
              onChange={onChange}
              change={change}
              onCreateTag={onCreateTag}
              showRecurrence={shows('recurrence')}
              showTags={shows('tags')}
              pullRequests={
                pullRequests &&
                showPullRequestsProperty({ state: pullRequests.state, itemCount: pullRequests.items.length, canLink: pullRequests.onLink !== undefined })
                  ? { ...pullRequests, now }
                  : undefined
              }
            />

            {shows('fields') && fields.length > 0 ? (
              <TaskFieldsSection task={task} fields={fields} today={today} onChange={onChange} />
            ) : null}

            <TaskDescriptionSection
              task={task}
              ai={ai}
              onChange={onChange}
              mentions={mentions}
              refTitles={docs?.titles}
              onOpenRef={openRef}
              {...(defaultDescriptionEditing === undefined ? {} : { defaultEditing: defaultDescriptionEditing })}
            />

            <SubtaskList
              items={task.subtaskItems}
              statuses={statuses}
              today={today}
              onOpenTask={onOpenTask}
              onSubtaskChange={onSubtaskChange}
              onCreateSubtask={onCreateSubtask}
              onCreateSubtasks={onCreateSubtasks}
              ai={ai}
            />

            {shows('checklists') ? (
              <ChecklistsSection
                checklists={task.checklists}
                {...(onChecklistChange ? { onChange: onChecklistChange } : {})}
              />
            ) : null}

            {task.dependencies.length > 0 || onDependencyChange ? (
              <section aria-labelledby="panel-dependencies">
                <SectionHeading>
                  <span id="panel-dependencies">{m.tasks.dependencies}</span>
                </SectionHeading>
                <DependencyList
                  items={task.dependencies}
                  ownRef={task.ref}
                  {...(dependencyCandidates ? { candidates: dependencyCandidates } : {})}
                  {...(dependencySearch ? { search: dependencySearch } : {})}
                  {...(onDependencyChange ? { onChange: onDependencyChange } : {})}
                  {...(onOpenTask ? { onOpenTask } : {})}
                />
              </section>
            ) : null}

            {docs && showTaskDocsSection({ state: docs.state, itemCount: docs.items.length, canLink: docs.onLink !== undefined }) ? (
              <TaskDocsSection {...docs} />
            ) : null}

            {task.attachments.length > 0 || onUploadFiles ? (
              <section aria-labelledby="panel-attachments" className="flex flex-col gap-3">
                <SectionHeading
                  aside={
                    task.attachments.length > 0 ? (
                      <span className="text-xs text-muted-foreground tabular-nums">{task.attachments.length}</span>
                    ) : null
                  }
                >
                  <span id="panel-attachments">{m.tasks.attachments}</span>
                </SectionHeading>
                {task.attachments.length > 0 ? (
                  <AttachmentList
                    attachments={task.attachments}
                    now={now}
                    {...(onRemoveAttachment ? { onRemove: onRemoveAttachment } : {})}
                    {...(onRetryUpload ? { onRetry: onRetryUpload } : {})}
                  />
                ) : null}
                {onUploadFiles ? <AttachmentDropzone compact={task.attachments.length > 0} onFiles={onUploadFiles} /> : null}
              </section>
            ) : null}

            {shows('reminders') ? (
              <section aria-labelledby="panel-reminders">
                <SectionHeading
                  aside={
                    onAddReminder ? (
                      <span className="ml-auto">
                        <ReminderPicker dueDate={task.dueDate} today={today} now={now} onAdd={onAddReminder} />
                      </span>
                    ) : null
                  }
                >
                  <span id="panel-reminders">{m.tasks.reminders}</span>
                </SectionHeading>
                {task.reminders.length === 0 ? (
                  <Empty>{m.tasks.noReminders}</Empty>
                ) : (
                  <ReminderList
                    reminders={task.reminders}
                    taskClosed={task.status.group === 'closed'}
                    {...(onRemoveReminder ? { onRemove: onRemoveReminder } : {})}
                    {...(onRetryReminder ? { onRetry: onRetryReminder } : {})}
                  />
                )}
              </section>
            ) : null}

            <TaskActivitySection
              task={task}
              assignees={assignees}
              currentUser={currentUser}
              now={now}
              shows={shows}
              refOptions={refOptions}
              commentError={commentError}
              commentPending={commentPending}
              commentsFailed={commentsFailed}
              onRefQueryChange={onRefQueryChange}
              onAddComment={onAddComment}
              onEditComment={onEditComment}
              onDeleteComment={onDeleteComment}
              onRetryComments={onRetryComments}
              onOpenRef={openRef}
              mentions={mentions}
              refTitles={docs?.titles}
            />
          </div>
        ) : null}
      </div>
      <CloseBlockingDialog
        task={ready && closing ? { ref: task.ref, title: task.title, blocking: task.blocking } : null}
        onCancel={() => {
          setClosing(null);
        }}
        onConfirm={() => {
          if (closing) onChange?.(closing.patch, closing.baseRevision);
          setClosing(null);
        }}
      />
    </article>
  );
}
