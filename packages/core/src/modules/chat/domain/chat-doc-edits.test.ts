import type { ChatDocEdit } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { messageOutputOf } from './chat.ts';
import { docEditExportLine, docEditHistoryNote, docEditRevertOutcome, docOperationStatusOf } from './chat-doc-edits.ts';

const EDIT: ChatDocEdit = {
  editId: '019a0000-0000-7000-8000-000000007001',
  docId: '019a0000-0000-7000-8000-000000007002',
  ref: 'DOC-3',
  title: 'Q4 plan',
  docState: 'active',
  edit: { status: 'applied' },
  undo: null,
};

describe('[core:brain-revert-rules] the rules of the Brain doc edit card', () => {
  it('[core:brain-revert-rules] the history note of an edit still in the queue', () => {
    expect(docEditHistoryNote([{ ...EDIT, edit: { status: 'pending' } }])).toBe('[Brain edit on DOC-3: applying to the doc.]');
  });

  it('[core:brain-revert-rules] the history note of an applied edit', () => {
    expect(docEditHistoryNote([EDIT])).toBe('[Brain edit on DOC-3: applied to the doc.]');
  });

  it('[core:brain-revert-rules] the history note of a failed edit carries the code', () => {
    expect(docEditHistoryNote([{ ...EDIT, edit: { status: 'failed', code: 'text_not_found' } }])).toBe('[Brain edit on DOC-3: not applied to the doc (text_not_found).]');
  });

  it('[core:brain-revert-rules] the history note of an edit the person undid', () => {
    expect(docEditHistoryNote([{ ...EDIT, undo: { status: 'applied', restored: 2, kept: 0 } }])).toBe('[Brain edit on DOC-3: undone by the person.]');
    expect(docEditHistoryNote([{ ...EDIT, undo: { status: 'pending', restored: 1, kept: 0 } }])).toBe('[Brain edit on DOC-3: undone by the person.]');
  });

  it('[core:brain-revert-rules] the history note of an undone edit with passages that stayed, in the singular and the plural', () => {
    expect(docEditHistoryNote([{ ...EDIT, undo: { status: 'applied', restored: 1, kept: 1 } }])).toBe(
      '[Brain edit on DOC-3: undone by the person (1 passage changed later was left as is).]',
    );
    expect(docEditHistoryNote([{ ...EDIT, undo: { status: 'applied', restored: 1, kept: 2 } }])).toBe(
      '[Brain edit on DOC-3: undone by the person (2 passages changed later were left as is).]',
    );
  });

  it('[core:brain-revert-rules] the history note of an undo that failed in the collab, and where the doc is, one line per card', () => {
    const note = docEditHistoryNote([
      { ...EDIT, undo: { status: 'failed', code: 'doc_not_found', restored: 1, kept: 0 }, docState: 'trash' },
      { ...EDIT, ref: 'DOC-4', docState: 'archived' },
      { ...EDIT, ref: 'DOC-5', docState: 'gone' },
    ]);
    expect(note.split('\n')).toEqual([
      '[Brain edit on DOC-3: the undo was not applied to the doc (doc_not_found); the doc is in Trash.]',
      '[Brain edit on DOC-4: applied to the doc; the doc is in Archived.]',
      '[Brain edit on DOC-5: applied to the doc; the doc was permanently deleted.]',
    ]);
    expect(docEditHistoryNote([])).toBe('');
  });

  it('[core:brain-revert-rules] the export line of an applied edit and of one still in the queue', () => {
    expect(docEditExportLine(EDIT, 'pt-BR')).toBe('_Edição do Brain: DOC-3 — Q4 plan._');
    expect(docEditExportLine({ ...EDIT, edit: { status: 'pending' } }, 'pt-BR')).toBe('_Edição do Brain: DOC-3 — Q4 plan._');
    expect(docEditExportLine(EDIT, 'en')).toBe('_Brain edit: DOC-3 — Q4 plan._');
  });

  it('[core:brain-revert-rules] the export line of a failed edit', () => {
    expect(docEditExportLine({ ...EDIT, edit: { status: 'failed', code: 'too_big' } }, 'pt-BR')).toBe('_Edição do Brain: DOC-3 — Q4 plan (não entrou no doc)._');
    expect(docEditExportLine({ ...EDIT, edit: { status: 'failed', code: 'too_big' } }, 'en')).toBe('_Brain edit: DOC-3 — Q4 plan (not applied to doc)._');
  });

  it('[core:brain-revert-rules] the export line of an undone edit and of an undo that failed', () => {
    expect(docEditExportLine({ ...EDIT, undo: { status: 'applied', restored: 1, kept: 1 } }, 'pt-BR')).toBe('_Edição do Brain: DOC-3 — Q4 plan (desfeita)._');
    expect(docEditExportLine({ ...EDIT, undo: { status: 'failed', code: 'apply_failed', restored: 1, kept: 0 } }, 'pt-BR')).toBe('_Edição do Brain: DOC-3 — Q4 plan (o desfazer não entrou)._');
    expect(docEditExportLine({ ...EDIT, undo: { status: 'applied', restored: 1, kept: 1 } }, 'en')).toBe('_Brain edit: DOC-3 — Q4 plan (undone)._');
    expect(docEditExportLine({ ...EDIT, undo: { status: 'failed', code: 'apply_failed', restored: 1, kept: 0 } }, 'en')).toBe('_Brain edit: DOC-3 — Q4 plan (undo not applied)._');
  });

  it('[core:brain-revert-rules] the export line of a doc deleted for good keeps only the ref', () => {
    expect(docEditExportLine({ ...EDIT, title: 'DOC-3', docState: 'gone' }, 'pt-BR')).toBe('_Edição do Brain: DOC-3._');
    expect(docEditExportLine({ ...EDIT, title: 'DOC-3', docState: 'gone' }, 'en')).toBe('_Brain edit: DOC-3._');
  });

  it('[core:brain-revert-rules] messageOutputOf takes the doc_edit parts into docEdits, in order', () => {
    const second = { ...EDIT, editId: '019a0000-0000-7000-8000-000000007003', ref: 'DOC-4', edit: { status: 'pending' } } as const;
    const output = messageOutputOf(
      {
        id: '019a0000-0000-7000-8000-000000007010',
        seq: 2,
        role: 'assistant',
        status: 'done',
        parts: [{ type: 'text', text: 'I edited it.' }, { type: 'doc_edit', ...EDIT }, { type: 'doc_edit', ...second }],
        createdAt: new Date('2026-11-30T12:00:00.000Z'),
        provider: 'fake',
        model: 'fake-chat',
        errorCode: null,
      },
      null,
    );
    expect(output.docEdits).toEqual([EDIT, second]);
    expect(output.docActions).toBeUndefined();
  });

  it('[core:brain-revert-rules] the plan with at least one passage that goes back reverts with the numbers', () => {
    expect(docEditRevertOutcome({ restored: 2, kept: 1, skipped: 0, pending: 0 })).toEqual({ kind: 'revert', restored: 2, kept: 1 });
  });

  it('[core:brain-revert-rules] the plan where every passage changed later refuses with edit_changed_after', () => {
    expect(docEditRevertOutcome({ restored: 0, kept: 2, skipped: 0, pending: 0 })).toEqual({ kind: 'refuse', code: 'edit_changed_after' });
  });

  it('[core:brain-revert-rules] the plan with only a skipped operation (applied without a version) refuses with edit_not_applied', () => {
    expect(docEditRevertOutcome({ restored: 0, kept: 0, skipped: 1, pending: 0 })).toEqual({ kind: 'refuse', code: 'edit_not_applied' });
  });

  it('[core:brain-revert-rules] the plan with only a pending operation refuses with edit_not_applied', () => {
    expect(docEditRevertOutcome({ restored: 0, kept: 0, skipped: 0, pending: 1 })).toEqual({ kind: 'refuse', code: 'edit_not_applied' });
  });

  it('[core:brain-revert-rules] the plan with nothing (two versions with no difference of blocks) refuses with edit_not_applied', () => {
    expect(docEditRevertOutcome({ restored: 0, kept: 0, skipped: 0, pending: 0 })).toEqual({ kind: 'refuse', code: 'edit_not_applied' });
  });

  it('[core:brain-revert-rules] the state of an operation: in the queue, applied, or failed with the code', () => {
    expect(docOperationStatusOf(false, null)).toEqual({ status: 'pending' });
    expect(docOperationStatusOf(true, null)).toEqual({ status: 'applied' });
    expect(docOperationStatusOf(false, 'ambiguous_match')).toEqual({ status: 'failed', code: 'ambiguous_match' });
  });
});
