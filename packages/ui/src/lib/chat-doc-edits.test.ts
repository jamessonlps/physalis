import { describe, expect, it } from 'vitest';

import { chatScrollSignature, type ChatMessageData } from '#lib/chat';
import {
  docEditDetailText,
  docEditHeaderText,
  docEditKeptText,
  docEditStateText,
  docEditViewState,
  docOperationErrorText,
  type ChatDocEditViewState,
} from '#lib/chat-doc-edits';
import type { ChatDocEditItem, DocOperationErrorItem } from '#lib/domain';

const APPLIED: ChatDocEditItem = {
  editId: 'de-1',
  docId: 'd-3',
  ref: 'DOC-3',
  title: 'Q4 plan',
  docState: 'active',
  edit: { status: 'applied' },
  undo: null,
};

const IDLE = { undoing: false };

describe('[ui:brain-revert-texts] the card of the Brain doc edit', () => {
  it('[ui:brain-revert-texts] the text of each state', () => {
    const states: ChatDocEditViewState[] = ['pending', 'applied', 'failed', 'undoing', 'undone', 'undo-failed'];
    expect(states.map(docEditStateText)).toEqual(['Applying to doc…', 'Edited', 'Not applied to doc', 'Undoing…', 'Undone', 'Undo not applied to doc']);
  });

  it('[ui:brain-revert-texts] the reason of each of the seven codes of the collab', () => {
    const codes: DocOperationErrorItem[] = ['too_big', 'doc_not_found', 'invalid_content', 'text_not_found', 'ambiguous_match', 'apply_failed', 'changed_after'];
    expect(codes.map(docOperationErrorText)).toEqual([
      'The doc would be over the size limit.',
      'The doc was archived or moved to Trash first.',
      "The content couldn't be read.",
      'The passage changed before the edit was applied.',
      'The passage appears more than once in the doc.',
      "Couldn't apply the edit.",
      'The doc changed before the edit was applied.',
    ]);
  });

  it('[ui:brain-revert-texts] the passages that stayed, in the singular and the plural', () => {
    expect(docEditKeptText(1)).toBe('1 passage changed later was left as is.');
    expect(docEditKeptText(3)).toBe('3 passages changed later were left as is.');
  });

  it('[ui:brain-revert-texts] the header: the verb, the ref and the title; only the ref for a doc deleted for good', () => {
    expect(docEditHeaderText(APPLIED)).toBe('Edited DOC-3 · Q4 plan');
    expect(docEditHeaderText({ ...APPLIED, title: 'DOC-3', docState: 'gone' })).toBe('Edited DOC-3');
  });

  it('[ui:brain-revert-texts] the line under the title: the reason of a refused edit, of a refused undo with the history, the passages that stayed', () => {
    const failed: ChatDocEditItem = { ...APPLIED, edit: { status: 'failed', code: 'ambiguous_match' } };
    expect(docEditDetailText(failed, 'failed')).toBe('The passage appears more than once in the doc.');
    const undoFailed: ChatDocEditItem = { ...APPLIED, undo: { status: 'failed', code: 'apply_failed', restored: 1, kept: 0 } };
    expect(docEditDetailText(undoFailed, 'undo-failed')).toBe("Couldn't apply the edit. Check the doc's history.");
    const kept: ChatDocEditItem = { ...APPLIED, undo: { status: 'applied', restored: 1, kept: 1 } };
    expect(docEditDetailText(kept, 'undone')).toBe('1 passage changed later was left as is.');
    expect(docEditDetailText({ ...APPLIED, undo: { status: 'applied', restored: 2, kept: 0 } }, 'undone')).toBeNull();
    expect(docEditDetailText(APPLIED, 'applied')).toBeNull();
  });

  it('[ui:brain-revert-texts] the screen state with no undo follows the edit; "Undo" only on the applied edit', () => {
    expect(docEditViewState({ ...APPLIED, edit: { status: 'pending' } }, IDLE)).toEqual({ state: 'pending', canUndo: false });
    expect(docEditViewState(APPLIED, IDLE)).toEqual({ state: 'applied', canUndo: true });
    expect(docEditViewState({ ...APPLIED, edit: { status: 'failed', code: 'too_big' } }, IDLE)).toEqual({ state: 'failed', canUndo: false });
  });

  it('[ui:brain-revert-texts] the screen state of the undo: on its way, in the doc, refused', () => {
    expect(docEditViewState({ ...APPLIED, undo: { status: 'pending', restored: 1, kept: 0 } }, IDLE)).toEqual({ state: 'undoing', canUndo: false });
    expect(docEditViewState({ ...APPLIED, undo: { status: 'applied', restored: 1, kept: 0 } }, IDLE)).toEqual({ state: 'undone', canUndo: false });
    expect(docEditViewState({ ...APPLIED, undo: { status: 'failed', code: 'doc_not_found', restored: 1, kept: 0 } }, IDLE)).toEqual({ state: 'undo-failed', canUndo: false });
  });

  it('[ui:brain-revert-texts] the precedence: the local click is undoing; the undo that came back wins over the click', () => {
    expect(docEditViewState(APPLIED, { undoing: true })).toEqual({ state: 'undoing', canUndo: false });
    expect(docEditViewState({ ...APPLIED, undo: { status: 'pending', restored: 1, kept: 0 } }, { undoing: true })).toEqual({ state: 'undoing', canUndo: false });
    expect(docEditViewState({ ...APPLIED, undo: { status: 'applied', restored: 1, kept: 0 } }, { undoing: true })).toEqual({ state: 'undone', canUndo: false });
  });

  it('[ui:brain-revert-texts] a doc archived, in the "Trash" or deleted for good: no "Undo" and never "Applying to doc…"', () => {
    for (const docState of ['archived', 'trash', 'gone'] as const) {
      expect(docEditViewState({ ...APPLIED, docState }, IDLE), docState).toEqual({ state: 'applied', canUndo: false });
      expect(docEditViewState({ ...APPLIED, docState, edit: { status: 'pending' } }, IDLE), docState).toEqual({ state: 'applied', canUndo: false });
    }
  });

  it('[ui:brain-revert-texts] the scroll signature changes when a card leaves "Applying to doc…" and when its undo changes', () => {
    const answer = (docEdits: ChatDocEditItem[]): ChatMessageData => ({ id: 'm-1', role: 'assistant', status: 'done', markdown: 'I edited it.', createdAt: '2026-11-30T12:00:00-03:00', docEdits });
    const pending = chatScrollSignature(answer([{ ...APPLIED, edit: { status: 'pending' } }]));
    const applied = chatScrollSignature(answer([APPLIED]));
    const undoing = chatScrollSignature(answer([{ ...APPLIED, undo: { status: 'pending', restored: 1, kept: 0 } }]));
    const undone = chatScrollSignature(answer([{ ...APPLIED, undo: { status: 'applied', restored: 1, kept: 0 } }]));
    expect(new Set([pending, applied, undoing, undone]).size).toBe(4);
    expect(chatScrollSignature(answer([APPLIED]))).toBe(applied);
  });
});
