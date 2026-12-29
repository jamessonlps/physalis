import { describe, expect, it } from 'vitest';
import { CHAT_EDIT_FIELDS, ChatTaskDocLinkInput, ChatTaskEdit, UndoDetail, UndoItem } from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';

describe('[contracts:chat-doc-link] link_doc and unlink_doc of the Brain', () => {
  it('[contracts:chat-doc-link] the input is the task ref and the doc ref, strict, with the right kind in each field', () => {
    expect(ChatTaskDocLinkInput.parse({ ref: 'TASK-12', docRef: 'DOC-7' })).toEqual({ ref: 'TASK-12', docRef: 'DOC-7' });
    expect(ChatTaskDocLinkInput.parse({ ref: ' TASK-12 ', docRef: 'DOC-7' }).ref).toBe('TASK-12');
    for (const invalid of [
      { ref: 'DOC-7', docRef: 'DOC-7' },
      { ref: 'TASK-12', docRef: 'TASK-12' },
      { ref: 'TASK-12', docRef: ID },
      { ref: 'TASK-12', docRef: 'DOC-0' },
      { ref: 'TASK-12' },
      { docRef: 'DOC-7' },
      { ref: 'TASK-12', docRef: 'DOC-7', extra: true },
    ]) {
      expect(ChatTaskDocLinkInput.safeParse(invalid).success, JSON.stringify(invalid)).toBe(false);
    }
  });

  it('[contracts:chat-doc-link] docLink is a field of the card, after the attachment, and the card carries it', () => {
    expect(CHAT_EDIT_FIELDS.at(-1)).toBe('docLink');
    expect(CHAT_EDIT_FIELDS).toContain('attachment');
    const edit = {
      editId: ID,
      taskId: ID,
      ref: 'TASK-12',
      title: 'Review it',
      changes: [{ field: 'docLink', label: 'Doc linked', before: '—', after: 'DOC-7 · Plan' }],
      state: 'applied',
    };
    expect(ChatTaskEdit.parse(edit)).toEqual(edit);
    expect(ChatTaskEdit.safeParse({ ...edit, changes: [{ ...edit.changes[0], field: 'doc' }] }).success).toBe(false);
  });

  it('[contracts:chat-doc-link] the undo detail of a link accepts the ref of a doc as well as a task, or null', () => {
    for (const otherRef of ['TASK-3', 'DOC-3', null]) expect(UndoDetail.parse({ kind: 'link', relation: 'related', otherRef })).toEqual({ kind: 'link', relation: 'related', otherRef });
    expect(UndoDetail.safeParse({ kind: 'link', relation: 'related', otherRef: 'FILE-3' }).success).toBe(false);
    const item = { itemId: ID, ref: 'TASK-1', title: 'Review it', effect: 'restore', reason: 'link_added_by_session', detail: { kind: 'link', relation: 'related', otherRef: 'DOC-3' } };
    expect(UndoItem.parse(item)).toEqual(item);
  });
});
