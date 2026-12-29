import type { CustomFieldDraft } from '@physalis/ui';
import { DeleteFieldResponse, type CreateFieldInput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath } from '../core/paths';

export function toFieldInput(draft: CustomFieldDraft, existingOptionIds: readonly string[]): CreateFieldInput {
  const existing = new Set(existingOptionIds);
  return {
    name: draft.name,
    type: draft.type,
    options:
      draft.type === 'dropdown'
        ? draft.options.map((option) => ({ ...(existing.has(option.id) ? { id: option.id } : {}), label: option.label, color: option.color }))
        : [],
    listIds: draft.listIds,
  };
}

export async function deleteField(client: ApiClient, workspaceId: string, fieldId: string): Promise<void> {
  await client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'fields', fieldId), schema: DeleteFieldResponse });
}
