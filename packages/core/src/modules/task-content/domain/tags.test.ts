import { TAG_NAME_MAX, TagId } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  diffTagSets,
  normalizeCreateTagInput,
  normalizeDeleteTagInput,
  normalizeSetTaskTagsInput,
  normalizeTagName,
  normalizeUpdateTagInput,
} from './tags.ts';

const A = TagId.parse('019a0000-0000-7000-8000-000000004001');
const B = TagId.parse('019a0000-0000-7000-8000-000000004002');
const C = TagId.parse('019a0000-0000-7000-8000-000000004003');
const D = TagId.parse('019a0000-0000-7000-8000-000000004004');
const TASK = '019a0000-0000-7000-8000-000000002001';

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse the request');
}

const validation = (path: (string | number)[], code: string) => ({ kind: 'validation', issues: [{ path, code }] });

describe('[core:tag-normalization] normalized tag requests', () => {
  it('[core:tag-normalization] the name goes to NFC and loses the spaces at the ends', () => {
    expect(normalizeTagName('Café')).toBe('Café');
    expect(normalizeCreateTagInput({ name: '  Café \n', color: 'green' })).toEqual({ name: 'Café', color: 'green' });
  });

  it('[core:tag-normalization] a name with NUL is invalid_character, and one over 40 after NFC is too_big, both on name', () => {
    expect(failureOf(() => normalizeTagName('a\u0000b'))).toEqual(validation(['name'], 'invalid_character'));
    expect(failureOf(() => normalizeTagName('a'.repeat(TAG_NAME_MAX + 1)))).toEqual(validation(['name'], 'too_big'));
    expect(normalizeTagName('a'.repeat(TAG_NAME_MAX))).toHaveLength(TAG_NAME_MAX);
  });

  it('[core:tag-normalization] a request outside the contract is validation on the field\'s path', () => {
    expect(failureOf(() => normalizeCreateTagInput({ name: '', color: 'green' }))).toEqual(validation(['name'], 'too_small'));
    expect(failureOf(() => normalizeCreateTagInput({ name: 'a', color: 'hex' }))).toEqual(validation(['color'], 'invalid_value'));
  });

  it('[core:tag-normalization] editing validates the id on tagId, requires a name or color (empty_changes), and sets null on what did not come', () => {
    expect(failureOf(() => normalizeUpdateTagInput('x', { name: 'a' }))).toEqual(validation(['tagId'], 'invalid_format'));
    expect(failureOf(() => normalizeUpdateTagInput(A, {}))).toEqual(validation([], 'empty_changes'));
    expect(normalizeUpdateTagInput(A, { name: ' ui ' })).toEqual({ tagId: A, name: 'ui', color: null });
    expect(normalizeUpdateTagInput(A, { color: 'red' })).toEqual({ tagId: A, name: null, color: 'red' });
    expect(normalizeUpdateTagInput(A, { name: 'ui', color: 'red' })).toEqual({ tagId: A, name: 'ui', color: 'red' });
  });

  it('[core:tag-normalization] deleting validates the id on tagId', () => {
    expect(failureOf(() => normalizeDeleteTagInput('x'))).toEqual(validation(['tagId'], 'invalid_format'));
    expect(normalizeDeleteTagInput(A)).toEqual({ tagId: A });
  });

  it('[core:tag-normalization] the tagIds come out with no repeats, in the received order (the first occurrence counts)', () => {
    expect(normalizeSetTaskTagsInput(TASK, { tagIds: [C, A, C, B, A] })).toEqual({ taskId: TASK, tagIds: [C, A, B] });
    expect(normalizeSetTaskTagsInput(TASK, { tagIds: [] })).toEqual({ taskId: TASK, tagIds: [] });
  });

  it('[core:tag-normalization] applying validates the task on taskId and each tag on tagIds', () => {
    expect(failureOf(() => normalizeSetTaskTagsInput('x', { tagIds: [] }))).toEqual(validation(['taskId'], 'invalid_format'));
    expect(failureOf(() => normalizeSetTaskTagsInput(TASK, { tagIds: [A, 'x'] }))).toEqual(validation(['tagIds', '1'], 'invalid_format'));
  });
});

describe('[core:tag-diff] what changes from one tag set to another', () => {
  it('[core:tag-diff] separates the added ones (in the new set\'s order) and the removed ones (in the current set\'s order)', () => {
    expect(diffTagSets([A, B], [D, A, C])).toEqual({ added: [D, C], removed: [B], reordered: false });
  });

  it('[core:tag-diff] the same set in the same order has no difference', () => {
    expect(diffTagSets([A, B, C], [A, B, C])).toEqual({ added: [], removed: [], reordered: false });
    expect(diffTagSets([], [])).toEqual({ added: [], removed: [], reordered: false });
  });

  it('[core:tag-diff] the same set in another order is only reordered', () => {
    expect(diffTagSets([A, B, C], [C, A, B])).toEqual({ added: [], removed: [], reordered: true });
  });

  it('[core:tag-diff] the ones that stay can change order among themselves while others come in and go out', () => {
    expect(diffTagSets([A, B, C], [C, D, A])).toEqual({ added: [D], removed: [B], reordered: true });
    expect(diffTagSets([A, B, C], [A, C])).toEqual({ added: [], removed: [B], reordered: false });
  });
});
