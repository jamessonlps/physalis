import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { planRenameUndo, renameKey, renameStep, renamedTargets, type RenameActivity, type RenameTargetState } from './undo-renames.ts';

const uuid = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const SPACE = uuid(1);
const LIST = uuid(2);
const DOC = uuid(3);
const act = (n: number) => uuid(100 + n);

const structure = (n: number, operation: string, id: string, from: string, to: string): RenameActivity => ({
  id: act(n),
  operation,
  itemId: null,
  before: { id, name: from },
  after: { id, name: to },
});
const doc = (n: number, from: string, to: string): RenameActivity => ({ id: act(n), operation: 'rename_doc', itemId: DOC, before: { title: from }, after: { title: to } });

const state = (name: string, overrides: Partial<RenameTargetState> = {}): RenameTargetState => ({ name, ref: null, gone: false, ...overrides });
const states = (entries: Record<string, RenameTargetState>) => new Map(Object.entries(entries));
const NONE = new Set<string>();

describe('[core:undo-session-rename-domain] the steps of a rename activity', () => {
  it('[core:undo-session-rename-domain] a space, folder or list keeps the id and the name in both states; a doc keeps the title and the item', () => {
    expect(renameStep(structure(1, 'rename_space', SPACE, 'A', 'B'))).toEqual({ kind: 'space', id: SPACE, from: 'A', to: 'B' });
    expect(renameStep(structure(1, 'rename_folder', SPACE, 'A', 'B')).kind).toBe('folder');
    expect(renameStep(structure(1, 'rename_list', LIST, 'A', 'B'))).toEqual({ kind: 'list', id: LIST, from: 'A', to: 'B' });
    expect(renameStep(doc(1, 'Before', 'After'))).toEqual({ kind: 'doc', id: DOC, from: 'Before', to: 'After' });
  });

  it('[core:undo-session-rename-domain] an operation that is not a rename, or a payload outside the format, throws ZodError', () => {
    expect(() => renameStep({ ...doc(1, 'A', 'B'), operation: 'update_task' })).toThrow(ZodError);
    expect(() => renameStep({ ...doc(1, 'A', 'B'), itemId: null })).toThrow(ZodError);
    expect(() => renameStep({ ...structure(1, 'rename_space', SPACE, 'A', 'B'), before: { name: 'no id' } })).toThrow(ZodError);
  });

  it('[core:undo-session-rename-domain] the targets come once each, in first-touch order', () => {
    const activities = [structure(1, 'rename_list', LIST, 'A', 'B'), doc(2, 'X', 'Y'), structure(3, 'rename_list', LIST, 'B', 'C'), structure(4, 'rename_space', SPACE, 'S', 'T')];
    expect(renamedTargets(activities)).toEqual([
      { kind: 'list', id: LIST },
      { kind: 'doc', id: DOC },
      { kind: 'space', id: SPACE },
    ]);
    expect(renameKey('doc', DOC)).toBe(`doc:${DOC}`);
  });
});

describe('[core:undo-session-rename-domain] the plan', () => {
  it('[core:undo-session-rename-domain] the name the session left goes back to the one from before its first rename, even through several renames', () => {
    const activities = [structure(1, 'rename_space', SPACE, 'Home', 'Lar'), structure(2, 'rename_space', SPACE, 'Lar', 'Housing')];

    const plan = planRenameUndo(activities, states({ [renameKey('space', SPACE)]: state('Housing') }), NONE, NONE);

    expect(plan).toEqual({
      renames: [{ kind: 'space', id: SPACE, ref: null, effect: 'restore', reason: 'renamed_by_session', from: 'Home', to: 'Housing', compensatedActivityId: act(2) }],
      alreadyUndone: 0,
    });
  });

  it('[core:undo-session-rename-domain] the doc row carries the ref and the title it has now', () => {
    const plan = planRenameUndo([doc(1, 'Minutes', 'Final minutes')], states({ [renameKey('doc', DOC)]: state('Final minutes', { ref: 'DOC-3' }) }), NONE, NONE);
    expect(plan.renames).toEqual([{ kind: 'doc', id: DOC, ref: 'DOC-3', effect: 'restore', reason: 'renamed_by_session', from: 'Minutes', to: 'Final minutes', compensatedActivityId: act(1) }]);
  });

  it('[core:undo-session-rename-domain] a name someone changed afterwards stays: preserve, with the name from before and the current one', () => {
    const plan = planRenameUndo([structure(1, 'rename_list', LIST, 'Shopping', 'Groceries')], states({ [renameKey('list', LIST)]: state('Street market') }), NONE, NONE);
    expect(plan.renames).toEqual([{ kind: 'list', id: LIST, ref: null, effect: 'preserve', reason: 'changed_after_session', from: 'Shopping', to: 'Street market', compensatedActivityId: act(1) }]);
  });

  it('[core:undo-session-rename-domain] a rename already compensated only enters the count; so does one on a target that is archived, but that one is nothing to undo', () => {
    const activities = [structure(1, 'rename_space', SPACE, 'A', 'B'), structure(2, 'rename_list', LIST, 'C', 'D')];
    const all = states({ [renameKey('space', SPACE)]: state('A'), [renameKey('list', LIST)]: state('D', { gone: true }) });

    expect(planRenameUndo(activities, all, NONE, new Set([act(1)]))).toEqual({ renames: [], alreadyUndone: 1 });
  });

  it('[core:undo-session-rename-domain] a target that is gone (archived or deleted) and one that no longer exists have nothing to undo', () => {
    const activities = [structure(1, 'rename_space', SPACE, 'A', 'B'), doc(2, 'X', 'Y')];
    expect(planRenameUndo(activities, states({ [renameKey('space', SPACE)]: state('B', { gone: true }) }), NONE, NONE)).toEqual({ renames: [], alreadyUndone: 0 });
  });

  it('[core:undo-session-rename-domain] a rename that ended where it began (A to B to A) needs nothing, even if someone renamed it afterwards', () => {
    const activities = [structure(1, 'rename_space', SPACE, 'A', 'B'), structure(2, 'rename_space', SPACE, 'B', 'A')];
    expect(planRenameUndo(activities, states({ [renameKey('space', SPACE)]: state('Z') }), NONE, NONE)).toEqual({ renames: [], alreadyUndone: 0 });
  });

  it('[core:undo-session-rename-domain] a container or doc the session created has no rename row: its creation row decides', () => {
    const activities = [structure(1, 'rename_space', SPACE, 'A', 'B'), doc(2, 'X', 'Y')];
    const all = states({ [renameKey('space', SPACE)]: state('B'), [renameKey('doc', DOC)]: state('Y', { ref: 'DOC-3' }) });
    expect(planRenameUndo(activities, all, new Set([SPACE, DOC]), NONE)).toEqual({ renames: [], alreadyUndone: 0 });
  });

  it('[core:undo-session-rename-domain] the rows come in the order the session first renamed each target', () => {
    const activities = [doc(1, 'X', 'Y'), structure(2, 'rename_list', LIST, 'A', 'B'), doc(3, 'Y', 'Z')];
    const all = states({ [renameKey('doc', DOC)]: state('Z', { ref: 'DOC-3' }), [renameKey('list', LIST)]: state('B') });
    expect(planRenameUndo(activities, all, NONE, NONE).renames.map((row) => row.kind)).toEqual(['doc', 'list']);
  });
});
