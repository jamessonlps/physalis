import { UndoAgentSessionPreview } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { UNDO_DOC_TEXT_SOON, undoDocPhrase, undoPhrase } from '../presenters/undo';
import { toUndoItems, toUndoOutcome, undoableCount } from './undo';

const SESSION = '00000000-0000-4000-8000-000000000301';
const DOC_ID = '00000000-0000-4000-8000-000000000601';

const textRow = (effect: 'restore' | 'preserve', reason: 'doc_text_by_session' | 'doc_text_changed_after', hunks: number) => ({
  docId: DOC_ID,
  ref: 'DOC-1',
  title: 'Script',
  effect,
  reason,
  detail: { kind: 'doc_text', hunks },
});

const preview = (docs: unknown[]) => UndoAgentSessionPreview.parse({ sessionId: SESSION, items: [], comments: [], docs, containers: [], renames: [], moves: [], alreadyUndone: 0 });

const parsedDoc = (value: unknown) => preview([value]).docs[0];

describe('[web-api:undo-text-rows] the text rows of the undo preview', () => {
  it('[web-api:undo-text-rows] the text that goes back says the number of passages, in the singular and the plural', () => {
    const one = parsedDoc(textRow('restore', 'doc_text_by_session', 1));
    const three = parsedDoc(textRow('restore', 'doc_text_by_session', 3));
    if (one === undefined || three === undefined) throw new Error('missing rows');
    expect(undoDocPhrase(one)).toBe('The text goes back to how it was before the period (1 passage).');
    expect(undoDocPhrase(three)).toBe('The text goes back to how it was before the period (3 passages).');
  });

  it('[web-api:undo-text-rows] the passages that changed afterwards stay, in the singular and the plural', () => {
    const one = parsedDoc(textRow('preserve', 'doc_text_changed_after', 1));
    const two = parsedDoc(textRow('preserve', 'doc_text_changed_after', 2));
    if (one === undefined || two === undefined) throw new Error('missing rows');
    expect(undoDocPhrase(one)).toBe('1 passage changed after the period stays as it is.');
    expect(undoDocPhrase(two)).toBe('2 passages changed after the period stay as they are.');
  });

  it('[web-api:undo-text-rows] without the detail, the rows carry the phrase of the reason', () => {
    const back = parsedDoc({ ...textRow('restore', 'doc_text_by_session', 1), detail: undefined });
    const kept = parsedDoc({ ...textRow('preserve', 'doc_text_changed_after', 1), detail: undefined });
    if (back === undefined || kept === undefined) throw new Error('missing rows');
    expect(undoDocPhrase(back)).toBe(undoPhrase('doc_text_by_session'));
    expect(undoDocPhrase(kept)).toBe(undoPhrase('doc_text_changed_after'));
    expect(undoPhrase('doc_text_by_session')).toBe('The text goes back to how it was before the period.');
    expect(undoPhrase('doc_text_changed_after')).toBe('The passages changed after the period stay as they are.');
  });

  it('[web-api:undo-text-rows] the text rows go to the text groups, with the ref DOC-n and no secondary line', () => {
    const items = toUndoItems(preview([textRow('restore', 'doc_text_by_session', 2), textRow('preserve', 'doc_text_changed_after', 1)]));
    expect(items).toEqual([
      { kind: 'doc', variant: 'text', ref: 'DOC-1', title: 'Script', effect: 'restore', detail: 'The text goes back to how it was before the period (2 passages).' },
      { kind: 'doc', variant: 'text', ref: 'DOC-1', title: 'Script', effect: 'preserve', detail: '1 passage changed after the period stays as it is.' },
    ]);
  });

  it('[web-api:undo-text-rows] the text that goes back counts as undone; what stays counts as kept; the result warns that the text goes back in a few instants', () => {
    const response = preview([textRow('restore', 'doc_text_by_session', 2), textRow('preserve', 'doc_text_changed_after', 1)]);
    expect(undoableCount(response)).toBe(1);
    expect(toUndoOutcome(response)).toEqual({ changed: 1, kept: 1, docTextSoon: true });
    expect(toUndoOutcome(preview([textRow('preserve', 'doc_text_changed_after', 1)]))).toEqual({ changed: 0, kept: 1, docTextSoon: false });
    expect(UNDO_DOC_TEXT_SOON).toBe("The docs' text goes back in a moment: check each doc's history.");
  });

  it('[web-api:undo-text-rows] the text with no version to go back to keeps its doc row and its new phrase', () => {
    const items = toUndoItems(preview([{ docId: DOC_ID, ref: 'DOC-1', title: 'Script', effect: 'preserve', reason: 'doc_text_kept' }]));
    expect(items).toEqual([{ kind: 'doc', ref: 'DOC-1', title: 'Script', effect: 'preserve', detail: 'The text written in the period stays as is.' }]);
  });
});
