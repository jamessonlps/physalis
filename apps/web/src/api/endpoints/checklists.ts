import { DeleteChecklistResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath } from '../core/paths';

export async function deleteChecklist(client: ApiClient, workspaceId: string, checklistId: string): Promise<void> {
  await client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'checklists', checklistId), schema: DeleteChecklistResponse });
}
