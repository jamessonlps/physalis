import type { ReminderTrigger } from '@physalis/ui';
import { DeleteReminderResponse, type ReminderTrigger as ApiReminderTrigger } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath } from '../core/paths';

export function fromReminderTrigger(trigger: ReminderTrigger): ApiReminderTrigger {
  return trigger.kind === 'at' ? { kind: 'at', at: trigger.at } : { kind: 'before_due', daysBefore: trigger.daysBefore, time: trigger.time };
}

export async function deleteReminder(client: ApiClient, workspaceId: string, reminderId: string): Promise<void> {
  await client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'reminders', reminderId), schema: DeleteReminderResponse });
}
