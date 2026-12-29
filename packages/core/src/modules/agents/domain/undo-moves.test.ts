import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import type { AiPolicy } from '@physalis/contracts';
import { UndoMove } from '@physalis/contracts';
import {
  moveGroups,
  moveKey,
  moveStep,
  planMoveUndo,
  samePlace,
  withMovedNodes,
  type ForestDoc,
  type ForestFolder,
  type ForestList,
  type ForestSpace,
  type MoveActivityRecord,
  type MoveUndoInput,
  type PlannedMove,
} from './undo-moves.ts';

const S1 = '019a0000-0000-7000-8000-000000003900';
const S2 = '019a0000-0000-7000-8000-000000003901';
const S3 = '019a0000-0000-7000-8000-000000003902';
const F = '019a0000-0000-7000-8000-000000003910';
const G = '019a0000-0000-7000-8000-000000003911';
const H = '019a0000-0000-7000-8000-000000003912';
const K = '019a0000-0000-7000-8000-000000003913';
const L = '019a0000-0000-7000-8000-000000003920';
const M = '019a0000-0000-7000-8000-000000003921';
const D = '019a0000-0000-7000-8000-000000003930';

let sequence = 0;
const activityId = () => `019a0000-0000-7000-8000-${String(4000 + (sequence += 1)).padStart(12, '0')}`;

const folderMove = (id: string, from: [string, string | null, string], to: [string, string | null, string]): MoveActivityRecord => ({
  id: activityId(),
  operation: 'move_folder',
  itemId: null,
  before: { id, spaceId: from[0], parentFolderId: from[1], position: from[2] },
  after: { id, spaceId: to[0], parentFolderId: to[1], position: to[2] },
});
const listMove = (id: string, from: [string, string | null, string], to: [string, string | null, string]): MoveActivityRecord => ({
  id: activityId(),
  operation: 'move_list',
  itemId: null,
  before: { id, spaceId: from[0], folderId: from[1], position: from[2] },
  after: { id, spaceId: to[0], folderId: to[1], position: to[2] },
});
type Place = { kind: 'space' | 'folder' | 'list'; id: string };
const docMove = (id: string, from: Place, to: Place): MoveActivityRecord => ({
  id: activityId(),
  operation: 'move_doc',
  itemId: id,
  before: { id, ref: 'DOC-9', location: from, spaceId: S1, position: 'a0' },
  after: { id, ref: 'DOC-9', location: to, spaceId: S1, position: 'a1' },
});
const spaceMove = (id: string): MoveActivityRecord => ({ id: activityId(), operation: 'reorder_space', itemId: null, before: { id, position: 'a0' }, after: { id, position: 'a3' } });

const space = (aiPolicy: AiPolicy = 'allowed', archived = false): ForestSpace => ({ archived, aiPolicy, name: 'Space' });
const folder = (spaceId: string, parentFolderId: string | null, archived = false): ForestFolder => ({ spaceId, parentFolderId, archived, name: 'Folder' });
const list = (spaceId: string, folderId: string | null, archived = false): ForestList => ({ spaceId, folderId, archived, name: 'List' });
const doc = (location: Place, archived = false): ForestDoc => ({ location, archived, ref: 'DOC-9', title: 'Notes' });

function input(activities: readonly MoveActivityRecord[], forest: Partial<MoveUndoInput['forest']>, extra: Partial<Omit<MoveUndoInput, 'activities' | 'forest'>> = {}): MoveUndoInput {
  return {
    activities,
    forest: {
      spaces: forest.spaces ?? new Map([[S1, space()], [S2, space()], [S3, space()]]),
      folders: forest.folders ?? new Map(),
      lists: forest.lists ?? new Map(),
      docs: forest.docs ?? new Map(),
    },
    movedAfter: new Set(),
    inPlace: new Set(),
    createdBySession: new Set(),
    docsBack: new Set(),
    docsOut: new Set(),
    compensated: new Set(),
    ...extra,
  };
}

const only = (moves: readonly PlannedMove[]) => {
  expect(moves).toHaveLength(1);
  const [move] = moves;
  if (move === undefined) throw new Error('no move');
  return move;
};

describe('[core:agent-undo-moves-rules] the pure plan of the session undo for the structure moves', () => {
  it('[core:agent-undo-moves-rules] reads the four steps (the container of a folder or list, the location of a doc, none for a space) and groups the first before with the last after', () => {
    expect(moveStep(folderMove(F, [S1, null, 'a0'], [S2, G, 'a1']))).toEqual({
      kind: 'folder',
      id: F,
      ref: null,
      before: { place: { kind: 'space', id: S1 }, position: 'a0' },
      after: { place: { kind: 'folder', id: G }, position: 'a1' },
    });
    expect(moveStep(listMove(L, [S1, F, 'a0'], [S1, null, 'a1'])).before.place).toEqual({ kind: 'folder', id: F });
    expect(moveStep(docMove(D, { kind: 'list', id: L }, { kind: 'folder', id: F }))).toMatchObject({ kind: 'doc', ref: 'DOC-9', after: { place: { kind: 'folder', id: F } } });
    expect(moveStep(spaceMove(S1))).toEqual({ kind: 'space', id: S1, ref: null, before: { place: null, position: 'a0' }, after: { place: null, position: 'a3' } });
    expect(() => moveStep({ operation: 'rename_folder', before: {}, after: {} })).toThrow(ZodError);
    const first = folderMove(F, [S1, null, 'a0'], [S1, G, 'a1']);
    const second = folderMove(F, [S1, G, 'a1'], [S2, null, 'a2']);
    const [group] = moveGroups([first, listMove(L, [S1, null, 'a0'], [S1, F, 'a1']), second]);
    expect(group).toMatchObject({ kind: 'list', id: L });
    expect(moveGroups([first, second])).toEqual([
      { kind: 'folder', id: F, ref: null, first: { place: { kind: 'space', id: S1 }, position: 'a0' }, last: { place: { kind: 'space', id: S2 }, position: 'a2' }, activityId: second.id, order: 1 },
    ]);
    expect(moveKey('doc', D)).toBe(`doc:${D}`);
    expect(samePlace(null, null)).toBe(true);
    expect(samePlace(null, { kind: 'space', id: S1 })).toBe(false);
    expect(samePlace({ kind: 'space', id: S1 }, { kind: 'folder', id: S1 })).toBe(false);
  });

  it('[core:agent-undo-moves-rules] restore: the folder, the list, the doc and the space go back to the place of before, with its current space and the old position; the newest move first', () => {
    const plan = planMoveUndo(
      input(
        [folderMove(F, [S1, null, 'a0'], [S2, null, 'a1']), listMove(L, [S1, G, 'b0'], [S2, F, 'a1']), docMove(D, { kind: 'list', id: M }, { kind: 'space', id: S2 }), spaceMove(S3)],
        {
          folders: new Map([[F, folder(S2, null)], [G, folder(S1, null)]]),
          lists: new Map([[L, list(S2, F)], [M, list(S1, G)]]),
          docs: new Map([[D, doc({ kind: 'space', id: S2 })]]),
        },
      ),
    );
    expect(plan.alreadyUndone).toBe(0);
    expect(plan.moves.map((move) => [move.kind, move.effect, move.reason, move.request])).toEqual([
      ['space', 'restore', 'changed_by_session', { place: null, position: 'a0' }],
      ['doc', 'restore', 'changed_by_session', { place: { kind: 'list', id: M, spaceId: S1 }, position: 'a0' }],
      ['list', 'restore', 'changed_by_session', { place: { kind: 'folder', id: G, spaceId: S1 }, position: 'b0' }],
      ['folder', 'restore', 'changed_by_session', { place: { kind: 'space', id: S1, spaceId: S1 }, position: 'a0' }],
    ]);
    const docLine = plan.moves[1];
    expect(docLine).toMatchObject({ ref: 'DOC-9', name: 'Notes', from: { kind: 'list', id: M }, to: { kind: 'space', id: S2 } });
    for (const move of plan.moves) {
      expect(UndoMove.safeParse({ kind: move.kind, id: move.id, ref: move.ref, name: move.name, effect: move.effect, reason: move.reason, detail: { kind: 'move', from: null, to: null } }).success).toBe(true);
    }
  });

  it('[core:agent-undo-moves-rules] the order of the checks: compensated (counted, even archived), created by the session, gone, net effect nothing, moved afterwards, then the rules', () => {
    const archivedAndUndone = folderMove(F, [S1, null, 'a0'], [S2, null, 'a1']);
    const forest = { folders: new Map([[F, folder(S2, null, true)], [G, folder(S2, null)], [H, folder(S1, null)], [K, folder(S1, null)]]) };
    const compensated = planMoveUndo(input([archivedAndUndone], forest, { compensated: new Set([archivedAndUndone.id]) }));
    expect(compensated).toEqual({ moves: [], alreadyUndone: 1 });
    expect(planMoveUndo(input([archivedAndUndone], forest)).moves).toEqual([]);
    expect(planMoveUndo(input([folderMove(G, [S1, null, 'a0'], [S2, null, 'a1'])], forest, { createdBySession: new Set([G]) })).moves).toEqual([]);
    const back = [folderMove(H, [S1, null, 'a0'], [S2, null, 'a1']), folderMove(H, [S2, null, 'a1'], [S1, null, 'a5'])];
    expect(planMoveUndo(input(back, forest, { inPlace: new Set([moveKey('folder', H)]) })).moves).toEqual([]);
    expect(only(planMoveUndo(input([folderMove(G, [S1, null, 'a0'], [S2, null, 'a1'])], forest, { inPlace: new Set([moveKey('folder', G)]) })).moves).effect).toBe('restore');
    expect(only(planMoveUndo(input(back, forest)).moves)).toMatchObject({ effect: 'restore', request: { place: { kind: 'space', id: S1 } } });
    expect(only(planMoveUndo(input([folderMove(G, [S1, null, 'a0'], [S2, null, 'a1'])], forest, { movedAfter: new Set([moveKey('folder', G)]) })).moves)).toMatchObject({
      effect: 'preserve',
      reason: 'changed_after_session',
      request: null,
    });
    expect(only(planMoveUndo(input([folderMove(K, [S2, null, 'a0'], [S1, H, 'a1'])], forest)).moves)).toMatchObject({ effect: 'preserve', to: { kind: 'space', id: S1 } });
    expect(planMoveUndo(input([listMove(M, [S1, null, 'a0'], [S2, null, 'a1'])], forest)).moves).toEqual([]);
    expect(planMoveUndo(input([folderMove(M, [S1, null, 'a0'], [S2, null, 'a1'])], forest)).moves).toEqual([]);
  });

  it('[core:agent-undo-moves-rules] the direct container decides "moved afterwards", never the space of a node inside a folder: the parent moved to another space keeps the child as the session left it', () => {
    const plan = planMoveUndo(input([listMove(L, [S1, null, 'a0'], [S1, F, 'a1'])], { folders: new Map([[F, folder(S2, null)]]), lists: new Map([[L, list(S2, F)]]) }));
    expect(only(plan.moves)).toMatchObject({ effect: 'restore', request: { place: { kind: 'space', id: S1, spaceId: S1 } } });
    const parentMoved = planMoveUndo(
      input([listMove(L, [S1, F, 'a0'], [S1, null, 'a1'])], { folders: new Map([[F, folder(S2, null)]]), lists: new Map([[L, list(S1, null)]]) }),
    );
    expect(only(parentMoved.moves).request).toEqual({ place: { kind: 'folder', id: F, spaceId: S2 }, position: 'a0' });
  });

  it('[core:agent-undo-moves-rules] docs and the lifecycle undo: brought back to reading counts as active, taken out counts as gone, and a doc under an archived place is gone', () => {
    const move = docMove(D, { kind: 'list', id: L }, { kind: 'space', id: S1 });
    const lists = new Map([[L, list(S1, null)]]);
    expect(planMoveUndo(input([move], { lists, docs: new Map([[D, doc({ kind: 'space', id: S1 }, true)]]) })).moves).toEqual([]);
    expect(only(planMoveUndo(input([move], { lists, docs: new Map([[D, doc({ kind: 'space', id: S1 }, true)]]) }, { docsBack: new Set([D]) })).moves).effect).toBe('restore');
    expect(planMoveUndo(input([move], { lists, docs: new Map([[D, doc({ kind: 'space', id: S1 })]]) }, { docsOut: new Set([D]) })).moves).toEqual([]);
    const underArchived = docMove(D, { kind: 'list', id: L }, { kind: 'folder', id: F });
    expect(planMoveUndo(input([underArchived], { lists, folders: new Map([[F, folder(S1, null, true)]]), docs: new Map([[D, doc({ kind: 'folder', id: F })]]) })).moves).toEqual([]);
    expect(planMoveUndo(input([move], { lists, docs: new Map() })).moves).toEqual([]);
  });

  it('[core:agent-undo-moves-rules] place_gone: the space, a folder up the path or the list of before archived, or gone', () => {
    const lists = new Map([[L, list(S2, null)], [M, list(S1, G, true)]]);
    const folders = new Map([[F, folder(S1, G)], [G, folder(S1, null, true)], [H, folder(S2, null)]]);
    const spaces = new Map([[S1, space()], [S2, space()], [S3, space('allowed', true)]]);
    const reason = (activity: MoveActivityRecord, docs = new Map<string, ForestDoc>()) => only(planMoveUndo(input([activity], { spaces, folders, lists, docs })).moves).reason;
    expect(reason(listMove(L, [S3, null, 'a0'], [S2, null, 'a1']))).toBe('place_gone');
    expect(reason(listMove(L, [S1, F, 'a0'], [S2, null, 'a1']))).toBe('place_gone');
    expect(reason(listMove(L, [S1, K, 'a0'], [S2, null, 'a1']))).toBe('place_gone');
    expect(reason(docMove(D, { kind: 'list', id: M }, { kind: 'space', id: S2 }), new Map([[D, doc({ kind: 'space', id: S2 })]]))).toBe('place_gone');
    expect(reason(docMove(D, { kind: 'list', id: K }, { kind: 'space', id: S2 }), new Map([[D, doc({ kind: 'space', id: S2 })]]))).toBe('place_gone');
    expect(reason(folderMove(H, [S1, F, 'a0'], [S2, null, 'a1']))).toBe('place_gone');
  });

  it('[core:agent-undo-moves-rules] would_cycle, too_deep (counting the archived folders) and policy_changed (the current space of the place of before against the current space of the target)', () => {
    const cycle = planMoveUndo(input([folderMove(G, [S1, F, 'a0'], [S1, null, 'a1'])], { folders: new Map([[F, folder(S1, G)], [G, folder(S1, null)]]) }));
    expect(only(cycle.moves)).toMatchObject({ effect: 'conflict', reason: 'would_cycle', request: null });
    const deep = planMoveUndo(
      input([folderMove(G, [S1, H, 'a0'], [S1, null, 'a1'])], {
        folders: new Map([[F, folder(S1, null)], [K, folder(S1, F)], [H, folder(S1, K)], [G, folder(S1, null)], [M, folder(S1, G, true)]]),
      }),
    );
    expect(only(deep.moves).reason).toBe('too_deep');
    const fits = planMoveUndo(input([folderMove(G, [S1, K, 'a0'], [S1, null, 'a1'])], { folders: new Map([[F, folder(S1, null)], [K, folder(S1, F)], [G, folder(S1, null)], [M, folder(S1, G, true)]]) }));
    expect(only(fits.moves).effect).toBe('restore');
    const policy = planMoveUndo(
      input([listMove(L, [S1, F, 'a0'], [S1, null, 'a1'])], {
        spaces: new Map([[S1, space()], [S2, space('local_only')]]),
        folders: new Map([[F, folder(S2, null)]]),
        lists: new Map([[L, list(S1, null)]]),
      }),
    );
    expect(only(policy.moves)).toMatchObject({ effect: 'conflict', reason: 'policy_changed' });
    expect(only(planMoveUndo(input([spaceMove(S2)], { spaces: new Map([[S2, space('local_only')]]) })).moves).effect).toBe('restore');
    expect(planMoveUndo(input([spaceMove(S2)], { spaces: new Map([[S2, space('allowed', true)]]) })).moves).toEqual([]);
    expect(planMoveUndo(input([spaceMove(S2)], { spaces: new Map() })).moves).toEqual([]);
  });

  it('[core:agent-undo-moves-rules] the forest laid over by the earlier restores: the cycle, the space, the policy and the space of the request see what the undo itself does', () => {
    const laidOver = planMoveUndo(input([folderMove(G, [S1, F, 'a0'], [S1, null, 'a1']), folderMove(F, [S1, null, 'a2'], [S1, G, 'a3'])], { folders: new Map([[F, folder(S1, G)], [G, folder(S1, null)]]) }));
    expect(laidOver.moves.map((move) => [move.id, move.effect])).toEqual([
      [F, 'restore'],
      [G, 'restore'],
    ]);
    const P = F;
    const Q = H;
    const spaces = new Map([[S1, space()], [S2, space()]]);
    const followed = planMoveUndo(
      input([listMove(L, [S1, P, 'a0'], [S1, Q, 'a1']), folderMove(P, [S1, null, 'a0'], [S2, null, 'a1'])], {
        spaces,
        folders: new Map([[P, folder(S2, null)], [Q, folder(S1, null)]]),
        lists: new Map([[L, list(S1, Q)]]),
      }),
    );
    expect(followed.moves.map((move) => [move.id, move.effect, move.request?.place?.spaceId])).toEqual([
      [P, 'restore', S1],
      [L, 'restore', S1],
    ]);
    const blocked = planMoveUndo(
      input([listMove(L, [S1, P, 'a0'], [S1, Q, 'a1']), folderMove(P, [S1, null, 'a0'], [S2, null, 'a1'])], {
        spaces: new Map([[S1, space()], [S2, space('local_only')]]),
        folders: new Map([[P, folder(S2, null)], [Q, folder(S1, null)]]),
        lists: new Map([[L, list(S1, Q)]]),
      }),
    );
    expect(blocked.moves.map((move) => [move.id, move.reason])).toEqual([
      [P, 'policy_changed'],
      [L, 'policy_changed'],
    ]);
    const docAndList = planMoveUndo(
      input([docMove(D, { kind: 'list', id: L }, { kind: 'space', id: S1 }), listMove(L, [S1, null, 'a0'], [S2, null, 'a1'])], {
        lists: new Map([[L, list(S2, null)]]),
        docs: new Map([[D, doc({ kind: 'space', id: S1 })]]),
      }),
    );
    expect(docAndList.moves.map((move) => [move.kind, move.effect, move.request?.place?.spaceId])).toEqual([
      ['list', 'restore', S1],
      ['doc', 'restore', S1],
    ]);
  });

  it('[core:agent-undo-moves-rules] withMovedNodes: the folders, lists and docs that go back leave the containers the session created; the others and the order of a space change nothing', () => {
    const children = {
      tasks: [{ id: K, listId: L }],
      docs: [
        { id: D, spaceId: null, folderId: G, listId: null },
        { id: K, spaceId: null, folderId: G, listId: null },
      ],
      lists: [{ id: L, spaceId: S2, folderId: G }],
      folders: [
        { id: F, spaceId: S2, parentFolderId: G },
        { id: H, spaceId: S2, parentFolderId: G },
      ],
    };
    const base = { ref: null, name: 'Node', from: null, to: null, compensatedActivityId: K } as const;
    const moves: PlannedMove[] = [
      { ...base, kind: 'folder', id: F, effect: 'restore', reason: 'changed_by_session', request: { place: { kind: 'space', id: S1, spaceId: S1 }, position: 'a0' } },
      { ...base, kind: 'list', id: L, effect: 'restore', reason: 'changed_by_session', request: { place: { kind: 'folder', id: M, spaceId: S1 }, position: 'a0' } },
      { ...base, kind: 'doc', id: D, effect: 'restore', reason: 'changed_by_session', request: { place: { kind: 'list', id: M, spaceId: S1 }, position: 'a0' } },
      { ...base, kind: 'folder', id: H, effect: 'preserve', reason: 'changed_after_session', request: null },
      { ...base, kind: 'space', id: S3, effect: 'restore', reason: 'changed_by_session', request: { place: null, position: 'a0' } },
    ];
    expect(withMovedNodes(children, moves)).toEqual({
      tasks: children.tasks,
      docs: [
        { id: D, spaceId: null, folderId: null, listId: M },
        { id: K, spaceId: null, folderId: G, listId: null },
      ],
      lists: [{ id: L, spaceId: S1, folderId: M }],
      folders: [
        { id: F, spaceId: S1, parentFolderId: null },
        { id: H, spaceId: S2, parentFolderId: G },
      ],
    });
    const toSpace: PlannedMove = { ...base, kind: 'doc', id: D, effect: 'restore', reason: 'changed_by_session', request: { place: { kind: 'space', id: S1, spaceId: S1 }, position: 'a0' } };
    const toFolder: PlannedMove = { ...base, kind: 'doc', id: D, effect: 'restore', reason: 'changed_by_session', request: { place: { kind: 'folder', id: M, spaceId: S1 }, position: 'a0' } };
    expect(withMovedNodes(children, [toSpace]).docs[0]).toEqual({ id: D, spaceId: S1, folderId: null, listId: null });
    expect(withMovedNodes(children, [toFolder]).docs[0]).toEqual({ id: D, spaceId: null, folderId: M, listId: null });
  });
});
