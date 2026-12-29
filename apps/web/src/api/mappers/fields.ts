import type { FieldDef, FieldUsage } from '@physalis/contracts';
import type { CustomFieldDef, CustomFieldUsage } from '@physalis/ui';

export function toCustomFieldDef(field: FieldDef): CustomFieldDef {
  return {
    id: field.id,
    name: field.name,
    type: field.type,
    options: field.options.map((option) => ({ id: option.id, label: option.label, color: option.color })),
    listIds: [...field.listIds],
  };
}

export function toCustomFieldUsage(usage: FieldUsage): CustomFieldUsage {
  return { field: toCustomFieldDef(usage), taskCount: usage.taskCount };
}
