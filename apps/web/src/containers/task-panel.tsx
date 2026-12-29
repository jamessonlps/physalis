import { TASK_SECTIONS, TaskScreen, type TaskScreenState } from '@physalis/ui';
import { useMemo } from 'react';

import { useClock, useCurrentUser, usePeople, useRetry, useTask } from '../data/hooks';
import { DATA_MODE } from '../data/source';
import { useTaskCommentsSection } from './task-panel/use-task-comments-section';
import { useTaskDocsSection } from './task-panel/use-task-docs-section';
import { useTaskPullRequestsSection } from './task-panel/use-task-pull-requests-section';
import { useTaskEditing } from './task-panel/use-task-editing';
import { useMarkTaskRead, useTaskRecents } from './task-panel/use-task-lifecycle';
import { useTaskSideSections } from './task-panel/use-task-side-sections';
import { useTaskNavigation } from './use-task-navigation';

export function TaskPanelContainer({ taskRef }: { taskRef: string }) {
  const result = useTask(taskRef);
  const { today, now } = useClock();
  const retry = useRetry();
  const { openTask, closeTask } = useTaskNavigation();
  const people = usePeople();
  const user = useCurrentUser();
  const view = result.status === 'success' ? result.data : null;
  const found = view !== null;
  const editing = useTaskEditing(view, openTask);
  useMarkTaskRead(taskRef, found);
  const commentsSection = useTaskCommentsSection(view, retry);
  const side = useTaskSideSections(view, taskRef, retry, editing.revisionAfterOwnWrites);
  const docsSection = useTaskDocsSection(view, retry);
  const pullRequests = useTaskPullRequestsSection(view, retry);
  useTaskRecents(view, taskRef, result.status === 'success' && !found);
  const { commentList } = commentsSection;
  const { favorite, reminderList, attachmentList } = side;
  const detail = useMemo(() => {
    if (!view) return null;
    return {
      ...view.detail,
      favorite,
      ...(commentList ? { comments: commentList } : {}),
      ...(reminderList ? { reminders: reminderList } : {}),
      ...(attachmentList ? { attachments: attachmentList } : {}),
    };
  }, [view, favorite, commentList, reminderList, attachmentList]);
  const state: TaskScreenState =
    result.status === 'pending' ? 'loading' : result.status === 'error' ? 'error' : view ? 'ready' : 'not-found';

  return (
    <>
      <TaskScreen
        state={state}
        task={detail}
        requestedRef={taskRef}
        path={view?.path ?? []}
        statuses={view?.statuses ?? []}
        assignees={people}
        today={today}
        now={now}
        currentUser={user}
        sections={TASK_SECTIONS}
        onClose={closeTask}
        onOpenTask={openTask}
        onChange={editing.onChange}
        onRetry={() => {
          if (DATA_MODE === 'mock') window.location.reload();
          else retry();
        }}
        fields={side.fields}
        onChecklistChange={side.onChecklistChange}
        conflict={editing.conflict}
        subtasks={editing.subtasks}
        actions={side.actions}
        tags={side.tags}
        comments={commentsSection.comments}
        reminders={side.reminders}
        dependencies={side.dependencies}
        attachments={side.attachments}
        docs={docsSection.docs}
        pullRequests={pullRequests}
        mentions={docsSection.mentions}
        {...(side.ai ? { ai: side.ai } : {})}
      />
      {side.organizeDialogs}
    </>
  );
}
