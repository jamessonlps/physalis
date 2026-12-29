import {
  ChecklistId,
  ChecklistItemId,
  FieldId,
  FieldOptionId,
  CommentId,
  GetItemDocResult,
  GetItemToolOutput,
  LinkId,
  ListId,
  MCP_CHECKLIST_ITEMS_MAX,
  MCP_CHECKLIST_TEXT_MAX,
  MCP_CHECKLISTS_MAX,
  MCP_COMMENT_BODY_MAX,
  MCP_COMMENTS_LATEST_MAX,
  MCP_LINKS_MAX,
  notFound,
  StatusId,
  TaskId,
  TaskRef,
  type Checklist,
  type Comment,
  type TaskLink,
  type TaskLinksOutput,
} from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import {
  AGENT_ACTOR_ID,
  DOC_ID,
  docOutput,
  HIERARCHY,
  LIST_IN_FOLDER_ID,
  LIST_IN_SPACE_ID,
  MCP_TOKEN_TEXT,
  NO_SCOPE_READS,
  OTHER_LIST_ID,
  SPACE_ID,
  STATUS_ID,
  TASK,
  AUTH,
} from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf } from '../test-kit/harness.ts';
import { responseTokens } from './budget.ts';

const SECRET_TEXT = 'secret-of-the-text-of-the-doc';
const FIRST_STATUS_GROUP = 'active';

const withAuth = (): Partial<Core> => ({
  authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
});

const base = (overrides: Partial<Core> = {}): Partial<Core> => ({
  getTask: () => Promise.resolve(TASK),
  listSubtasks: () => Promise.resolve({ items: [] }),
  listTaskTags: () => Promise.resolve({ items: [] }),
  ...overrides,
});

const uuid = (n: number) => `019a0000-0000-7000-8000-${String(900000 + n).padStart(12, '0')}`;

function checklist(n: number, items: { text: string; done: boolean }[]): Checklist {
  return {
    id: ChecklistId.parse(uuid(n)),
    title: `Checklist ${String(n)}`,
    items: items.map((item, index) => ({ id: ChecklistItemId.parse(uuid(n * 100 + index)), ...item })),
  };
}

function comment(n: number, bodyMd: string, overrides: Partial<Comment> = {}): Comment {
  return {
    id: CommentId.parse(uuid(1000 + n)),
    taskId: TaskId.parse(TASK.id),
    author: { id: AGENT_ACTOR_ID, kind: 'user', name: 'Ana' },
    session: null,
    bodyMd,
    createdAt: `2026-11-0${String((n % 9) + 1)}T12:00:00.000Z`,
    editedAt: null,
    ...overrides,
  };
}

function link(n: number, listId: string, relation: TaskLink['relation'] = 'related'): TaskLink {
  return {
    id: LinkId.parse(uuid(2000 + n)),
    relation,
    task: { id: TaskId.parse(uuid(3000 + n)), ref: TaskRef.parse(`TASK-${String(100 + n)}`), title: `Linked ${String(n)}`, listId: ListId.parse(listId), statusId: StatusId.parse(STATUS_ID), statusGroup: FIRST_STATUS_GROUP },
  };
}

const linksOf = (items: TaskLink[]): TaskLinksOutput => ({ taskId: TaskId.parse(TASK.id), items });
const summaryOf = (checklists: Checklist[], total: number, latest: Comment[]) => ({ checklists, fields: [], comments: { total, latest } });

describe('[mcp:get-item-summary] checklists, comments and links in get_item', () => {
  it('[mcp:get-item-summary] checklists: up to 10, with id, total, checked and the items (id, text of up to 120 code points and the flag, up to 50)', async () => {
    const long = 'a'.repeat(130);
    const emoji = '😀'.repeat(MCP_CHECKLIST_TEXT_MAX + 5);
    const lists = Array.from({ length: MCP_CHECKLISTS_MAX + 2 }, (_unused, index) => checklist(index + 1, [{ text: 'done', done: true }, { text: 'brief', done: false }]));
    lists[0] = checklist(1, [
      { text: 'done', done: true },
      { text: long, done: false },
      { text: emoji, done: false },
      ...Array.from({ length: 6 }, (_unused, index) => ({ text: `open ${String(index)}`, done: false })),
    ]);
    lists[1] = checklist(2, []);
    const { app } = createTestMcp({ core: base({ getTaskContentSummary: () => Promise.resolve(summaryOf(lists, 0, [])) }) });

    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });

    const { checklists } = GetItemToolOutput.parse(result.structuredContent);
    expect(checklists).toHaveLength(MCP_CHECKLISTS_MAX);
    expect(checklists.map((item) => item.title)).toEqual(lists.slice(0, MCP_CHECKLISTS_MAX).map((item) => item.title));
    const first = checklists[0];
    expect(first).toMatchObject({ total: 9, closed: 1 });
    expect(first?.items).toHaveLength(9);
    expect(first?.items[0]).toEqual({ id: lists.at(0)?.items.at(0)?.id, text: 'done', done: true });
    expect(first?.items[1]?.text).toBe(`${'a'.repeat(MCP_CHECKLIST_TEXT_MAX - 1)}…`);
    expect(Array.from(first?.items[1]?.text ?? '')).toHaveLength(MCP_CHECKLIST_TEXT_MAX);
    expect(Array.from(first?.items[2]?.text ?? '')).toHaveLength(MCP_CHECKLIST_TEXT_MAX);
    expect(first?.items[3]).toMatchObject({ text: 'open 0', done: false });
    expect(checklists[1]).toMatchObject({ total: 0, closed: 0, items: [] });
    expect(checklists[2]?.items.map((item) => [item.text, item.done])).toEqual([['done', true], ['brief', false]]);
    const many = createTestMcp({
      core: base({ getTaskContentSummary: () => Promise.resolve(summaryOf([checklist(1, Array.from({ length: MCP_CHECKLIST_ITEMS_MAX + 3 }, (_unused, index) => ({ text: `item ${String(index)}`, done: index % 2 === 0 }))) ], 0, [])) }),
    });
    const capped = GetItemToolOutput.parse((await callTool(many.app, 'get_item', { ref: 'TASK-1' })).structuredContent).checklists[0];
    expect(capped).toMatchObject({ total: MCP_CHECKLIST_ITEMS_MAX + 3 });
    expect(capped?.items).toHaveLength(MCP_CHECKLIST_ITEMS_MAX);
    expect(first).toMatchObject({ id: uuid(1), title: 'Checklist 1', total: 9, closed: 1 });
    expect(first?.items[3]).toEqual({ id: uuid(100 + 3), text: 'open 0', done: false });
    expect(first?.items[0]).toEqual({ id: uuid(100), text: 'done', done: true });
  });

  it('[mcp:get-item-summary] fields: the ones active in the list with id, type, options and value; the dropdown value is an option id with its label, and a field with no value is null', async () => {
    const OPTION = uuid(31);
    const fields = [
      { id: FieldId.parse(uuid(30)), name: 'Level', type: 'dropdown' as const, options: [{ id: FieldOptionId.parse(OPTION), label: 'Highest' }], value: OPTION },
      { id: FieldId.parse(uuid(32)), name: 'Notes', type: 'text' as const, options: [], value: null },
      { id: FieldId.parse(uuid(33)), name: 'Points', type: 'number' as const, options: [], value: 3 },
      { id: FieldId.parse(uuid(34)), name: 'Old', type: 'dropdown' as const, options: [], value: uuid(35) },
    ];
    const { app } = createTestMcp({ core: base({ getTaskContentSummary: () => Promise.resolve({ checklists: [], fields, comments: { total: 0, latest: [] } }) }) });

    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });

    const listed = GetItemToolOutput.parse(result.structuredContent).fields;
    expect(listed).toEqual(fields);
    const [level, notes, points, old] = listed;
    expect(level?.options.find((option) => option.id === level.value)?.label).toBe('Highest');
    expect(notes).toMatchObject({ name: 'Notes', type: 'text', value: null });
    expect(points?.value).toBe(3);
    expect(old).toMatchObject({ options: [], value: uuid(35) });
  });

  it('[mcp:get-item-summary] comments: the total, the latest 5 from oldest to newest, and each text cut at 500 code points with truncated', async () => {
    const latest = [
      comment(1, 'brief'),
      comment(2, 'x'.repeat(MCP_COMMENT_BODY_MAX), { editedAt: '2026-11-09T09:00:00.000Z' }),
      comment(3, 'y'.repeat(MCP_COMMENT_BODY_MAX + 1)),
      comment(4, '😀'.repeat(MCP_COMMENT_BODY_MAX + 20), { author: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Robot' } }),
      comment(5, 'line 1\nline 2'),
    ];
    const { app } = createTestMcp({ core: base({ getTaskContentSummary: () => Promise.resolve(summaryOf([], 12, latest)) }) });

    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });

    const { comments } = GetItemToolOutput.parse(result.structuredContent);
    expect(comments.total).toBe(12);
    expect(comments.latest).toHaveLength(MCP_COMMENTS_LATEST_MAX);
    expect(comments.latest.map((item) => item.id)).toEqual(latest.map((item) => item.id));
    expect(comments.latest.map((item) => [Array.from(item.bodyMd).length, item.truncated])).toEqual([
      [5, false],
      [MCP_COMMENT_BODY_MAX, false],
      [MCP_COMMENT_BODY_MAX, true],
      [MCP_COMMENT_BODY_MAX, true],
      [13, false],
    ]);
    expect(comments.latest[3]?.bodyMd).toBe('😀'.repeat(MCP_COMMENT_BODY_MAX));
    expect(comments.latest[1]).toMatchObject({ editedAt: '2026-11-09T09:00:00.000Z', author: { name: 'Ana', kind: 'user' } });
    expect(Object.keys(comments.latest[0] ?? {}).sort()).toEqual(['author', 'bodyMd', 'createdAt', 'editedAt', 'id', 'truncated']);
    expect(comments.latest[3]?.author).toMatchObject({ name: 'Robot', kind: 'agent' });
    expect(comments.latest.map((item) => item.editedAt !== null)).toEqual([false, true, false, false, false]);
    expect(comments.latest[4]?.bodyMd).toBe('line 1\nline 2');
  });

  it('[mcp:get-item-summary] links: the ones the core returns (it leaves out those outside the token scope), with the total counting them and up to 20 items, in the core order', async () => {
    const reachable = Array.from({ length: MCP_LINKS_MAX + 3 }, (_unused, index) => link(index + 1, LIST_IN_FOLDER_ID, index % 2 === 0 ? 'blocks' : 'blocked_by'));
    const asked: string[] = [];
    const listTaskLinks: Core['listTaskLinks'] = (_ctx, task) => (asked.push(task), Promise.resolve(linksOf(reachable)));
    const { app } = createTestMcp({ core: { ...base({ listTaskLinks }), ...withAuth(), ...NO_SCOPE_READS } });

    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });

    expect(asked).toEqual([TASK.id]);
    const { links } = GetItemToolOutput.parse(result.structuredContent);
    expect(links.total).toBe(reachable.length);
    expect(links.items).toHaveLength(MCP_LINKS_MAX);
    expect(links.items.map((item) => item.id)).toEqual(reachable.slice(0, MCP_LINKS_MAX).map((item) => item.id));
    expect(links.items.slice(0, 2)).toMatchObject([
      { relation: 'blocks', task: { ref: 'TASK-101', title: 'Linked 1' } },
      { relation: 'blocked_by', task: { ref: 'TASK-102', title: 'Linked 2' } },
    ]);
    expect(JSON.stringify(result.structuredContent)).not.toContain(`TASK-${String(100 + MCP_LINKS_MAX + 1)}`);
  });

  it('[mcp:get-item-summary] the MCP filters no link by list, even with a workspace token: what the core returns is listed and counted as is', async () => {
    const all = [link(1, LIST_IN_FOLDER_ID), link(2, OTHER_LIST_ID), link(3, LIST_IN_SPACE_ID, 'blocks')];
    const { app } = createTestMcp({ core: { ...base({ listTaskLinks: () => Promise.resolve(linksOf(all)) }), ...NO_SCOPE_READS } });
    const { links } = GetItemToolOutput.parse((await callTool(app, 'get_item', { ref: 'TASK-1' })).structuredContent);
    expect(links.total).toBe(3);
    expect(links.items.map((item) => item.task.ref)).toEqual(['TASK-101', 'TASK-102', 'TASK-103']);
  });

  it('[mcp:get-item-summary] with no checklist, comment or link, the three fields come empty, in the JSON text too', async () => {
    const { app } = createTestMcp({ core: base() });
    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });
    expect(GetItemToolOutput.parse(result.structuredContent)).toMatchObject({ checklists: [], comments: { total: 0, latest: [] }, links: { total: 0, items: [] } });
    for (const empty of ['"checklists":[]', '"comments":{"total":0,"latest":[]}', '"links":{"total":0,"items":[]}']) expect(JSON.stringify(result.structuredContent)).toContain(empty);
  });

  it('[mcp:get-item-summary] the summary is requested from the core with the task read, and a task outside the root, archived or nonexistent is not_found without reading checklists, comments or links', async () => {
    const asked: string[] = [];
    const spy: Partial<Core> = {
      getTaskContentSummary: (_ctx, task) => (asked.push(`summary ${task}`), Promise.resolve(summaryOf([], 0, []))),
      listTaskLinks: (_ctx, task) => (asked.push(`links ${task}`), Promise.resolve(linksOf([]))),
    };
    const { app } = createTestMcp({ core: base(spy) });
    await callTool(app, 'get_item', { ref: 'TASK-1' });
    expect(asked).toEqual([`summary ${TASK.id}`, `links ${TASK.id}`]);

    asked.length = 0;
    const refused: Core['getTask'] = () => Promise.reject(new DomainFailure(notFound('task')));
    const outside = createTestMcp({ core: { ...base({ ...spy, getTask: refused }), ...withAuth(), ...NO_SCOPE_READS } });
    expect(errorOf(await callTool(outside.app, 'get_item', { ref: 'TASK-1' }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    const archived = createTestMcp({ core: base({ ...spy, getTask: () => Promise.resolve({ ...TASK, archivedAt: '2026-11-09T00:00:00.000Z' }) }) });
    expect(errorOf(await callTool(archived.app, 'get_item', { ref: 'TASK-1' })).code).toBe('not_found');
    const missing = createTestMcp({ core: base({ ...spy, getTask: () => Promise.reject(new DomainFailure(notFound('task'))) }) });
    expect(errorOf(await callTool(missing.app, 'get_item', { ref: 'TASK-1' }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(asked).toEqual([]);
  });

  it('[mcp:get-item-summary] the summary counts toward the size limit: the description is cut so the response fits, with a cursor', async () => {
    const latest = Array.from({ length: 5 }, (_unused, index) => comment(index + 1, 'z'.repeat(MCP_COMMENT_BODY_MAX)));
    const description = 'd'.repeat(20_000);
    const limit = 2500;
    const { app } = createTestMcp({ deps: { responseTokenLimit: limit }, core: base({ getTask: () => Promise.resolve({ ...TASK, descriptionMd: description }), getTaskContentSummary: () => Promise.resolve(summaryOf([], 5, latest)) }) });
    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });
    expect(responseTokens(result.structuredContent)).toBeLessThanOrEqual(limit);
    const parsed = GetItemToolOutput.parse(result.structuredContent);
    expect(parsed.comments.latest).toHaveLength(5);
    expect(parsed.nextCursor).not.toBeNull();
    expect(Array.from(parsed.item.descriptionMd).length).toBeLessThan(description.length);
  });
});

describe('[mcp:get-item-doc] get_item with DOC-n', () => {
  const docCore = (overrides: Partial<Core> = {}): Partial<Core> => ({ getDoc: () => Promise.resolve(docOutput({ contentMd: `# Plan\n\n${SECRET_TEXT}` })), ...overrides });

  it('[mcp:get-item-doc] returns the identity, the location, the dates and the resource address, without the text, and does not read the task', async () => {
    const asked: string[] = [];
    const { app } = createTestMcp({
      core: docCore({
        getDoc: (_ctx, ref) => (asked.push(ref), Promise.resolve(docOutput({ contentMd: `# Plan\n\n${SECRET_TEXT}` }))),
        getTask: () => Promise.reject(new Error('the doc does not go through the task')),
      }),
    });

    const result = await callTool(app, 'get_item', { ref: 'DOC-7' });

    expect(result.isError).toBeUndefined();
    expect(asked).toEqual(['DOC-7']);
    const traceId = result.structuredContent?.['trace_id'];
    expect(result.structuredContent).toEqual({
      doc: {
        id: DOC_ID,
        ref: 'DOC-7',
        title: 'Launch plan',
        location: { kind: 'list', id: LIST_IN_FOLDER_ID },
        createdAt: '2026-11-06T12:00:00.000Z',
        updatedAt: '2026-11-07T12:00:00.000Z',
        resource: 'app://doc/DOC-7',
        attachments: [],
        references: { total: 0, items: [] },
      },
      trace_id: traceId,
    });
    expect(GetItemDocResult.parse(result.structuredContent).doc.resource).toBe('app://doc/DOC-7');
    expect(JSON.stringify(result.structuredContent)).not.toContain(SECRET_TEXT);
    expect(JSON.stringify(result)).not.toContain(SECRET_TEXT);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
    for (const location of [{ kind: 'space', id: SPACE_ID }, { kind: 'folder', id: HIERARCHY.spaces[0]?.folders[0]?.id }] as const) {
      const other = createTestMcp({ core: docCore({ getDoc: () => Promise.resolve(docOutput({ location })) }) });
      const read = await callTool(other.app, 'get_item', { ref: 'DOC-7' });
      expect(GetItemDocResult.parse(read.structuredContent).doc.location).toEqual(location);
      expect(JSON.stringify(read.structuredContent)).toContain(`"location":{"kind":"${location.kind}"`);
    }
  });

  it('[mcp:get-item-doc] a doc outside the token root, in a "Local only" space, archived, deleted or from another workspace is the core not_found, without the MCP reading the hierarchy or the policies', async () => {
    const refused = docCore({ getDoc: () => Promise.reject(new DomainFailure(notFound('doc'))) });
    const outside = createTestMcp({ core: { ...refused, ...withAuth(), ...NO_SCOPE_READS } });
    expect(errorOf(await callTool(outside.app, 'get_item', { ref: 'DOC-7' }))).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });

    const workspace = createTestMcp({ core: { ...refused, ...NO_SCOPE_READS } });
    expect(errorOf(await callTool(workspace.app, 'get_item', { ref: 'DOC-7' }))).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });

    const inside = createTestMcp({ core: { ...docCore(), ...withAuth(), ...NO_SCOPE_READS } });
    expect((await callTool(inside.app, 'get_item', { ref: 'DOC-7' })).isError).toBeUndefined();
  });

  it('[mcp:get-item-doc] a malformed doc ref is validation, the cursor does not apply to a doc and ref and id together are refused, without calling the core', async () => {
    const asked: string[] = [];
    const { app } = createTestMcp({ core: docCore({ getDoc: (_ctx, ref) => (asked.push(ref), Promise.resolve(docOutput())) }) });
    for (const args of [{ ref: 'DOC-0' }, { ref: 'DOC-07' }, { ref: 'doc-7' }, { ref: 'DOC-7', cursor: 'abc' }, { ref: 'DOC-7', id: TASK.id }]) {
      const result = await callTool(app, 'get_item', args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(errorOf(result).code).toBe('validation');
    }
    expect(asked).toEqual([]);
  });
});
