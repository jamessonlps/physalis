import {
  GithubCredentialWrite,
  GithubSettingsOutput,
  LinkPullRequestResponse,
  TaskPullRequestsOutput,
  UnlinkPullRequestResponse,
  type LinkPullRequestInput,
  type SetGithubCredentialInput,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export function fetchGithubSettings(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<GithubSettingsOutput> {
  return client.read({ path: workspacePath(workspaceId, 'github'), schema: GithubSettingsOutput, ...withSignal(signal) });
}

export function putGithubCredential(client: ApiClient, workspaceId: string, token: string): Promise<GithubCredentialWrite> {
  const body: SetGithubCredentialInput = { token };
  return client.write({ method: 'PUT', path: workspacePath(workspaceId, 'github', 'credential'), body, schema: GithubCredentialWrite });
}

export function deleteGithubCredential(client: ApiClient, workspaceId: string): Promise<GithubCredentialWrite> {
  return client.write({ method: 'DELETE', path: workspacePath(workspaceId, 'github', 'credential'), schema: GithubCredentialWrite });
}

export function fetchTaskPullRequests(client: ApiClient, workspaceId: string, taskIdOrRef: string, signal?: AbortSignal): Promise<TaskPullRequestsOutput> {
  return client.read({ path: workspacePath(workspaceId, 'tasks', taskIdOrRef, 'pull-requests'), schema: TaskPullRequestsOutput, ...withSignal(signal) });
}

export function postTaskPullRequest(client: ApiClient, workspaceId: string, taskId: string, url: string): Promise<LinkPullRequestResponse> {
  const body: LinkPullRequestInput = { url };
  return client.write({ method: 'POST', path: workspacePath(workspaceId, 'tasks', taskId, 'pull-requests'), body, schema: LinkPullRequestResponse });
}

export function deleteTaskPullRequest(client: ApiClient, workspaceId: string, taskId: string, pullRequestId: string): Promise<UnlinkPullRequestResponse> {
  return client.write({
    method: 'DELETE',
    path: workspacePath(workspaceId, 'tasks', taskId, 'pull-requests', pullRequestId),
    schema: UnlinkPullRequestResponse,
  });
}
