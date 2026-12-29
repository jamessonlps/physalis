import { UndoContainer, UndoDetail, UndoDoc, UndoRename } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { undoContainerPhrase, undoDetailPhrase, undoDocPhrase, undoPhrase, undoRenamePhrase } from './undo';

const ID = '00000000-0000-4000-8000-000000000001';

describe('undo presenter', () => {
  it('[web-api:presenter-undo] the sentence for each reason of the preview', () => {
    expect(undoPhrase('created_by_session')).toBe('Created in this period.');
    expect(undoPhrase('changed_by_session')).toBe('The fields go back to their values from before the period.');
    expect(undoPhrase('changed_after_session')).toBe('Changed after the period, so it stays as is.');
    expect(undoPhrase('child_created_after')).toBe('It has a subtask created outside the period, which would end up under an archived task.');
    expect(undoPhrase('child_kept')).toBe("It has a subtask from the period that can't be archived either.");
    expect(undoPhrase('dates_out_of_order')).toBe('Restoring would put the start after the due date.');
    expect(undoPhrase('comment_by_session')).toBe('Written in this period: will be deleted.');
    expect(undoPhrase('container_not_empty')).toBe("It still has content that undo doesn't archive, so it stays.");
    expect(undoPhrase('occurrence_by_recurrence')).toBe('Next occurrence created when the recurring task was closed; stays as is.');
    expect(undoPhrase('doc_text_kept')).toBe('The text written in the period stays as is.');
  });

  it('[web-api:presenter-undo] the phrase of each reason of the links, rules and reminders the session touched', () => {
    expect(undoPhrase('link_added_by_session')).toBe('The link created in the period will be removed.');
    expect(undoPhrase('link_removed_by_session')).toBe('The link removed in the period comes back.');
    expect(undoPhrase('recurrence_by_session')).toBe('The recurrence goes back to the rule from before the period.');
    expect(undoPhrase('reminder_added_by_session')).toBe('The reminder created in the period will be removed.');
    expect(undoPhrase('reminder_removed_by_session')).toBe('The reminder removed in the period comes back.');
    expect(undoPhrase('reminder_past')).toBe("The time of the reminder removed in the period has passed, so it doesn't come back.");
    expect(undoPhrase('would_cycle')).toBe("The link removed in the period doesn't come back: it would create a blocking cycle.");
    expect(undoPhrase('opposite_link')).toBe("The link removed in the period doesn't come back: the two tasks already block each other the other way around.");
    expect(undoPhrase('links_limit')).toBe("The link removed in the period doesn't come back: one of the tasks reached the link limit.");
    expect(undoPhrase('task_gone')).toBe('One of the tasks was archived or is in Trash, so it stays as is.');
    expect(undoPhrase('attachment_added_by_session')).toBe('The attachment added in the period will be removed.');
    expect(undoPhrase('attachment_removed_by_session')).toBe('The attachment removed in the period comes back.');
    expect(undoPhrase('file_gone')).toBe("The file no longer exists, so the attachment doesn't come back.");
    expect(undoPhrase('doc_gone')).toBe('The doc was archived or is in Trash, so the attachment stays as is.');
  });

  it('[web-api:presenter-undo] the doc created by the session is archived with the text; what already existed carries the reason sentence', () => {
    const doc = (effect: string, reason: string) => UndoDoc.parse({ docId: ID, ref: 'DOC-1', title: 'Notes', effect, reason });

    expect(undoDocPhrase(doc('archive', 'created_by_session'))).toBe('Created in this period: will be archived, with its text.');
    expect(undoDocPhrase(doc('preserve', 'doc_text_kept'))).toBe(undoPhrase('doc_text_kept'));
  });

  it('[web-api:presenter-undo] the container created by the session agrees with the type’s grammatical gender; what has content carries the reason sentence', () => {
    const container = (kind: string, effect: string, reason: string) => UndoContainer.parse({ kind, id: ID, name: 'Home', effect, reason });

    expect(undoContainerPhrase(container('space', 'archive', 'created_by_session'))).toBe('Created in this period and empty after undoing.');
    expect(undoContainerPhrase(container('folder', 'archive', 'created_by_session'))).toBe('Created in this period and empty after undoing.');
    expect(undoContainerPhrase(container('list', 'archive', 'created_by_session'))).toBe('Created in this period and empty after undoing.');
    expect(undoContainerPhrase(container('list', 'preserve', 'container_not_empty'))).toBe(undoPhrase('container_not_empty'));
  });
});

describe('[web:undo-item-detail] the sentence of what each undo row undoes', () => {
  const detail = (value: unknown) => undoDetailPhrase(UndoDetail.parse(value));

  it('[web:undo-item-detail] the link says the relation from the task point of view and the other task; when the person does not see it, it is not named', () => {
    expect(detail({ kind: 'link', relation: 'blocks', otherRef: 'TASK-7' })).toBe('Blocks TASK-7');
    expect(detail({ kind: 'link', relation: 'blocked_by', otherRef: 'TASK-8' })).toBe('Blocked by TASK-8');
    expect(detail({ kind: 'link', relation: 'related', otherRef: 'TASK-9' })).toBe('Related to TASK-9');
    expect(detail({ kind: 'link', relation: 'blocks', otherRef: null })).toBe("Blocks a task you can't see");
    expect(detail({ kind: 'link', relation: 'blocked_by', otherRef: null })).toBe("Blocked by a task you can't see");
    expect(detail({ kind: 'link', relation: 'related', otherRef: null })).toBe("Related to a task you can't see");
  });

  it('[web:undo-item-detail] the reminder says the trigger, as the reminders section writes it, in lower case in the middle of the sentence', () => {
    expect(detail({ kind: 'reminder', trigger: { kind: 'before_due', daysBefore: 0, time: '09:00' } })).toBe('Reminder: on the due date, at 9:00 AM');
    expect(detail({ kind: 'reminder', trigger: { kind: 'before_due', daysBefore: 7, time: '08:30' } })).toBe('Reminder: 1 week before the due date, at 8:30 AM');
    expect(detail({ kind: 'reminder', trigger: { kind: 'before_due', daysBefore: 3, time: '18:00' } })).toBe('Reminder: 3 days before the due date, at 6:00 PM');
    expect(detail({ kind: 'reminder', trigger: { kind: 'at', at: '2026-10-28T12:00:00.000Z' } })).toMatch(/^Reminder: on Oct 28, 2026 at \d{1,2}:\d{2} [AP]M$/);
  });

  it('[web:undo-item-detail] the rule from before is described, and with no rule before the task did not repeat', () => {
    expect(detail({ kind: 'recurrence', before: { rule: { kind: 'weekly', weekdays: [1, 3] }, from: 'due' } })).toBe('Previous rule: every week: Mon, Wed');
    expect(detail({ kind: 'recurrence', before: { rule: { kind: 'every_n_days', interval: 3 }, from: 'closed' } })).toBe('Previous rule: every 3 days');
    expect(detail({ kind: 'recurrence', before: { rule: { kind: 'daily' }, from: 'due' } })).toBe('Previous rule: every day');
    expect(detail({ kind: 'recurrence', before: null })).toBe("The task didn't repeat before");
  });

  it('[web:undo-item-detail] the name says the one from before and the current one, in quotes', () => {
    expect(detail({ kind: 'rename', from: 'Home', to: 'New home' })).toBe('Before: "Home". Now: "New home".');
  });

  it('[web:undo-item-detail] the attachment detail returns the file name', () => {
    expect(detail({ kind: 'attachment', name: 'proposal.pdf' })).toBe('proposal.pdf');
  });

  it('[web:undo-item-detail] the changed name goes back to the one from before, or stays because the person changed it afterwards', () => {
    const rename = (reason: string, effect: string) =>
      UndoRename.parse({ kind: 'space', id: '00000000-0000-4000-8000-000000000001', ref: null, effect, reason, detail: { kind: 'rename', from: 'A', to: 'B' } });
    expect(undoPhrase('renamed_by_session')).toBe('The name goes back to what it was before the period.');
    expect(undoRenamePhrase(rename('renamed_by_session', 'restore'))).toBe('The name goes back to what it was before the period.');
    expect(undoRenamePhrase(rename('changed_after_session', 'preserve'))).toBe('The name changed after the period, so it stays as is.');
  });
});
