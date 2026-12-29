import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as github from './engine/github';
import { getState, mutate, resetState } from './engine/store';

const taskId = (ref: string) => Object.values(getState().tasks).find((task) => task.ref === ref)?.id ?? '';
const rowsOf = (ref: string) => getState().pullRequests.filter((item) => item.taskId === taskId(ref));
const syncsOf = (ref: string) => rowsOf(ref).map((item) => item.sync);

beforeEach(() => {
  resetState();
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('[web:mock-github] the simulated GitHub follows the server and the worker', () => {
  it('[web:mock-github] a new link waits for the round of the worker, which reads it with the token that is good', () => {
    expect(github.linkPullRequest(taskId('TASK-104'), 'octo/app#7')).toBe('ok');
    expect(syncsOf('TASK-104')).toEqual(['no-access', 'pending']);
    vi.advanceTimersByTime(github.SIMULATED_GITHUB_MS);
    const read = rowsOf('TASK-104').find((item) => item.number === 7);
    expect(read).toMatchObject({ sync: 'ok', title: 'Change 7 in app', authorLogin: 'octocat' });
    expect(rowsOf('TASK-104').find((item) => item.number === 440)?.sync).toBe('no-access');
  });

  it('[web:mock-github] saving a token changes only the token at once; the round checks it and reads what waited for it', () => {
    mutate((state) => ({
      ...state,
      github: { ...state.github, credential: { state: 'rejected', login: null, setAt: state.now, checkedAt: state.now } },
      pullRequests: state.pullRequests.map((item) => (item.taskId === taskId('TASK-135') ? { ...item, sync: 'token-rejected' as const } : item)),
    }));
    expect(github.saveGithubToken('ghp_new')).toBe('ok');
    expect(getState().github.credential.state).toBe('pending');
    expect(syncsOf('TASK-135')).toEqual(['token-rejected', 'token-rejected', 'token-rejected', 'token-rejected']);
    vi.advanceTimersByTime(github.SIMULATED_GITHUB_MS);
    expect(getState().github.credential).toMatchObject({ state: 'ok', login: 'octocat' });
    expect(syncsOf('TASK-135')).toEqual(['ok', 'ok', 'ok', 'ok']);
  });

  it('[web:mock-github] removing the token changes only the token at once; the round marks the ones not merged, and the merged one stays', () => {
    expect(github.removeGithubToken()).toBe('ok');
    expect(getState().github.credential.state).toBe('missing');
    expect(syncsOf('TASK-135')).toEqual(['ok', 'ok', 'ok', 'ok']);
    vi.advanceTimersByTime(github.SIMULATED_GITHUB_MS);
    const byNumber = Object.fromEntries(rowsOf('TASK-135').map((item) => [item.number, item.sync]));
    expect(byNumber).toEqual({ 412: 'ok', 431: 'no-token', 433: 'no-token', 398: 'no-token' });
    expect(syncsOf('TASK-104')).toEqual(['no-access']);
  });

  it('[web:mock-github] without a token, a new link is read as waiting for it; with a rejected one, as rejected', () => {
    github.removeGithubToken();
    github.linkPullRequest(taskId('TASK-104'), 'octo/app#8');
    vi.advanceTimersByTime(github.SIMULATED_GITHUB_MS);
    expect(rowsOf('TASK-104').find((item) => item.number === 8)?.sync).toBe('no-token');
    mutate((state) => ({ ...state, github: { ...state.github, credential: { state: 'rejected', login: null, setAt: state.now, checkedAt: state.now } } }));
    github.linkPullRequest(taskId('TASK-104'), 'octo/app#9');
    vi.advanceTimersByTime(github.SIMULATED_GITHUB_MS);
    expect(rowsOf('TASK-104').find((item) => item.number === 9)?.sync).toBe('token-rejected');
  });

  it('[web:mock-github] the token is refused without the secrets key, with spaces and over the limit', () => {
    expect(github.saveGithubToken('   ')).toBe('invalid');
    expect(github.saveGithubToken('ghp with space')).toBe('invalid');
    expect(github.saveGithubToken('x'.repeat(1025))).toBe('invalid');
    mutate((state) => ({ ...state, github: { ...state.github, secretsKeyMissing: true } }));
    expect(github.saveGithubToken('ghp_new')).toBe('secrets-unavailable');
    expect(getState().github.credential.state).toBe('ok');
  });

  it('[web:mock-github] unlinking: a pull request that is gone is already unlinked, an archived task refuses and the history notes the unlink', () => {
    const first = rowsOf('TASK-135')[0];
    expect(first).toBeDefined();
    const id = first?.id ?? '';
    expect(github.unlinkPullRequest(id)).toBe('ok');
    expect(github.unlinkPullRequest(id)).toBe('already-unlinked');
    expect(getState().activity.some((entry) => entry.taskId === taskId('TASK-135') && entry.note?.action.includes('unlinked'))).toBe(true);
    const other = rowsOf('TASK-135')[0]?.id ?? '';
    mutate((state) => ({ ...state, tasks: { ...state.tasks, [taskId('TASK-135')]: { ...(state.tasks[taskId('TASK-135')] ?? failure()), archived: true } } }));
    expect(github.unlinkPullRequest(other)).toBe('task-archived');
    expect(rowsOf('TASK-135').some((item) => item.id === other)).toBe(true);
    mutate((state) => ({ ...state, pullRequests: [...state.pullRequests, { ...(state.pullRequests[0] ?? failure()), id: 'pr-orphan', taskId: 't-nonexistent' }] }));
    expect(github.unlinkPullRequest('pr-orphan')).toBe('missing');
  });
});

function failure(): never {
  throw new Error('seed without the expected record');
}
