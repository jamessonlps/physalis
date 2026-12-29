import type { Reminder, ReminderTrigger } from '@physalis/ui';
import { ListRemindersOutput, CreateReminderResponse, RetryReminderResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';
import { fromReminderTrigger } from '../endpoints/reminders';
import { toReminder } from '../mappers/reminders';

export async function fetchReminders(client: ApiClient, workspaceId: string, taskRef: string, signal?: AbortSignal): Promise<Reminder[]> {
  const output = await client.read({ path: workspacePath(workspaceId, 'tasks', taskRef, 'reminders'), schema: ListRemindersOutput, ...withSignal(signal) });
  return output.items.map(toReminder);
}

export async function createReminder(client: ApiClient, workspaceId: string, taskRef: string, trigger: ReminderTrigger): Promise<Reminder> {
  const created = await client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'tasks', taskRef, 'reminders'),
    body: fromReminderTrigger(trigger),
    schema: CreateReminderResponse,
  });
  return toReminder(created);
}

export async function retryReminder(client: ApiClient, workspaceId: string, reminderId: string): Promise<Reminder> {
  const retried = await client.write({ method: 'POST', path: workspacePath(workspaceId, 'reminders', reminderId, 'retry'), schema: RetryReminderResponse });
  return toReminder(retried);
}
