import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CURSOR_MAX_LENGTH,
  FIND_TASKS_ASSIGNEES_MAX,
  FIND_TASKS_LIST_IDS_MAX,
  FindTasksInput,
  FindTasksOutput,
  FindTasksToolInput,
  FindTasksToolOutput,
  MCP_TOOL_NAMES,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  TAG_IDS_MAX,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';
const ACTOR = '019a0000-0000-7000-8000-000000001002';
const TRACE_ID = 'a'.repeat(32);

function issuesOf(result: { error?: { issues: readonly { path: readonly PropertyKey[]; code: string }[] } }): string[][] {
  return (result.error?.issues ?? []).map((issue) => [issue.path.map(String).join('.'), issue.code]);
}

const summary = {
  id: ID,
  ref: 'TASK-1',
  title: 'Review the action',
  listId: ID,
  parentTaskId: null,
  statusId: ID,
  statusGroup: 'active',
  priority: null,
  taskType: 'task',
  startDate: null,
  dueDate: '2026-11-20',
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a0',
  revision: 1,
  updatedByActorId: null,
  updatedAt: '2026-11-07T12:00:00.000Z',
  subtasks: { total: 0, closed: 0 },
  tags: [],
  checklist: { total: 0, closed: 0 },
  fields: {},
  blockedBy: 0,
  blocking: 0,
};
const item = { ...summary, listPath: 'Work › Projects › Backlog', statusName: 'In progress', assigneeName: null };

describe('[contracts:mcp-find-tasks] the find_tasks tool', () => {
  it('[contracts:mcp-find-tasks] comes after the five task writes and before the renames', () => {
    expect(MCP_TOOL_NAMES.indexOf('rename_space')).toBe(MCP_TOOL_NAMES.indexOf('find_tasks') + 1);
    expect(MCP_TOOL_NAMES.indexOf('find_tasks')).toBe(MCP_TOOL_NAMES.indexOf('remove_reminder') + 1);
    expect(new Set(MCP_TOOL_NAMES).size).toBe(MCP_TOOL_NAMES.length);
  });

  it('[contracts:mcp-find-tasks] no filter at all is valid: open tasks, by due date, with the subtasks and the page of the list tools', () => {
    expect(FindTasksToolInput.parse({})).toEqual({ includeClosed: false, topLevelOnly: false, sort: 'due', limit: PAGE_LIMIT_DEFAULT });
    expect(FindTasksToolInput.parse({ limit: PAGE_LIMIT_MAX, cursor: 'abc', sort: 'updated' })).toEqual({
      includeClosed: false,
      topLevelOnly: false,
      sort: 'updated',
      limit: PAGE_LIMIT_MAX,
      cursor: 'abc',
    });
  });

  it('[contracts:mcp-find-tasks] the limits: lists, assignees, priorities, groups, tags, types, page size and cursor', () => {
    const many = (length: number, value: unknown) => Array.from({ length }, () => value);
    expect(FindTasksToolInput.safeParse({ listIds: many(FIND_TASKS_LIST_IDS_MAX, ID) }).success).toBe(true);
    expect(FindTasksToolInput.safeParse({ assigneeActorIds: many(FIND_TASKS_ASSIGNEES_MAX, ACTOR) }).success).toBe(true);
    expect(FindTasksToolInput.safeParse({ tagIds: many(TAG_IDS_MAX, ID) }).success).toBe(true);
    const refused = [
      { listIds: many(FIND_TASKS_LIST_IDS_MAX + 1, ID) },
      { listIds: ['not-a-uuid'] },
      { assigneeActorIds: many(FIND_TASKS_ASSIGNEES_MAX + 1, ACTOR) },
      { priorities: many(5, null) },
      { statusGroups: ['not_started', 'active', 'closed', 'closed'] },
      { statusGroups: ['archived'] },
      { tagIds: many(TAG_IDS_MAX + 1, ID) },
      { taskTypes: ['task', 'bug', 'improvement', 'research', 'milestone', 'task'] },
      { taskTypes: ['epic'] },
      { sort: 'manual' },
      { limit: 0 },
      { limit: PAGE_LIMIT_MAX + 1 },
      { cursor: '' },
      { cursor: 'x'.repeat(CURSOR_MAX_LENGTH + 1) },
      { updatedFrom: 'yesterday' },
    ];
    for (const input of refused) expect(FindTasksToolInput.safeParse(input).success, JSON.stringify(input).slice(0, 80)).toBe(false);
  });

  it('[contracts:mcp-find-tasks] null means no assignee and no priority: the tool takes null and hands "none" to the core, which does not take it as the tool input', () => {
    const parsed = FindTasksToolInput.parse({ assigneeActorIds: [ACTOR, null], priorities: ['urgent', null] });
    expect(parsed.assigneeActorIds).toEqual([ACTOR, null]);
    expect(parsed.priorities).toEqual(['urgent', 'none']);
    expect(issuesOf(FindTasksToolInput.safeParse({ priorities: ['none'] }))).toEqual([['priorities.0', 'invalid_value']]);
    expect('priorities' in FindTasksToolInput.parse({ sort: 'priority' })).toBe(false);
  });

  it('[contracts:mcp-find-tasks] due: a range, overdue and "no date" are valid; none with any other condition is refused (validation on due.none)', () => {
    expect(FindTasksToolInput.parse({ due: { from: '2026-11-23', to: '2026-11-29' } }).due).toEqual({ from: '2026-11-23', to: '2026-11-29' });
    expect(FindTasksToolInput.parse({ due: { from: '2026-11-23', to: '2026-11-23', overdue: true } }).due).toEqual({ from: '2026-11-23', to: '2026-11-23', overdue: true });
    expect(FindTasksToolInput.parse({ due: { none: true } }).due).toEqual({ none: true });
    expect(FindTasksToolInput.parse({ due: { none: false, overdue: true } }).due).toEqual({ none: false, overdue: true });
    expect(FindTasksToolInput.parse({ due: { none: true, overdue: false } }).due).toEqual({ none: true, overdue: false });
    for (const due of [{ none: true, from: '2026-11-23' }, { none: true, to: '2026-11-23' }, { none: true, overdue: true }]) {
      expect(issuesOf(FindTasksToolInput.safeParse({ due })), JSON.stringify(due)).toEqual([['due.none', 'custom']]);
    }
  });

  it('[contracts:mcp-find-tasks] due: a backwards range, a date that is not a date and an unknown key are refused', () => {
    expect(issuesOf(FindTasksToolInput.safeParse({ due: { from: '2026-11-30', to: '2026-11-23' } }))).toEqual([['due.to', 'custom']]);
    expect(FindTasksToolInput.safeParse({ due: { from: '2026-02-30' } }).success).toBe(false);
    expect(FindTasksToolInput.safeParse({ due: { from: '23/11/2026' } }).success).toBe(false);
    expect(issuesOf(FindTasksToolInput.safeParse({ due: { until: '2026-11-30' } }))).toEqual([['due', 'unrecognized_keys']]);
  });

  it('[contracts:mcp-find-tasks] the period of the last change is not reversed (validation on updatedTo)', () => {
    expect(FindTasksToolInput.safeParse({ updatedFrom: '2026-11-22T00:00:00.000Z', updatedTo: '2026-11-22T00:00:00.000Z' }).success).toBe(true);
    expect(FindTasksToolInput.safeParse({ updatedFrom: '2026-11-22T00:00:00Z' }).success).toBe(true);
    expect(issuesOf(FindTasksToolInput.safeParse({ updatedFrom: '2026-11-23T00:00:00.000Z', updatedTo: '2026-11-22T00:00:00.000Z' }))).toEqual([['updatedTo', 'custom']]);
  });

  it('[contracts:mcp-find-tasks] the agent never sends the date: today is not an argument of the tool, and the core request requires it', () => {
    expect('today' in FindTasksToolInput.parse({ today: '2026-11-23' })).toBe(false);
    expect(FindTasksInput.safeParse({}).success).toBe(false);
    expect(FindTasksInput.parse({ today: '2026-11-23' })).toEqual({ includeClosed: false, topLevelOnly: false, sort: 'due', limit: PAGE_LIMIT_DEFAULT, today: '2026-11-23' });
    expect(FindTasksInput.parse({ today: '2026-11-23', priorities: ['none', 'high'] }).priorities).toEqual(['none', 'high']);
    expect(FindTasksInput.safeParse({ today: '23/11/2026' }).success).toBe(false);
    expect(issuesOf(FindTasksInput.safeParse({ today: '2026-11-23', due: { none: true, overdue: true } }))).toEqual([['due.none', 'custom']]);
    expect(issuesOf(FindTasksInput.safeParse({ today: '2026-11-23', updatedFrom: '2026-11-23T00:00:00.000Z', updatedTo: '2026-11-22T00:00:00.000Z' }))).toEqual([['updatedTo', 'custom']]);
  });

  it('[contracts:mcp-find-tasks] the output has the tasks with where they live, the today used, the total and the trace_id', () => {
    const output = { items: [{ ...item, truncated: false, overdue: true }], today: '2026-11-23', nextCursor: null, total: 1, trace_id: TRACE_ID };
    expect(FindTasksToolOutput.parse(output)).toEqual(output);
    expect(FindTasksToolOutput.safeParse({ ...output, today: undefined }).success).toBe(false);
    expect(FindTasksToolOutput.safeParse({ ...output, trace_id: undefined }).success).toBe(false);
    expect(FindTasksToolOutput.safeParse({ ...output, total: -1 }).success).toBe(false);
    expect(FindTasksToolOutput.safeParse({ ...output, items: [{ ...item }] }).success).toBe(false);
    expect(FindTasksToolOutput.safeParse({ ...output, items: [{ ...item, truncated: false }] }).success).toBe(false);
    expect(FindTasksToolOutput.safeParse({ ...output, items: [{ ...summary, truncated: false, overdue: false }] }).success).toBe(false);
    expect(FindTasksOutput.parse({ items: [item], nextCursor: 'abc', total: 9 })).toEqual({ items: [item], nextCursor: 'abc', total: 9 });
  });

  it('[contracts:mcp-find-tasks] the tool schemas become JSON Schema for tools/list, in the English the agent reads', () => {
    const input = z.toJSONSchema(FindTasksToolInput, { io: 'input' });
    const output = z.toJSONSchema(FindTasksToolOutput, { io: 'output' });
    expect(Object.keys(input.properties ?? {})).toEqual([
      'listIds',
      'statusGroups',
      'assigneeActorIds',
      'priorities',
      'tagIds',
      'taskTypes',
      'due',
      'updatedFrom',
      'updatedTo',
      'includeClosed',
      'topLevelOnly',
      'sort',
      'cursor',
      'limit',
    ]);
    expect(Object.keys(output.properties ?? {})).toEqual(['items', 'today', 'nextCursor', 'total', 'trace_id']);
    expect(JSON.stringify(input)).not.toContain('workspaceId');
  });
});
