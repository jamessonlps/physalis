import { describe, expect, it } from 'vitest';

import type { SpaceNode } from '#lib/domain';

import {
  canMoveInto,
  DRAG_ANNOUNCEMENT,
  DRAG_INSTRUCTIONS,
  dropOutcome,
  dropZone,
  endOfGroup,
  folderHeight,
  MOVE_REFUSAL,
  moveDecision,
  moveMenuOf,
  moveTargetRefusal,
  localOnlyPolicyOf,
  placeOf,
  POLICY_FAILED,
  POLICY_UNKNOWN,
  policyChange,
  policyConfirmation,
  resolveDrop,
  siblingStep,
  spaceOfTarget,
} from './hierarchy-move';

const list = (id: string, docs?: { id: string; title: string }[]) => ({ id, name: `List ${id}`, openCount: 0, ...(docs ? { docs } : {}) });
const doc = (id: string) => ({ id, title: `Doc ${id}` });

const spaces: SpaceNode[] = [
  {
    id: 'sp-js',
    name: 'Physalis',
    docs: [doc('doc-view')],
    folders: [
      { id: 'f-v00', name: 'v0.0', lists: [list('l-backend', [doc('doc-backup')]), list('l-interface')], docs: [doc('doc-search'), doc('doc-mcp')] },
      { id: 'f-research', name: 'Research', lists: [list('l-brain')] },
    ],
    lists: [list('l-ideas')],
  },
  { id: 'sp-personal', name: 'Personal', folders: [{ id: 'f-home', name: 'Home', lists: [list('l-renovation'), list('l-routine')] }], lists: [] },
];

const deep: SpaceNode[] = [
  {
    id: 'sp-work',
    name: 'Work',
    folders: [
      {
        id: 'f-clients',
        name: 'Clients',
        folders: [{ id: 'f-active', name: 'Active', folders: [{ id: 'f-acme', name: 'Acme', folders: [{ id: 'f-contracts', name: 'Contracts', lists: [] }], lists: [] }], lists: [] }],
        lists: [],
      },
    ],
    lists: [],
  },
  {
    id: 'sp-file',
    name: 'File',
    folders: [{ id: 'f-2025', name: '2025', folders: [{ id: 'f-2025-s2', name: 'Second half', folders: [{ id: 'f-2025-dec', name: 'December', lists: [] }], lists: [] }], lists: [] }],
    lists: [],
  },
];

const withLocal: SpaceNode[] = [...spaces, { id: 'sp-journal', name: 'Journal', folders: [{ id: 'f-health', name: 'Health', lists: [] }], lists: [] }];

describe('[ui:move-structure] where each node is and how tall a folder is', () => {
  it('[ui:move-structure] the place of a space, a folder, a list and a doc: the space, the container, the siblings of the same kind and the level', () => {
    expect(placeOf(spaces, { kind: 'space', id: 'sp-personal' })).toEqual({ spaceId: 'sp-personal', parent: null, siblings: ['sp-js', 'sp-personal'], level: 0 });
    expect(placeOf(spaces, { kind: 'folder', id: 'f-research' })).toEqual({ spaceId: 'sp-js', parent: { kind: 'space', id: 'sp-js' }, siblings: ['f-v00', 'f-research'], level: 1 });
    expect(placeOf(spaces, { kind: 'list', id: 'l-interface' })?.siblings).toEqual(['l-backend', 'l-interface']);
    expect(placeOf(spaces, { kind: 'doc', id: 'doc-mcp' })).toMatchObject({ parent: { kind: 'folder', id: 'f-v00' }, siblings: ['doc-search', 'doc-mcp'] });
    expect(placeOf(spaces, { kind: 'doc', id: 'doc-backup' })?.parent).toEqual({ kind: 'list', id: 'l-backend' });
    expect(placeOf(deep, { kind: 'folder', id: 'f-contracts' })?.level).toBe(4);
    expect(placeOf(spaces, { kind: 'list', id: 'nothing' })).toBeNull();
    expect(placeOf(spaces, { kind: 'space', id: 'nothing' })).toBeNull();
  });

  it('[ui:move-structure] the height counts the folder and its tallest branch', () => {
    const clients = deep[0]?.folders[0];
    if (clients === undefined) throw new Error('fixture without the folder');
    expect(folderHeight(clients)).toBe(4);
    expect(folderHeight({ id: 'x', name: 'x', lists: [] })).toBe(1);
  });
});

describe('[ui:move-structure] canMoveInto: cycle, height and kind', () => {
  it('[ui:move-structure] a folder into itself, into one below it or past the 4 levels is refused with its text', () => {
    expect(canMoveInto(deep, { kind: 'folder', id: 'f-active' }, { kind: 'folder', id: 'f-active' })).toBe(MOVE_REFUSAL.self);
    expect(canMoveInto(deep, { kind: 'folder', id: 'f-active' }, { kind: 'folder', id: 'f-contracts' })).toBe(MOVE_REFUSAL.descendant);
    expect(canMoveInto(deep, { kind: 'folder', id: 'f-clients' }, { kind: 'folder', id: 'f-2025' })).toBe(MOVE_REFUSAL.tooDeep);
    expect(canMoveInto(deep, { kind: 'folder', id: 'f-clients' }, { kind: 'space', id: 'sp-file' })).toBeNull();
    expect(canMoveInto(deep, { kind: 'folder', id: 'f-contracts' }, { kind: 'folder', id: 'f-2025-s2' })).toBeNull();
    expect(canMoveInto(deep, { kind: 'folder', id: 'f-contracts' }, { kind: 'folder', id: 'f-2025-dec' })).toBeNull();
    expect(canMoveInto(deep, { kind: 'folder', id: 'f-acme' }, { kind: 'folder', id: 'f-2025-dec' })).toBe(MOVE_REFUSAL.tooDeep);
  });

  it('[ui:move-structure] a space goes nowhere, a folder and a list never into a list, and the same container is "Already here"', () => {
    expect(canMoveInto(spaces, { kind: 'space', id: 'sp-js' }, { kind: 'space', id: 'sp-personal' })).toBe(MOVE_REFUSAL.spaceInside);
    expect(canMoveInto(spaces, { kind: 'folder', id: 'f-v00' }, { kind: 'list', id: 'l-routine' })).toBe(MOVE_REFUSAL.folderInList);
    expect(canMoveInto(spaces, { kind: 'list', id: 'l-backend' }, { kind: 'list', id: 'l-routine' })).toBe(MOVE_REFUSAL.listInList);
    expect(canMoveInto(spaces, { kind: 'doc', id: 'doc-mcp' }, { kind: 'list', id: 'l-routine' })).toBeNull();
    expect(canMoveInto(spaces, { kind: 'list', id: 'l-backend' }, { kind: 'folder', id: 'f-v00' })).toBe(MOVE_REFUSAL.here);
    expect(canMoveInto(spaces, { kind: 'list', id: 'l-backend' }, { kind: 'folder', id: 'f-v00' }, true)).toBeNull();
    expect(canMoveInto(spaces, { kind: 'list', id: 'l-backend' }, { kind: 'folder', id: 'f-home' })).toBeNull();
    expect(canMoveInto(spaces, { kind: 'list', id: 'nothing' }, { kind: 'folder', id: 'f-home' })).toBeNull();
  });
});

describe('[ui:move-structure] resolveDrop: where the drop lands', () => {
  it('[ui:move-structure] inside a container, at the end of the group of the same kind; the container it already ends is unchanged', () => {
    expect(resolveDrop(spaces, { kind: 'list', id: 'l-ideas' }, { kind: 'folder', id: 'f-v00' }, 'inside')).toEqual({
      kind: 'move',
      target: { parent: { kind: 'folder', id: 'f-v00' }, beforeId: 'l-interface', afterId: null },
    });
    expect(resolveDrop(spaces, { kind: 'list', id: 'l-interface' }, { kind: 'folder', id: 'f-v00' }, 'inside')).toEqual({ kind: 'unchanged' });
    expect(resolveDrop(spaces, { kind: 'list', id: 'l-backend' }, { kind: 'folder', id: 'f-v00' }, 'inside')).toEqual({
      kind: 'move',
      target: { parent: { kind: 'folder', id: 'f-v00' }, beforeId: 'l-interface', afterId: null },
    });
    expect(resolveDrop(spaces, { kind: 'doc', id: 'doc-view' }, { kind: 'list', id: 'l-routine' }, 'inside')).toEqual({
      kind: 'move',
      target: { parent: { kind: 'list', id: 'l-routine' }, beforeId: null, afterId: null },
    });
  });

  it('[ui:move-structure] before or after a row of the same kind, next to it; a row of another kind or an invalid container is refused', () => {
    expect(resolveDrop(spaces, { kind: 'space', id: 'sp-personal' }, { kind: 'space', id: 'sp-js' }, 'before')).toEqual({
      kind: 'move',
      target: { parent: null, beforeId: null, afterId: 'sp-js' },
    });
    expect(resolveDrop(spaces, { kind: 'list', id: 'l-routine' }, { kind: 'list', id: 'l-backend' }, 'after')).toEqual({
      kind: 'move',
      target: { parent: { kind: 'folder', id: 'f-v00' }, beforeId: 'l-backend', afterId: 'l-interface' },
    });
    expect(resolveDrop(spaces, { kind: 'list', id: 'l-backend' }, { kind: 'list', id: 'l-interface' }, 'before')).toEqual({ kind: 'unchanged' });
    expect(resolveDrop(spaces, { kind: 'list', id: 'l-backend' }, { kind: 'list', id: 'l-backend' }, 'after')).toEqual({ kind: 'unchanged' });
    expect(resolveDrop(spaces, { kind: 'list', id: 'l-backend' }, { kind: 'folder', id: 'f-home' }, 'before')).toEqual({ kind: 'refused', reason: MOVE_REFUSAL.otherKind });
    expect(resolveDrop(spaces, { kind: 'space', id: 'sp-js' }, { kind: 'folder', id: 'f-home' }, 'inside')).toEqual({ kind: 'refused', reason: MOVE_REFUSAL.spaceInside });
    expect(resolveDrop(spaces, { kind: 'list', id: 'l-backend' }, { kind: 'doc', id: 'doc-mcp' }, 'inside')).toEqual({ kind: 'refused', reason: MOVE_REFUSAL.otherKind });
    expect(resolveDrop(spaces, { kind: 'folder', id: 'f-v00' }, { kind: 'list', id: 'l-routine' }, 'inside')).toEqual({ kind: 'refused', reason: MOVE_REFUSAL.folderInList });
    expect(resolveDrop(deep, { kind: 'folder', id: 'f-clients' }, { kind: 'folder', id: 'f-2025-s2' }, 'after')).toEqual({ kind: 'refused', reason: MOVE_REFUSAL.tooDeep });
    expect(resolveDrop(spaces, { kind: 'list', id: 'nothing' }, { kind: 'list', id: 'l-backend' }, 'after')).toEqual({ kind: 'unchanged' });
    expect(resolveDrop(spaces, { kind: 'list', id: 'l-backend' }, { kind: 'list', id: 'nothing' }, 'after')).toEqual({ kind: 'unchanged' });
  });
});

describe('[ui:move-structure] the keyboard path: one step, the end of a group', () => {
  it('[ui:move-structure] up and down between the siblings of the same kind, null at the edges', () => {
    expect(siblingStep(spaces, { kind: 'list', id: 'l-interface' }, 'up')).toEqual({ parent: { kind: 'folder', id: 'f-v00' }, beforeId: null, afterId: 'l-backend' });
    expect(siblingStep(spaces, { kind: 'list', id: 'l-backend' }, 'down')).toEqual({ parent: { kind: 'folder', id: 'f-v00' }, beforeId: 'l-interface', afterId: null });
    expect(siblingStep(spaces, { kind: 'list', id: 'l-backend' }, 'up')).toBeNull();
    expect(siblingStep(spaces, { kind: 'list', id: 'l-interface' }, 'down')).toBeNull();
    expect(siblingStep(spaces, { kind: 'space', id: 'sp-js' }, 'down')).toEqual({ parent: null, beforeId: 'sp-personal', afterId: null });
    expect(siblingStep(spaces, { kind: 'list', id: 'nothing' }, 'down')).toBeNull();
  });

  it('[ui:move-structure] the end of a group leaves the node itself out, and a space ends among the spaces', () => {
    expect(endOfGroup(spaces, { kind: 'folder', id: 'f-home' }, { kind: 'space', id: 'sp-js' })).toEqual({ parent: { kind: 'space', id: 'sp-js' }, beforeId: 'f-research', afterId: null });
    expect(endOfGroup(spaces, { kind: 'space', id: 'sp-personal' }, null)).toEqual({ parent: null, beforeId: 'sp-js', afterId: null });
    expect(endOfGroup(spaces, { kind: 'doc', id: 'x' }, { kind: 'list', id: 'nothing' })).toEqual({ parent: { kind: 'list', id: 'nothing' }, beforeId: null, afterId: null });
  });
});

describe('[ui:move-structure] the policy change and its texts', () => {
  const local = new Set(['sp-journal']);

  it('[ui:move-structure] crossing to and from a "Local only" space is a change; the same space or the same policy is none', () => {
    expect(policyChange('sp-js', spaceOfTarget(withLocal, { kind: 'folder', id: 'f-health' }), local)).toEqual({ fromLocalOnly: false, toLocalOnly: true });
    expect(policyChange('sp-journal', 'sp-js', local)).toEqual({ fromLocalOnly: true, toLocalOnly: false });
    expect(policyChange('sp-js', 'sp-personal', local)).toBeNull();
    expect(policyChange('sp-js', 'sp-js', local)).toBeNull();
    expect(policyChange('sp-js', null, local)).toBeNull();
    expect(spaceOfTarget(withLocal, null)).toBeNull();
    expect(spaceOfTarget(withLocal, { kind: 'list', id: 'nothing' })).toBeNull();
  });

  it('[ui:move-structure] the confirmation says what changes for the cloud models and the agents', () => {
    expect(policyConfirmation({ fromLocalOnly: false, toLocalOnly: true })).toEqual({
      title: 'Move to a Local only space?',
      description: 'Cloud models and agents with access will no longer read this content. Only a local model will.',
      confirmLabel: 'Move anyway',
    });
    expect(policyConfirmation({ fromLocalOnly: true, toLocalOnly: false }).description).toBe('Cloud models and agents with access to this place will be able to read this content.');
  });
});

describe('[ui:move-structure] the zone of a drop and the move items of each node', () => {
  const row = { top: 100, height: 40 };

  it('[ui:move-structure] a folder over a folder has before, inside and after by a quarter, a half and a quarter of the row', () => {
    expect(dropZone(row, 100, 'folder', 'folder')).toBe('before');
    expect(dropZone(row, 109, 'folder', 'folder')).toBe('before');
    expect(dropZone(row, 110, 'folder', 'folder')).toBe('inside');
    expect(dropZone(row, 130, 'folder', 'folder')).toBe('inside');
    expect(dropZone(row, 131, 'folder', 'folder')).toBe('after');
    expect(dropZone(row, 140, 'folder', 'folder')).toBe('after');
  });

  it('[ui:move-structure] a container of another kind only takes the drop inside, wherever the pointer is', () => {
    for (const y of [100, 120, 140]) {
      expect(dropZone(row, y, 'space', 'folder')).toBe('inside');
      expect(dropZone(row, y, 'folder', 'list')).toBe('inside');
      expect(dropZone(row, y, 'list', 'doc')).toBe('inside');
      expect(dropZone(row, y, 'space', 'doc')).toBe('inside');
    }
  });

  it('[ui:move-structure] a row that does not take the node has only before and after, half and half; no pointer is the middle', () => {
    expect(dropZone(row, 119, 'list', 'list')).toBe('before');
    expect(dropZone(row, 120, 'list', 'list')).toBe('after');
    expect(dropZone(row, 101, 'space', 'space')).toBe('before');
    expect(dropZone(row, 139, 'doc', 'doc')).toBe('after');
    expect(dropZone(row, 101, 'list', 'folder')).toBe('before');
    expect(dropZone(row, null, 'folder', 'folder')).toBe('inside');
    expect(dropZone(row, null, 'list', 'list')).toBe('after');
    expect(dropZone({ top: 100, height: 0 }, 100, 'folder', 'folder')).toBe('inside');
  });

  it('[ui:move-structure] a space has no "Move to…"; folders, lists and docs have it', () => {
    expect(moveMenuOf(spaces, { kind: 'space', id: 'sp-js' }).moveTo).toBe(false);
    expect(moveMenuOf(spaces, { kind: 'folder', id: 'f-v00' }).moveTo).toBe(true);
    expect(moveMenuOf(spaces, { kind: 'list', id: 'l-ideas' }).moveTo).toBe(true);
    expect(moveMenuOf(spaces, { kind: 'doc', id: 'doc-view' }).moveTo).toBe(true);
  });

  it('[ui:move-structure] the first has no up, the last has no down, the only one has neither, the middle one has both', () => {
    expect(moveMenuOf(spaces, { kind: 'space', id: 'sp-js' })).toEqual({ moveTo: false, up: null, down: { parent: null, beforeId: 'sp-personal', afterId: null } });
    expect(moveMenuOf(spaces, { kind: 'space', id: 'sp-personal' })).toEqual({ moveTo: false, up: { parent: null, beforeId: null, afterId: 'sp-js' }, down: null });
    expect(moveMenuOf(spaces, { kind: 'list', id: 'l-ideas' })).toEqual({ moveTo: true, up: null, down: null });
    expect(moveMenuOf(spaces, { kind: 'folder', id: 'f-home' })).toEqual({ moveTo: true, up: null, down: null });
    const three: SpaceNode[] = [{ id: 'sp', name: 'S', folders: [], lists: [list('a'), list('b'), list('c')] }];
    expect(moveMenuOf(three, { kind: 'list', id: 'b' })).toEqual({
      moveTo: true,
      up: { parent: { kind: 'space', id: 'sp' }, beforeId: null, afterId: 'a' },
      down: { parent: { kind: 'space', id: 'sp' }, beforeId: 'c', afterId: null },
    });
  });
});

describe('[ui:move-structure] the policy not loaded yet', () => {
  it('[ui:move-structure] unknown policies across spaces are unknown, never "no change"; the same space needs no policy', () => {
    expect(policyChange('sp-js', 'sp-journal', null)).toBe(POLICY_UNKNOWN);
    expect(policyChange('sp-js', 'sp-personal', null)).toBe(POLICY_UNKNOWN);
    expect(policyChange('sp-js', 'sp-js', null)).toBeNull();
    expect(policyChange('sp-js', null, null)).toBeNull();
  });

  it('[ui:move-structure] the move across spaces is refused with its text until the policies load; inside the space it goes', () => {
    const across = endOfGroup(withLocal, { kind: 'folder', id: 'f-research' }, { kind: 'space', id: 'sp-journal' });
    expect(moveDecision(withLocal, { kind: 'folder', id: 'f-research' }, across, null)).toEqual({ kind: 'refused', reason: MOVE_REFUSAL.policyUnknown });
    const inside = siblingStep(withLocal, { kind: 'folder', id: 'f-research' }, 'up');
    expect(inside).not.toBeNull();
    if (inside === null) return;
    expect(moveDecision(withLocal, { kind: 'folder', id: 'f-research' }, inside, null)).toEqual({
      kind: 'send',
      request: { kind: 'folder', id: 'f-research', ...inside, policyChange: null },
    });
    expect(moveDecision(withLocal, { kind: 'space', id: 'sp-journal' }, { parent: null, beforeId: null, afterId: 'sp-js' }, null)?.kind).toBe('send');
  });

  it('[ui:move-structure] with the policies loaded, a crossing asks the confirmation and a move between cloud spaces goes', () => {
    const local = new Set(['sp-journal']);
    const toLocal = endOfGroup(withLocal, { kind: 'folder', id: 'f-research' }, { kind: 'space', id: 'sp-journal' });
    expect(moveDecision(withLocal, { kind: 'folder', id: 'f-research' }, toLocal, local)).toEqual({
      kind: 'confirm',
      change: { fromLocalOnly: false, toLocalOnly: true },
      request: { kind: 'folder', id: 'f-research', ...toLocal, policyChange: { fromLocalOnly: false, toLocalOnly: true } },
    });
    const toCloud = endOfGroup(withLocal, { kind: 'folder', id: 'f-research' }, { kind: 'space', id: 'sp-personal' });
    expect(moveDecision(withLocal, { kind: 'folder', id: 'f-research' }, toCloud, local)?.kind).toBe('send');
    expect(moveDecision(withLocal, { kind: 'folder', id: 'nothing' }, toCloud, local)).toBeNull();
  });

  it('[ui:move-structure] "Move to…" disables the places of other spaces while loading, and keeps the other refusals first', () => {
    const subject = { kind: 'list', id: 'l-ideas' } as const;
    expect(moveTargetRefusal(withLocal, subject, { kind: 'folder', id: 'f-health' }, null)).toBe(MOVE_REFUSAL.policyUnknown);
    expect(moveTargetRefusal(withLocal, subject, { kind: 'space', id: 'sp-personal' }, null)).toBe(MOVE_REFUSAL.policyUnknown);
    expect(moveTargetRefusal(withLocal, subject, { kind: 'folder', id: 'f-v00' }, null)).toBeNull();
    expect(moveTargetRefusal(withLocal, subject, { kind: 'space', id: 'sp-js' }, null)).toBe(MOVE_REFUSAL.here);
    expect(moveTargetRefusal(withLocal, subject, { kind: 'folder', id: 'f-health' }, new Set(['sp-journal']))).toBeNull();
    expect(moveTargetRefusal(withLocal, { kind: 'list', id: 'nothing' }, { kind: 'folder', id: 'f-health' }, null)).toBeNull();
  });

  it('[ui:move-structure] a drop across spaces is refused while loading; refusals and moves inside the space are kept', () => {
    expect(dropOutcome(withLocal, { kind: 'list', id: 'l-ideas' }, { kind: 'folder', id: 'f-health' }, 'inside', null)).toEqual({ kind: 'refused', reason: MOVE_REFUSAL.policyUnknown });
    expect(dropOutcome(withLocal, { kind: 'list', id: 'l-ideas' }, { kind: 'folder', id: 'f-health' }, 'inside', new Set(['sp-journal']))).toMatchObject({ kind: 'move' });
    expect(dropOutcome(withLocal, { kind: 'list', id: 'l-ideas' }, { kind: 'folder', id: 'f-v00' }, 'inside', null)).toMatchObject({ kind: 'move' });
    expect(dropOutcome(withLocal, { kind: 'list', id: 'l-backend' }, { kind: 'folder', id: 'f-home' }, 'before', null)).toEqual({ kind: 'refused', reason: MOVE_REFUSAL.otherKind });
    expect(dropOutcome(withLocal, { kind: 'list', id: 'l-backend' }, { kind: 'list', id: 'l-interface' }, 'before', null)).toEqual({ kind: 'unchanged' });
  });
});

describe('[ui:move-structure] the policy that did not load', () => {
  it('[ui:move-structure] a failed read across spaces is failed, never "no change" nor loading; the same space needs no policy', () => {
    expect(policyChange('sp-js', 'sp-journal', POLICY_FAILED)).toBe(POLICY_FAILED);
    expect(policyChange('sp-js', 'sp-js', POLICY_FAILED)).toBeNull();
    expect(policyChange('sp-js', null, POLICY_FAILED)).toBeNull();
    expect(MOVE_REFUSAL.policyFailed).not.toBe(MOVE_REFUSAL.policyUnknown);
  });

  it('[ui:move-structure] the decision, "Move to…" and the drop refuse across spaces with the failure text; inside the space they go', () => {
    const subject = { kind: 'folder', id: 'f-research' } as const;
    const across = endOfGroup(withLocal, subject, { kind: 'space', id: 'sp-journal' });
    expect(moveDecision(withLocal, subject, across, POLICY_FAILED)).toEqual({ kind: 'refused', reason: MOVE_REFUSAL.policyFailed });
    const inside = siblingStep(withLocal, subject, 'up');
    if (inside === null) throw new Error('the folder has a sibling above');
    expect(moveDecision(withLocal, subject, inside, POLICY_FAILED)?.kind).toBe('send');
    const list = { kind: 'list', id: 'l-ideas' } as const;
    expect(moveTargetRefusal(withLocal, list, { kind: 'folder', id: 'f-health' }, POLICY_FAILED)).toBe(MOVE_REFUSAL.policyFailed);
    expect(moveTargetRefusal(withLocal, list, { kind: 'folder', id: 'f-v00' }, POLICY_FAILED)).toBeNull();
    expect(dropOutcome(withLocal, list, { kind: 'folder', id: 'f-health' }, 'inside', POLICY_FAILED)).toEqual({ kind: 'refused', reason: MOVE_REFUSAL.policyFailed });
    expect(dropOutcome(withLocal, list, { kind: 'folder', id: 'f-v00' }, 'inside', POLICY_FAILED)).toMatchObject({ kind: 'move' });
  });

  it('[ui:move-structure] the policy of the editing props: failed wins, null is loading, the ids are the set, none when left out', () => {
    expect(localOnlyPolicyOf(['sp-journal'], true)).toBe(POLICY_FAILED);
    expect(localOnlyPolicyOf(null, false)).toBeNull();
    expect(localOnlyPolicyOf(['sp-journal'], false)).toEqual(new Set(['sp-journal']));
    expect(localOnlyPolicyOf(undefined, false)).toEqual(new Set());
  });
});

describe('[ui:move-structure] what the drag says to the screen reader', () => {
  const move = { kind: 'move', target: { parent: { kind: 'folder', id: 'f-v00' }, beforeId: null, afterId: null } } as const;

  it('[ui:move-structure] picked up, over a place (the zone, the refusal or staying), dropped and cancelled', () => {
    expect(DRAG_ANNOUNCEMENT.start('Ideas')).toBe('Picked up Ideas.');
    expect(DRAG_ANNOUNCEMENT.over('Ideas', 'v0.0', 'inside', move)).toBe('Dropping puts Ideas inside v0.0.');
    expect(DRAG_ANNOUNCEMENT.over('Ideas', 'Backend', 'before', move)).toBe('Dropping puts Ideas before Backend.');
    expect(DRAG_ANNOUNCEMENT.over('Ideas', 'Backend', 'after', move)).toBe('Dropping puts Ideas after Backend.');
    expect(DRAG_ANNOUNCEMENT.over('v0.0', 'Contracts', 'inside', { kind: 'refused', reason: MOVE_REFUSAL.tooDeep })).toBe('v0.0 can\'t go to Contracts: Goes past the limit of 4 levels.');
    expect(DRAG_ANNOUNCEMENT.over('Ideas', 'Ideas', 'after', { kind: 'unchanged' })).toBe('Ideas stays where it is.');
    expect(DRAG_ANNOUNCEMENT.over('Ideas', null, 'inside', { kind: 'unchanged' })).toBe('Ideas is outside the sidebar.');
    expect(DRAG_ANNOUNCEMENT.end('Ideas', 'v0.0', 'inside', move)).toBe('Ideas was dropped inside v0.0.');
    expect(DRAG_ANNOUNCEMENT.end('v0.0', 'Contracts', 'inside', { kind: 'refused', reason: MOVE_REFUSAL.tooDeep })).toBe('v0.0 was not moved: Goes past the limit of 4 levels.');
    expect(DRAG_ANNOUNCEMENT.end('Ideas', 'Ideas', 'after', { kind: 'unchanged' })).toBe('Ideas stayed where it was.');
    expect(DRAG_ANNOUNCEMENT.end('Ideas', null, 'inside', move)).toBe('Ideas stayed where it was.');
    expect(DRAG_ANNOUNCEMENT.cancel('Ideas')).toBe('Stopped dragging Ideas. Ideas stayed where it was.');
    expect(DRAG_INSTRUCTIONS).toBe('To move, drag by the handle. With the keyboard, open the item menu and use "Move to…", "Move up", or "Move down".');
  });
});
