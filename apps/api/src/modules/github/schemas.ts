import {
  GithubCredentialWrite,
  GithubSettingsOutput,
  LinkPullRequestInput,
  SetGithubCredentialInput,
  TaskPullRequest,
  TaskPullRequestsOutput,
  UnlinkPullRequestResponse,
} from '@physalis/contracts';
import '@hono/zod-openapi';

export const GithubSettingsSchema = GithubSettingsOutput.extend({}).openapi('GithubSettings');
export const SetGithubCredentialBodySchema = SetGithubCredentialInput.extend({}).openapi('SetGithubCredentialBody');
export const GithubCredentialWriteSchema = GithubCredentialWrite.extend({}).openapi('GithubCredentialWrite');
export const TaskPullRequestSchema = TaskPullRequest.extend({}).openapi('TaskPullRequest');
export const TaskPullRequestsSchema = TaskPullRequestsOutput.extend({}).openapi('TaskPullRequests');
export const LinkPullRequestBodySchema = LinkPullRequestInput.extend({}).openapi('LinkPullRequestBody');
export const UnlinkPullRequestResponseSchema = UnlinkPullRequestResponse.extend({}).openapi('UnlinkPullRequestResponse');
