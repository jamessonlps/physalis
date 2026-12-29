import { describe, expect, it } from 'vitest';

import { formatDateAndTime, formatTime } from '#lib/format';
import { SESSION_WRITE_OPERATIONS, type PeriodWriteTotal, type SessionWriteOperation } from '#lib/domain';
import { periodInterval, periodWritesText, WRITE_GROUP_OF, WRITE_GROUPS, type WriteGroupKey } from '#lib/work-period-texts';

function at(day: number, hour: number, minute: number): string {
  return new Date(2026, 11, day, hour, minute).toISOString();
}

describe('[ui:work-period-texts] when a work period ran and what the agent did', () => {
  it('[ui:work-period-texts] a closed period in one day gives the date once and the two times', () => {
    const period = { state: 'closed' as const, startedAt: at(18, 14, 2), lastWriteAt: at(18, 14, 30), endedAt: at(18, 14, 40) };
    expect(periodInterval(period, at(19, 9, 0))).toBe('Dec 18, 2026, 2:02 PM to 2:40 PM');
  });

  it('[ui:work-period-texts] a closed period across days gives the date of both ends', () => {
    const period = { state: 'closed' as const, startedAt: at(17, 23, 40), lastWriteAt: at(18, 0, 10), endedAt: at(18, 0, 20) };
    expect(periodInterval(period, at(19, 9, 0))).toBe('Dec 17, 2026, 11:40 PM to Dec 18, 2026, 12:20 AM');
  });

  it('[ui:work-period-texts] a period without an end uses the last write', () => {
    const period = { state: 'closed' as const, startedAt: at(18, 10, 0), lastWriteAt: at(18, 10, 25), endedAt: null };
    expect(periodInterval(period, at(18, 12, 0))).toBe('Dec 18, 2026, 10:00 AM to 10:25 AM');
  });

  it('[ui:work-period-texts] a period in progress says since when, with the date only when it began before today', () => {
    const open = { state: 'open' as const, startedAt: at(18, 14, 2), lastWriteAt: at(18, 14, 20), endedAt: null };
    expect(periodInterval(open, at(18, 14, 30))).toBe('since 2:02 PM, in progress');
    expect(periodInterval(open, at(19, 0, 5))).toBe(`since ${formatDateAndTime(open.startedAt)}, in progress`);
    expect(formatTime(open.startedAt)).toBe('2:02 PM');
  });

  it('[ui:work-period-texts] no write at all says so', () => {
    expect(periodWritesText([])).toBe('No writes');
  });
});

describe('[ui:work-period-summary-kinds] what the agent did in a period, by group', () => {
  const one = (operation: SessionWriteOperation) => [{ operation, count: 1 }];
  const many = (operation: SessionWriteOperation) => [{ operation, count: 2 }];

  it('[ui:work-period-summary-kinds] each group has its singular and its plural', () => {
    expect(periodWritesText(one('create_task'))).toBe('1 task created');
    expect(periodWritesText(many('create_task'))).toBe('2 tasks created');
    expect(periodWritesText(one('create_doc'))).toBe('1 doc created');
    expect(periodWritesText(many('create_doc'))).toBe('2 docs created');
    expect(periodWritesText(one('update_task'))).toBe('1 task change');
    expect(periodWritesText(many('update_task'))).toBe('2 task changes');
    expect(periodWritesText(one('add_comment'))).toBe('1 comment');
    expect(periodWritesText(many('add_comment'))).toBe('2 comments');
    expect(periodWritesText(one('append_to_doc'))).toBe('1 doc edit');
    expect(periodWritesText(many('edit_doc'))).toBe('2 doc edits');
    expect(periodWritesText(one('add_attachment'))).toBe('1 attachment');
    expect(periodWritesText(many('remove_attachment'))).toBe('2 attachments');
    expect(periodWritesText(one('create_folder'))).toBe('1 structure change');
    expect(periodWritesText(many('move_doc'))).toBe('2 structure changes');
    expect(periodWritesText(one('archive_doc'))).toBe('1 doc archived, trashed or restored');
    expect(periodWritesText(many('restore_doc_from_trash'))).toBe('2 docs archived, trashed or restored');
  });

  it('[ui:work-period-summary-kinds] the groups come in the fixed order and are joined with commas and "and", whatever the order of the totals', () => {
    const totals: PeriodWriteTotal[] = [
      { operation: 'delete_doc', count: 1 },
      { operation: 'create_list', count: 2 },
      { operation: 'add_comment', count: 1 },
      { operation: 'create_task', count: 3 },
    ];

    expect(periodWritesText(totals)).toBe('3 tasks created, 1 comment, 2 structure changes, and 1 doc archived, trashed or restored');
    expect(periodWritesText([{ operation: 'create_task', count: 3 }, { operation: 'update_task', count: 2 }, { operation: 'add_comment', count: 1 }])).toBe(
      '3 tasks created, 2 task changes, and 1 comment',
    );
    expect(periodWritesText([{ operation: 'create_doc', count: 1 }, { operation: 'create_task', count: 1 }])).toBe('1 task created and 1 doc created');
  });

  it('[ui:work-period-summary-kinds] the operations of one group are summed: tags, fields, checklists, links and reminders are all changes to tasks', () => {
    const operations = writeOperationsOf('task-changes');

    expect(operations.length).toBeGreaterThan(10);
    expect(periodWritesText(operations.map((operation) => ({ operation, count: 1 })))).toBe(`${String(operations.length)} task changes`);
    expect(periodWritesText([...one('append_to_doc'), ...one('edit_doc')])).toBe('2 doc edits');
    expect(periodWritesText([...one('rename_list'), ...one('move_folder'), ...one('reorder_space')])).toBe('3 structure changes');
  });

  it('[ui:work-period-summary-kinds] every operation the server counts has a group, and every group has an operation', () => {
    expect(Object.keys(WRITE_GROUP_OF).sort()).toEqual([...SESSION_WRITE_OPERATIONS].sort());
    expect(new Set(SESSION_WRITE_OPERATIONS).size).toBe(SESSION_WRITE_OPERATIONS.length);
    for (const operation of SESSION_WRITE_OPERATIONS) expect(periodWritesText(one(operation))).toMatch(/^1 /);
    expect(new Set(Object.values(WRITE_GROUP_OF))).toEqual(new Set(WRITE_GROUPS.map((group) => group.key)));
  });
});

function writeOperationsOf(group: WriteGroupKey): SessionWriteOperation[] {
  return SESSION_WRITE_OPERATIONS.filter((operation) => WRITE_GROUP_OF[operation] === group);
}
