import { pullRequestUrl } from '@physalis/contracts';
import type { TaskPullRequestRow } from '@physalis/ui';
import { useMemo } from 'react';

import type { DataHooks, GithubSettingsActions, GithubSettingsData, QueryResult, TaskPullRequestActions } from '../hook-types';
import * as github from './engine/github';
import type { AppState } from './engine/types';
import { failure, PENDING, settle, success, useAppState, useSimulatedPending } from './shared';

function rowsOf(state: AppState, taskRef: string): TaskPullRequestRow[] {
  const task = Object.values(state.tasks).find((item) => item.ref === taskRef);
  if (!task) return [];
  return state.pullRequests
    .filter((item) => item.taskId === task.id)
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
    .map((item) => ({
      id: item.id,
      owner: item.owner,
      repo: item.repo,
      number: item.number,
      url: pullRequestUrl(item),
      title: item.title,
      state: item.state,
      authorLogin: item.authorLogin,
      sync: item.sync,
      checkedAt: item.checkedAt,
    }));
}

function useTaskPullRequests(taskRef: string | undefined): QueryResult<TaskPullRequestRow[]> {
  const state = useAppState();
  const pending = useSimulatedPending(`task-pull-requests:${taskRef ?? ''}`, state.simulation.slow);
  const rows = useMemo(() => (taskRef === undefined ? null : rowsOf(state, taskRef)), [state, taskRef]);
  if (rows === null || pending) return PENDING;
  if (state.simulation.listError) return failure("Pull requests didn't load.");
  return success(rows);
}

function useTaskPullRequestActions(taskId: string | undefined): TaskPullRequestActions {
  return useMemo(
    () => ({
      link: (text) => settle(() => (taskId === undefined ? 'missing' : github.linkPullRequest(taskId, text))),
      unlink: (pullRequestId) => settle(() => github.unlinkPullRequest(pullRequestId)),
    }),
    [taskId],
  );
}

function useGithubSettings(): QueryResult<GithubSettingsData> {
  const state = useAppState();
  const pending = useSimulatedPending('github-settings', state.simulation.slow);
  const data = useMemo(() => ({ credential: state.github.credential, secretsKeyMissing: state.github.secretsKeyMissing }), [state.github]);
  if (pending) return PENDING;
  if (state.simulation.listError) return failure("GitHub settings didn't load.");
  return success(data);
}

const GITHUB_SETTINGS_ACTIONS: GithubSettingsActions = {
  save: (token) => settle(() => github.saveGithubToken(token)),
  remove: () => settle(() => github.removeGithubToken()),
};

function useGithubSettingsActions(): GithubSettingsActions {
  return GITHUB_SETTINGS_ACTIONS;
}

export const githubHooks: Pick<DataHooks, 'useTaskPullRequests' | 'useTaskPullRequestActions' | 'useGithubSettings' | 'useGithubSettingsActions'> = {
  useTaskPullRequests,
  useTaskPullRequestActions,
  useGithubSettings,
  useGithubSettingsActions,
};
