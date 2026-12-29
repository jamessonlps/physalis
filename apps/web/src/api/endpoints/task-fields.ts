import type { CustomFieldData } from '@physalis/ui';

export function toFieldChanges(values: Readonly<Record<string, CustomFieldData>>): { fieldId: string; value: string | number | null }[] {
  return Object.entries(values).map(([fieldId, value]) => ({ fieldId, value: value === '' ? null : value }));
}
