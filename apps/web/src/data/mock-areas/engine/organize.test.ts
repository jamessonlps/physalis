import { beforeEach, describe, expect, it } from 'vitest';

import { taskId } from '../seed/seed';
import * as content from './content';
import { approvePlan, archiveTasks, bulkChange, moveTasks, rejectPlan, restoreTasks, setParent, undoBulkChange, undoMove } from './organize';
import { archivedItemsOf, archivedMatching, parentCandidatesOf, pendingPlanCount } from '../selectors/organize';
import { linkCandidates } from '../selectors/task-detail';
import { getState, mutate, resetState, updateTask } from './store';
import { activeViewOf, changeView, createView, duplicateView, effectiveOptions, isDirty, saveAsNewView, saveView, savedViewsOf } from './views';

function task(n: number) {
  const record = getState().tasks[taskId(n)];
  if (!record) throw new Error(`TASK-${String(n)} absent`);
  return record;
}

beforeEach(() => {
  resetState();
});

describe('saved views', () => {
  it('the list starts with "Board" and the source "List", and the draft only lasts until "Save" or "Discard"', () => {
    const views = savedViewsOf(getState(), 'backend');
    expect(views.filter((view) => view.builtIn).map((view) => view.id)).toEqual(['board', 'list']);
    const listView = activeViewOf(getState(), 'backend', undefined, 'list');
    changeView('backend', listView, { groupBy: 'type' });
    expect(isDirty(getState(), 'backend', listView)).toBe(true);
    expect(effectiveOptions(getState(), 'backend', listView).groupBy).toBe('type');
    expect(listView.options.groupBy).toBe('status');
    saveView('backend', 'list');
    expect(isDirty(getState(), 'backend', listView)).toBe(false);
    expect(activeViewOf(getState(), 'backend', undefined, 'list').options.groupBy).toBe('type');
  });

  it('"Save as new view" creates another one and leaves the source view as it was', () => {
    const listView = activeViewOf(getState(), 'interface', undefined, 'list');
    changeView('interface', listView, { priorities: ['urgent'] });
    const id = saveAsNewView('interface', 'list', 'Urgent only');
    const created = savedViewsOf(getState(), 'interface').find((view) => view.id === id);
    expect(created?.options.priorities).toEqual(['urgent']);
    expect(activeViewOf(getState(), 'interface', undefined, 'list').options.priorities).toEqual([]);
    expect(isDirty(getState(), 'interface', listView)).toBe(false);
  });

  it('duplicates, and the source views do not leave', () => {
    const id = createView('backend', 'board', 'My board');
    expect(duplicateView('backend', id)).not.toBeNull();
    expect(savedViewsOf(getState(), 'backend').map((view) => view.name)).toContain('My board (copy)');
  });
});

describe('bulk edit', () => {
  it('applies to all, skips whoever changed in the middle, and undoes only what still applies', () => {
    const a = task(105);
    const b = task(114);
    updateTask(b.id, { priority: 'urgent' }, b.revision);
    const result = bulkChange(
      [
        { id: a.id, revision: a.revision },
        { id: b.id, revision: b.revision },
      ],
      { patch: { priority: 'high' }, addTagIds: ['tag-docs'] },
    );
    expect(result.changed).toBe(1);
    expect(result.skipped).toEqual([{ ref: 'TASK-114', reason: 'conflict' }]);
    expect(task(105).priority).toBe('high');
    expect(task(105).tagIds).toContain('tag-docs');
    expect(undoBulkChange(result.undo)).toEqual({ restored: 1, kept: 0, occurrences: 0, failure: null });
    expect(task(105).priority).toBe(a.priority);
    expect(task(105).tagIds).not.toContain('tag-docs');
  });

  it('[web:batch-mock] returns spawned with the ref of the occurrence created on close, failure null, and the undo counts the ones that came back, the ones that stayed and the occurrences that stay', () => {
    const recurring = task(105);
    const other = task(114);
    content.setRecurrence(recurring.id, { rule: { kind: 'daily' }, from: 'due' });
    const before = Object.keys(getState().tasks).length;
    const closed = getState().lists.find((list) => list.id === recurring.listId)?.statuses.find((status) => status.group === 'closed')?.id ?? '';

    const result = bulkChange(
      [
        { id: recurring.id, revision: task(105).revision },
        { id: other.id, revision: other.revision },
      ],
      { patch: { statusId: closed } },
    );

    expect(result.failure).toBeNull();
    expect(result.changed).toBe(2);
    expect(result.spawned).toHaveLength(1);
    expect(Object.keys(getState().tasks)).toHaveLength(before + 1);
    expect(Object.values(getState().tasks).some((item) => item.ref === result.spawned[0])).toBe(true);
    updateTask(other.id, { priority: 'urgent' }, task(114).revision);

    expect(undoBulkChange(result.undo)).toEqual({ restored: 1, kept: 1, occurrences: 1, failure: null });
    expect(task(105).statusId).toBe(recurring.statusId);
    expect(Object.values(getState().tasks).some((item) => item.ref === result.spawned[0])).toBe(true);
  });
});

describe('archive, restore and move', () => {
  const BACKEND_TO_BRAIN = {
    'backend:to-do': 'brain:to-do',
    'backend:in-progress': 'brain:in-progress',
    'backend:review': 'brain:review',
    'backend:completed': 'brain:completed',
  };

  it('[web:organize-mock] archiving takes the subtasks and returns each one with the ref and the new revision; restoring returns only the ones archived along, with the new revision', () => {
    const before = task(108).revision;
    const archived = archiveTasks([taskId(108)]);

    expect(archived.ok).toBe(true);
    const refs = archived.ok ? archived.archived : [];
    expect(refs.map((item) => item.id)).toEqual(expect.arrayContaining([taskId(108), taskId(109), taskId(110), taskId(111)]));
    expect(refs.find((item) => item.id === taskId(108))).toEqual({ id: taskId(108), ref: 'TASK-108', revision: before + 1 });
    expect(archivedItemsOf(getState()).map((item) => item.located.task.ref)).toEqual(['TASK-108']);
    expect(archivedItemsOf(getState())[0]?.subtaskCount).toBe(3);

    const restored = restoreTasks([taskId(108)]);
    expect(restored.ok && restored.restored.find((item) => item.id === taskId(108))).toEqual({ id: taskId(108), ref: 'TASK-108', revision: before + 2 });
    expect(restored.ok && restored.restored).toHaveLength(4);
    expect(archivedItemsOf(getState())).toEqual([]);
    expect(task(109).archived).toBe(false);
  });

  it('[web:organize-mock] archiving what does not exist or is already archived, and restoring what is not archived, give the reason', () => {
    expect(archiveTasks(['nonexistent'])).toEqual({ ok: false, reason: 'not-found' });
    archiveTasks([taskId(108)]);
    expect(archiveTasks([taskId(108)])).toEqual({ ok: false, reason: 'already-archived' });
    expect(restoreTasks(['nonexistent'])).toEqual({ ok: false, reason: 'not-found' });
    restoreTasks([taskId(108)]);
    expect(restoreTasks([taskId(108)])).toEqual({ ok: false, reason: 'not-archived' });
  });

  it('[web:organize-mock] restoring a subtask whose parent is still archived is refused', () => {
    archiveTasks([taskId(108)]);

    expect(restoreTasks([taskId(109)])).toEqual({ ok: false, reason: 'parent-archived' });
    expect(task(109).archived).toBe(true);
  });

  it('[web:organize-mock] archiving the subtask alone and restoring it does not touch the parent', () => {
    expect(archiveTasks([taskId(109)]).ok).toBe(true);
    expect(task(108).archived).toBe(false);
    expect(restoreTasks([taskId(109)]).ok).toBe(true);
    expect(task(109).archived).toBe(false);
  });

  it('[web:organize-mock] move takes the subtasks, swaps the status for the mapped one and returns the undo steps; the same list and an incomplete map are refused', () => {
    expect(moveTasks([taskId(108)], { toListId: 'backend', statusMap: BACKEND_TO_BRAIN })).toEqual({ ok: false, reason: 'same-list' });
    expect(moveTasks([taskId(108)], { toListId: 'brain', statusMap: { 'backend:in-progress': 'brain:in-progress' } })).toEqual({ ok: false, reason: 'mapping' });
    expect(moveTasks([taskId(108)], { toListId: 'nonexistent', statusMap: BACKEND_TO_BRAIN })).toEqual({ ok: false, reason: 'not-found' });
    const result = moveTasks([taskId(108)], { toListId: 'brain', statusMap: BACKEND_TO_BRAIN });

    expect(result.ok && result.moved).toBe(4);
    expect(result.ok && result.undo).toHaveLength(4);
    expect(result.ok && result.undo.find((step) => step.taskId === taskId(109))).toEqual({ taskId: taskId(109), revision: task(109).revision });
    expect(task(109).listId).toBe('brain');
    expect(task(109).statusId).toBe('brain:completed');
    expect(task(109).parentId).toBe(taskId(108));
  });

  it('[web:organize-mock] undoing the move returns the list, the status and the position; a task changed afterward stays where it is', () => {
    const beforeList = task(108).listId;
    const beforeStatus = task(108).statusId;
    const result = moveTasks([taskId(108)], { toListId: 'brain', statusMap: BACKEND_TO_BRAIN });
    const steps = result.ok ? result.undo : [];
    updateTask(taskId(109), { title: 'New title after the move' }, task(109).revision);

    const undone = undoMove(steps);

    expect(undone.ok && undone.kept).toEqual([taskId(109)]);
    expect(undone.ok && [...undone.restored].sort()).toEqual([taskId(108), taskId(110), taskId(111)].sort());
    expect(task(108).listId).toBe(beforeList);
    expect(task(108).statusId).toBe(beforeStatus);
    expect(task(109).listId).toBe('brain');
    expect(undoMove(steps)).toEqual({ ok: true, restored: [], kept: steps.map((step) => step.taskId) });
  });
});

describe('archived, with search', () => {
  it('[web:organize-mock] search filters by ref and by title, without accent or case, all the terms; without a search, all of them', () => {
    archiveTasks([taskId(108)]);
    archiveTasks([taskId(114)]);
    const all = archivedItemsOf(getState());
    const title = all.find((item) => item.located.task.ref === 'TASK-114')?.located.task.title ?? '';

    expect(archivedMatching(all, '')).toHaveLength(2);
    expect(archivedMatching(all, '   ')).toHaveLength(2);
    expect(archivedMatching(all, 'task-108').map((item) => item.located.task.ref)).toEqual(['TASK-108']);
    expect(archivedMatching(all, title.toUpperCase()).map((item) => item.located.task.ref)).toEqual(['TASK-114']);
    expect(archivedMatching(all, 'task-108 task-114')).toEqual([]);
    expect(archivedMatching(all, 'none-of-this')).toEqual([]);
    expect(all).toHaveLength(2);
  });
});

describe('reparenting', () => {
  it('promotes a subtask and refuses what the rule forbids', () => {
    const promoted = setParent(taskId(109), null, task(109).revision);
    expect(promoted).toEqual({ ok: true, parentTaskId: null, revision: task(109).revision });
    expect(task(109).parentId).toBeNull();
    expect(setParent(taskId(109), null, task(109).revision)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(setParent(taskId(108), taskId(107), task(108).revision)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(setParent(taskId(114), taskId(116), task(114).revision)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(setParent(taskId(114), taskId(107), task(114).revision + 5)).toMatchObject({ ok: false, reason: 'conflict' });
    expect(setParent(taskId(114), taskId(107), task(114).revision)).toEqual({ ok: true, parentTaskId: taskId(107), revision: task(114).revision });
    expect(task(114).parentId).toBe(taskId(107));
  });
});

describe('agents\' plans', () => {
  it('[web:plans-decision-in-mock] approving applies everything; refusing applies nothing; an expired plan cannot be approved; repeating the decision changes nothing', () => {
    expect(pendingPlanCount(getState())).toBe(4);
    expect(approvePlan('plan-priorities')).toEqual({ ok: true, state: 'applied', changed: true });
    expect(task(105).priority).toBe('urgent');
    expect(approvePlan('plan-priorities')).toEqual({ ok: true, state: 'applied', changed: false });
    expect(rejectPlan('plan-cleanup')).toEqual({ ok: true, state: 'rejected', changed: true });
    expect(task(101).archived).toBe(false);
    expect(rejectPlan('plan-cleanup')).toEqual({ ok: true, state: 'rejected', changed: false });
    expect(approvePlan('plan-cleanup')).toEqual({ ok: true, state: 'rejected', changed: false });
    expect(task(101).archived).toBe(false);
    expect(approvePlan('plan-old-research')).toEqual({ ok: true, state: 'expired', changed: true });
    expect(approvePlan('plan-old-research')).toEqual({ ok: true, state: 'expired', changed: false });
    expect(task(112).listId).toBe('backend');
    expect(pendingPlanCount(getState())).toBe(2);
  });

  it('[web:plans-decision-in-mock] refusing a pending plan that is already expired expires it, as in the core: it does not become rejected and the second call changes nothing', () => {
    expect(rejectPlan('plan-old-research')).toEqual({ ok: true, state: 'expired', changed: true });
    expect(getState().plans.find((record) => record.plan.id === 'plan-old-research')?.plan.state).toBe('expired');
    expect(rejectPlan('plan-old-research')).toEqual({ ok: true, state: 'expired', changed: false });
    expect(task(112).listId).toBe('backend');
  });

  it('[web:plans-decision-in-mock] a plan that does not exist is not-found, both when approving and when refusing', () => {
    expect(approvePlan('plan-that-does-not-exist')).toEqual({ ok: false, reason: 'not-found' });
    expect(rejectPlan('plan-that-does-not-exist')).toEqual({ ok: false, reason: 'not-found' });
  });

  it('[web:plans-decision-in-mock] with a task changed after the plan, it becomes a conflict and nothing is written', () => {
    const before = task(127).dueDate;
    updateTask(taskId(104), { priority: 'high' }, task(104).revision);
    expect(approvePlan('plan-quota')).toEqual({ ok: true, state: 'conflict', changed: true });
    const plan = getState().plans.find((record) => record.plan.id === 'plan-quota')?.plan;
    expect(plan?.operations.filter((operation) => operation.conflict !== null).map((operation) => operation.ref)).toEqual(['TASK-104']);
    expect(task(127).dueDate).toBe(before);
    expect(approvePlan('plan-quota')).toEqual({ ok: true, state: 'conflict', changed: false });
  });

  it('[web:plans-decision-in-mock] an impossible move (the target list vanished) fails the whole plan, without applying anything', () => {
    mutate((current) => ({ ...current, lists: current.lists.filter((list) => list.id !== 'brain') }));
    const before = task(108).listId;
    expect(approvePlan('plan-move-research')).toEqual({ ok: true, state: 'failed', changed: true });
    expect(task(108).listId).toBe(before);
    expect(getState().plans.find((record) => record.plan.id === 'plan-move-research')?.plan.state).toBe('failed');
    expect(approvePlan('plan-move-research')).toEqual({ ok: true, state: 'failed', changed: false });
  });

  it('[web:plans-decision-in-mock] moving through the plan takes the subtasks along', () => {
    expect(approvePlan('plan-move-research')).toEqual({ ok: true, state: 'applied', changed: true });
    expect(task(108).listId).toBe('brain');
    expect(task(110).listId).toBe('brain');
  });
});

describe('[web:organize-ui-mock] parent and link candidates filtered by the text', () => {
  it('[web:organize-ui-mock] the parent candidates match the text by ref and title, without accent or case, only in the task\'s list and without the task itself', () => {
    const me = task(114);
    const refsOf = (query: string) => parentCandidatesOf(getState(), me, query).map((candidate) => candidate.ref);

    expect(refsOf('RÉVISION')).toEqual(['TASK-108', 'TASK-109', 'TASK-111']);
    expect(refsOf('revision')).toEqual(refsOf('RÉVISION'));
    expect(refsOf('  task-106 ')).toEqual(['TASK-106']);
    expect(refsOf('zzz')).toEqual([]);
    const all = refsOf('');
    expect(all).not.toContain('TASK-114');
    expect(all).not.toContain('TASK-116');
    expect(all).toContain('TASK-101');
    expect(refsOf('   ')).toEqual(all);
  });

  it('[web:organize-ui-mock] the link candidates match the text by ref and title, without accent or case, and come back without loading, without error and without more tasks', () => {
    const found = linkCandidates(getState(), 'TASK-114', 'OBSIDIAN');

    expect(found).toEqual({ items: [expect.objectContaining({ ref: 'TASK-112' })], loading: false, error: false, hasMore: false });
    expect(linkCandidates(getState(), 'TASK-114', 'spaces, folders').items.map((target) => target.ref)).toEqual(['TASK-101']);
    expect(linkCandidates(getState(), 'TASK-114', 'task-106').items.map((target) => target.ref)).toEqual(['TASK-106']);
    expect(linkCandidates(getState(), 'TASK-114', 'zzz')).toEqual({ items: [], loading: false, error: false, hasMore: false });
    const all = linkCandidates(getState(), 'TASK-114', '').items.map((target) => target.ref);
    expect(all).not.toContain('TASK-114');
    expect(all.slice(0, 2)).toEqual(['TASK-101', 'TASK-102']);
    expect(linkCandidates(getState(), 'TASK-106', 'lexical search').items).toEqual([expect.objectContaining({ ref: 'TASK-130' })]);
  });
});
