import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ActivityDetail,
  CURSOR_MAX_LENGTH,
  GetListToolInput,
  GetListToolOutput,
  GetSessionToolInput,
  GetSessionToolOutput,
  GetTaskActivityToolInput,
  GetTaskActivityToolOutput,
  ListActorsToolInput,
  ListActorsToolOutput,
  ListCommentsToolInput,
  ListCommentsToolOutput,
  ListDocsToolInput,
  ListDocsToolOutput,
  ListHierarchyToolInput,
  ListHierarchyToolOutput,
  ListTagsToolInput,
  ListTagsToolOutput,
  MCP_ACTIVITY_VALUE_MAX,
  MCP_TOOL_NAMES,
  McpActivityDetail,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000009001';
const OTHER = '019a0000-0000-7000-8000-000000009002';
const TRACE_ID = 'd'.repeat(32);
const AT = '2026-11-23T12:00:00.000Z';

const period = { id: ID, startedAt: AT, lastWriteAt: '2026-11-23T12:10:00.000Z' };

const sessionOutput = {
  workspaceId: ID,
  agent: { actorId: OTHER, name: 'Claude Code' },
  connection: { id: OTHER, name: 'Claude Code', scopes: ['tasks:write'], places: [{ kind: 'space', id: ID, path: ['Work'] }], expiresAt: null },
  person: { actorId: ID, name: 'John', timezone: 'America/Sao_Paulo' },
  now: AT,
  today: '2026-11-23',
  period,
  trace_id: TRACE_ID,
};

describe('[contracts:mcp-navigation] the eight navigation reads', () => {
  it('[contracts:mcp-navigation] come at the end of the list, in this order, after the 21 tools that already existed', () => {
    expect(MCP_TOOL_NAMES.slice(21, 29)).toEqual([
      'get_session',
      'list_hierarchy',
      'list_actors',
      'list_tags',
      'get_list',
      'list_docs',
      'list_comments',
      'get_task_activity',
    ]);
    expect(MCP_TOOL_NAMES.slice(0, 2)).toEqual(['search', 'get_item']);
  });

  it('[contracts:mcp-navigation] get_session takes no arguments and returns the agent, the connection, the person, the clock and the period, with no e-mail', () => {
    expect(GetSessionToolInput.parse({})).toEqual({});
    expect(GetSessionToolOutput.parse(sessionOutput)).toEqual(sessionOutput);
    expect(GetSessionToolOutput.parse({ ...sessionOutput, period: null }).period).toBeNull();
    expect(GetSessionToolOutput.parse({ ...sessionOutput, connection: { ...sessionOutput.connection, places: [{ kind: 'workspace', path: [] }] } }).connection.places).toEqual([{ kind: 'workspace', path: [] }]);
    expect(JSON.stringify(GetSessionToolOutput.parse({ ...sessionOutput, person: { ...sessionOutput.person, email: 'a@b.c' } }))).not.toContain('a@b.c');
    for (const broken of [
      { ...sessionOutput, today: '23/11/2026' },
      { ...sessionOutput, now: 'yesterday' },
      { ...sessionOutput, person: { ...sessionOutput.person, timezone: '' } },
      { ...sessionOutput, connection: { ...sessionOutput.connection, places: [] } },
      { ...sessionOutput, connection: { ...sessionOutput.connection, scopes: ['run_sql'] } },
      { ...sessionOutput, trace_id: undefined },
    ]) {
      expect(GetSessionToolOutput.safeParse(broken).success).toBe(false);
    }
  });

  it('[contracts:mcp-navigation] list_hierarchy: the nodes are a space, a folder with its space or a list with its space and folder; the cursor is opaque and bounded', () => {
    const items = [
      { kind: 'space', id: ID, name: 'Work' },
      { kind: 'folder', id: OTHER, name: 'Projects', spaceId: ID, parentFolderId: null },
      { kind: 'list', id: OTHER, name: 'Backlog', spaceId: ID, folderId: OTHER },
      { kind: 'list', id: ID, name: 'Inbox', spaceId: ID, folderId: null },
    ];
    const output = { places: [{ kind: 'space', id: ID, path: ['Work'] }], items, nextCursor: 'abc', trace_id: TRACE_ID };

    expect(ListHierarchyToolInput.parse({})).toEqual({});
    expect(ListHierarchyToolInput.parse({ cursor: 'abc' })).toEqual({ cursor: 'abc' });
    expect(ListHierarchyToolInput.safeParse({ cursor: '' }).success).toBe(false);
    expect(ListHierarchyToolInput.safeParse({ cursor: 'x'.repeat(CURSOR_MAX_LENGTH + 1) }).success).toBe(false);
    expect(ListHierarchyToolOutput.parse(output)).toEqual(output);
    expect(ListHierarchyToolOutput.safeParse({ ...output, items: [{ kind: 'list', id: ID, name: 'No space' }] }).success).toBe(false);
    expect(ListHierarchyToolOutput.safeParse({ ...output, items: [{ kind: 'workspace', id: ID, name: 'Another' }] }).success).toBe(false);
    expect(ListHierarchyToolOutput.safeParse({ ...output, nextCursor: undefined }).success).toBe(false);
    expect(ListHierarchyToolOutput.safeParse({ ...output, places: [] }).success).toBe(false);
    expect(ListHierarchyToolOutput.parse({ ...output, places: [{ kind: 'workspace', path: [] }] }).places).toEqual([{ kind: 'workspace', path: [] }]);
  });

  it('[contracts:mcp-navigation] list_actors and list_tags: person, agent or system, and the tag with its color; both carry a cursor', () => {
    const actors = { items: [{ id: ID, name: 'John', kind: 'person' }, { id: OTHER, name: 'Brain', kind: 'system' }, { id: OTHER, name: 'Claude', kind: 'agent' }], nextCursor: null, trace_id: TRACE_ID };
    const tags = { items: [{ id: ID, name: 'backend', color: 'blue' }], nextCursor: 'abc', trace_id: TRACE_ID };

    expect(ListActorsToolInput.parse({})).toEqual({});
    expect(ListTagsToolInput.parse({ cursor: 'abc' })).toEqual({ cursor: 'abc' });
    expect(ListActorsToolOutput.parse(actors)).toEqual(actors);
    expect(ListActorsToolOutput.safeParse({ ...actors, items: [{ id: ID, name: 'John', kind: 'user' }] }).success).toBe(false);
    expect(ListActorsToolOutput.safeParse({ ...actors, items: [{ id: ID, name: 'John', kind: 'person', email: 'a@b.c' }] }).success).toBe(true);
    expect(JSON.stringify(ListActorsToolOutput.parse({ ...actors, items: [{ id: ID, name: 'John', kind: 'person', email: 'a@b.c' }] }))).not.toContain('a@b.c');
    expect(ListTagsToolOutput.parse(tags)).toEqual(tags);
    expect(ListTagsToolOutput.safeParse({ ...tags, items: [{ id: ID, name: 'backend', color: 'not-a-color' }] }).success).toBe(false);
  });

  it('[contracts:mcp-navigation] get_list: needs a list id; returns the path, the statuses and the fields with their options, without a value', () => {
    const output = {
      list: { id: ID, name: 'Backlog' },
      path: { space: { id: OTHER, name: 'Work' }, folders: [] },
      statuses: [{ id: ID, name: 'To do', group: 'not_started' }],
      fields: [{ id: ID, name: 'Effort', type: 'dropdown', options: [{ id: OTHER, label: 'Highest' }] }],
      trace_id: TRACE_ID,
    };

    expect(GetListToolInput.parse({ listId: ID })).toEqual({ listId: ID });
    expect(GetListToolInput.safeParse({}).success).toBe(false);
    expect(GetListToolInput.safeParse({ listId: 'my-list' }).success).toBe(false);
    expect(GetListToolOutput.parse(output)).toEqual(output);
    expect(GetListToolOutput.parse({ ...output, path: { ...output.path, folders: [{ id: ID, name: 'Projects' }] } }).path.folders[0]?.name).toBe('Projects');
    expect(GetListToolOutput.parse({ ...output, fields: [{ ...output.fields[0], value: 'x' }] }).fields[0]).not.toHaveProperty('value');
    expect(GetListToolOutput.safeParse({ ...output, statuses: [{ id: ID, name: 'To do', group: 'later' }] }).success).toBe(false);
  });

  it('[contracts:mcp-navigation] list_docs: an optional location, the page limit from 1 to the maximum and the doc list items with the resource address', () => {
    expect(ListDocsToolInput.parse({})).toEqual({ state: 'active', order: 'recent', limit: PAGE_LIMIT_DEFAULT });
    expect(ListDocsToolInput.parse({ location: { kind: 'folder', id: ID }, limit: PAGE_LIMIT_MAX })).toEqual({ location: { kind: 'folder', id: ID }, state: 'active', order: 'recent', limit: PAGE_LIMIT_MAX });
    for (const broken of [{ limit: 0 }, { limit: PAGE_LIMIT_MAX + 1 }, { location: { kind: 'workspace', id: ID } }, { location: { kind: 'list' } }, { cursor: '' }]) {
      expect(ListDocsToolInput.safeParse(broken).success).toBe(false);
    }
    const doc = { id: ID, ref: 'DOC-7', title: 'Plan', location: { kind: 'list', id: OTHER }, updatedAt: AT, resource: 'app://doc/DOC-7' };
    expect(ListDocsToolOutput.parse({ items: [doc], nextCursor: null, trace_id: TRACE_ID }).items).toEqual([doc]);
    expect(ListDocsToolOutput.safeParse({ items: [{ ...doc, resource: 'https://example.test/doc' }], nextCursor: null, trace_id: TRACE_ID }).success).toBe(false);
    expect(ListDocsToolOutput.safeParse({ items: [{ ...doc, ref: 'TASK-7' }], nextCursor: null, trace_id: TRACE_ID }).success).toBe(false);
  });

  it('[contracts:mcp-navigation] list_comments and get_task_activity: the task by ref, the page limit and a cursor; the entries are structured, with no sentence', () => {
    for (const input of [ListCommentsToolInput, GetTaskActivityToolInput]) {
      expect(input.parse({ ref: 'TASK-12' })).toEqual({ ref: 'TASK-12', limit: PAGE_LIMIT_DEFAULT });
      expect(input.parse({ ref: 'TASK-12', cursor: 'abc', limit: 5 })).toEqual({ ref: 'TASK-12', cursor: 'abc', limit: 5 });
      for (const broken of [{}, { ref: 'DOC-12' }, { ref: 'TASK-12', limit: 0 }, { ref: 'TASK-12', limit: PAGE_LIMIT_MAX + 1 }, { ref: 'TASK-12', cursor: '' }]) {
        expect(input.safeParse(broken).success).toBe(false);
      }
    }
    const comment = { id: ID, author: { id: OTHER, kind: 'user', name: 'Ana' }, bodyMd: 'Text **in full**', truncated: false, createdAt: AT, editedAt: null };
    expect(ListCommentsToolOutput.parse({ items: [comment], nextCursor: null, trace_id: TRACE_ID }).items).toEqual([comment]);
    expect(ListCommentsToolOutput.safeParse({ items: [{ ...comment, truncated: undefined }], nextCursor: null, trace_id: TRACE_ID }).success).toBe(false);

    const entry = {
      at: AT,
      actor: { id: OTHER, kind: 'agent', name: 'Claude Code' },
      operation: 'update_task',
      changes: [{ field: 'priority', from: null, to: 'high', fromLength: null, toLength: 4 }],
      detail: null,
      truncated: false,
      sessionId: ID,
    };
    const output = { items: [entry, { ...entry, operation: 'add_tag', changes: [], detail: { kind: 'tag', tagId: ID, name: 'backend' }, sessionId: null }], nextCursor: 'abc', trace_id: TRACE_ID };
    expect(GetTaskActivityToolOutput.parse(output)).toEqual(output);
    expect(GetTaskActivityToolOutput.safeParse({ ...output, items: [{ ...entry, operation: '' }] }).success).toBe(false);
    expect(GetTaskActivityToolOutput.safeParse({ ...output, items: [{ ...entry, changes: [{ field: 'flavor', from: null, to: 'x', fromLength: null, toLength: 1 }] }] }).success).toBe(false);
    expect(GetTaskActivityToolOutput.safeParse({ ...output, items: [{ ...entry, changes: [{ field: 'priority', from: null, to: 'high' }] }] }).success).toBe(false);
    expect(GetTaskActivityToolOutput.safeParse({ ...output, items: [{ ...entry, truncated: undefined }] }).success).toBe(false);
    expect(MCP_ACTIVITY_VALUE_MAX).toBe(500);
  });

  it('[contracts:mcp-navigation] the detail of the history is the one of the screens, except the link: its other end is null when the task is out of reach, and the id of the link is not given', () => {
    const link = { kind: 'link', relation: 'blocked_by', ref: 'TASK-9' };
    expect(McpActivityDetail.parse(link)).toEqual(link);
    expect(McpActivityDetail.parse({ ...link, ref: null })).toEqual({ ...link, ref: null });
    expect(McpActivityDetail.parse({ ...link, linkId: ID })).toEqual(link);
    expect(McpActivityDetail.safeParse({ ...link, relation: 'duplicates' }).success).toBe(false);
    expect(McpActivityDetail.options.map((option) => option.shape.kind.value)).toEqual(ActivityDetail.options.map((option) => option.shape.kind.value));
    expect(McpActivityDetail.parse({ kind: 'attachment', attachmentId: ID, name: 'script.pdf' })).toEqual({ kind: 'attachment', attachmentId: ID, name: 'script.pdf' });
  });

  it('[contracts:mcp-navigation] no navigation input asks for the workspace, the actor or the session, and every output carries the trace_id', () => {
    const inputs = [GetSessionToolInput, ListHierarchyToolInput, ListActorsToolInput, ListTagsToolInput, GetListToolInput, ListDocsToolInput, ListCommentsToolInput, GetTaskActivityToolInput];
    const outputs = [GetSessionToolOutput, ListHierarchyToolOutput, ListActorsToolOutput, ListTagsToolOutput, GetListToolOutput, ListDocsToolOutput, ListCommentsToolOutput, GetTaskActivityToolOutput];
    for (const input of inputs) {
      const properties = Object.keys(z.toJSONSchema(input, { io: 'input' }).properties ?? {});
      for (const forbidden of ['workspaceId', 'actorId', 'sessionId', 'tokenId', 'userId', 'idempotencyKey']) expect(properties).not.toContain(forbidden);
    }
    for (const output of outputs) expect(Object.keys(z.toJSONSchema(output, { io: 'output' }).properties ?? {})).toContain('trace_id');
  });
});
