import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReminderTrigger } from '@physalis/ui';
import { useCallback, useMemo } from 'react';

import { keysAffectedByReminderWrite, queryKeys } from '../../api/query-keys/index';
import { deleteReminder } from '../../api/endpoints/reminders';
import { reminderAddFailureOf } from '../../api/presenters/reminders';
import { createReminder, fetchReminders, retryReminder } from '../../api/workflows/reminders';
import type { DataHooks, ReminderActions, WriteResult } from '../hook-types';
import { api } from '../source';
import { failureOf, requireWorkspace, toQueryResult, useActiveWorkspaceId } from './shared';

export const reminderHooks: Pick<DataHooks, 'useTaskReminders' | 'useReminderActions'> = {
  useTaskReminders: (taskRef) => {
    const workspaceId = useActiveWorkspaceId();
    const query = useQuery({
      queryKey: queryKeys.reminders(workspaceId ?? '', taskRef ?? ''),
      queryFn: workspaceId === null || taskRef === undefined ? skipToken : ({ signal }) => fetchReminders(api, workspaceId, taskRef, signal),
    });
    return toQueryResult(query);
  },
  useReminderActions: (taskRef) => {
    const workspaceId = useActiveWorkspaceId();
    const queryClient = useQueryClient();
    const invalidate = useCallback(async () => {
      if (workspaceId === null || taskRef === undefined) return;
      await Promise.all(keysAffectedByReminderWrite(workspaceId, taskRef).map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    }, [queryClient, workspaceId, taskRef]);
    const { mutateAsync: add } = useMutation({
      mutationFn: (trigger: ReminderTrigger) => createReminder(api, requireWorkspace(workspaceId), requireTask(taskRef), trigger),
      onSettled: invalidate,
    });
    const { mutateAsync: remove } = useMutation({
      mutationFn: (reminderId: string) => deleteReminder(api, requireWorkspace(workspaceId), reminderId),
      onSettled: invalidate,
    });
    const { mutateAsync: retry } = useMutation({
      mutationFn: (reminderId: string) => retryReminder(api, requireWorkspace(workspaceId), reminderId),
      onSettled: invalidate,
    });
    return useMemo(() => {
      const run = async (write: () => Promise<unknown>): Promise<WriteResult> => {
        try {
          await write();
          return { ok: true };
        } catch (error) {
          return failureOf(error);
        }
      };
      const actions: ReminderActions = {
        add: async (trigger) => {
          try {
            await add(trigger);
            return { ok: true };
          } catch (error) {
            return reminderAddFailureOf(error);
          }
        },
        remove: (reminderId) => run(() => remove(reminderId)),
        retry: (reminderId) => run(() => retry(reminderId)),
      };
      return actions;
    }, [add, remove, retry]);
  },
};

function requireTask(taskRef: string | undefined): string {
  if (taskRef === undefined) throw new Error('No task is open.');
  return taskRef;
}
