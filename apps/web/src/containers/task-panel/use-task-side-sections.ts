import { m } from '@physalis/i18n';
import {
  toast,
  type ChecklistChange,
  type DependencyChange,
  type NewTagInput,
  type TaskScreenActions,
  type TaskScreenAttachments,
  type TaskScreenDependencies,
  type TaskScreenTags,
} from '@physalis/ui';
import { useEffect, useState } from 'react';

import { isTaskFavorite } from '../../api/workflows/favorites';
import {
  useAttachmentActions,
  useAttachments,
  useContentMutations,
  useDependencyActions,
  useFavoriteActions,
  useFavorites,
  useLinkCandidates,
  useListFields,
  useTags,
  useTaskAi,
  type TaskView,
} from '../../data/hooks';
import { useDeleteTask } from '../use-delete-task';
import { announceFavoriteFailure } from '../use-favorite-toggle';
import { useTaskOrganize } from '../organize/use-task-organize';
import { failureDescription } from '../use-task-actions';
import { checklistFailureDescription, checklistFailureTitle } from './failure-texts';
import { useTaskRemindersSection } from './use-task-reminders-section';

function copy(text: string, message: string) {
  void navigator.clipboard.writeText(text).then(
    () => {
      toast(message, { description: text });
    },
    () => {
      toast.error(m.common.copyFailedTitle, { description: m.common.copyFailedDescription });
    },
  );
}

export function useTaskSideSections(
  view: TaskView | null,
  taskRef: string,
  retry: () => void,
  revisionAfterOwnWrites: (revision: number) => number,
) {
  const reminderSection = useTaskRemindersSection(view, taskRef);
  const tagItems = useTags();
  const content = useContentMutations();
  const favoriteItems = useFavorites();
  const favoriteActions = useFavoriteActions();
  const taskId = view?.detail.id;
  const [linkTyped, setLinkTyped] = useState<{ taskId: string | undefined; term: string }>({ taskId: undefined, term: '' });
  const linkTerm = linkTyped.taskId === taskId ? linkTyped.term : '';
  const favorite = view !== null && isTaskFavorite(favoriteItems, view.detail.ref);
  const attachmentOwner = view ? ({ kind: 'task', id: view.detail.id, ref: view.detail.ref } as const) : null;
  const attachmentsResult = useAttachments(attachmentOwner);
  const attachmentsFailed = attachmentsResult.status === 'error';
  const attachmentList = attachmentsResult.status === 'success' ? attachmentsResult.data : null;
  const fields = useListFields(view?.listId);
  const candidates = useLinkCandidates(view?.detail.ref, linkTerm);
  const dependencyActions = useDependencyActions(view?.detail.id);
  const attachmentActions = useAttachmentActions(attachmentOwner);
  const ai = useTaskAi(view?.detail.id);
  const deleteTask = useDeleteTask();
  const organize = useTaskOrganize(
    view
      ? {
          id: view.detail.id,
          ref: view.detail.ref,
          title: view.detail.title,
          listId: view.listId,
          revision: view.detail.revision,
          subtaskCount: view.detail.subtaskItems.length,
          parent: view.detail.parent,
        }
      : null,
  );

  useEffect(() => {
    if (attachmentsFailed) toast.error(m.tasks.attachmentsDidNotLoad, { description: m.tasks.closeAndReopen });
  }, [attachmentsFailed, taskId]);

  const tags: TaskScreenTags = {
    items: tagItems,
    onCreate: (input: NewTagInput) => {
      if (!view) return;
      const taskId = view.detail.id;
      const currentTagIds = view.detail.tags.map((tag) => tag.id);
      void content.createTag(input).then(async (created) => {
        if (!created.ok) {
          toast.error(m.tasks.tagNotCreated, {
            description:
              created.reason === 'name-taken'
                ? m.tasks.tagNameTaken
                : created.reason === 'not-found'
                  ? m.tasks.workspaceGone
                  : failureDescription(created.traceId),
          });
          return;
        }
        const applied = await content.setTaskTags(taskId, [...currentTagIds, created.id]);
        if (!applied.ok) {
          toast.error(m.tasks.tagCreatedNotOnTask, {
            description: applied.reason === 'not-found' ? m.tasks.taskGone : failureDescription(applied.traceId),
          });
          return;
        }
        toast.success(m.tasks.tagCreated, { description: input.name });
      });
    },
  };

  function onChecklistChange(change: ChecklistChange) {
    if (!view) return;
    void content.applyChecklist(view.detail.id, change).then((outcome) => {
      if (!outcome.ok) toast.error(checklistFailureTitle(change), { description: checklistFailureDescription(change, outcome) });
    });
  }

  const dependencies: TaskScreenDependencies = {
    candidates: candidates.items,
    search: {
      onQueryChange: (term: string) => {
        setLinkTyped({ taskId, term });
      },
      loading: candidates.loading,
      error: candidates.error,
      onRetry: retry,
      hasMore: candidates.hasMore,
    },
    onChange: (change: DependencyChange) => {
      void dependencyActions.change(change).then((outcome) => {
        if (outcome === 'invalid') toast.error(m.tasks.linkNotCreated, { description: m.tasks.linkAlreadyExists });
        else if (outcome === 'cycle') {
          toast.error(m.tasks.linkNotCreated, { description: m.tasks.linkCycle });
        } else if (outcome === 'missing') toast.error(m.tasks.thatTaskGone);
        else if (outcome === 'failed') toast.error(m.tasks.linkNotSaved, { description: failureDescription(null) });
        else toast(change.kind === 'add' ? m.tasks.linkCreated : m.tasks.linkRemoved, change.kind === 'add' ? { description: change.ref } : {});
      });
    },
  };

  const attachments: TaskScreenAttachments = {
    onUpload: (files: File[]) => {
      void attachmentActions.upload(files);
    },
    onRetry: (id: string) => {
      void attachmentActions.retry(id);
    },
    onRemove: (id: string) => {
      const removed = (attachmentList ?? view?.detail.attachments)?.find((item) => item.id === id);
      void attachmentActions.remove(id).then((result) => {
        if (!result.ok) {
          toast.error(m.tasks.attachmentNotRemoved, { description: failureDescription(result.reason === 'failed' ? result.traceId : null) });
          return;
        }
        if (removed?.status === 'ready') toast(m.tasks.attachmentRemoved, { description: removed.name });
      });
    },
  };

  const actions: TaskScreenActions = {
    onCopyRef: (ref) => {
      copy(ref, m.tasks.refCopied);
    },
    onCopyLink: () => {
      copy(window.location.href, m.tasks.linkCopied);
    },
    onToggleFavorite: (favorite: boolean) => {
      if (!view) return;
      const ref = view.detail.ref;
      void favoriteActions.setTask(view.detail.id, favorite).then((outcome) => {
        if (outcome.ok) toast(favorite ? m.tasks.taskFavorited : m.tasks.taskUnfavorited, { description: ref });
        else announceFavoriteFailure(outcome);
      });
    },
    onMove: organize.onMove,
    onReparent: organize.onReparent,
    onArchive: organize.onArchive,
    onDelete: () => {
      if (view) deleteTask({ id: view.detail.id, ref: view.detail.ref, revision: revisionAfterOwnWrites(view.detail.revision) });
    },
  };

  return {
    favorite,
    reminderList: reminderSection.reminderList,
    attachmentList,
    fields,
    onChecklistChange,
    tags,
    reminders: reminderSection.reminders,
    dependencies,
    attachments,
    actions,
    ai,
    organizeDialogs: organize.dialogs,
  };
}
