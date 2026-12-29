import { describe, expect, it } from 'vitest';
import {
  GetItemDocResult,
  GetItemToolOutput,
  GetTaskActivityToolOutput,
  LinkDocToolInput,
  LinkDocToolOutput,
  ListReferencesToolInput,
  ListReferencesToolOutput,
  MCP_REFERENCES_MAX,
  MCP_TOOL_NAMES,
  McpActivityDetail,
  McpReferences,
  REFERENCES_PAGE_DEFAULT,
  REFERENCES_PAGE_MAX,
  UnlinkDocToolInput,
  UnlinkDocToolOutput,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';
const DOC_ID = '019a0000-0000-7000-8000-000000001200';
const LINK_ID = '019a0000-0000-7000-8000-000000001300';
const TRACE_ID = 'a'.repeat(32);
const KEY = 'a-stable-key-0001';

const DOC = { kind: 'doc', id: DOC_ID, ref: 'DOC-1', title: 'Plan', location: { kind: 'space', id: ID } } as const;
const TASK = { kind: 'task', id: ID, ref: 'TASK-2', title: 'Review it', listId: ID, statusId: ID, statusGroup: 'active' } as const;
const reference = { item: DOC, origins: ['linked', 'mentions'], linkId: LINK_ID } as const;

describe('[contracts:mcp-doc-link-tools] link_doc, unlink_doc and list_references', () => {
  it('[contracts:mcp-doc-link-tools] the three tools close the list, in this order, without repeats (59 in all)', () => {
    expect(MCP_TOOL_NAMES.slice(-3)).toEqual(['link_doc', 'unlink_doc', 'list_references']);
    expect(MCP_TOOL_NAMES).toHaveLength(59);
    expect(new Set(MCP_TOOL_NAMES).size).toBe(MCP_TOOL_NAMES.length);
  });

  it('[contracts:mcp-doc-link-tools] link_doc takes the task and the doc by id or by ref, in the same field, and refuses the wrong kind', () => {
    for (const ref of ['TASK-1', ID]) {
      for (const doc of ['DOC-1', DOC_ID]) expect(LinkDocToolInput.parse({ ref, doc, idempotencyKey: KEY })).toEqual({ ref, doc, idempotencyKey: KEY });
    }
    expect(LinkDocToolInput.safeParse({ ref: 'DOC-1', doc: 'DOC-1', idempotencyKey: KEY }).success).toBe(false);
    expect(LinkDocToolInput.safeParse({ ref: 'TASK-1', doc: 'TASK-1', idempotencyKey: KEY }).success).toBe(false);
    expect(LinkDocToolInput.safeParse({ ref: 'TASK-0', doc: 'DOC-1', idempotencyKey: KEY }).success).toBe(false);
    expect(LinkDocToolInput.safeParse({ ref: 'TASK-1', doc: 'DOC-1' }).success).toBe(false);
    expect(LinkDocToolInput.safeParse({ ref: 'TASK-1', idempotencyKey: KEY }).success).toBe(false);
  });

  it('[contracts:mcp-doc-link-tools] link_doc answers with the task, the link and the doc, and replayed with the trace', () => {
    const output = { id: ID, ref: 'TASK-1', link: { id: LINK_ID, doc: DOC }, replayed: false, trace_id: TRACE_ID };
    expect(LinkDocToolOutput.parse(output)).toEqual(output);
    expect(LinkDocToolOutput.safeParse({ ...output, replayed: undefined }).success).toBe(false);
    expect(LinkDocToolOutput.safeParse({ ...output, link: { id: LINK_ID, doc: TASK } }).success).toBe(false);
    expect(LinkDocToolOutput.safeParse({ ...output, link: { id: LINK_ID } }).success).toBe(false);
  });

  it('[contracts:mcp-doc-link-tools] unlink_doc takes the task and the link id; its answer carries the link id', () => {
    expect(UnlinkDocToolInput.parse({ ref: 'TASK-1', linkId: LINK_ID, idempotencyKey: KEY })).toEqual({ ref: 'TASK-1', linkId: LINK_ID, idempotencyKey: KEY });
    expect(UnlinkDocToolInput.safeParse({ ref: 'DOC-1', linkId: LINK_ID, idempotencyKey: KEY }).success).toBe(false);
    expect(UnlinkDocToolInput.safeParse({ ref: 'TASK-1', linkId: 'x', idempotencyKey: KEY }).success).toBe(false);
    const output = { id: ID, ref: 'TASK-1', linkId: LINK_ID, replayed: true, trace_id: TRACE_ID };
    expect(UnlinkDocToolOutput.parse(output)).toEqual(output);
    expect(UnlinkDocToolOutput.safeParse({ ...output, linkId: undefined }).success).toBe(false);
  });

  it('[contracts:mcp-doc-link-tools] list_references takes a task or a doc by id or ref, the kind, the cursor and a limit from 1 to the page maximum', () => {
    for (const ref of ['TASK-1', 'DOC-1', ID]) expect(ListReferencesToolInput.parse({ ref })).toEqual({ ref, limit: REFERENCES_PAGE_DEFAULT });
    expect(ListReferencesToolInput.parse({ ref: 'DOC-1', kind: 'task', cursor: 'abc', limit: REFERENCES_PAGE_MAX })).toEqual({ ref: 'DOC-1', kind: 'task', cursor: 'abc', limit: REFERENCES_PAGE_MAX });
    for (const invalid of [{ ref: 'FILE-1' }, { ref: 'DOC-1', kind: 'file' }, { ref: 'DOC-1', limit: 0 }, { ref: 'DOC-1', limit: REFERENCES_PAGE_MAX + 1 }, { ref: 'DOC-1', cursor: '' }, {}]) {
      expect(ListReferencesToolInput.safeParse(invalid).success, JSON.stringify(invalid)).toBe(false);
    }
  });

  it('[contracts:mcp-doc-link-tools] list_references answers with the center, the page, the total and the cursor; the origins keep their order and the other end is a task or a doc', () => {
    const output = { itemId: ID, items: [reference, { item: TASK, origins: ['mentioned_by'], linkId: null }], total: 2, nextCursor: null, trace_id: TRACE_ID };
    expect(ListReferencesToolOutput.parse(output)).toEqual(output);
    expect(ListReferencesToolOutput.safeParse({ ...output, items: [{ ...reference, origins: ['mentions', 'linked'] }] }).success).toBe(false);
    expect(ListReferencesToolOutput.safeParse({ ...output, items: [{ ...reference, origins: [] }] }).success).toBe(false);
    expect(ListReferencesToolOutput.safeParse({ ...output, trace_id: undefined }).success).toBe(false);
    expect(ListReferencesToolOutput.safeParse({ ...output, items: Array.from({ length: REFERENCES_PAGE_MAX + 1 }, () => reference) }).success).toBe(false);
  });

  it('[contracts:mcp-doc-link-tools] get_item carries docs on the task and references on the doc, required, up to the ceiling', () => {
    expect(MCP_REFERENCES_MAX).toBe(20);
    expect(McpReferences.parse({ total: 25, items: [reference] })).toEqual({ total: 25, items: [reference] });
    expect(McpReferences.safeParse({ total: 25, items: Array.from({ length: MCP_REFERENCES_MAX + 1 }, () => reference) }).success).toBe(false);
    const task = {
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
      docs: { total: 1, items: [reference] },
      recurrence: null,
      reminders: [],
      attachments: [],
      nextCursor: null,
      trace_id: TRACE_ID,
    };
    expect(GetItemToolOutput.parse(task)).toEqual(task);
    expect(GetItemToolOutput.safeParse({ ...task, docs: undefined }).success).toBe(false);
    const doc = {
      doc: { id: DOC_ID, ref: 'DOC-1', title: 'Plan', location: { kind: 'space', id: ID }, createdAt: '2026-11-06T12:00:00.000Z', updatedAt: '2026-11-07T12:00:00.000Z', resource: 'app://doc/DOC-1', attachments: [], references: { total: 1, items: [{ item: TASK, origins: ['linked'], linkId: LINK_ID }] } },
      trace_id: TRACE_ID,
    };
    expect(GetItemDocResult.parse(doc)).toEqual(doc);
    expect(GetItemDocResult.safeParse({ ...doc, doc: { ...doc.doc, references: undefined } }).success).toBe(false);
  });

  it('[contracts:mcp-doc-link-tools] the history link detail names the other end as a task or a doc, or null', () => {
    for (const ref of ['TASK-4', 'DOC-4', null]) expect(McpActivityDetail.parse({ kind: 'link', relation: 'related', ref })).toEqual({ kind: 'link', relation: 'related', ref });
    for (const ref of ['FILE-4', 'DOC-0', 'doc-4']) expect(McpActivityDetail.safeParse({ kind: 'link', relation: 'related', ref }).success, ref).toBe(false);
    const entry = { at: '2026-11-06T12:00:00.000Z', actor: { id: ID, kind: 'agent', name: 'Claude' }, operation: 'add_link', changes: [], detail: { kind: 'link', relation: 'related', ref: 'DOC-4' }, truncated: false, sessionId: null };
    expect(GetTaskActivityToolOutput.parse({ items: [entry], nextCursor: null, trace_id: TRACE_ID }).items[0]?.detail).toEqual({ kind: 'link', relation: 'related', ref: 'DOC-4' });
  });
});
