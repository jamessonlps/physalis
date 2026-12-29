import { describe, expect, it } from 'vitest';
import { HierarchyOutput, ListSessionWritesOutput, SessionWrite, UndoAgentSessionPreview } from '@physalis/contracts';

import { actorDirectory } from '../mappers/actors';
import { hierarchyIndex } from '../mappers/hierarchy';
import { sessionTotalsOf, toSessionChange } from '../mappers/session-writes';
import { toUndoItems, toUndoOutcome, undoableCount } from '../mappers/undo';
import { fromToText } from '../presenters/paths';
import { movePhrase, WRITE_LABEL, type SessionWritesContext } from '../presenters/session-writes';
import { undoMoveNote, undoMovePhrase, undoPhrase } from '../presenters/undo';

const SESSION = '019a0000-0000-7000-8000-000000000e01';
const FOLDER = '019a0000-0000-7000-8000-000000000e02';
const DOC = '019a0000-0000-7000-8000-000000000e03';
const SPACE = '019a0000-0000-7000-8000-000000000e04';
const LIST = '019a0000-0000-7000-8000-000000000e05';
const HIERARCHY = HierarchyOutput.parse({ spaces: [] });
const CONTEXT: SessionWritesContext = { hierarchy: HIERARCHY, index: hierarchyIndex(HIERARCHY), actors: actorDirectory([], null) };

function write(operation: SessionWrite['operation'], target: Record<string, unknown>, move: { from: string[] | null; to: string[] | null }): SessionWrite {
  return SessionWrite.parse({
    id: '019a0000-0000-7000-8000-000000000e10',
    operation,
    createdAt: '2026-11-30T12:00:00.000Z',
    target: { ref: null, spaceId: null, folderId: null, listId: null, ...target },
    changes: [],
    move,
  });
}

const move = (kind: string, id: string, effect: string, reason: string, from: string[] | null, to: string[] | null, ref: string | null = null) => ({
  kind,
  id,
  ref,
  name: 'Construction',
  effect,
  reason,
  detail: { kind: 'move', from, to },
});

describe('[web-api:agent-moves] the structure moves of the agents in the web', () => {
  it('[web-api:agent-moves] the four writes are moved, with where they came from in the detail, and count as moves in the totals', () => {
    const folder = toSessionChange(write('move_folder', { kind: 'folder', id: FOLDER, name: 'Construction', spaceId: SPACE }, { from: ['Home', 'Renovation'], to: ['Work'] }), CONTEXT);
    expect(folder).toMatchObject({ kind: 'folder', action: 'moved', title: 'Construction', detail: 'from Home › Renovation' });
    expect(toSessionChange(write('move_list', { kind: 'list', id: LIST, name: 'Shopping', spaceId: SPACE }, { from: ['Home'], to: ['Work'] }), CONTEXT)).toMatchObject({ action: 'moved', detail: 'from Home' });
    expect(toSessionChange(write('move_doc', { kind: 'doc', id: DOC, ref: 'DOC-4', name: 'Minutes', spaceId: SPACE }, { from: ['Home', 'Shopping'], to: ['Work'] }), CONTEXT)).toMatchObject({ action: 'moved', ref: 'DOC-4', detail: 'from Home › Shopping' });
    expect(toSessionChange(write('reorder_space', { kind: 'space', id: SPACE, name: 'Home' }, { from: null, to: null }), CONTEXT)).toMatchObject({ kind: 'space', action: 'moved', detail: 'new position among spaces' });
    expect(movePhrase(write('move_list', { kind: 'list', id: LIST, name: 'Shopping' }, { from: [], to: ['Work'] }))).toBeNull();
    expect([WRITE_LABEL.move_folder, WRITE_LABEL.move_list, WRITE_LABEL.move_doc]).toEqual([null, null, null]);
    const page = ListSessionWritesOutput.parse({
      items: [],
      nextCursor: null,
      totals: [
        { operation: 'move_doc', count: 2 },
        { operation: 'move_folder', count: 1 },
        { operation: 'move_list', count: 3 },
        { operation: 'reorder_space', count: 1 },
      ],
    });
    expect(sessionTotalsOf([page])).toEqual({ created: 0, updated: 0, commented: 0, renamed: 0, archived: 0, trashed: 0, restored: 0, moved: 7 });
    expect(fromToText(['Home', 'Construction'], ['Work'])).toBe('From Home › Construction to Work');
  });

  it('[web-api:agent-moves] the moves in the undo preview: the group, the node name, the sentence of the effect and "From A to B", counted among what the undo does', () => {
    const preview = UndoAgentSessionPreview.parse({
      sessionId: SESSION,
      items: [],
      comments: [],
      docs: [],
      containers: [],
      renames: [],
      moves: [
        move('space', SPACE, 'restore', 'changed_by_session', null, null),
        move('doc', DOC, 'restore', 'changed_by_session', ['Home', 'Shopping'], ['Work'], 'DOC-4'),
        move('folder', FOLDER, 'restore', 'changed_by_session', ['Home'], ['Work']),
        move('list', LIST, 'restore', 'changed_by_session', ['Home'], ['Home']),
        move('list', LIST, 'preserve', 'changed_after_session', ['Home'], ['Journal']),
        move('folder', FOLDER, 'conflict', 'would_cycle', ['Home', 'Construction'], ['Home']),
        move('folder', FOLDER, 'conflict', 'too_deep', ['Home'], ['Home']),
        move('list', LIST, 'conflict', 'policy_changed', ['Home'], ['Work']),
        move('list', LIST, 'conflict', 'place_gone', ['Home'], ['Work']),
      ],
      alreadyUndone: 0,
    });
    const items = toUndoItems(preview);
    expect(items.map((item) => [item.kind, item.variant, item.ref, item.title, item.effect])).toEqual([
      ['space', 'move', SPACE, 'Construction', 'restore'],
      ['doc', 'move', 'DOC-4', 'Construction', 'restore'],
      ['folder', 'move', FOLDER, 'Construction', 'restore'],
      ['list', 'move', LIST, 'Construction', 'restore'],
      ['list', 'move', LIST, 'Construction', 'preserve'],
      ['folder', 'move', FOLDER, 'Construction', 'conflict'],
      ['folder', 'move', FOLDER, 'Construction', 'conflict'],
      ['list', 'move', LIST, 'Construction', 'conflict'],
      ['list', 'move', LIST, 'Construction', 'conflict'],
    ]);
    expect(items.map((item) => item.detail)).toEqual([
      'Goes back to its previous position among the spaces.',
      'Goes back to where it was.',
      "Goes back to where it was, with what's inside.",
      'Goes back to where it was.',
      'Moved after the period, so it stays where it is.',
      'Going back would put the folder inside itself, so it stays where it is.',
      undoPhrase('too_deep'),
      undoPhrase('policy_changed'),
      undoPhrase('place_gone'),
    ]);
    expect(items.map((item) => item.note)).toEqual([
      'The order goes back to how it was',
      'From Work to Home › Shopping',
      'From Work to Home',
      'The order goes back to how it was',
      null,
      "It's in Home",
      "It's in Home",
      "It's in Work",
      "It's in Work",
    ]);
    expect(undoableCount(preview)).toBe(4);
    expect(toUndoOutcome(preview)).toEqual({ changed: 4, kept: 5, docTextSoon: false });
    expect(undoMovePhrase({ kind: 'list', effect: 'restore', reason: 'changed_by_session' })).toBe('Goes back to where it was.');
    expect(undoMoveNote({ effect: 'restore', detail: { kind: 'move', from: ['Home'], to: null } })).toBe('The order goes back to how it was');
    expect(undoMoveNote({ effect: 'preserve', detail: { kind: 'move', from: null, to: null } })).toBeNull();
    expect(undoMoveNote({ effect: 'conflict', detail: { kind: 'move', from: null, to: null } })).toBeNull();
    for (const reason of ['place_gone', 'policy_changed', 'too_deep'] as const) expect(undoPhrase(reason)).toMatch(/stays where it is\.$/);
  });
});
