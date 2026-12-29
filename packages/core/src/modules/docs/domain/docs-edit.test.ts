import { DOC_MAX_BYTES, type ValidationIssue } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { EDIT_DOC_OPERATION, docEditChangesNothing, docEditField, docEditFailureIssues, normalizeEditDocInput, projectPendingDocMarkdown } from './docs.ts';

const DOC = '019a0000-0000-7000-8000-000000009001';

function issuesOf(fn: () => unknown): ValidationIssue[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should refuse');
}

describe('[core:doc-edit-input] entry and domain helpers of edit_doc', () => {
  it('[core:doc-edit-input] normalizes id/ref locators and targeted edits or full contentMd to NFC/LF payload', () => {
    expect(EDIT_DOC_OPERATION).toBe('edit_doc');

    const byId = normalizeEditDocInput(DOC, { edits: [{ oldText: 'Cafe\u0301\r\nold', newText: 'new' }] });
    expect(byId).toEqual({
      locator: { by: 'id', id: DOC },
      payload: { mode: 'replace_text', edits: [{ oldText: 'Café\nold', newText: 'new', replaceAll: false }] },
    });

    const byRef = normalizeEditDocInput(' doc-12 ', { contentMd: 'All\r\nnew' });
    expect(byRef).toEqual({
      locator: { by: 'ref', ref: 'DOC-12' },
      payload: { mode: 'replace_doc', contentMd: 'All\nnew' },
    });

    expect(issuesOf(() => normalizeEditDocInput('TASK-1', { contentMd: 'x' }))).toEqual([{ path: ['doc'], code: 'invalid_locator' }]);
    expect(issuesOf(() => normalizeEditDocInput(DOC, {}))).toEqual([{ path: ['edits'], code: 'custom' }]);
    expect(issuesOf(() => normalizeEditDocInput(DOC, { edits: [{ oldText: 'a', newText: 'b' }], contentMd: 'x' }))).toEqual([
      { path: ['edits'], code: 'custom' },
    ]);
    expect(issuesOf(() => normalizeEditDocInput(DOC, { edits: [{ oldText: 'a', newText: 'a' }] }))).toEqual([
      { path: ['edits', '0', 'newText'], code: 'custom' },
    ]);
    expect(issuesOf(() => normalizeEditDocInput(DOC, { contentMd: 'é'.repeat(DOC_MAX_BYTES / 2 + 1) }))).toEqual([
      { path: ['contentMd'], code: 'too_big' },
    ]);
  });

  it('[core:doc-edit-input] projectPendingDocMarkdown replays appends and edits sequentially and ignores failed edits', () => {
    expect(
      projectPendingDocMarkdown('', [
        { kind: 'append', contentMd: 'First section.' },
        { kind: 'append', contentMd: 'Second section.' },
        { kind: 'edit', payload: { mode: 'replace_text', edits: [{ oldText: 'First', newText: 'Updated', replaceAll: false }] } },
        { kind: 'edit', payload: { mode: 'replace_text', edits: [{ oldText: 'nonexistent', newText: 'x', replaceAll: false }] } },
      ]),
    ).toBe('Updated section.\n\nSecond section.');

    expect(projectPendingDocMarkdown('Something', [{ kind: 'edit', payload: { mode: 'replace_doc', contentMd: '' } }])).toBe('');
  });

  it('[core:doc-edit-input] docEditFailureIssues maps missing, ambiguous and overflow failures to field paths', () => {
    expect(docEditFailureIssues({ ok: false, code: 'text_not_found', editIndex: 1 }, 'replace_text')).toEqual([
      { path: ['edits', 1, 'oldText'], code: 'text_not_found' },
    ]);
    expect(docEditFailureIssues({ ok: false, code: 'ambiguous_match', editIndex: 0 }, 'replace_text')).toEqual([
      { path: ['edits', 0, 'oldText'], code: 'ambiguous_match' },
    ]);
    expect(docEditFailureIssues({ ok: false, code: 'too_big', editIndex: 0 }, 'replace_text')).toEqual([{ path: ['edits'], code: 'too_big' }]);
    expect(docEditFailureIssues({ ok: false, code: 'too_big' }, 'replace_doc')).toEqual([{ path: ['contentMd'], code: 'too_big' }]);
  });
});

describe('[core:doc-edit-input] stored size and edits without effect', () => {
  it('[core:doc-edit-input] an edit too big for the stored payload is too_big in its field, never a database error', () => {
    const bigEach = { edits: [{ oldText: 'x'.repeat(DOC_MAX_BYTES), newText: 'y'.repeat(DOC_MAX_BYTES) }] };
    expect(issuesOf(() => normalizeEditDocInput(DOC, bigEach))).toEqual([{ path: ['edits'], code: 'too_big' }]);
    expect(issuesOf(() => normalizeEditDocInput(DOC, { contentMd: '\n'.repeat(DOC_MAX_BYTES) }))).toEqual([{ path: ['contentMd'], code: 'too_big' }]);
    expect(normalizeEditDocInput(DOC, { contentMd: 'x'.repeat(DOC_MAX_BYTES) }).payload.mode).toBe('replace_doc');
    expect(docEditField('replace_doc')).toBe('contentMd');
    expect(docEditField('replace_text')).toBe('edits');
  });

  it('[core:doc-edit-input] an edit changes nothing when the text stays the same, apart from the spaces and line breaks at the end', () => {
    expect(docEditChangesNothing('# Plan\n\nText.\n', '# Plan\n\nText.')).toBe(true);
    expect(docEditChangesNothing('Text.', 'Text.')).toBe(true);
    expect(docEditChangesNothing('Text.', 'New text.')).toBe(false);
    expect(docEditChangesNothing('\n\nText.', 'Text.')).toBe(false);
  });
});
