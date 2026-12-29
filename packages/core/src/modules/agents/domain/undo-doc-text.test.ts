import { describe, expect, it } from 'vitest';
import type { SessionDocLifecycleWrite } from './undo-doc-lifecycle.ts';
import { planContainerUndo, planDocUndo, type PlannedDoc, type PlannedDocText, type SessionContainer, type SessionDoc, type SessionDocTextRevert } from './undo-session.ts';

const texts = [
  { activityId: 'edit-1', operation: 'edit_doc', operationId: 'op-1' },
  { activityId: 'append-1', operation: 'append_to_doc', operationId: 'op-2' },
] as const;

const revert = (overrides: Partial<SessionDocTextRevert> = {}): SessionDocTextRevert => ({ restored: 2, kept: 0, pending: 0, skipped: 0, ...overrides });

function doc(overrides: Partial<SessionDoc> = {}): SessionDoc {
  return {
    id: 'd1',
    ref: 'DOC-1',
    title: 'Script',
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
    texts,
    textRevert: revert(),
    ...overrides,
  };
}

const write = (operation: SessionDocLifecycleWrite['operation'], activityId: string): SessionDocLifecycleWrite => ({ operation, activityId });

const rowsOf = (plan: ReturnType<typeof planDocUndo>) =>
  plan.rows.map((row: PlannedDoc | PlannedDocText) => ('hunks' in row ? [row.effect, row.reason, row.hunks] : [row.effect, row.reason]));

describe('[core:text-revert-rows] the rows of the text of a doc in the session undo', () => {
  it('[core:text-revert-rows] only passages that go back: one restore row that compensates the text activities and writes the undo', () => {
    const plan = planDocUndo([doc()], new Set());
    expect(rowsOf(plan)).toEqual([['restore', 'doc_text_by_session', 2]]);
    expect(plan.docs).toEqual([]);
    expect(plan.texts[0]).toMatchObject({ compensatedActivityIds: ['edit-1', 'append-1'], writesUndo: true });
    expect(plan.alreadyUndone).toBe(0);
  });

  it('[core:text-revert-rows] passages that go back and passages that stay: the restore row, then the preserve row', () => {
    const plan = planDocUndo([doc({ textRevert: revert({ restored: 2, kept: 1 }) })], new Set());
    expect(rowsOf(plan)).toEqual([
      ['restore', 'doc_text_by_session', 2],
      ['preserve', 'doc_text_changed_after', 1],
    ]);
    expect(plan.texts.map((row) => [row.compensatedActivityIds.length, row.writesUndo])).toEqual([
      [2, true],
      [0, false],
    ]);
  });

  it('[core:text-revert-rows] only passages that stay: the preserve row alone still writes the undo and compensates', () => {
    const plan = planDocUndo([doc({ textRevert: revert({ restored: 0, kept: 3 }) })], new Set());
    expect(rowsOf(plan)).toEqual([['preserve', 'doc_text_changed_after', 3]]);
    expect(plan.texts[0]).toMatchObject({ compensatedActivityIds: ['edit-1', 'append-1'], writesUndo: true });
  });

  it('[core:text-revert-rows] only skipped operations: the doc_text_kept row, with no undo and no compensation', () => {
    const plan = planDocUndo([doc({ textRevert: revert({ restored: 0, skipped: 2 }) })], new Set());
    expect(rowsOf(plan)).toEqual([['preserve', 'doc_text_kept']]);
    expect(plan.texts).toEqual([]);
  });

  it('[core:text-revert-rows] a pending operation counts one passage that goes back', () => {
    const plan = planDocUndo([doc({ textRevert: revert({ restored: 1, pending: 1 }) })], new Set());
    expect(rowsOf(plan)).toEqual([['restore', 'doc_text_by_session', 2]]);
  });

  it('[core:text-revert-rows] the doc the session created has no text row: it is archived with its text', () => {
    const plan = planDocUndo([doc({ createdActivityId: 'create-1' })], new Set());
    expect(rowsOf(plan)).toEqual([['archive', 'created_by_session']]);
    expect(plan.texts).toEqual([]);
  });

  it('[core:text-revert-rows] the doc the session archived and edited comes back active, with the text rows after the lifecycle row', () => {
    const plan = planDocUndo([doc({ archived: true, lifecycle: [write('restore_doc', 'l1'), write('archive_doc', 'l2')], textRevert: revert({ restored: 1, kept: 1 }) })], new Set());
    expect(rowsOf(plan)).toEqual([['preserve', 'doc_text_kept']]);
    const back = planDocUndo([doc({ archived: true, lifecycle: [write('archive_doc', 'l1')], textRevert: revert({ restored: 1, kept: 1 }) })], new Set());
    expect(rowsOf(back)).toEqual([
      ['restore', 'archived_by_session'],
      ['restore', 'doc_text_by_session', 1],
      ['preserve', 'doc_text_changed_after', 1],
    ]);
    expect(back.docs.map((row) => row.reason)).toEqual(['archived_by_session']);
  });

  it('[core:text-revert-rows] the target state archived or in the "Trash": the lifecycle row and doc_text_kept, with no text restore row', () => {
    const archived = planDocUndo([doc({ lifecycle: [write('restore_doc', 'l1')], textRevert: revert() })], new Set());
    expect(rowsOf(archived)).toEqual([
      ['archive', 'restored_by_session'],
      ['preserve', 'doc_text_kept'],
    ]);
    expect(archived.texts).toEqual([]);
    const trashed = planDocUndo([doc({ lifecycle: [write('restore_doc_from_trash', 'l1')], textRevert: revert() })], new Set());
    expect(rowsOf(trashed)).toEqual([
      ['delete', 'restored_by_session'],
      ['preserve', 'doc_text_kept'],
    ]);
  });

  it('[core:text-revert-rows] an old doc moved into a container the session created, with text: the text rows change neither the container nor the move back', () => {
    const moved = doc({ spaceId: null, listId: 'l-new' });
    const plan = planDocUndo([moved], new Set());
    expect(plan.docs.filter((row) => row.effect === 'restore')).toEqual([]);
    expect(plan.texts.map((row) => row.doc.id)).toEqual(['d1']);
    const list: SessionContainer = { kind: 'list', id: 'l-new', name: 'New', archived: false, activityId: 'act-l', depth: 0 };
    const containers = planContainerUndo([list], { tasks: [], docs: [{ id: 'd1', spaceId: null, folderId: null, listId: 'l-new' }], lists: [], folders: [] }, new Set(), new Set(), new Set());
    expect(containers.containers.map((entry) => [entry.effect, entry.reason])).toEqual([['preserve', 'container_not_empty']]);
  });

  it('[core:text-revert-rows] the doc the person archived after the session, with text to go back: changed_after_session, with no undo', () => {
    const plan = planDocUndo([doc({ archived: true })], new Set());
    expect(rowsOf(plan)).toEqual([['preserve', 'changed_after_session']]);
    expect(plan.texts).toEqual([]);
  });

  it('[core:text-revert-rows] the doc the person sent to the "Trash" after the session, with text to go back: deleted_after_session, with no undo', () => {
    const plan = planDocUndo([doc({ deleted: true })], new Set());
    expect(rowsOf(plan)).toEqual([['preserve', 'deleted_after_session']]);
  });

  it('[core:text-revert-rows] the doc the person archived after the session, without text to go back, stays out of the plan', () => {
    const plan = planDocUndo([doc({ archived: true, textRevert: revert({ restored: 0, skipped: 1 }) })], new Set());
    expect(plan.rows).toEqual([]);
    expect(plan.alreadyUndone).toBe(0);
  });

  it('[core:text-revert-rows] every text activity already compensated: no row, and the doc counts in alreadyUndone', () => {
    const plan = planDocUndo([doc()], new Set(['edit-1', 'append-1']));
    expect(plan.rows).toEqual([]);
    expect(plan.alreadyUndone).toBe(1);
  });

  it('[core:text-revert-rows] the text already undone and the doc archived or sent to the "Trash" by the person afterwards: no row, counted once', () => {
    const plan = planDocUndo([doc({ archived: true }), doc({ id: 'd2', deleted: true })], new Set(['edit-1', 'append-1']));
    expect(plan.rows).toEqual([]);
    expect(plan.alreadyUndone).toBe(2);
  });

  it('[core:text-revert-rows] the text already undone, the session lifecycle back to the same state and the doc inactive: no row, counted once', () => {
    const plan = planDocUndo([doc({ archived: true, lifecycle: [write('restore_doc', 'l1'), write('archive_doc', 'l2')] })], new Set(['edit-1', 'append-1']));
    expect(plan.rows).toEqual([]);
    expect(plan.alreadyUndone).toBe(1);
  });

  it('[core:text-revert-rows] a doc whose lifecycle and text were both undone counts once', () => {
    const plan = planDocUndo([doc({ archived: true, lifecycle: [write('archive_doc', 'l1')] }), doc({ id: 'd2' })], new Set(['l1', 'edit-1', 'append-1']));
    expect(plan.rows).toEqual([]);
    expect(plan.alreadyUndone).toBe(2);
  });

  it('[core:text-revert-rows] the lifecycle compensated and the text not (a session undone before the text undo): text rows, not counted as undone', () => {
    const plan = planDocUndo([doc({ lifecycle: [write('archive_doc', 'l1')] })], new Set(['l1']));
    expect(rowsOf(plan)).toEqual([['restore', 'doc_text_by_session', 2]]);
    expect(plan.alreadyUndone).toBe(0);
  });

  it('[core:text-revert-rows] the detail carries the number of passages of each row', () => {
    const plan = planDocUndo([doc({ textRevert: revert({ restored: 5, kept: 4, pending: 2 }) })], new Set());
    expect(plan.texts.map((row) => row.hunks)).toEqual([7, 4]);
  });

  it('[core:text-revert-rows] the lifecycle changed after the session on an active doc: the lifecycle row stays and the text still goes back', () => {
    const plan = planDocUndo([doc({ lifecycle: [write('archive_doc', 'l1')], changedAfter: true })], new Set());
    expect(rowsOf(plan)).toEqual([
      ['preserve', 'changed_after_session'],
      ['restore', 'doc_text_by_session', 2],
    ]);
  });

  it('[core:text-revert-rows] the session went and came back (archived and restored) and wrote text: only the text rows', () => {
    const plan = planDocUndo([doc({ lifecycle: [write('archive_doc', 'l1'), write('restore_doc', 'l2')] })], new Set());
    expect(rowsOf(plan)).toEqual([['restore', 'doc_text_by_session', 2]]);
    const undone = planDocUndo([doc({ lifecycle: [write('archive_doc', 'l1'), write('restore_doc', 'l2')] })], new Set(['edit-1', 'append-1']));
    expect(undone.rows).toEqual([]);
    expect(undone.alreadyUndone).toBe(1);
  });
});
