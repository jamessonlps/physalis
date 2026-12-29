import type { CoreDeps } from '../../../shared/persistence/index.ts';
import type { GithubCoreApi } from '../domain/port.ts';
import { readGithubSettings, removeGithubCredentialOutcome, setGithubCredentialOutcome } from './github-credential.ts';
import { linkPullRequestOutcome, listTaskPullRequests, unlinkPullRequestOutcome } from './task-pull-requests.ts';

export function createGithubCore({ db, jobQueue, secretsKey }: Pick<CoreDeps, 'db' | 'jobQueue' | 'secretsKey'>): GithubCoreApi {
  return {
    readGithubSettings: (context) => readGithubSettings(db, secretsKey, context),
    setGithubCredential: (context, input, idempotencyKey) => setGithubCredentialOutcome(db, secretsKey, jobQueue, context, input, idempotencyKey),
    removeGithubCredential: (context, idempotencyKey) => removeGithubCredentialOutcome(db, jobQueue, context, idempotencyKey),
    listTaskPullRequests: (context, idOrRef) => listTaskPullRequests(db, context, idOrRef),
    linkPullRequest: (context, taskId, input, idempotencyKey) => linkPullRequestOutcome(db, jobQueue, context, taskId, input, idempotencyKey),
    unlinkPullRequest: (context, taskId, pullRequestId, idempotencyKey) => unlinkPullRequestOutcome(db, context, taskId, pullRequestId, idempotencyKey),
  };
}
