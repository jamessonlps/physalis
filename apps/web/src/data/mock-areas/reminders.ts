import type { Reminder } from '@physalis/ui';
import { useMemo } from 'react';

import { remindersOf } from './selectors/task-detail';
import { taskByRef } from './selectors/base';
import * as content from './engine/content';
import * as store from './engine/store';
import type { QueryResult, ReminderActions, DataHooks } from '../hook-types';
import { useAppState, success } from './shared';

function useTaskReminders(taskRef: string | undefined): QueryResult<Reminder[]> {
  const state = useAppState();
  return useMemo(() => {
    const task = taskRef === undefined ? undefined : taskByRef(state, taskRef);
    return success(task ? remindersOf(state, task) : []);
  }, [state, taskRef]);
}

function useReminderActions(taskRef: string | undefined): ReminderActions {
  return useMemo(
    () => ({
      add: (trigger) => {
        const task = taskRef === undefined ? undefined : taskByRef(store.getState(), taskRef);
        if (!task) return Promise.resolve({ ok: false, reason: 'not-found' });
        content.addReminder(task.id, trigger);
        return Promise.resolve({ ok: true });
      },
      remove: (reminderId) => {
        content.removeReminder(reminderId);
        return Promise.resolve({ ok: true });
      },
      retry: (reminderId) => {
        content.retryReminder(reminderId);
        return Promise.resolve({ ok: true });
      },
    }),
    [taskRef],
  );
}

export const reminderHooks: Pick<DataHooks, 'useTaskReminders' | 'useReminderActions'> = { useTaskReminders, useReminderActions };
