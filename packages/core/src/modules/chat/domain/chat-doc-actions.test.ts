import { describe, expect, it } from 'vitest';
import { actionStates, cardStateOf, CHAT_DOC_ACTION_OPERATION, docActionExportLine, docActionHistoryNote, docLifecycleState, INVERSE_DOC_ACTION } from './chat-doc-actions.ts';

describe('[core:agent-doc-undo-rules] the Brain doc actions', () => {
  it('[core:agent-doc-undo-rules] the state from the two dimensions, the states before and after each action, the inverse and the card', () => {
    expect([docLifecycleState(false, false), docLifecycleState(true, false), docLifecycleState(false, true), docLifecycleState(true, true)]).toEqual(['active', 'archived', 'trash', 'archived_trash']);
    expect(actionStates('archive', true)).toEqual({ before: 'active', after: 'archived' });
    expect(actionStates('restore', false)).toEqual({ before: 'archived', after: 'active' });
    expect(actionStates('delete', false)).toEqual({ before: 'active', after: 'trash' });
    expect(actionStates('delete', true)).toEqual({ before: 'archived', after: 'archived_trash' });
    expect(actionStates('restore_from_trash', false)).toEqual({ before: 'trash', after: 'active' });
    expect(actionStates('restore_from_trash', true)).toEqual({ before: 'archived_trash', after: 'archived' });
    expect(INVERSE_DOC_ACTION).toEqual({ archive: 'restore', restore: 'archive', delete: 'restore_from_trash', restore_from_trash: 'delete' });
    expect(['active', 'archived', 'trash', 'archived_trash'].map((state) => cardStateOf(docLifecycleState(state.includes('archived'), state.includes('trash'))))).toEqual(['active', 'archived', 'trash', 'trash']);
    expect(CHAT_DOC_ACTION_OPERATION).toBe('chat_doc_action');
  });

  it('[core:agent-doc-undo-rules] the history note and the export line of each action, with the undo and the doc gone', () => {
    const base = { actionId: '019a0000-0000-7000-8000-0000000000a1', docId: '019a0000-0000-7000-8000-0000000000d1', ref: 'DOC-3', title: 'Minutes' } as const;
    const note = docActionHistoryNote([
      { ...base, action: 'archive', state: 'applied', docState: 'archived' },
      { ...base, action: 'delete', state: 'undone', docState: 'active' },
      { ...base, action: 'restore', state: 'applied', docState: 'trash' },
      { ...base, action: 'restore_from_trash', state: 'applied', docState: 'gone' },
    ]);
    expect(note.split('\n')).toEqual([
      '[Brain action on DOC-3: archived; now the doc is in Archived.]',
      '[Brain action on DOC-3: moved to Trash, undone by the person; now the doc is active.]',
      '[Brain action on DOC-3: restored from Archived; now the doc is in Trash.]',
      '[Brain action on DOC-3: restored from Trash; now the doc was permanently deleted.]',
    ]);
    expect(docActionHistoryNote([])).toBe('');
    expect(docActionExportLine({ ...base, action: 'archive', state: 'applied', docState: 'archived' }, 'pt-BR')).toBe('_Ação do Brain: Arquivou DOC-3 — Minutes._');
    expect(docActionExportLine({ ...base, action: 'delete', state: 'undone', docState: 'gone' }, 'pt-BR')).toBe('_Ação do Brain: Mandou para a Lixeira DOC-3 (desfeita)._');
    expect(docActionExportLine({ ...base, action: 'archive', state: 'applied', docState: 'archived' }, 'en')).toBe('_Brain action: Archived DOC-3 — Minutes._');
    expect(docActionExportLine({ ...base, action: 'restore', state: 'applied', docState: 'active' }, 'en')).toBe('_Brain action: Restored from Archived DOC-3 — Minutes._');
    expect(docActionExportLine({ ...base, action: 'restore_from_trash', state: 'applied', docState: 'active' }, 'en')).toBe('_Brain action: Restored from Trash DOC-3 — Minutes._');
    expect(docActionExportLine({ ...base, action: 'delete', state: 'undone', docState: 'gone' }, 'en')).toBe('_Brain action: Moved to Trash DOC-3 (undone)._');
  });
});
