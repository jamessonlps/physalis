import { describe, expect, it } from 'vitest';
import {
  AddReminderToolInput,
  AddReminderToolOutput,
  GetItemToolOutput,
  LinkTasksToolInput,
  LinkTasksToolOutput,
  MCP_REMINDERS_MAX,
  MCP_TOOL_NAMES,
  McpReminder,
  RemoveReminderToolInput,
  RemoveReminderToolOutput,
  SetTaskRecurrenceToolInput,
  SetTaskRecurrenceToolOutput,
  UnlinkTasksToolInput,
  UnlinkTasksToolOutput,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000000001';
const OTHER = '019a0000-0000-7000-8000-000000000002';
const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';
const KEY = '019a0000-0000-7000-8000-0000000000ff';
const outcome = { replayed: false, trace_id: TRACE_ID };
const reminder = { id: ID, trigger: { kind: 'at', at: '2099-01-01T00:00:00Z' }, fireAt: '2099-01-01T00:00:00.000Z', state: 'scheduled' };

describe('[contracts:mcp-task-writes] the five task writes of the agent', () => {
  it('[contracts:mcp-task-writes] come after the navigation reads, in that order', () => {
    expect(MCP_TOOL_NAMES.slice(29, 34)).toEqual(['link_tasks', 'unlink_tasks', 'set_task_recurrence', 'add_reminder', 'remove_reminder']);
  });

  it('[contracts:mcp-task-writes] link_tasks takes the two refs, the kind and the key; the kind is blocks, blocked_by or related', () => {
    const input = { ref: 'TASK-1', otherRef: 'TASK-2', kind: 'blocked_by', idempotencyKey: KEY };
    expect(LinkTasksToolInput.parse(input)).toEqual(input);
    expect(LinkTasksToolInput.safeParse({ ...input, kind: 'mentions' }).success).toBe(false);
    expect(LinkTasksToolInput.safeParse({ ...input, otherRef: 'DOC-2' }).success).toBe(false);
    expect(LinkTasksToolInput.safeParse({ ...input, idempotencyKey: undefined }).success).toBe(false);
    expect(LinkTasksToolInput.safeParse({ ...input, expectedRevision: 1 }).data).not.toHaveProperty('expectedRevision');
    const output = { id: ID, ref: 'TASK-1', link: { id: OTHER, relation: 'blocks', task: { id: OTHER, ref: 'TASK-2', title: 'Other', listId: ID, statusId: ID, statusGroup: 'active' } }, ...outcome };
    expect(LinkTasksToolOutput.parse(output)).toEqual(output);
    expect(LinkTasksToolOutput.safeParse({ ...output, trace_id: undefined }).success).toBe(false);
  });

  it('[contracts:mcp-task-writes] unlink_tasks takes the link id; remove_reminder takes the reminder id', () => {
    expect(UnlinkTasksToolInput.parse({ ref: 'TASK-1', linkId: ID, idempotencyKey: KEY })).toEqual({ ref: 'TASK-1', linkId: ID, idempotencyKey: KEY });
    expect(UnlinkTasksToolInput.safeParse({ ref: 'TASK-1', linkId: 'x', idempotencyKey: KEY }).success).toBe(false);
    expect(UnlinkTasksToolOutput.parse({ id: ID, ref: 'TASK-1', linkId: OTHER, ...outcome })).toEqual({ id: ID, ref: 'TASK-1', linkId: OTHER, ...outcome });
    expect(RemoveReminderToolInput.parse({ ref: 'TASK-1', reminderId: ID, idempotencyKey: KEY })).toEqual({ ref: 'TASK-1', reminderId: ID, idempotencyKey: KEY });
    expect(RemoveReminderToolInput.safeParse({ ref: 'TASK-1', idempotencyKey: KEY }).success).toBe(false);
    expect(RemoveReminderToolOutput.parse({ id: ID, ref: 'TASK-1', reminderId: OTHER, ...outcome }).reminderId).toBe(OTHER);
  });

  it('[contracts:mcp-task-writes] set_task_recurrence takes the rule or null, with the limits of the rule', () => {
    const daily = { rule: { kind: 'daily' }, from: 'due' };
    expect(SetTaskRecurrenceToolInput.parse({ ref: 'TASK-1', recurrence: daily, idempotencyKey: KEY }).recurrence).toEqual(daily);
    expect(SetTaskRecurrenceToolInput.parse({ ref: 'TASK-1', recurrence: null, idempotencyKey: KEY }).recurrence).toBeNull();
    expect(SetTaskRecurrenceToolInput.safeParse({ ref: 'TASK-1', idempotencyKey: KEY }).success).toBe(false);
    for (const interval of [0, 366]) {
      expect(SetTaskRecurrenceToolInput.safeParse({ ref: 'TASK-1', recurrence: { rule: { kind: 'every_n_days', interval }, from: 'due' }, idempotencyKey: KEY }).success).toBe(false);
    }
    expect(SetTaskRecurrenceToolInput.safeParse({ ref: 'TASK-1', recurrence: { rule: { kind: 'weekly', weekdays: [7] }, from: 'due' }, idempotencyKey: KEY }).success).toBe(false);
    expect(SetTaskRecurrenceToolOutput.parse({ id: ID, ref: 'TASK-1', recurrence: null, ...outcome }).recurrence).toBeNull();
  });

  it('[contracts:mcp-task-writes] add_reminder takes the trigger of the screen, with its limits, and returns the reminder with fireAt', () => {
    const before = { kind: 'before_due', daysBefore: 365, time: '23:59' };
    expect(AddReminderToolInput.parse({ ref: 'TASK-1', trigger: before, idempotencyKey: KEY }).trigger).toEqual(before);
    for (const trigger of [
      { kind: 'before_due', daysBefore: 366, time: '09:00' },
      { kind: 'before_due', daysBefore: -1, time: '09:00' },
      { kind: 'before_due', daysBefore: 1, time: '24:00' },
      { kind: 'at', at: '2099-01-01T00:00:00' },
      { kind: 'at', at: '2099-01-01T00:00:00Z', extra: true },
    ]) {
      expect(AddReminderToolInput.safeParse({ ref: 'TASK-1', trigger, idempotencyKey: KEY }).success, JSON.stringify(trigger)).toBe(false);
    }
    const output = { id: ID, ref: 'TASK-1', reminder, ...outcome };
    expect(AddReminderToolOutput.parse(output)).toEqual(output);
    expect(AddReminderToolOutput.safeParse({ ...output, reminder: { ...reminder, state: 'removed' } }).success).toBe(false);
  });

  it('[contracts:mcp-task-writes] get_item carries the rule (or null) and up to 20 reminders, both required', () => {
    const base = {
      item: {
        id: ID, ref: 'TASK-1', title: 'Review it', listId: ID, parentTaskId: null, statusId: ID, taskType: 'task', priority: null, startDate: null,
        dueDate: null, assigneeActorId: null, estimateMinutes: null, revision: 2, createdAt: '2026-11-06T12:00:00.000Z',
        updatedAt: '2026-11-06T12:00:00.000Z', descriptionMd: '', descriptionOffset: 0, descriptionLength: 0,
      },
      subtasks: { total: 0, closed: 0 },
      tags: [],
      subtaskLinks: [],
      checklists: [],
      fields: [],
      comments: { total: 0, latest: [] },
      links: { total: 0, items: [] },
      docs: { total: 0, items: [] },
      recurrence: { rule: { kind: 'weekly', weekdays: [1, 3] }, from: 'closed' },
      reminders: [reminder],
      attachments: [],
      nextCursor: null,
      trace_id: TRACE_ID,
    };
    expect(GetItemToolOutput.parse(base)).toEqual(base);
    expect(McpReminder.parse(reminder)).toEqual(reminder);
    for (const field of ['recurrence', 'reminders', 'attachments'] as const) expect(GetItemToolOutput.safeParse({ ...base, [field]: undefined }).success, field).toBe(false);
    expect(MCP_REMINDERS_MAX).toBe(20);
    expect(GetItemToolOutput.safeParse({ ...base, reminders: Array.from({ length: MCP_REMINDERS_MAX }, () => reminder) }).success).toBe(true);
    expect(GetItemToolOutput.safeParse({ ...base, reminders: Array.from({ length: MCP_REMINDERS_MAX + 1 }, () => reminder) }).success).toBe(false);
  });
});
