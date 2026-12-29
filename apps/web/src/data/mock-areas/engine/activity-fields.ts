import type { TaskChangeField } from '@physalis/contracts';

import { fieldLabel, POSITION_LABEL } from '../../../api/presenters/activity';
import type { TaskField } from './types';

const CONTRACT_FIELD: Record<Exclude<TaskField, 'position'>, TaskChangeField> = {
  title: 'title',
  descriptionMd: 'descriptionMd',
  statusId: 'statusId',
  priority: 'priority',
  type: 'taskType',
  startDate: 'startDate',
  dueDate: 'dueDate',
  estimateMinutes: 'estimateMinutes',
  assigneeId: 'assigneeActorId',
};

export function contractField(field: TaskField): TaskChangeField | null {
  return field === 'position' ? null : CONTRACT_FIELD[field];
}

export function labelOfField(field: TaskField): string {
  const key = contractField(field);
  return key === null ? POSITION_LABEL : fieldLabel(key);
}
