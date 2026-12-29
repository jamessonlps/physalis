import { describe, expect, it } from 'vitest';

import {
  chatScrollSignature,
  structureActionLink,
  structureActionName,
  structureActionPlaceText,
  structureActionStateText,
  structureActionText,
  structureActionUndoable,
  type ChatMessageData,
  type ChatStructureActionItem,
} from './chat';

const action = (patch: Partial<ChatStructureActionItem> = {}): ChatStructureActionItem => ({
  actionId: 'sa-1',
  action: 'move_list',
  nodeKind: 'list',
  nodeId: 'l-1',
  ref: null,
  name: 'Shopping',
  from: ['Home'],
  to: ['Home', 'Construction'],
  reordered: false,
  state: 'applied',
  nodeState: 'active',
  ...patch,
});

describe('[ui:brain-structure-texts] the structure action card', () => {
  it('[ui:brain-structure-texts] the sentence of each action, and "Reordered" when only the order changed', () => {
    expect(structureActionText(action({ action: 'create_folder', nodeKind: 'folder' }))).toBe('Created the folder');
    expect(structureActionText(action({ action: 'create_list' }))).toBe('Created the list');
    expect(structureActionText(action({ action: 'move_folder', nodeKind: 'folder' }))).toBe('Moved the folder');
    expect(structureActionText(action())).toBe('Moved the list');
    expect(structureActionText(action({ action: 'move_doc', nodeKind: 'doc' }))).toBe('Moved the doc');
    expect(structureActionText(action({ action: 'reorder_space', nodeKind: 'space', reordered: true }))).toBe('Reordered the space');
    expect(structureActionText(action({ reordered: true }))).toBe('Reordered the list');
    expect(structureActionText(action({ action: 'move_folder', nodeKind: 'folder', reordered: true }))).toBe('Reordered the folder');
    expect(structureActionText(action({ action: 'move_doc', nodeKind: 'doc', reordered: true }))).toBe('Reordered the doc');
  });

  it('[ui:brain-structure-texts] the place line: "In …" on creating and reordering, "From … to …" on moving, none for a space', () => {
    expect(structureActionPlaceText(action({ from: null, to: ['Home'] }))).toBe('In Home');
    expect(structureActionPlaceText(action())).toBe('From Home to Home › Construction');
    expect(structureActionPlaceText(action({ reordered: true, from: ['Home'], to: ['Home'] }))).toBe('In Home');
    expect(structureActionPlaceText(action({ from: null, to: null }))).toBeNull();
  });

  it('[ui:brain-structure-texts] the state: none while applied, "Undone" for a move, the archiving for an undone creation', () => {
    expect(structureActionStateText(action())).toBeNull();
    expect(structureActionStateText(action({ state: 'undone' }))).toBe('Undone');
    expect(structureActionStateText(action({ action: 'create_folder', state: 'undone' }))).toBe('The folder was archived');
    expect(structureActionStateText(action({ action: 'create_list', state: 'undone' }))).toBe('The list was archived');
  });

  it('[ui:brain-structure-texts] the link by kind while active; none and no "Undo" when archived, in the trash or gone', () => {
    expect(structureActionLink(action())).toEqual({ kind: 'list', listId: 'l-1' });
    expect(structureActionLink(action({ nodeKind: 'doc', nodeId: 'd-1', ref: 'DOC-4' }))).toEqual({ kind: 'doc', docId: 'DOC-4' });
    expect(structureActionLink(action({ nodeKind: 'doc', nodeId: 'd-1' }))).toEqual({ kind: 'doc', docId: 'd-1' });
    expect(structureActionLink(action({ nodeKind: 'folder', nodeId: 'f-1' }))).toEqual({ kind: 'docs', location: { kind: 'folder', id: 'f-1' } });
    expect(structureActionLink(action({ nodeKind: 'space', nodeId: 's-1' }))).toEqual({ kind: 'docs', location: { kind: 'space', id: 's-1' } });
    expect(structureActionUndoable(action())).toBe(true);
    expect(structureActionUndoable(action({ state: 'undone' }))).toBe(false);
    for (const nodeState of ['archived', 'trash', 'gone'] as const) {
      expect(structureActionLink(action({ nodeState }))).toBeNull();
      expect(structureActionUndoable(action({ nodeState }))).toBe(false);
    }
    expect(structureActionName(action({ nodeKind: 'doc', ref: 'DOC-4', name: 'Minutes', nodeState: 'gone' }))).toBe('DOC-4');
    expect(structureActionName(action({ nodeKind: 'doc', ref: 'DOC-4', name: 'Minutes' }))).toBe('Minutes');
    expect(structureActionName(action({ nodeState: 'gone' }))).toBe('Shopping');
  });

  it('[ui:brain-structure-texts] the scroll signature changes with a new doc or structure action, and not with an earlier message', () => {
    const answer: ChatMessageData = { id: 'm-1', role: 'assistant', status: 'done', markdown: 'Done.', createdAt: '2026-11-30T12:00:00-03:00' };
    const base = chatScrollSignature(answer);
    expect(chatScrollSignature(undefined)).toBe('');
    expect(chatScrollSignature({ ...answer, structureActions: [action()] })).not.toBe(base);
    expect(chatScrollSignature({ ...answer, structureActions: [action({ state: 'undone' })] })).not.toBe(chatScrollSignature({ ...answer, structureActions: [action()] }));
    const doc = { actionId: 'da-1', docId: 'd-1', ref: 'DOC-1', title: 'Minutes', action: 'archive', state: 'applied', docState: 'archived' } as const;
    expect(chatScrollSignature({ ...answer, docActions: [doc] })).not.toBe(base);
    expect(chatScrollSignature({ ...answer, structureActions: [] })).toBe(chatScrollSignature({ ...answer, docActions: [] }));
  });
});
