import { describe, expect, it } from 'vitest';
import { UNDO_EFFECTS, UNDO_REASONS, UndoAgentSessionPreview, UndoAgentSessionResponse, UndoItem } from './index.ts';

const SESSION = '019a0000-0000-7000-8000-000000002010';
const TASK = '019a0000-0000-7000-8000-000000002020';

const item = { itemId: TASK, ref: 'TASK-7', title: 'Review contract', effect: 'archive', reason: 'created_by_session', detail: null };
const preview = { sessionId: SESSION, items: [item], comments: [], docs: [], containers: [], renames: [], moves: [], alreadyUndone: 0 };

describe('session undo contracts', () => {
  it('the effects are the five the screen shows, and the reasons are stable codes, with no sentence', () => {
    expect(UNDO_EFFECTS).toEqual(['archive', 'restore', 'preserve', 'conflict', 'delete']);
    expect(UNDO_REASONS).toEqual([
      'created_by_session',
      'changed_by_session',
      'changed_after_session',
      'child_created_after',
      'child_kept',
      'dates_out_of_order',
      'comment_by_session',
      'container_not_empty',
      'occurrence_by_recurrence',
      'doc_text_kept',
      'link_added_by_session',
      'link_removed_by_session',
      'recurrence_by_session',
      'reminder_added_by_session',
      'reminder_removed_by_session',
      'reminder_past',
      'would_cycle',
      'opposite_link',
      'links_limit',
      'task_gone',
      'renamed_by_session',
      'attachment_added_by_session',
      'attachment_removed_by_session',
      'file_gone',
      'doc_gone',
      'archived_by_session',
      'deleted_by_session',
      'restored_by_session',
      'deleted_after_session',
      'place_gone',
      'policy_changed',
      'too_deep',
      'doc_text_by_session',
      'doc_text_changed_after',
    ]);
    for (const reason of UNDO_REASONS) expect(reason).toMatch(/^[a-z_]+$/);
  });

  it('UndoItem requires a UUID id, a task ref, and a known effect and reason', () => {
    expect(UndoItem.parse(item)).toEqual(item);
    expect(UndoItem.safeParse({ ...item, itemId: 'x' }).success).toBe(false);
    expect(UndoItem.safeParse({ ...item, ref: 'DOC-1' }).success).toBe(false);
    expect(UndoItem.safeParse({ ...item, effect: 'delete' }).success).toBe(false);
    expect(UndoItem.safeParse({ ...item, reason: 'just because' }).success).toBe(false);
    expect(UndoItem.safeParse({ ...item, detail: undefined }).success).toBe(false);
  });

  it('the preview and the response have the same format, with non-negative integer counts', () => {
    expect(UndoAgentSessionPreview.parse(preview)).toEqual(preview);
    expect(UndoAgentSessionResponse.parse(preview)).toEqual(preview);
    expect(UndoAgentSessionPreview.safeParse({ ...preview, alreadyUndone: -1 }).success).toBe(false);
    expect(UndoAgentSessionPreview.safeParse({ ...preview, alreadyUndone: 1.5 }).success).toBe(false);
    expect(UndoAgentSessionPreview.safeParse({ ...preview, sessionId: 'session' }).success).toBe(false);
  });
});
