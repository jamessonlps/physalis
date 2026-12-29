import { m } from '@physalis/i18n';
import type { ChecklistChange } from '@physalis/ui';

import type { ChecklistOutcome } from '../../api/workflows/checklists';
import { failureDescription } from '../use-task-actions';

export function commentFailure(outcome: { reason: 'not-found' } | { reason: 'failed'; traceId: string | null }): string {
  return outcome.reason === 'not-found' ? m.tasks.commentOrTaskGone : failureDescription(outcome.traceId);
}

export function checklistFailureTitle(change: ChecklistChange): string {
  if (change.kind === 'add') return m.tasks.checklistNotCreated;
  switch (change.edit.kind) {
    case 'rename':
      return m.tasks.checklistNotRenamed;
    case 'delete':
      return m.tasks.checklistNotDeleted;
    case 'add-item':
      return m.tasks.itemNotAdded;
    case 'toggle-item':
      return change.edit.done ? m.tasks.itemNotChecked : m.tasks.itemNotUnchecked;
    case 'rename-item':
      return m.tasks.itemNotRenamed;
    case 'delete-item':
      return m.tasks.itemNotDeleted;
    case 'reorder-items':
      return m.tasks.itemsNotReordered;
  }
}

export function checklistFailureDescription(change: ChecklistChange, outcome: Exclude<ChecklistOutcome, { ok: true }>): string {
  if (outcome.reason === 'order-mismatch') return m.tasks.itemsChangedElsewhere;
  const description = outcome.reason === 'not-found' ? m.tasks.checklistOrTaskGone : failureDescription(outcome.traceId);
  if (change.kind !== 'edit' || change.edit.kind !== 'add-item') return description;
  return m.tasks.withItemText({ description, text: change.edit.text });
}
