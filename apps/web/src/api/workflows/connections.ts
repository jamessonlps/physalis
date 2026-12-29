import { CreateConnectionResponse, type HierarchyOutput } from '@physalis/contracts';
import type { Connection, NewConnectionInput } from '@physalis/ui';

import type { ApiClient } from '../core/client';
import { workspacePath } from '../core/paths';
import { createConnectionBody } from '../endpoints/connections';
import { toConnection } from '../mappers/connections';

export interface CreatedConnection {
  token: Connection;
  secret: string | null;
}

export async function createConnection(
  client: ApiClient,
  workspaceId: string,
  input: NewConnectionInput,
  hierarchy: HierarchyOutput | null,
  selfActorId: string | null,
): Promise<CreatedConnection> {
  const response = await client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'connections'),
    body: createConnectionBody(input),
    schema: CreateConnectionResponse,
  });
  return { token: toConnection(response.connection, hierarchy, selfActorId), secret: response.token ?? null };
}
