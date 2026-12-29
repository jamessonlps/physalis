import { DOC_MAX_BYTES, type ValidationIssue } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { APPEND_TO_DOC_OPERATION, docGrowthExceedsLimit, docLocatorText, normalizeAppendToDocInput } from './docs.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

const DOC = '019a0000-0000-7000-8000-000000009001';
const NFD = 'Café';

function issuesOf(fn: () => unknown): ValidationIssue[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should refuse');
}

describe('[core:doc-append-input] entry of append_to_doc', () => {
  it('[core:doc-append-input] the doc comes by id or by ref (in any case), and the Markdown comes out in NFC', () => {
    expect(APPEND_TO_DOC_OPERATION).toBe('append_to_doc');
    const byId = normalizeAppendToDocInput(DOC, { contentMd: `${NFD} done.` });
    expect(byId).toEqual({ locator: { by: 'id', id: DOC }, contentMd: 'Café done.' });
    expect(byId.contentMd).toBe(`${NFD} done.`.normalize('NFC'));
    expect(docLocatorText(byId.locator)).toBe(DOC);
    const byRef = normalizeAppendToDocInput(' doc-12 ', { contentMd: 'Text' });
    expect(byRef.locator).toEqual({ by: 'ref', ref: 'DOC-12' });
    expect(docLocatorText(byRef.locator)).toBe('DOC-12');
  });

  it('[core:doc-append-input] a locator that is neither a doc id nor a ref, or that is not text, is validation at doc', () => {
    expect(issuesOf(() => normalizeAppendToDocInput('TASK-1', { contentMd: 'x' }))).toEqual([{ path: ['doc'], code: 'invalid_locator' }]);
    expect(issuesOf(() => normalizeAppendToDocInput(12, { contentMd: 'x' }))).toEqual([{ path: ['doc'], code: 'invalid_type' }]);
  });

  it('[core:doc-append-input] empty or only spaces is too_small, NUL is invalid_character and more than 1 MiB in bytes after NFC is too_big', () => {
    expect(issuesOf(() => normalizeAppendToDocInput(DOC, { contentMd: '' }))).toEqual([{ path: ['contentMd'], code: 'too_small' }]);
    expect(issuesOf(() => normalizeAppendToDocInput(DOC, { contentMd: ' \n ' }))).toEqual([{ path: ['contentMd'], code: 'too_small' }]);
    expect(issuesOf(() => normalizeAppendToDocInput(DOC, { contentMd: 'a\u0000b' }))).toEqual([{ path: ['contentMd'], code: 'invalid_character' }]);
    expect(issuesOf(() => normalizeAppendToDocInput(DOC, { contentMd: 'é'.repeat(DOC_MAX_BYTES / 2 + 1) }))).toEqual([
      { path: ['contentMd'], code: 'too_big' },
    ]);
    const growsInNfc = '\u0344'.repeat(DOC_MAX_BYTES / 2);
    expect(new TextEncoder().encode(growsInNfc).length).toBe(DOC_MAX_BYTES);
    expect(issuesOf(() => normalizeAppendToDocInput(DOC, { contentMd: growsInNfc }))).toEqual([{ path: ['contentMd'], code: 'too_big' }]);
    expect(normalizeAppendToDocInput(DOC, { contentMd: 'a'.repeat(DOC_MAX_BYTES) }).contentMd).toHaveLength(DOC_MAX_BYTES);
  });

  it('[core:doc-append-input] the growth limit adds up the projection, the pending operations and the new one, and only goes over the limit above 1 MiB', () => {
    expect(docGrowthExceedsLimit({ projectionBytes: DOC_MAX_BYTES - 10, pendingBytes: 5, addedBytes: 5 })).toBe(false);
    expect(docGrowthExceedsLimit({ projectionBytes: DOC_MAX_BYTES - 10, pendingBytes: 5, addedBytes: 6 })).toBe(true);
    expect(docGrowthExceedsLimit({ projectionBytes: 0, pendingBytes: DOC_MAX_BYTES, addedBytes: 1 })).toBe(true);
    expect(docGrowthExceedsLimit({ projectionBytes: 0, pendingBytes: 0, addedBytes: DOC_MAX_BYTES })).toBe(false);
  });
});
