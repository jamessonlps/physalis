import { queryKeys } from './index';

export const githubKeys = {
  all: (workspaceId: string) => ['workspace', workspaceId, 'github'] as const,
  settings: (workspaceId: string) => ['workspace', workspaceId, 'github', 'settings'] as const,
  taskPullRequests: (workspaceId: string, taskRef: string) => ['workspace', workspaceId, 'github', 'task-pull-requests', taskRef] as const,
};

export function keysAffectedByPullRequestWrite(workspaceId: string, taskRef: string): (readonly unknown[])[] {
  return [githubKeys.taskPullRequests(workspaceId, taskRef), queryKeys.activity(workspaceId, taskRef)];
}

export function keysAffectedByGithubTokenWrite(workspaceId: string): (readonly unknown[])[] {
  return [githubKeys.all(workspaceId)];
}
