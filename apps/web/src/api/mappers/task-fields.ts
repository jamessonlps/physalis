import type { TaskFieldValues } from '@physalis/contracts';
import type { CustomFieldData } from '@physalis/ui';

export function toFieldData(values: TaskFieldValues): Record<string, CustomFieldData> {
  return Object.fromEntries(Object.entries(values));
}
