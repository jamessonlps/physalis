import { describe, expect, it } from 'vitest';
import { CREATED_DOC_TARGET, isDocLifecycleOperation, lifecycleUndo, sameDocState, stateBeforeSession, type SessionDocLifecycleWrite } from './undo-doc-lifecycle.ts';
import { planDocUndo, type SessionDoc } from './undo-session.ts';

const write = (operation: SessionDocLifecycleWrite['operation'], id: string): SessionDocLifecycleWrite => ({ operation, activityId: id });

function doc(overrides: Partial<SessionDoc> = {}): SessionDoc {
  return {
    id: 'd1',
    ref: 'DOC-1',
    title: 'Minutes',
    archived: false,
    deleted: false,
    archivedAt: null,
    deletedAt: null,
    createdActivityId: null,
    lifecycle: [],
    changedAfter: false,
    spaceId: 's1',
    folderId: null,
    listId: null,
    ...overrides,
  };
}

const planOf = (entry: SessionDoc, compensated: readonly string[] = []) => {
  const plan = planDocUndo([entry], new Set(compensated));
  const first = plan.docs[0];
  return first === undefined ? { alreadyUndone: plan.alreadyUndone, effect: null } : { alreadyUndone: plan.alreadyUndone, effect: first.effect, reason: first.reason, target: first.target, compensated: first.compensatedActivityId };
};

describe('[core:agent-doc-undo-rules] the session undo of the doc lifecycle', () => {
  it('[core:agent-doc-undo-rules] the four lifecycle operations, and the state before the session per dimension (an untouched dimension is the current one)', () => {
    expect(['archive_doc', 'delete_doc', 'restore_doc', 'restore_doc_from_trash'].every(isDocLifecycleOperation)).toBe(true);
    expect(isDocLifecycleOperation('purge_doc')).toBe(false);
    expect(isDocLifecycleOperation('rename_doc')).toBe(false);
    const current = { archived: true, deleted: true };
    expect(stateBeforeSession([write('archive_doc', 'a'), write('delete_doc', 'b')], current)).toEqual({ archived: false, deleted: false });
    expect(stateBeforeSession([write('restore_doc_from_trash', 'a'), write('delete_doc', 'b')], current)).toEqual({ archived: true, deleted: true });
    expect(stateBeforeSession([write('restore_doc', 'a')], { archived: false, deleted: true })).toEqual({ archived: true, deleted: true });
    expect(stateBeforeSession([], current)).toEqual(current);
    expect(sameDocState({ archived: true, deleted: false }, { archived: true, deleted: false })).toBe(true);
    expect(sameDocState({ archived: true, deleted: false }, { archived: true, deleted: true })).toBe(false);
    expect(sameDocState({ archived: false, deleted: false }, { archived: true, deleted: false })).toBe(false);
    expect(CREATED_DOC_TARGET).toEqual({ archived: true, deleted: false });
  });

  it('[core:agent-doc-undo-rules] the effect is where the doc goes, the reason what the session did seen from now', () => {
    expect(lifecycleUndo({ archived: false, deleted: true }, { archived: false, deleted: false })).toEqual({ effect: 'restore', reason: 'deleted_by_session' });
    expect(lifecycleUndo({ archived: true, deleted: true }, { archived: true, deleted: false })).toEqual({ effect: 'archive', reason: 'deleted_by_session' });
    expect(lifecycleUndo({ archived: true, deleted: false }, { archived: false, deleted: false })).toEqual({ effect: 'restore', reason: 'archived_by_session' });
    expect(lifecycleUndo({ archived: false, deleted: false }, { archived: true, deleted: false })).toEqual({ effect: 'archive', reason: 'restored_by_session' });
    expect(lifecycleUndo({ archived: false, deleted: false }, { archived: false, deleted: true })).toEqual({ effect: 'delete', reason: 'restored_by_session' });
    expect(lifecycleUndo({ archived: true, deleted: false }, { archived: true, deleted: true })).toEqual({ effect: 'delete', reason: 'restored_by_session' });
  });

  it('[core:agent-doc-undo-rules] a doc that already existed goes back to the state before the session, compensating the last lifecycle write', () => {
    expect(planOf(doc({ archived: true, lifecycle: [write('archive_doc', 'a1')] }))).toEqual({ alreadyUndone: 0, effect: 'restore', reason: 'archived_by_session', target: { archived: false, deleted: false }, compensated: 'a1' });
    expect(planOf(doc({ deleted: true, lifecycle: [write('delete_doc', 'a1')] }))).toMatchObject({ effect: 'restore', reason: 'deleted_by_session', compensated: 'a1' });
    expect(planOf(doc({ archived: true, deleted: true, lifecycle: [write('archive_doc', 'a1'), write('delete_doc', 'a2')] }))).toMatchObject({ effect: 'restore', reason: 'deleted_by_session', target: { archived: false, deleted: false }, compensated: 'a2' });
    expect(planOf(doc({ lifecycle: [write('restore_doc', 'a1')] }))).toMatchObject({ effect: 'archive', reason: 'restored_by_session', target: { archived: true, deleted: false } });
    expect(planOf(doc({ lifecycle: [write('restore_doc_from_trash', 'a1')] }))).toMatchObject({ effect: 'delete', reason: 'restored_by_session', target: { archived: false, deleted: true } });
    expect(planOf(doc({ lifecycle: [write('archive_doc', 'a1'), write('restore_doc', 'a2')] }))).toMatchObject({ effect: 'preserve', reason: 'doc_text_kept', target: null });
    expect(planOf(doc({ archived: true, lifecycle: [write('restore_doc', 'a1'), write('archive_doc', 'a2')] }))).toEqual({ alreadyUndone: 0, effect: null });
  });

  it('[core:agent-doc-undo-rules] a doc whose lifecycle changed after the session stays (deleted_after_session in the trash), an undone one counts, and one only written stays as text', () => {
    expect(planOf(doc({ archived: false, lifecycle: [write('archive_doc', 'a1')], changedAfter: true }))).toMatchObject({ effect: 'preserve', reason: 'changed_after_session', compensated: null });
    expect(planOf(doc({ deleted: true, lifecycle: [write('archive_doc', 'a1')], changedAfter: true }))).toMatchObject({ effect: 'preserve', reason: 'deleted_after_session' });
    expect(planOf(doc({ archived: true, lifecycle: [write('archive_doc', 'a1')] }), ['a1'])).toEqual({ alreadyUndone: 1, effect: null });
    expect(planOf(doc())).toMatchObject({ effect: 'preserve', reason: 'doc_text_kept' });
    expect(planOf(doc({ archived: true }))).toEqual({ alreadyUndone: 0, effect: null });
    expect(planOf(doc({ deleted: true }))).toEqual({ alreadyUndone: 0, effect: null });
  });

  it('[core:agent-doc-undo-rules] the doc the session created ends archived, out of the trash; already there it counts or stays out; sent to the trash by someone else it stays', () => {
    const created = { createdActivityId: 'c1' };
    expect(planOf(doc(created))).toMatchObject({ effect: 'archive', reason: 'created_by_session', target: CREATED_DOC_TARGET, compensated: 'c1' });
    expect(planOf(doc({ ...created, archived: true, deleted: true, lifecycle: [write('archive_doc', 'a1'), write('delete_doc', 'a2')] }))).toMatchObject({ effect: 'archive', reason: 'created_by_session', compensated: 'c1' });
    expect(planOf(doc({ ...created, archived: true }), ['c1'])).toEqual({ alreadyUndone: 1, effect: null });
    expect(planOf(doc({ ...created, archived: true }))).toEqual({ alreadyUndone: 0, effect: null });
    expect(planOf(doc({ ...created, deleted: true }))).toMatchObject({ effect: 'preserve', reason: 'deleted_after_session' });
    expect(planOf(doc({ ...created, lifecycle: [write('delete_doc', 'a1')], changedAfter: true }))).toMatchObject({ effect: 'preserve', reason: 'changed_after_session' });
    expect(planOf(doc({ ...created, deleted: true, lifecycle: [write('archive_doc', 'a1')], changedAfter: true }))).toMatchObject({ effect: 'preserve', reason: 'deleted_after_session' });
  });
});
