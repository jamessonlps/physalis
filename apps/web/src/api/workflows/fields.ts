import { resolveColumns, fieldColumn, type CustomFieldUsage, type CustomFieldDef, type ListColumnId, type CustomFieldDraft } from '@physalis/ui';
import { ListFieldsOutput, CreateFieldResponse, UpdateFieldResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';
import { toFieldInput } from '../endpoints/fields';
import { toCustomFieldUsage, toCustomFieldDef } from '../mappers/fields';

export function fieldsActiveIn(usage: readonly CustomFieldUsage[], listId: string | undefined): CustomFieldDef[] {
  if (listId === undefined) return [];
  return usage.map((item) => item.field).filter((field) => field.listIds.includes(listId));
}

export function viewColumns(chosen: readonly ListColumnId[] | null, fields: readonly CustomFieldDef[], base: readonly ListColumnId[]): ListColumnId[] {
  if (chosen !== null) return resolveColumns(chosen, fields);
  const fieldColumns = fields.map((field) => fieldColumn(field.id));
  return base.flatMap((column) => (column === 'updated-by' ? [...fieldColumns, column] : [column]));
}

export async function fetchFields(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<CustomFieldUsage[]> {
  const output = await client.read({ path: workspacePath(workspaceId, 'fields'), schema: ListFieldsOutput, ...withSignal(signal) });
  return output.items.map(toCustomFieldUsage);
}

export async function createField(client: ApiClient, workspaceId: string, draft: CustomFieldDraft): Promise<CustomFieldDef> {
  const created = await client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'fields'),
    body: toFieldInput(draft, []),
    schema: CreateFieldResponse,
  });
  return toCustomFieldDef(created);
}

export async function updateField(
  client: ApiClient,
  workspaceId: string,
  fieldId: string,
  draft: CustomFieldDraft,
  existingOptionIds: readonly string[],
): Promise<CustomFieldDef> {
  const { name, type, options, listIds } = toFieldInput(draft, existingOptionIds);
  const updated = await client.write({
    method: 'PATCH',
    path: workspacePath(workspaceId, 'fields', fieldId),
    body: { name, ...(type === 'dropdown' ? { options } : {}), listIds },
    schema: UpdateFieldResponse,
  });
  return toCustomFieldDef(updated);
}
