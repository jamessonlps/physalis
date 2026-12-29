import { parsePullRequestRef } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { deleteGithubCredential, deleteTaskPullRequest, postTaskPullRequest, putGithubCredential } from '../endpoints/github';
import {
  githubCredentialFailureOf,
  pullRequestLinkFailureOf,
  pullRequestUnlinkFailureOf,
  type GithubCredentialResult,
  type PullRequestLinkResult,
  type PullRequestUnlinkResult,
} from '../presenters/github';

export async function linkPullRequestToTask(client: ApiClient, workspaceId: string, taskId: string, text: string): Promise<PullRequestLinkResult> {
  if (parsePullRequestRef(text) === null) return 'invalid';
  try {
    await postTaskPullRequest(client, workspaceId, taskId, text.trim());
    return 'ok';
  } catch (error) {
    return pullRequestLinkFailureOf(error);
  }
}

export async function unlinkPullRequestFromTask(client: ApiClient, workspaceId: string, taskId: string, pullRequestId: string): Promise<PullRequestUnlinkResult> {
  try {
    await deleteTaskPullRequest(client, workspaceId, taskId, pullRequestId);
    return 'ok';
  } catch (error) {
    return pullRequestUnlinkFailureOf(error);
  }
}

export async function saveGithubToken(client: ApiClient, workspaceId: string, token: string): Promise<GithubCredentialResult> {
  try {
    await putGithubCredential(client, workspaceId, token);
    return 'ok';
  } catch (error) {
    return githubCredentialFailureOf(error);
  }
}

export async function removeGithubToken(client: ApiClient, workspaceId: string): Promise<GithubCredentialResult> {
  try {
    await deleteGithubCredential(client, workspaceId);
    return 'ok';
  } catch (error) {
    return githubCredentialFailureOf(error);
  }
}
