import {
  BackupOverview,
  UpdateBackupDestinationResponse,
  BackupFolderListing,
  RequestDestinationValidationResponse,
  type UpdateBackupDestinationInput,
} from '@physalis/contracts';
import type { BackupDestinationInput } from '@physalis/ui';

import type { ApiClient } from '../core/client';
import { isApiError, type ApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchBackupOverview(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<BackupOverview> {
  return client.read({ path: workspacePath(workspaceId, 'backup'), schema: BackupOverview, ...withSignal(signal) });
}

export async function updateBackupDestination(
  client: ApiClient,
  workspaceId: string,
  input: UpdateBackupDestinationInput,
): Promise<UpdateBackupDestinationResponse> {
  return client.write({
    method: 'PUT',
    path: workspacePath(workspaceId, 'backup', 'destination'),
    body: input,
    schema: UpdateBackupDestinationResponse,
  });
}

export async function fetchBackupFolders(client: ApiClient, workspaceId: string, path: string, signal?: AbortSignal): Promise<BackupFolderListing | null> {
  try {
    return await client.read({
      path: workspacePath(workspaceId, 'backup', 'folders'),
      query: { path: path === '' ? null : path },
      schema: BackupFolderListing,
      ...withSignal(signal),
    });
  } catch (error) {
    if (isApiError(error) && error.kind === 'unavailable' && hasIssueCode(error, 'folder_browser_unavailable')) return null;
    throw error;
  }
}

export function hasIssueCode(error: ApiError, code: string): boolean {
  return error.issues.some((issue) => issue.code === code);
}

export async function requestDestinationValidation(client: ApiClient, workspaceId: string): Promise<RequestDestinationValidationResponse> {
  return client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'backup', 'destination', 'validation'),
    schema: RequestDestinationValidationResponse,
  });
}

export function toDestinationInput(input: BackupDestinationInput): UpdateBackupDestinationInput {
  if (input.kind === 'folder') return { kind: 'folder', path: input.path };
  const { secretAccessKey, ...fields } = input;
  return secretAccessKey === null ? fields : { ...fields, secretAccessKey };
}
