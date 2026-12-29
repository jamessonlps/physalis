import { m } from '@physalis/i18n';
import type { HierarchyTarget } from '@physalis/ui';
import {
  ListDocsOutput,
  PAGE_LIMIT_MAX,
  DocOutput,
  CreateDocResponse,
  RenameDocResponse,
  MoveDocResponse,
  type MoveDocInput,
  type DocSummary as ApiDocSummary,
  type DocOutput as ApiDocOutput,
  type CreateDocInput,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';

export const NEW_DOC_TITLE = m.activity.untitledDoc;

function locationQuery(target: HierarchyTarget | null): { spaceId?: string; folderId?: string; listId?: string } {
  if (target === null) return {};
  if (target.kind === 'space') return { spaceId: target.id };
  if (target.kind === 'folder') return { folderId: target.id };
  return { listId: target.id };
}

export async function fetchDocs(
  client: ApiClient,
  workspaceId: string,
  target: HierarchyTarget | null,
  signal?: AbortSignal,
): Promise<ApiDocSummary[]> {
  const docs: ApiDocSummary[] = [];
  let cursor: string | null = null;
  try {
    do {
      const page: ListDocsOutput = await client.read({
        path: workspacePath(workspaceId, 'docs'),
        query: { ...locationQuery(target), limit: PAGE_LIMIT_MAX, cursor },
        schema: ListDocsOutput,
        ...withSignal(signal),
      });
      docs.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor !== null);
  } catch (error) {
    if (target !== null && isApiError(error) && error.kind === 'not-found') return [];
    throw error;
  }
  return docs;
}

function isInvalidLocator(error: unknown): boolean {
  return isApiError(error) && error.kind === 'validation' && error.issues.some((issue) => issue.code === 'invalid_locator');
}

export async function fetchDoc(client: ApiClient, workspaceId: string, idOrRef: string, signal?: AbortSignal): Promise<ApiDocOutput | null> {
  try {
    return await client.read({ path: workspacePath(workspaceId, 'docs', idOrRef), schema: DocOutput, ...withSignal(signal) });
  } catch (error) {
    if ((isApiError(error) && error.kind === 'not-found') || isInvalidLocator(error)) return null;
    throw error;
  }
}

export interface DocInitialContent {
  title: string;
  contentMd: string;
}

export async function createDoc(client: ApiClient, workspaceId: string, parent: HierarchyTarget, initial?: DocInitialContent): Promise<string> {
  const body: CreateDocInput = {
    title: initial?.title ?? NEW_DOC_TITLE,
    location: { kind: parent.kind, id: parent.id },
    ...(initial === undefined ? {} : { contentMd: initial.contentMd }),
  };
  const created = await client.write({ method: 'POST', path: workspacePath(workspaceId, 'docs'), body, schema: CreateDocResponse });
  return created.ref;
}

export async function renameDoc(client: ApiClient, workspaceId: string, ref: string, title: string): Promise<string> {
  const renamed = await client.write({
    method: 'PATCH',
    path: workspacePath(workspaceId, 'docs', ref),
    body: { title },
    schema: RenameDocResponse,
  });
  return renamed.title;
}

export async function moveDoc(client: ApiClient, workspaceId: string, ref: string, body: MoveDocInput): Promise<MoveDocResponse> {
  return client.write({ method: 'POST', path: workspacePath(workspaceId, 'docs', ref, 'move'), body, schema: MoveDocResponse });
}
