import { skipToken, useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { fetchGithubSettings, fetchTaskPullRequests } from '../../api/endpoints/github';
import { hasPendingPullRequest, toGithubCredentialView, toPullRequestRow } from '../../api/mappers/github';
import { githubKeys, keysAffectedByGithubTokenWrite, keysAffectedByPullRequestWrite } from '../../api/query-keys/github';
import { linkPullRequestToTask, removeGithubToken, saveGithubToken, unlinkPullRequestFromTask } from '../../api/workflows/github';
import type { DataHooks, GithubSettingsActions, TaskPullRequestActions } from '../hook-types';
import { api } from '../source';
import { PENDING, toQueryResult, useActiveWorkspaceId, useInvalidate } from './shared';

const GITHUB_PENDING_POLL_MS = 5_000;

function useTaskPullRequests(taskRef: string | undefined): ReturnType<DataHooks['useTaskPullRequests']> {
  const workspaceId = useActiveWorkspaceId();
  const found = useQuery({
    queryKey: githubKeys.taskPullRequests(workspaceId ?? '', taskRef ?? ''),
    queryFn: workspaceId === null || taskRef === undefined ? skipToken : ({ signal }) => fetchTaskPullRequests(api, workspaceId, taskRef, signal),
    select: (output) => output.items,
    refetchInterval: (query) => (hasPendingPullRequest(query.state.data?.items ?? []) ? GITHUB_PENDING_POLL_MS : false),
    meta: { routeOnError: false },
  });
  const rows = useMemo(() => found.data?.map(toPullRequestRow), [found.data]);
  if (rows !== undefined) return { status: 'success', data: rows, error: null };
  return found.isError ? { status: 'error', data: undefined, error: found.error } : PENDING;
}

function useTaskPullRequestActions(taskId: string | undefined, taskRef: string | undefined): TaskPullRequestActions {
  const workspaceId = useActiveWorkspaceId();
  const keysOf = useCallback((id: string) => keysAffectedByPullRequestWrite(id, taskRef ?? ''), [taskRef]);
  const invalidate = useInvalidate(keysOf);
  const { mutateAsync: link } = useMutation({
    mutationFn: async (text: string) => (workspaceId === null || taskId === undefined ? ('missing' as const) : linkPullRequestToTask(api, workspaceId, taskId, text)),
    onSettled: invalidate,
  });
  const { mutateAsync: unlink } = useMutation({
    mutationFn: async (pullRequestId: string) =>
      workspaceId === null || taskId === undefined ? ('missing' as const) : unlinkPullRequestFromTask(api, workspaceId, taskId, pullRequestId),
    onSettled: invalidate,
  });
  return useMemo(() => ({ link, unlink }), [link, unlink]);
}

function useGithubSettings(): ReturnType<DataHooks['useGithubSettings']> {
  const workspaceId = useActiveWorkspaceId();
  const found = useQuery({
    queryKey: githubKeys.settings(workspaceId ?? ''),
    queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchGithubSettings(api, workspaceId, signal),
    select: (output) => ({ credential: toGithubCredentialView(output.credential), secretsKeyMissing: output.secretsKey === 'missing' }),
    refetchInterval: (query) => (query.state.data?.credential.state === 'pending' ? GITHUB_PENDING_POLL_MS : false),
  });
  return toQueryResult(found);
}

function useGithubSettingsActions(): GithubSettingsActions {
  const workspaceId = useActiveWorkspaceId();
  const invalidate = useInvalidate(keysAffectedByGithubTokenWrite);
  const { mutateAsync: save } = useMutation({
    mutationFn: async (token: string) => (workspaceId === null ? ('failed' as const) : saveGithubToken(api, workspaceId, token)),
    onSettled: invalidate,
  });
  const { mutateAsync: remove } = useMutation({
    mutationFn: async () => (workspaceId === null ? ('failed' as const) : removeGithubToken(api, workspaceId)),
    onSettled: invalidate,
  });
  return useMemo(() => ({ save, remove: () => remove() }), [save, remove]);
}

export const githubHooks: Pick<DataHooks, 'useTaskPullRequests' | 'useTaskPullRequestActions' | 'useGithubSettings' | 'useGithubSettingsActions'> = {
  useTaskPullRequests,
  useTaskPullRequestActions,
  useGithubSettings,
  useGithubSettingsActions,
};
