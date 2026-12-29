import type { ExecutionContextInput, GithubSettingsOutput, TaskPullRequestsOutput } from '@physalis/contracts';
import type { GithubCredentialWriteResult, LinkPullRequestResult, UnlinkPullRequestResult } from './results.ts';

export interface GithubCoreApi {
  readGithubSettings(context: ExecutionContextInput): Promise<GithubSettingsOutput>;
  setGithubCredential(context: ExecutionContextInput, input: unknown, idempotencyKey: string): Promise<GithubCredentialWriteResult>;
  removeGithubCredential(context: ExecutionContextInput, idempotencyKey: string): Promise<GithubCredentialWriteResult>;
  listTaskPullRequests(context: ExecutionContextInput, idOrRef: string): Promise<TaskPullRequestsOutput>;
  linkPullRequest(context: ExecutionContextInput, taskId: string, input: unknown, idempotencyKey: string): Promise<LinkPullRequestResult>;
  unlinkPullRequest(context: ExecutionContextInput, taskId: string, pullRequestId: string, idempotencyKey: string): Promise<UnlinkPullRequestResult>;
}
