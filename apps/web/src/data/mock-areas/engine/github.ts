import { GITHUB_TOKEN_MAX, parsePullRequestRef, TASK_PULL_REQUESTS_MAX } from '@physalis/contracts';
import type { PullRequestState } from '@physalis/ui';

import { LINKED_PULL_REQUEST_ACTION, pullRequestLabel, UNLINKED_PULL_REQUEST_ACTION } from '../../../api/presenters/activity';
import type { GithubCredentialResult, PullRequestLinkResult, PullRequestUnlinkResult } from '../../../api/presenters/github';
import { appendActivity, getState, mutate } from './store';
import type { AppState, PullRequestRecord } from './types';

export const SIMULATED_GITHUB_MS = 1_500;

const STATES: readonly PullRequestState[] = ['open', 'draft', 'merged', 'closed'];

export function simulatedRead(record: PullRequestRecord, state: AppState): Partial<PullRequestRecord> {
  const credential = state.github.credential;
  if (credential.state !== 'ok') return { sync: credential.state === 'rejected' ? 'token-rejected' : 'no-token', checkedAt: state.now };
  return {
    sync: 'ok',
    checkedAt: state.now,
    state: STATES[record.number % STATES.length] ?? 'open',
    title: record.title ?? `Change ${String(record.number)} in ${record.repo}`,
    authorLogin: record.authorLogin ?? credential.login,
  };
}

function isDue(item: PullRequestRecord, tokenOk: boolean): boolean {
  if (item.sync === 'no-access' || item.sync === 'error') return false;
  if (item.sync === 'pending') return true;
  if (item.sync === 'no-token' || item.sync === 'token-rejected') return tokenOk;
  return !tokenOk && item.state !== 'merged';
}

export function runRound(state: AppState): AppState {
  const credential =
    state.github.credential.state === 'pending' ? { ...state.github.credential, state: 'ok' as const, login: 'octocat', checkedAt: state.now } : state.github.credential;
  const next: AppState = { ...state, github: { ...state.github, credential } };
  return { ...next, pullRequests: next.pullRequests.map((item) => (isDue(item, credential.state === 'ok') ? { ...item, ...simulatedRead(item, next) } : item)) };
}

let readTimer: number | null = null;

function scheduleRound() {
  if (readTimer !== null) window.clearTimeout(readTimer);
  readTimer = window.setTimeout(() => {
    readTimer = null;
    mutate(runRound);
  }, SIMULATED_GITHUB_MS);
}

function noted(current: AppState, taskId: string, action: string, label: string): AppState {
  return appendActivity(current, {
    taskId,
    actorId: current.currentActorId,
    at: current.now,
    kind: 'content',
    changes: [],
    sessionId: null,
    relatedTaskId: null,
    note: { action, to: label },
  });
}

export function linkPullRequest(taskId: string, text: string): PullRequestLinkResult {
  const ref = parsePullRequestRef(text);
  if (ref === null) return 'invalid';
  const current = getState();
  const task = current.tasks[taskId];
  if (!task) return 'missing';
  if (task.archived) return 'task-archived';
  const mine = current.pullRequests.filter((item) => item.taskId === taskId);
  const same = (item: PullRequestRecord) => item.owner.toLowerCase() === ref.owner.toLowerCase() && item.repo.toLowerCase() === ref.repo.toLowerCase() && item.number === ref.number;
  if (mine.some(same)) return 'already-linked';
  if (mine.length >= TASK_PULL_REQUESTS_MAX) return 'limit';
  mutate((state) => {
    const record: PullRequestRecord = { id: `pr-n${String(state.nextId)}`, taskId, ...ref, title: null, state: null, authorLogin: null, sync: 'pending', checkedAt: null, at: state.now };
    const next: AppState = { ...state, nextId: state.nextId + 1, pullRequests: [...state.pullRequests, record] };
    return noted(next, taskId, LINKED_PULL_REQUEST_ACTION, pullRequestLabel(ref));
  });
  scheduleRound();
  return 'ok';
}

export function unlinkPullRequest(pullRequestId: string): PullRequestUnlinkResult {
  const record = getState().pullRequests.find((item) => item.id === pullRequestId);
  if (!record) return 'already-unlinked';
  const task = getState().tasks[record.taskId];
  if (!task) return 'missing';
  if (task.archived) return 'task-archived';
  mutate((state) => noted({ ...state, pullRequests: state.pullRequests.filter((item) => item.id !== pullRequestId) }, record.taskId, UNLINKED_PULL_REQUEST_ACTION, pullRequestLabel(record)));
  return 'ok';
}

export function saveGithubToken(token: string): GithubCredentialResult {
  const current = getState();
  if (current.github.secretsKeyMissing) return 'secrets-unavailable';
  if (token.trim() === '' || /\s/.test(token.trim()) || token.trim().length > GITHUB_TOKEN_MAX) return 'invalid';
  mutate((state) => ({ ...state, github: { ...state.github, credential: { state: 'pending', login: null, setAt: state.now, checkedAt: null } } }));
  scheduleRound();
  return 'ok';
}

export function removeGithubToken(): GithubCredentialResult {
  mutate((state) => ({ ...state, github: { ...state.github, credential: { state: 'missing', login: null, setAt: null, checkedAt: null } } }));
  scheduleRound();
  return 'ok';
}
