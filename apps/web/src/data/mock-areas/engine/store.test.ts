import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CONNECTION_ID, PAST_SESSION_ID, PROTOTYPE_PASSWORD, SESSION_ID, taskId } from '../seed/seed';
import { weekStartOf } from '../../../api/mappers/my-work-week';
import { groupedTasks, listPage, myWork } from '../selectors/lists';
import { searchTasks } from '../selectors/search';
import { sessionOf, sessionChanges, sessionsOf, tokensOf } from '../selectors/sessions';
import { taskByRef } from '../selectors/base';
import {
  DEFAULT_VIEW,
  MAX_SIGN_IN_ATTEMPTS,
  PAGE_SIZE,
  applyUndo,
  createNode,
  createToken,
  getState,
  moveTask,
  renameNode,
  reorderTask,
  resetState,
  revokeToken,
  setSimulation,
  signIn,
  undoPlan,
  updateTask,
  updateToken,
} from './store';

function task(n: number) {
  const record = getState().tasks[taskId(n)];
  if (!record) throw new Error(`TASK-${String(n)} absent from the mock data`);
  return record;
}

beforeEach(() => {
  resetState();
});

describe('fictitious data', () => {
  it('have about 40 tasks, with overdue and this week\'s ones on any day of the week', () => {
    vi.useFakeTimers();
    try {
      for (let day = 0; day < 7; day += 1) {
        vi.setSystemTime(new Date(Date.UTC(2026, 10, 22 + day, 15)));
        resetState();
        expect(Object.keys(getState().tasks).length).toBeGreaterThanOrEqual(40);
        const work = myWork(getState(), weekStartOf(getState().today));
        expect(work.overdue.tasks.length, getState().today).toBeGreaterThan(0);
        expect(work.week.tasks.length, getState().today).toBeGreaterThan(0);
      }
    } finally {
      vi.useRealTimers();
      resetState();
    }
  });
});

describe('expected revision', () => {
  it('applies the change and increments the revision', () => {
    const before = task(107);
    const result = updateTask(before.id, { priority: 'urgent' }, before.revision);
    expect(result).toEqual({ ok: true, changed: true });
    expect(task(107).revision).toBe(before.revision + 1);
    expect(task(107).priority).toBe('urgent');
  });

  it('returns a conflict with an old revision and does not overwrite', () => {
    const before = task(107);
    updateTask(before.id, { priority: 'urgent' }, before.revision);
    const stale = updateTask(before.id, { priority: 'none' }, before.revision);
    expect(stale.ok).toBe(false);
    expect(task(107).priority).toBe('urgent');
  });

  it('simulates the Codex write on TASK-104 before your edit', () => {
    const before = task(104);
    const result = updateTask(before.id, { priority: 'high' }, before.revision);
    expect(result.ok).toBe(false);
    if (!result.ok && result.reason === 'conflict') {
      expect(result.conflict.actorId).toBe('a-codex');
      expect(result.conflict.yourFields).toEqual(['priority']);
    }
    expect(task(104).priority).toBe('urgent');
    expect(task(104).revision).toBe(before.revision + 1);
  });
});

describe('board', () => {
  it('moves between columns and changes the status', () => {
    const before = task(112);
    const result = moveTask(before.id, 'backend:review', null, before.revision);
    expect(result.ok).toBe(true);
    expect(task(112).statusId).toBe('backend:review');
  });

  it('with manual ordering, positions between the neighbors', () => {
    const moving = task(114);
    const first = task(104);
    const second = task(107);
    moveTask(moving.id, 'backend:to-do', { beforeId: first.id, afterId: second.id }, moving.revision);
    expect(task(114).position).toBeGreaterThan(first.position);
    expect(task(114).position).toBeLessThan(second.position);
  });
});

describe('undo import', () => {
  it('separates what will be archived, restored, kept and in conflict', () => {
    const plan = undoPlan(getState(), SESSION_ID);
    const byEffect = (effect: string) => plan.filter((item) => item.effect === effect).map((item) => item.taskId);
    expect(byEffect('archive')).toHaveLength(5);
    expect(byEffect('restore')).toEqual([taskId(108)]);
    expect(byEffect('preserve').sort()).toEqual([taskId(106), taskId(131)].sort());
    expect(byEffect('conflict')).toEqual([taskId(132)]);
  });

  it('archives the created ones and restores the status the session changed', () => {
    const count = applyUndo(SESSION_ID);
    expect(count).toBe(6);
    expect(task(128).archived).toBe(true);
    expect(task(108).statusId).toBe('backend:to-do');
    expect(task(131).archived).toBe(false);
    expect(undoPlan(getState(), SESSION_ID)).toEqual([]);
  });
});

describe('lexical search', () => {
  it('ignores accents and also searches the description', () => {
    const { hits } = searchTasks(getState(), 'éxpected revision');
    expect(hits.map((hit) => hit.task.ref)).toContain('TASK-108');
  });

  it('finds by ref', () => {
    const { hits } = searchTasks(getState(), 'task-104');
    expect(hits[0]?.task.ref).toBe('TASK-104');
  });

  it('without the meaning search, only the words count, but the descriptions are still searched', () => {
    setSimulation({ degradedSearch: true });
    const { hits, degraded } = searchTasks(getState(), 'debit');
    expect(degraded).toBe(true);
    expect(hits.map((hit) => hit.task.ref)).toEqual(['TASK-104']);
  });
});

describe('list', () => {
  it('groups by status in the list\'s order and sorts by due date', () => {
    const groups = groupedTasks(getState(), 'backend', { ...DEFAULT_VIEW, sort: 'due' });
    expect(groups.map((group) => group.status.name)).toEqual(['To do', 'In progress', 'In review', 'Done']);
    const dues = groups[0]?.tasks.map((item) => item.dueDate).filter((due) => due !== null) ?? [];
    expect([...dues].sort()).toEqual(dues);
  });

  it('finds a task by ref without distinguishing case', () => {
    expect(taskByRef(getState(), 'task-108')?.id).toBe(taskId(108));
  });
});

describe('assignee', () => {
  it('changes the assignee with the expected revision', () => {
    const before = task(107);
    const result = updateTask(before.id, { assigneeId: 'a-codex' }, before.revision);
    expect(result.ok).toBe(true);
    expect(task(107).assigneeId).toBe('a-codex');
  });
});

describe('paged list', () => {
  it('returns the first page and the total, grouped by status and by priority', () => {
    const page = listPage(getState(), 'backend', DEFAULT_VIEW, PAGE_SIZE);
    expect(page.loaded).toBe(PAGE_SIZE);
    expect(page.total).toBeGreaterThan(PAGE_SIZE);
    const byStatus = page.groups.reduce((sum, group) => sum + group.tasks.length, 0);
    const byPriority = page.priorityGroups.reduce((sum, group) => sum + group.tasks.length, 0);
    expect(byStatus).toBe(PAGE_SIZE);
    expect(byPriority).toBe(PAGE_SIZE);
  });

  it('reorders within the group without changing the status', () => {
    const moving = task(114);
    const first = task(104);
    const second = task(107);
    reorderTask(moving.id, { beforeId: first.id, afterId: second.id }, moving.revision);
    expect(task(114).statusId).toBe(moving.statusId);
    expect(task(114).position).toBeGreaterThan(first.position);
    expect(task(114).position).toBeLessThan(second.position);
  });
});

describe('hierarchy', () => {
  it('creates a list in a folder with the default statuses and renames it', () => {
    const id = createNode('list', { kind: 'folder', id: 'f-v00' }, 'Infra');
    const list = getState().lists.find((item) => item.id === id);
    expect(list?.spaceId).toBe('sp-physalis');
    expect(list?.statuses.map((status) => status.name)).toEqual(['To do', 'In progress', 'Done']);
    expect(list?.statuses.map((status) => status.group)).toEqual(['not-started', 'active', 'closed']);
    if (id) renameNode('list', id, 'Infrastructure');
    expect(getState().lists.find((item) => item.id === id)?.name).toBe('Infrastructure');
  });
});

describe('[web:connections] connections and work periods in the simulated mode', () => {
  it('[web:connections] the seed has a read and write connection on the whole workspace with two periods, and a read-only one in two spaces', () => {
    const [claude, codex] = tokensOf(getState());
    expect(claude).toMatchObject({ id: CONNECTION_ID, scopes: ['tasks:write', 'attachments:write', 'docs:write', 'docs:archive', 'structure:write'], places: [{ target: { kind: 'workspace' }, path: [] }] });
    expect(codex?.scopes).toEqual([]);
    expect(codex?.places.map((place) => place.path.map((segment) => segment.name).join(' › '))).toEqual(['Physalis', 'Personal']);
    expect(sessionsOf(getState(), CONNECTION_ID).map((period) => [period.id, period.state])).toEqual([
      [SESSION_ID, 'open'],
      [PAST_SESSION_ID, 'closed'],
    ]);
    expect(sessionsOf(getState(), 'tok-codex')).toEqual([]);
  });

  it('[web:connections] creating makes the agent with the connection name and a psp_ text; editing renames the agent; revoking keeps the history', () => {
    const created = createToken({ name: 'Aider on the laptop', scopes: ['docs:write'], places: [{ kind: 'space', id: 'sp-personal' }], expiresInDays: 30 });
    expect(created.secret).toMatch(/^psp_[A-Za-z0-9]{43}$/);
    const token = getState().tokens.find((item) => item.id === created.tokenId);
    expect(token).toMatchObject({ scopes: ['docs:write'], places: [{ kind: 'space', id: 'sp-personal' }], revokedAt: null });
    expect(getState().actors[token?.agentId ?? '']?.name).toBe('Aider on the laptop');

    expect(updateToken(created.tokenId, { name: 'Aider', scopes: [], places: [{ kind: 'workspace' }] })).toBe(true);
    expect(getState().actors[token?.agentId ?? '']?.name).toBe('Aider');
    expect(getState().tokens.find((item) => item.id === created.tokenId)).toMatchObject({ name: 'Aider', scopes: [], places: [{ kind: 'workspace' }] });
    expect(updateToken('does-not-exist', { name: 'x', scopes: [], places: [{ kind: 'workspace' }] })).toBe(false);

    revokeToken(CONNECTION_ID);
    expect(getState().tokens.find((item) => item.id === CONNECTION_ID)?.revokedAt).toBe(getState().now);
    expect(updateToken(CONNECTION_ID, { name: 'x', scopes: [], places: [{ kind: 'workspace' }] })).toBe(false);
    expect(sessionsOf(getState(), CONNECTION_ID)).toHaveLength(2);
  });

  it('[web:connections] a connection without validity has none; undoing the open period ends it', () => {
    const created = createToken({ name: 'No expiration', scopes: [], places: [{ kind: 'workspace' }], expiresInDays: null });
    expect(getState().tokens.find((item) => item.id === created.tokenId)?.expiresAt).toBeNull();
    applyUndo(SESSION_ID);
    expect(sessionOf(getState())).toMatchObject({ state: 'closed', endedAt: getState().now });
  });

  it('lists what the period did', () => {
    const changes = sessionChanges(getState(), SESSION_ID);
    expect(changes.some((change) => change.kind === 'list' && change.title === 'Brain and search')).toBe(true);
  });
});

describe('sign in', () => {
  it('blocks after many wrong passwords', () => {
    const email = getState().account.email;
    for (let attempt = 1; attempt < MAX_SIGN_IN_ATTEMPTS; attempt += 1) expect(signIn(email, 'wrong')).toBe('invalid-credentials');
    expect(signIn(email, 'wrong')).toBe('too-many-attempts');
    expect(signIn(email, PROTOTYPE_PASSWORD)).toBe('too-many-attempts');
  });

  it('signs in with the prototype\'s password', () => {
    expect(signIn(getState().account.email, PROTOTYPE_PASSWORD)).toBe('ok');
  });
});
