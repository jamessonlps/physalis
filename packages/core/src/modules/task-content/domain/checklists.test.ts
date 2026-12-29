import { CHECKLIST_ITEM_MAX, CHECKLIST_TITLE_MAX, ChecklistItemId, type ValidationIssue } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  freshItemPositions,
  isExactPermutation,
  isSameOrder,
  normalizeAddChecklistItemInput,
  normalizeChecklistItemText,
  normalizeChecklistTitle,
  normalizeCreateChecklistInput,
  normalizeDeleteChecklistInput,
  normalizeDeleteChecklistItemInput,
  normalizeRenameChecklistInput,
  normalizeReorderChecklistItemsInput,
  normalizeUpdateChecklistItemInput,
  orderMismatch,
} from './checklists.ts';
import { comparePositions } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

const TASK = '019a0000-0000-7000-8000-000000002001';
const LIST = '019a0000-0000-7000-8000-000000007001';
const A = ChecklistItemId.parse('019a0000-0000-7000-8000-000000007101');
const B = ChecklistItemId.parse('019a0000-0000-7000-8000-000000007102');
const C = ChecklistItemId.parse('019a0000-0000-7000-8000-000000007103');

function issuesOf(run: () => unknown): ValidationIssue[] {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should refuse the request');
}

describe('[core:checklist-normalization] title and text', () => {
  it('[core:checklist-normalization] title and text come out in NFC and trimmed, at the exact limit', () => {
    expect(normalizeChecklistTitle('Café')).toBe('Café');
    expect(normalizeChecklistItemText('Café')).toBe('Café');
    expect(normalizeChecklistTitle('a'.repeat(CHECKLIST_TITLE_MAX))).toHaveLength(CHECKLIST_TITLE_MAX);
    expect(normalizeChecklistItemText('a'.repeat(CHECKLIST_ITEM_MAX))).toHaveLength(CHECKLIST_ITEM_MAX);
    expect(normalizeCreateChecklistInput(TASK, { title: '  Review \n' })).toEqual({ taskId: TASK, title: 'Review' });
    expect(normalizeRenameChecklistInput(LIST, { title: 'New' })).toEqual({ checklistId: LIST, title: 'New' });
    expect(normalizeAddChecklistItemInput(LIST, { text: ' step ' })).toEqual({ checklistId: LIST, text: 'step' });
  });

  it('[core:checklist-normalization] NUL is refused on the field path, and so is what exceeds the limit only after NFC', () => {
    expect(issuesOf(() => normalizeChecklistTitle('a\u0000b'))).toEqual([{ path: ['title'], code: 'invalid_character' }]);
    expect(issuesOf(() => normalizeChecklistItemText('a\u0000b'))).toEqual([{ path: ['text'], code: 'invalid_character' }]);
    expect(issuesOf(() => normalizeChecklistTitle('\u0344'.repeat(150)))).toEqual([{ path: ['title'], code: 'too_big' }]);
    expect(issuesOf(() => normalizeChecklistItemText('\u0344'.repeat(300)))).toEqual([{ path: ['text'], code: 'too_big' }]);
  });

  it('[core:checklist-normalization] invalid ids and empty fields are validation on the right path', () => {
    expect(issuesOf(() => normalizeCreateChecklistInput('x', { title: 'a' }))).toEqual([{ path: ['taskId'], code: 'invalid_format' }]);
    expect(issuesOf(() => normalizeCreateChecklistInput(TASK, { title: '  ' }))).toEqual([{ path: ['title'], code: 'too_small' }]);
    expect(issuesOf(() => normalizeRenameChecklistInput('x', { title: 'a' }))).toEqual([{ path: ['checklistId'], code: 'invalid_format' }]);
    expect(issuesOf(() => normalizeDeleteChecklistInput('x'))).toEqual([{ path: ['checklistId'], code: 'invalid_format' }]);
    expect(issuesOf(() => normalizeDeleteChecklistItemInput(LIST, 'y'))).toEqual([{ path: ['itemId'], code: 'invalid_format' }]);
    expect(normalizeDeleteChecklistInput(LIST)).toEqual({ checklistId: LIST });
    expect(normalizeDeleteChecklistItemInput(LIST, A)).toEqual({ checklistId: LIST, itemId: A });
  });

  it('[core:checklist-normalization] editing the item: text, mark or both, every field present; with neither of them it is empty_changes', () => {
    expect(normalizeUpdateChecklistItemInput(LIST, A, { done: true })).toEqual({ checklistId: LIST, itemId: A, text: null, done: true });
    expect(normalizeUpdateChecklistItemInput(LIST, A, { text: ' new ' })).toEqual({ checklistId: LIST, itemId: A, text: 'new', done: null });
    expect(normalizeUpdateChecklistItemInput(LIST, A, { text: 'x', done: false })).toEqual({ checklistId: LIST, itemId: A, text: 'x', done: false });
    expect(issuesOf(() => normalizeUpdateChecklistItemInput(LIST, A, {}))).toEqual([{ path: [], code: 'empty_changes' }]);
    expect(issuesOf(() => normalizeUpdateChecklistItemInput(LIST, 'y', { done: true }))).toEqual([{ path: ['itemId'], code: 'invalid_format' }]);
  });
});

describe('[core:checklist-order] exact permutation and new positions', () => {
  it('[core:checklist-order] only the exact permutation is valid: missing, extra, repeated and unknown ids are refused', () => {
    expect(isExactPermutation([A, B, C], [C, A, B])).toBe(true);
    expect(isExactPermutation([A, B, C], [A, B, C])).toBe(true);
    expect(isExactPermutation([], [])).toBe(true);
    expect(isExactPermutation([A, B, C], [A, B])).toBe(false);
    expect(isExactPermutation([A, B], [A, B, C])).toBe(false);
    expect(isExactPermutation([A, B, C], [A, A, B])).toBe(false);
    expect(isExactPermutation([A, B], [A, C])).toBe(false);
    expect(isExactPermutation([A, B, C], [A, B, 'other'])).toBe(false);
  });

  it('[core:checklist-order] the same order is recognized, and order_mismatch points to itemIds', () => {
    expect(isSameOrder([A, B], [A, B])).toBe(true);
    expect(isSameOrder([A, B], [B, A])).toBe(false);
    expect(isSameOrder([A, B], [A])).toBe(false);
    expect(orderMismatch().error).toEqual({ kind: 'validation', issues: [{ path: ['itemIds'], code: 'order_mismatch' }] });
    expect(normalizeReorderChecklistItemsInput(LIST, { itemIds: [B, A] })).toEqual({ checklistId: LIST, itemIds: [B, A] });
    expect(issuesOf(() => normalizeReorderChecklistItemsInput(LIST, { itemIds: ['x'] }))).toEqual([{ path: ['itemIds', '0'], code: 'invalid_format' }]);
  });

  it('[core:checklist-order] the new positions grow by bytes, one per item and in the requested order, also with more than 62 items', () => {
    expect(freshItemPositions([])).toEqual([]);
    expect(freshItemPositions([B, A])).toEqual([
      { id: B, position: 'a0' },
      { id: A, position: 'a1' },
    ]);
    const many = Array.from({ length: 200 }, (_, index) => ChecklistItemId.parse(`019a0000-0000-7000-8000-${String(index).padStart(12, '0')}`));
    const positions = freshItemPositions(many).map((entry) => entry.position);
    expect(new Set(positions).size).toBe(200);
    for (let index = 1; index < positions.length; index += 1) {
      expect(comparePositions(positions[index - 1] ?? '', positions[index] ?? '')).toBeLessThan(0);
    }
    expect(freshItemPositions(many).map((entry) => entry.id)).toEqual(many);
  });
});
