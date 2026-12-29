import { m } from '@physalis/i18n';
import { toast, type ReminderTrigger, type TaskScreenReminders } from '@physalis/ui';

import { useReminderActions, useTaskReminders, type TaskView } from '../../data/hooks';
import { DATA_MODE } from '../../data/source';
import { failureDescription } from '../use-task-actions';

export function useTaskRemindersSection(view: TaskView | null, taskRef: string) {
  const remindersResult = useTaskReminders(taskRef);
  const reminderActions = useReminderActions(taskRef);
  const reminderList = remindersResult.status === 'success' ? remindersResult.data : null;

  const reminders: TaskScreenReminders = {
    onAdd: (trigger: ReminderTrigger) => {
      if (!view) return;
      void reminderActions.add(trigger).then((outcome) => {
        if (outcome.ok) {
          toast.success(m.tasks.reminderScheduled);
        } else if (outcome.reason === 'refused') {
          toast.error(m.tasks.reminderNotScheduled, { description: outcome.message });
        } else {
          toast.error(m.tasks.reminderNotScheduled, {
            description: outcome.reason === 'not-found' ? m.tasks.taskGone : failureDescription(outcome.traceId),
          });
        }
      });
    },
    onRemove: (id: string) => {
      void reminderActions.remove(id).then((outcome) => {
        if (!outcome.ok && outcome.reason === 'failed') toast.error(m.tasks.reminderNotRemoved, { description: failureDescription(outcome.traceId) });
      });
    },
    onRetry: (id: string) => {
      void reminderActions.retry(id).then((outcome) => {
        if (outcome.ok) {
          toast.success(
            DATA_MODE === 'mock' ? m.tasks.reminderSent : m.tasks.retryScheduled,
            {
              description: DATA_MODE === 'mock' ? m.tasks.showsInNotifications : m.tasks.noticeWithinMinute,
            },
          );
        } else {
          toast.error(m.tasks.couldNotRetry, {
            description: outcome.reason === 'not-found' ? m.tasks.reminderGone : failureDescription(outcome.traceId),
          });
        }
      });
    },
  };

  return { reminderList, reminders };
}
