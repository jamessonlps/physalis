import {
  CreateTaskDocLinkResponse,
  DeleteTaskLinkResponse,
  ItemReferencesOutput,
  REFERENCES_PAGE_DEFAULT,
  type CreateTaskDocLinkInput,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';
import { fetchDoc } from './docs';

export const REFERENCES_PAGE_SIZE = REFERENCES_PAGE_DEFAULT;

export function fetchTaskDocs(
  client: ApiClient,
  workspaceId: string,
  taskIdOrRef: string,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<ItemReferencesOutput> {
  return client.read({
    path: workspacePath(workspaceId, 'tasks', taskIdOrRef, 'docs'),
    query: { cursor, limit: REFERENCES_PAGE_SIZE },
    schema: ItemReferencesOutput,
    ...withSignal(signal),
  });
}

export function fetchDocReferences(
  client: ApiClient,
  workspaceId: string,
  docIdOrRef: string,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<ItemReferencesOutput> {
  return client.read({
    path: workspacePath(workspaceId, 'docs', docIdOrRef, 'references'),
    query: { cursor, limit: REFERENCES_PAGE_SIZE },
    schema: ItemReferencesOutput,
    ...withSignal(signal),
  });
}

export function linkTaskDoc(client: ApiClient, workspaceId: string, taskId: string, docId: string): Promise<CreateTaskDocLinkResponse> {
  const body: CreateTaskDocLinkInput = { docId };
  return client.write({ method: 'POST', path: workspacePath(workspaceId, 'tasks', taskId, 'docs'), body, schema: CreateTaskDocLinkResponse });
}

export function unlinkTaskDoc(client: ApiClient, workspaceId: string, taskId: string, linkId: string): Promise<DeleteTaskLinkResponse> {
  return client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'tasks', taskId, 'docs', linkId), schema: DeleteTaskLinkResponse });
}

export async function activeDocIdOf(client: ApiClient, workspaceId: string, ref: string): Promise<string | null> {
  const doc = await fetchDoc(client, workspaceId, ref);
  return doc === null ? null : doc.id;
}
