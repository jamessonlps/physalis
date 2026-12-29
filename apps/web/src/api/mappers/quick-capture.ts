import type { QuickCaptureInput } from '@physalis/ui';

import type { NewTask } from '../endpoints/tasks';

export function captureTaskOf(input: QuickCaptureInput): NewTask {
  return {
    listId: input.listId,
    title: input.title.trim(),
    priority: input.priority,
    ...(input.dueDate === null || input.dueDate === '' ? {} : { dueDate: input.dueDate }),
  };
}
