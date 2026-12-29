import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CreateFolderToolInput,
  CreateListToolInput,
  CreateSpaceToolInput,
  CreateTaskToolInput,
  CreateTaskToolOutput,
  GetContextToolInput,
  GetContextToolOutput,
  GetItemDocResult,
  GetItemToolInput,
  GetItemToolOutput,
  GetItemToolResult,
  ListTasksToolInput,
  ListTasksToolOutput,
  MCP_CHECKLIST_ITEMS_MAX,
  MCP_CHECKLISTS_MAX,
  MCP_COMMENTS_LATEST_MAX,
  MCP_LINKS_MAX,
  MCP_SUBTASK_LINKS_MAX,
  MCP_TOOL_NAMES,
  McpToolName,
  SearchToolInput,
  SearchToolOutput,
  UpdateTaskToolInput,
} from './index.ts';
import * as contracts from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';
const TRACE_ID = 'a'.repeat(32);

describe('MCP tool contracts', () => {
  it('[contracts:links-and-context] the twelve original tools, then propose_plan and get_plan, the three import tools and the four content-editing tools, the eight navigation reads, the five task writes, find_tasks, the four renames, the attachments, edit_doc, the four doc lifecycle tools, the four structure moves and the two version history reads, the two attachment reads and the three tools of the link between a task and a doc at the end, and only they are tool names', () => {
    expect(MCP_TOOL_NAMES).toEqual([
      'search',
      'get_item',
      'list_tasks',
      'create_space',
      'create_folder',
      'create_list',
      'create_task',
      'update_task',
      'add_comment',
      'create_doc',
      'append_to_doc',
      'get_context',
      'propose_plan',
      'get_plan',
      'begin_import',
      'record_import_note',
      'finish_import',
      'set_task_tags',
      'set_task_fields',
      'update_checklist',
      'set_task_parent',
      'get_session',
      'list_hierarchy',
      'list_actors',
      'list_tags',
      'get_list',
      'list_docs',
      'list_comments',
      'get_task_activity',
      'link_tasks',
      'unlink_tasks',
      'set_task_recurrence',
      'add_reminder',
      'remove_reminder',
      'find_tasks',
      'rename_space',
      'rename_folder',
      'rename_list',
      'rename_doc',
      'attach_file',
      'detach_file',
      'upload_attachment',
      'begin_upload',
      'edit_doc',
      'archive_doc',
      'delete_doc',
      'restore_doc',
      'restore_doc_from_trash',
      'move_folder',
      'move_list',
      'move_doc',
      'reorder_space',
      'list_doc_versions',
      'get_doc_version',
      'begin_download',
      'read_attachment',
      'link_doc',
      'unlink_doc',
      'list_references',
    ]);
    expect(McpToolName.safeParse('create_task').success).toBe(true);
    expect(McpToolName.safeParse('run_sql').success).toBe(false);
  });

  it('the search only needs the term (20 results by default) and accepts the cursor', () => {
    expect(SearchToolInput.parse({ q: ' script ' })).toEqual({ q: 'script', limit: 20 });
    expect(SearchToolInput.parse({ q: 'x', limit: 5, cursor: 'abc' })).toEqual({ q: 'x', limit: 5, cursor: 'abc' });
    for (const invalid of [{}, { q: '   ' }, { q: 'x', limit: 51 }, { q: 'x', cursor: '' }]) {
      expect(SearchToolInput.safeParse(invalid).success).toBe(false);
    }
  });

  it('get_item asks for ref or id, exactly one, and hands over what the core reads in `locator`', () => {
    expect(GetItemToolInput.parse({ ref: 'TASK-12' })).toEqual({ kind: 'task', locator: 'TASK-12', cursor: undefined });
    expect(GetItemToolInput.parse({ id: ID, cursor: 'abc' })).toEqual({ kind: 'id', locator: ID, cursor: 'abc' });
    expect(GetItemToolInput.parse({ ref: ID })).toEqual({ kind: 'id', locator: ID, cursor: undefined });
    expect(GetItemToolInput.parse({ id: 'TASK-12' })).toEqual({ kind: 'task', locator: 'TASK-12', cursor: undefined });
    expect(GetItemToolInput.parse({ ref: 'DOC-7' })).toEqual({ kind: 'doc', locator: 'DOC-7', cursor: undefined });
    for (const invalid of [{}, { ref: 'TASK-12', id: ID }, { ref: 'TASK-0' }, { id: 'not-a-uuid' }, { ref: 'FILE-1' }, { id: 'DOC-7', cursor: 'abc' }]) {
      expect(GetItemToolInput.safeParse(invalid).success).toBe(false);
    }
    const both = GetItemToolInput.safeParse({ ref: 'TASK-12', id: ID });
    expect(both.error?.issues.map((issue) => [issue.path, issue.code])).toEqual([[['ref'], 'custom']]);
  });

  it('list_tasks is the listTasks request: only the list is required', () => {
    expect(ListTasksToolInput.parse({ listId: ID })).toEqual({ listId: ID, sort: 'manual', filters: { showClosed: false }, limit: 50 });
  });

  it('the list_tasks priority filter uses null for no priority and hands none to the core; none is refused', () => {
    expect(ListTasksToolInput.parse({ listId: ID, filters: { priorities: ['urgent', null], q: 'x' } }).filters).toEqual({
      priorities: ['urgent', 'none'],
      q: 'x',
      showClosed: false,
    });
    expect(ListTasksToolInput.parse({ listId: ID, filters: { priorities: [] } }).filters).toEqual({ priorities: [], showClosed: false });
    const refused = ListTasksToolInput.safeParse({ listId: ID, filters: { priorities: ['none'] } });
    expect(refused.error?.issues.map((issue) => [issue.path, issue.code])).toEqual([[['filters', 'priorities', 0], 'invalid_value']]);
    expect(ListTasksToolInput.safeParse({ listId: ID, filters: { priorities: [null, null, null, null, null] } }).success).toBe(false);
  });

  it('writes require the idempotency key (visible ASCII) besides the core request', () => {
    const inputs = [
      [CreateSpaceToolInput, { name: 'Marketing' }],
      [CreateFolderToolInput, { spaceId: ID, name: 'Releases' }],
      [CreateListToolInput, { spaceId: ID, name: 'Scripts' }],
      [CreateTaskToolInput, { listId: ID, title: 'Record' }],
      [UpdateTaskToolInput, { taskId: ID, expectedRevision: 1, changes: { title: 'Record' } }],
    ] as const;
    for (const [schema, body] of inputs) {
      expect(schema.safeParse(body).success).toBe(false);
      expect(schema.safeParse({ ...body, idempotencyKey: 'key with space' }).success).toBe(false);
      expect(schema.safeParse({ ...body, idempotencyKey: 'key-1' }).success).toBe(true);
    }
  });

  it('workspace and actor are not an argument of any tool: if they come, they are discarded', () => {
    const parsed = CreateTaskToolInput.parse({ listId: ID, title: 'x', idempotencyKey: 'k', workspaceId: ID, actorId: ID });
    expect(Object.keys(parsed)).not.toContain('workspaceId');
    expect(Object.keys(parsed)).not.toContain('actorId');
  });

  it('update_task refuses a field outside the list of allowed fields', () => {
    const result = UpdateTaskToolInput.safeParse({ taskId: ID, expectedRevision: 1, changes: { listId: ID }, idempotencyKey: 'k' });
    expect(result.success).toBe(false);
  });

  it('every output carries the trace_id (32 hexadecimal characters) and that of writes says whether it was a replay', () => {
    expect(SearchToolOutput.safeParse({ items: [], nextCursor: null, degraded: false, layers: ['lexical'] }).success).toBe(false);
    expect(SearchToolOutput.safeParse({ items: [], nextCursor: null, degraded: false, layers: ['lexical'], trace_id: TRACE_ID }).success).toBe(true);
    expect(SearchToolOutput.safeParse({ items: [], nextCursor: null, degraded: false, layers: ['lexical'], trace_id: 'ABC' }).success).toBe(false);
    expect(ListTasksToolOutput.safeParse({ items: [], nextCursor: null, total: 0, trace_id: TRACE_ID }).success).toBe(false);
    expect(ListTasksToolOutput.safeParse({ items: [], statuses: [], nextCursor: null, total: 0, trace_id: TRACE_ID }).success).toBe(true);
    expect(ListTasksToolOutput.safeParse({ items: [], statuses: [{ id: ID, name: 'To do', group: 'does_not_exist' }], nextCursor: null, total: 0, trace_id: TRACE_ID }).success).toBe(false);
    expect(ListTasksToolOutput.safeParse({ items: [], statuses: [{ id: ID, name: 'To do', group: 'not_started' }], nextCursor: null, total: 0, trace_id: TRACE_ID }).success).toBe(true);
    expect(CreateTaskToolOutput.safeParse({ id: ID, ref: 'TASK-1', revision: 1, trace_id: TRACE_ID }).success).toBe(false);
    expect(CreateTaskToolOutput.safeParse({ id: ID, ref: 'TASK-1', revision: 1, replayed: true, trace_id: TRACE_ID }).success).toBe(true);
  });

  it('the get_item output carries the task with an excerpt of the description, the subtasks and the cursor', () => {
    const item = {
      id: ID,
      ref: 'TASK-1',
      title: 'Review it',
      listId: ID,
      parentTaskId: null,
      statusId: ID,
      taskType: 'task',
      priority: null,
      startDate: null,
      dueDate: null,
      assigneeActorId: null,
      estimateMinutes: null,
      revision: 2,
      createdAt: '2026-11-06T12:00:00.000Z',
      updatedAt: '2026-11-06T12:00:00.000Z',
      descriptionMd: 'text',
      descriptionOffset: 0,
      descriptionLength: 5,
    };
    const output = {
      item,
      subtasks: { total: 1, closed: 0 },
      tags: [{ id: ID, name: 'backend', color: 'blue' }],
      subtaskLinks: [{ id: ID, ref: 'TASK-2', title: 'Sub', statusGroup: 'active' }],
      checklists: [{ id: ID, title: 'Before saving', total: 2, closed: 1, items: [{ id: ID, text: 'Check the script', done: false }] }],
      fields: [{ id: ID, name: 'Effort', type: 'dropdown', options: [{ id: ID, label: 'Highest' }], value: ID }],
      comments: { total: 1, latest: [{ id: ID, author: { id: ID, kind: 'user', name: 'Ana' }, bodyMd: 'Ok', truncated: false, createdAt: '2026-11-06T12:00:00.000Z', editedAt: null }] },
      links: { total: 0, items: [] },
      docs: { total: 0, items: [] },
      recurrence: null,
      reminders: [],
      attachments: [],
      nextCursor: null,
      trace_id: TRACE_ID,
    };
    expect(GetItemToolOutput.parse(output)).toEqual(output);
    expect(GetItemToolOutput.safeParse({ ...output, subtasks: [] }).success).toBe(false);
    expect(GetItemToolOutput.safeParse({ ...output, tags: undefined }).success).toBe(false);
    expect(GetItemToolOutput.safeParse({ ...output, subtaskLinks: Array.from({ length: MCP_SUBTASK_LINKS_MAX + 1 }, () => output.subtaskLinks[0]) }).success).toBe(false);
    expect(GetItemToolOutput.safeParse({ ...output, item: { ...item, revision: 0 } }).success).toBe(false);
  });

  it('every tool schema becomes an object JSON Schema for tools/list, without the workspace or the actor', () => {
    const schemas = Object.entries(contracts).filter(([name]) => /^[A-Za-z]+Tool(Input|Output)$/.test(name));
    expect(schemas).toHaveLength(MCP_TOOL_NAMES.length * 2);
    for (const [name, schema] of schemas) {
      if (!(schema instanceof z.ZodType)) throw new Error(`${name} is not a schema`);
      const json = z.toJSONSchema(schema, { io: name.endsWith('Input') ? 'input' : 'output' });
      expect(json.type).toBe('object');
      const names = Object.keys(json.properties ?? {});
      if (name === 'GetSessionToolOutput') expect(names).toContain('workspaceId');
      else expect(names).not.toContain('workspaceId');
    }
  });
});

describe('[contracts:links-and-context] get_context and the get_item summary', () => {
  const NODE = { id: ID, ref: 'TASK-2', kind: 'task', title: 'Record', excerpt: 'Record the video', statusGroup: 'active' };
  const DOC_NODE = { id: ID, ref: 'DOC-3', kind: 'doc', title: 'Script', excerpt: '', statusGroup: null };

  it('[contracts:links-and-context] get_context asks only for TASK-n or DOC-n, with depth 1, 10 neighbors and all relations by default', () => {
    const parsed = GetContextToolInput.parse({ ref: 'DOC-3' });
    expect(parsed).toEqual({ ref: 'DOC-3', depth: 1, limit: 10, relations: ['blocks', 'blocked_by', 'related', 'mentions', 'mentioned_by'] });
    expect(GetContextToolInput.parse({ ref: 'TASK-12', depth: 2, limit: 25, relations: ['mentions'] })).toEqual({ ref: 'TASK-12', depth: 2, limit: 25, relations: ['mentions'] });
    expect(GetContextToolInput.parse({ ref: ID })).toMatchObject({ ref: ID, depth: 1 });
    const invalid = [{}, { ref: 'TASK-0' }, { ref: 'DOC-03' }, { ref: 'FILE-1' }, { ref: 'TASK-1', depth: 3 }, { ref: 'TASK-1', depth: 0 }, { ref: 'TASK-1', limit: 26 }, { ref: 'TASK-1', limit: 0 }, { ref: 'TASK-1', relations: [] }, { ref: 'TASK-1', relations: ['parent'] }];
    for (const input of invalid) expect(GetContextToolInput.safeParse(input).success, JSON.stringify(input)).toBe(false);
  });

  it('[contracts:links-and-context] the get_context output carries the center, the neighbors, truncated, omitted and the trace_id', () => {
    const output = {
      center: DOC_NODE,
      neighbors: [{ node: NODE, depth: 1, from: 'DOC-3', relation: 'mentions', category: 'extracted' }],
      truncated: false,
      omitted: 0,
      trace_id: TRACE_ID,
    };
    expect(GetContextToolOutput.parse(output)).toEqual(output);
    expect(GetContextToolOutput.safeParse({ ...output, trace_id: undefined }).success).toBe(false);
    expect(GetContextToolOutput.safeParse({ ...output, truncated: undefined }).success).toBe(false);
    expect(GetContextToolOutput.safeParse({ ...output, omitted: -1 }).success).toBe(false);
    expect(GetContextToolOutput.safeParse({ ...output, neighbors: [{ ...output.neighbors[0], depth: 3 }] }).success).toBe(false);
    expect(GetContextToolOutput.safeParse({ ...output, neighbors: [{ ...output.neighbors[0], relation: 'parent' }] }).success).toBe(false);
    expect(GetContextToolOutput.safeParse({ ...output, neighbors: [{ ...output.neighbors[0], category: 'guess' }] }).success).toBe(false);
  });

  it('[contracts:links-and-context] get_item accepts DOC-n (without a cursor) and returns the doc without the text', () => {
    expect(GetItemToolInput.parse({ ref: 'DOC-7' })).toEqual({ kind: 'doc', locator: 'DOC-7', cursor: undefined });
    const withCursor = GetItemToolInput.safeParse({ ref: 'DOC-7', cursor: 'abc' });
    expect(withCursor.error?.issues.map((issue) => [issue.path, issue.code])).toEqual([[['cursor'], 'custom']]);
    for (const invalid of [{ ref: 'DOC-0' }, { ref: 'DOC-07' }, { ref: 'doc-7' }, { ref: 'DOC-7', id: ID }]) {
      expect(GetItemToolInput.safeParse(invalid).success, JSON.stringify(invalid)).toBe(false);
    }
    const doc = {
      doc: { id: ID, ref: 'DOC-7', title: 'Plan', location: { kind: 'space', id: ID }, createdAt: '2026-11-06T12:00:00.000Z', updatedAt: '2026-11-07T12:00:00.000Z', resource: 'app://doc/DOC-7', attachments: [], references: { total: 0, items: [] } },
      trace_id: TRACE_ID,
    };
    expect(GetItemDocResult.parse(doc)).toEqual(doc);
    expect(GetItemToolResult.parse(doc)).toEqual(doc);
    expect(GetItemDocResult.safeParse({ ...doc, doc: { ...doc.doc, resource: 'https://outside' } }).success).toBe(false);
    expect(GetItemDocResult.safeParse({ ...doc, doc: { ...doc.doc, location: { kind: 'task', id: ID } } }).success).toBe(false);
  });

  it('[contracts:links-and-context] the new get_item fields are required and have a ceiling', () => {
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
      recurrence: null,
      reminders: [],
      attachments: [],
      nextCursor: null,
      trace_id: TRACE_ID,
    };
    expect(GetItemToolOutput.parse(base)).toEqual(base);
    for (const field of ['checklists', 'fields', 'comments', 'links', 'docs', 'attachments'] as const) {
      expect(GetItemToolOutput.safeParse({ ...base, [field]: undefined }).success, field).toBe(false);
    }
    const checklist = { id: ID, title: 'List', total: 7, closed: 0, items: [{ id: ID, text: 'a', done: false }] };
    expect(GetItemToolOutput.safeParse({ ...base, checklists: Array.from({ length: MCP_CHECKLISTS_MAX }, () => checklist) }).success).toBe(true);
    expect(GetItemToolOutput.safeParse({ ...base, checklists: Array.from({ length: MCP_CHECKLISTS_MAX + 1 }, () => checklist) }).success).toBe(false);
    const tooManyItems = { ...checklist, items: Array.from({ length: MCP_CHECKLIST_ITEMS_MAX + 1 }, () => ({ id: ID, text: 'x', done: true })) };
    expect(GetItemToolOutput.safeParse({ ...base, checklists: [tooManyItems] }).success).toBe(false);
    const comment = { id: ID, author: { id: ID, kind: 'user', name: 'Ana' }, bodyMd: 'Ok', truncated: false, createdAt: '2026-11-06T12:00:00.000Z', editedAt: null };
    expect(GetItemToolOutput.safeParse({ ...base, comments: { total: 9, latest: Array.from({ length: MCP_COMMENTS_LATEST_MAX }, () => comment) } }).success).toBe(true);
    expect(GetItemToolOutput.safeParse({ ...base, comments: { total: 9, latest: Array.from({ length: MCP_COMMENTS_LATEST_MAX + 1 }, () => comment) } }).success).toBe(false);
    expect(GetItemToolOutput.safeParse({ ...base, comments: { total: 1, latest: [{ ...comment, truncated: undefined }] } }).success).toBe(false);
    const link = { id: ID, relation: 'blocks', task: { id: ID, ref: 'TASK-2', title: 'Other', listId: ID, statusId: ID, statusGroup: 'active' } };
    expect(GetItemToolOutput.safeParse({ ...base, links: { total: 30, items: Array.from({ length: MCP_LINKS_MAX }, () => link) } }).success).toBe(true);
    expect(GetItemToolOutput.safeParse({ ...base, links: { total: 30, items: Array.from({ length: MCP_LINKS_MAX + 1 }, () => link) } }).success).toBe(false);
  });
});
