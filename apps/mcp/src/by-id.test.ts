import {
  AgentAttachFileResponse,
  AgentDetachFileResponse,
  AttachmentId,
  AppendToDocResponse,
  AttachmentTargetRef,
  notFound,
  RecordImportNoteResponse,
  forbidden,
  TaskOutput,
  type AgentUploadTicket,
} from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AGENT_ACTOR_ID, DOC_ID, docOutput, MCP_TOKEN_ID, resolvingRefs, TASK, WORKSPACE_ID } from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, T0 } from '../test-kit/harness.ts';

const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };
const OTHER_TASK_ID = '019a0000-0000-7000-8000-000000002002';
const FILE_ID = '019a0000-0000-7000-8000-000000008001';
const ATT_ID = AttachmentId.parse('019a0000-0000-7000-8000-000000008002');
const LINK_ID = '019a0000-0000-7000-8000-000000008003';
const IMPORT_ID = '019a0000-0000-7000-8000-000000007001';
const NOTE_ID = '019a0000-0000-7000-8000-000000007002';
const UNKNOWN_ID = '019a0000-0000-7000-8000-00000000ffff';

const refuse = (error: DomainFailure) => () => Promise.reject(error);
const taskTwo = TaskOutput.parse({ ...TASK, id: OTHER_TASK_ID, ref: 'TASK-2' });

describe('[mcp:reads-by-id] the reads take the id where they took the ref', () => {
  it('[mcp:reads-by-id] list_comments and get_task_activity give the id to the core read of the task, as it came', async () => {
    const asked: string[] = [];
    const getTask: Core['getTask'] = (_ctx, locator) => {
      asked.push(locator);
      return Promise.resolve(TASK);
    };
    const { app } = createTestMcp({
      core: {
        getTask,
        listComments: () => Promise.resolve({ items: [], nextCursor: null }),
        listTaskActivity: () => Promise.resolve({ items: [], nextCursor: null }),
      },
    });

    const comments = await callTool(app, 'list_comments', { ref: TASK.id });
    const history = await callTool(app, 'get_task_activity', { ref: TASK.id });

    expect(comments.isError).toBeUndefined();
    expect(history.isError).toBeUndefined();
    expect(asked).toEqual([TASK.id, TASK.id]);
    const malformed = await callTool(app, 'list_comments', { ref: 'DOC-7' });
    expect(errorOf(malformed)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'ref'] }] } });
    expect(asked).toHaveLength(2);
  });

  it('[mcp:reads-by-id] get_context gives the id to the core expansion, as it came', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        expandContext: (_ctx, input) => {
          calls.push(input);
          return Promise.resolve({
            center: { id: TASK.id, ref: 'TASK-1', kind: 'task', title: 'Center', excerpt: '', statusGroup: 'active' },
            neighbors: [],
            omitted: 0,
          });
        },
      },
    });

    const result = await callTool(app, 'get_context', { ref: TASK.id });

    expect(result.isError).toBeUndefined();
    expect(calls).toEqual([{ ref: TASK.id, depth: 1, limit: 10, relations: ['blocks', 'blocked_by', 'related', 'mentions', 'mentioned_by'] }]);
    expect(errorOf(await callTool(app, 'get_context', { ref: 'FILE-1' })).code).toBe('validation');
  });

  const taskCore = (overrides: Partial<Core> = {}): Partial<Core> => ({
    getTask: () => Promise.resolve(TASK),
    listSubtasks: () => Promise.resolve({ items: [] }),
    listTaskTags: () => Promise.resolve({ items: [] }),
    ...overrides,
  });

  it('[mcp:reads-by-id] get_item with the id of a task reads the task, in ref and in id, and does not read a doc', async () => {
    const getDoc = vi.fn(() => Promise.reject(new Error('a task is not read as a doc')));
    const { app } = createTestMcp({ core: taskCore({ getDoc }) });

    for (const args of [{ ref: TASK.id }, { id: TASK.id }]) {
      const result = await callTool(app, 'get_item', args);
      expect(result.isError, JSON.stringify(args)).toBeUndefined();
      expect(result.structuredContent).toMatchObject({ item: { id: TASK.id, ref: 'TASK-1' } });
    }
    expect(getDoc).not.toHaveBeenCalled();
  });

  it('[mcp:reads-by-id] get_item with the id of a doc reads the doc after the not_found of the task, in ref and in id', async () => {
    const order: string[] = [];
    const { app } = createTestMcp({
      core: taskCore({
        getTask: (_ctx, locator) => (order.push(`task:${locator}`), Promise.reject(new DomainFailure(notFound('task')))),
        getDoc: (_ctx, locator) => (order.push(`doc:${locator}`), Promise.resolve(docOutput())),
        listItemAttachments: () => Promise.resolve({ items: [] }),
      }),
    });

    for (const args of [{ ref: DOC_ID }, { id: DOC_ID }]) {
      const result = await callTool(app, 'get_item', args);
      expect(result.isError, JSON.stringify(args)).toBeUndefined();
      expect(result.structuredContent).toMatchObject({ doc: { id: DOC_ID, ref: 'DOC-7', resource: 'app://doc/DOC-7' } });
    }
    expect(order).toEqual([`task:${DOC_ID}`, `doc:${DOC_ID}`, `task:${DOC_ID}`, `doc:${DOC_ID}`]);
  });

  it('[mcp:reads-by-id] an id that is neither a task nor a doc is the not_found of a task, never of a doc', async () => {
    const { app } = createTestMcp({
      core: taskCore({
        getTask: refuse(new DomainFailure(notFound('task'))),
        getDoc: refuse(new DomainFailure(notFound('doc'))),
      }),
    });

    const result = await callTool(app, 'get_item', { ref: UNKNOWN_ID });

    expect(errorOf(result)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
  });

  it('[mcp:reads-by-id] the id of a doc with a cursor is validation at cursor (decided after the read), and the ref and the id together are still refused', async () => {
    const { app } = createTestMcp({
      core: taskCore({
        getTask: refuse(new DomainFailure(notFound('task'))),
        getDoc: () => Promise.resolve(docOutput()),
        listItemAttachments: () => Promise.resolve({ items: [] }),
      }),
    });

    const withCursor = await callTool(app, 'get_item', { ref: DOC_ID, cursor: 'abc' });
    expect(errorOf(withCursor)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'cursor'] }] } });
    const both = await callTool(app, 'get_item', { ref: TASK.id, id: TASK.id });
    expect(errorOf(both)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'ref'] }] } });
    const missing = createTestMcp({ core: taskCore({ getTask: refuse(new DomainFailure(notFound('task'))), getDoc: refuse(new DomainFailure(notFound('doc'))) }) });
    expect(errorOf(await callTool(missing.app, 'get_item', { ref: UNKNOWN_ID, cursor: 'abc' }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
  });

  it('[mcp:reads-by-id] a refusal that is not a not_found is not hidden: the task read and the doc read keep their own', async () => {
    const forbiddenTask = createTestMcp({ core: taskCore({ getTask: refuse(new DomainFailure(forbidden())), getDoc: () => Promise.reject(new Error('not reached')) }) });
    expect(errorOf(await callTool(forbiddenTask.app, 'get_item', { ref: TASK.id })).code).toBe('forbidden');

    const forbiddenDoc = createTestMcp({ core: taskCore({ getTask: refuse(new DomainFailure(notFound('task'))), getDoc: refuse(new DomainFailure(forbidden())) }) });
    expect(errorOf(await callTool(forbiddenDoc.app, 'get_item', { ref: DOC_ID })).code).toBe('forbidden');

    const other = createTestMcp({ core: taskCore({ getTask: refuse(new DomainFailure(notFound('list'))) }) });
    expect(errorOf(await callTool(other.app, 'get_item', { ref: TASK.id }))).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
  });
});

const OWNER_TASK = AttachmentTargetRef.parse('TASK-1');
const ATTACHMENT = {
  id: ATT_ID,
  file: { id: FILE_ID, ref: 'FILE-1', name: 'proposal.pdf', mimeType: 'application/pdf', sizeBytes: 1024 },
  author: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Agent' },
  createdAt: '2026-11-06T12:00:00.000Z',
} as const;

const noResolve: Partial<Core> = { resolveTaskRefs: () => Promise.reject(new Error('nothing is read before the write')) };

describe('[mcp:writes-by-id] the writes take the id where they took the ref', () => {
  const TASK_WRITES = [
    {
      tool: 'set_task_tags',
      method: 'agentSetTaskTags',
      args: { ref: TASK.id, expectedRevision: 3, add: ['a'], idempotencyKey: 'i-1' },
      sent: { expectedRevision: 3, add: ['a'] },
      response: { id: TASK.id, ref: 'TASK-1', revision: 4, tags: [{ id: FILE_ID, name: 'a', color: 'gray' }] },
      resolved: [TASK.id],
    },
    {
      tool: 'set_task_fields',
      method: 'agentSetTaskFields',
      args: { ref: TASK.id, expectedRevision: 3, values: [{ fieldId: FILE_ID, value: 'x' }], idempotencyKey: 'i-2' },
      sent: { expectedRevision: 3, values: [{ fieldId: FILE_ID, value: 'x' }] },
      response: { id: TASK.id, ref: 'TASK-1', revision: 4, fields: { [FILE_ID]: 'x' } },
      resolved: [TASK.id],
    },
    {
      tool: 'update_checklist',
      method: 'agentUpdateChecklist',
      args: { ref: TASK.id, expectedRevision: 3, ops: [{ op: 'create_checklist', name: 'List' }], idempotencyKey: 'i-3' },
      sent: { expectedRevision: 3, ops: [{ op: 'create_checklist', name: 'List' }] },
      response: { id: TASK.id, ref: 'TASK-1', revision: 4, results: [{ op: 'create_checklist', checklistId: FILE_ID, itemId: null, changed: true }] },
      resolved: [TASK.id],
    },
    {
      tool: 'set_task_parent',
      method: 'agentSetTaskParent',
      args: { ref: TASK.id, expectedRevision: 3, parentRef: OTHER_TASK_ID, idempotencyKey: 'i-4' },
      sent: { expectedRevision: 3, parentTaskId: OTHER_TASK_ID },
      response: { id: TASK.id, ref: 'TASK-1', revision: 4, parentTaskId: OTHER_TASK_ID, parentRef: 'TASK-2' },
      resolved: [TASK.id, OTHER_TASK_ID],
    },
    {
      tool: 'link_tasks',
      method: 'agentLinkTasks',
      args: { ref: TASK.id, otherRef: OTHER_TASK_ID, kind: 'blocks', idempotencyKey: 'i-5' },
      sent: { otherTaskId: OTHER_TASK_ID, kind: 'blocks' },
      response: {
        id: TASK.id,
        ref: 'TASK-1',
        link: { id: LINK_ID, relation: 'blocks', task: { id: OTHER_TASK_ID, ref: 'TASK-2', title: 'Other', listId: TASK.listId, statusId: TASK.statusId, statusGroup: 'active' } },
      },
      resolved: [TASK.id, OTHER_TASK_ID],
    },
    {
      tool: 'unlink_tasks',
      method: 'agentUnlinkTasks',
      args: { ref: TASK.id, linkId: LINK_ID, idempotencyKey: 'i-6' },
      sent: { linkId: LINK_ID },
      response: { id: TASK.id, ref: 'TASK-1', linkId: LINK_ID },
      resolved: [TASK.id],
    },
    {
      tool: 'set_task_recurrence',
      method: 'agentSetTaskRecurrence',
      args: { ref: TASK.id, recurrence: { rule: { kind: 'daily' }, from: 'due' }, idempotencyKey: 'i-7' },
      sent: { recurrence: { rule: { kind: 'daily' }, from: 'due' } },
      response: { id: TASK.id, ref: 'TASK-1', recurrence: { rule: { kind: 'daily' }, from: 'due' } },
      resolved: [TASK.id],
    },
    {
      tool: 'add_reminder',
      method: 'agentAddReminder',
      args: { ref: TASK.id, trigger: { kind: 'at', at: '2026-11-30T12:00:00.000Z' }, idempotencyKey: 'i-8' },
      sent: { trigger: { kind: 'at', at: '2026-11-30T12:00:00.000Z' } },
      response: { id: TASK.id, ref: 'TASK-1', reminder: { id: LINK_ID, trigger: { kind: 'at', at: '2026-11-30T12:00:00.000Z' }, fireAt: '2026-11-30T12:00:00.000Z', state: 'scheduled' } },
      resolved: [TASK.id],
    },
    {
      tool: 'remove_reminder',
      method: 'agentRemoveReminder',
      args: { ref: TASK.id, reminderId: LINK_ID, idempotencyKey: 'i-9' },
      sent: { reminderId: LINK_ID },
      response: { id: TASK.id, ref: 'TASK-1', reminderId: LINK_ID },
      resolved: [TASK.id],
    },
  ] as const;

  it.each(TASK_WRITES)('[mcp:writes-by-id] $tool with the id goes through resolveTaskRefs with the id, as it does with the ref, and the core gets the ids', async (write) => {
    const resolveCalls: (readonly string[])[] = [];
    const coreCalls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        resolveTaskRefs: resolvingRefs([TASK, taskTwo], resolveCalls),
        [write.method]: (...args: unknown[]) => (coreCalls.push(args), Promise.resolve({ response: write.response, replayed: false })),
      },
    });

    const result = await callTool(app, write.tool, write.args);

    expect(result.isError, JSON.stringify(result.structuredContent)).toBeUndefined();
    expect(resolveCalls).toEqual([write.resolved]);
    expect(coreCalls).toEqual([[expect.objectContaining(sessionless), TASK.id, write.sent, write.args.idempotencyKey, T0]]);
  });

  it('[mcp:writes-by-id] an id that no task has is the not_found of the task, and a ref of another type is validation, before the core is called', async () => {
    const coreCalls: unknown[] = [];
    const { app } = createTestMcp({
      core: { resolveTaskRefs: resolvingRefs([TASK]), agentSetTaskTags: (...args: unknown[]) => (coreCalls.push(args), Promise.reject(new Error('not reached'))) },
    });

    const unknown = await callTool(app, 'set_task_tags', { ref: UNKNOWN_ID, expectedRevision: 1, add: ['a'], idempotencyKey: 'i-x' });
    expect(errorOf(unknown)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    for (const ref of ['DOC-7', 'FILE-1', '']) {
      const refused = await callTool(app, 'set_task_tags', { ref, expectedRevision: 1, add: ['a'], idempotencyKey: 'i-y' });
      expect(errorOf(refused)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'ref'] }] } });
    }
    expect(coreCalls).toEqual([]);
  });

  const LIFECYCLE = [
    ['archive_doc', 'agentArchiveDoc', 'archived'],
    ['delete_doc', 'agentDeleteDoc', 'trash'],
    ['restore_doc', 'agentRestoreDoc', 'active'],
    ['restore_doc_from_trash', 'agentRestoreDocFromTrash', 'archived'],
  ] as const;

  it.each(LIFECYCLE)('[mcp:writes-by-id] %s gives the core the id of the doc as it came, reading nothing before', async (tool, method, state) => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: { ...noResolve, [method]: (...args: unknown[]) => (calls.push(args), Promise.resolve({ response: { id: DOC_ID, ref: 'DOC-7', revision: 3, state }, replayed: false })) },
    });

    const result = await callTool(app, tool, { ref: DOC_ID, idempotencyKey: 'd-1' });

    expect(result.isError).toBeUndefined();
    expect(calls).toEqual([[expect.objectContaining(sessionless), DOC_ID, 'd-1', T0]]);
    expect(result.structuredContent).toMatchObject({ id: DOC_ID, ref: 'DOC-7', state });
    for (const ref of ['TASK-1', 'FILE-1', 'DOC-0']) {
      expect(errorOf(await callTool(app, tool, { ref, idempotencyKey: 'd-2' })).code).toBe('validation');
    }
    expect(calls).toHaveLength(1);
  });

  it('[mcp:writes-by-id] attach_file, detach_file, upload_attachment and begin_upload hand the core the id of the item and of the file as they came', async () => {
    const attachResponse = AgentAttachFileResponse.parse({ ownerId: TASK.id, ownerRef: OWNER_TASK, attachment: ATTACHMENT });
    const detachResponse = AgentDetachFileResponse.parse({ ownerId: DOC_ID, ownerRef: 'DOC-7', attachmentId: ATT_ID });
    const ticket: AgentUploadTicket = { ticket: 'Tk3_upload-ticket-for-tests-0123456789abcd', expiresAt: '2026-11-06T12:05:00.000Z', ownerId: DOC_ID, ownerRef: AttachmentTargetRef.parse('DOC-7'), name: 'r.pdf', contentType: null };
    const agentAttachFile = vi.fn(() => Promise.resolve({ response: attachResponse, replayed: false }));
    const agentDetachFile = vi.fn(() => Promise.resolve({ response: detachResponse, replayed: false }));
    const agentUploadAttachment = vi.fn(() => Promise.resolve({ response: attachResponse, replayed: false }));
    const agentBeginUpload = vi.fn(() => Promise.resolve(ticket));
    const { app } = createTestMcp({ core: { ...noResolve, agentAttachFile, agentDetachFile, agentUploadAttachment, agentBeginUpload } });

    const attached = await callTool(app, 'attach_file', { ref: TASK.id, fileRef: FILE_ID, idempotencyKey: 'a-1' });
    expect(attached.isError).toBeUndefined();
    expect(agentAttachFile).toHaveBeenCalledWith(expect.objectContaining(sessionless), { ref: TASK.id, fileRef: FILE_ID }, 'a-1', T0);
    const byRefs = await callTool(app, 'attach_file', { ref: 'DOC-7', fileRef: 'FILE-1', idempotencyKey: 'a-2' });
    expect(byRefs.isError).toBeUndefined();
    expect(agentAttachFile).toHaveBeenLastCalledWith(expect.anything(), { ref: 'DOC-7', fileRef: 'FILE-1' }, 'a-2', T0);

    const detached = await callTool(app, 'detach_file', { ref: DOC_ID, attachmentId: ATT_ID, idempotencyKey: 'a-3' });
    expect(detached.isError).toBeUndefined();
    expect(agentDetachFile).toHaveBeenCalledWith(expect.anything(), { ref: DOC_ID, attachmentId: ATT_ID }, 'a-3', T0);

    const uploaded = await callTool(app, 'upload_attachment', { ref: TASK.id, name: 'n.txt', contentText: 'oi', idempotencyKey: 'a-4' });
    expect(uploaded.isError).toBeUndefined();
    expect(agentUploadAttachment).toHaveBeenCalledWith(expect.anything(), { ref: TASK.id, name: 'n.txt', contentText: 'oi' }, 'a-4', T0);

    const begun = await callTool(app, 'begin_upload', { ref: DOC_ID, name: 'r.pdf' });
    expect(begun.isError).toBeUndefined();
    expect(agentBeginUpload).toHaveBeenCalledWith(expect.anything(), { ref: DOC_ID, name: 'r.pdf' }, T0);
    expect(begun.structuredContent).toMatchObject({ ownerRef: 'DOC-7' });

    for (const [tool, args] of [
      ['attach_file', { ref: TASK.id, fileRef: 'TASK-1', idempotencyKey: 'a-5' }],
      ['attach_file', { ref: 'FILE-1', fileRef: FILE_ID, idempotencyKey: 'a-6' }],
      ['detach_file', { ref: 'FILE-1', attachmentId: ATT_ID, idempotencyKey: 'a-7' }],
      ['begin_upload', { ref: 'LIST-1', name: 'r.pdf' }],
    ] as const) {
      const refused = await callTool(app, tool, args);
      expect(errorOf(refused).code, tool).toBe('validation');
    }
    expect(agentAttachFile).toHaveBeenCalledTimes(2);
    expect(agentBeginUpload).toHaveBeenCalledTimes(1);
  });

  it('[mcp:writes-by-id] record_import_note hands the core the id of the imported item as it came, in lower case, and refuses a ref of a file', async () => {
    const calls: unknown[] = [];
    const recorded = { response: RecordImportNoteResponse.parse({ noteId: NOTE_ID, status: 'imported', unresolvedKept: 0 }), replayed: false };
    const { app } = createTestMcp({ core: { ...noResolve, recordImportNote: (...args: unknown[]) => (calls.push(args), Promise.resolve(recorded)) } });
    const base = { importId: IMPORT_ID, path: 'Note.md', title: 'Note', kind: 'doc', status: 'imported', idempotencyKey: 'n-1' };

    const result = await callTool(app, 'record_import_note', { ...base, ref: DOC_ID });

    expect(result.isError).toBeUndefined();
    const [, input] = z.tuple([z.unknown(), z.record(z.string(), z.unknown())]).rest(z.unknown()).parse(calls[0]);
    expect(input).toMatchObject({ status: 'imported', kind: 'doc', ref: DOC_ID });
    expect(errorOf(await callTool(app, 'record_import_note', { ...base, ref: 'FILE-1' }))).toMatchObject({ code: 'validation' });
    expect(calls).toHaveLength(1);
  });

  it('[mcp:writes-by-id] the six doc fields that took the id or the ref in free text take the id or the ref in a pattern, and a malformed text is validation at doc', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        ...noResolve,
        appendToDoc: (...args: unknown[]) => (calls.push(args), Promise.resolve({ response: AppendToDocResponse.parse({ id: DOC_ID, ref: 'DOC-7', operationId: NOTE_ID, status: 'queued' }), replayed: false })),
      },
    });

    const byId = await callTool(app, 'append_to_doc', { doc: DOC_ID, contentMd: 'text', idempotencyKey: 'p-1' });
    expect(byId.isError).toBeUndefined();
    expect(calls).toHaveLength(1);
    for (const [tool, extra] of [
      ['append_to_doc', { contentMd: 'x', idempotencyKey: 'p-2' }],
      ['edit_doc', { contentMd: 'x', idempotencyKey: 'p-3' }],
      ['rename_doc', { title: 'x', idempotencyKey: 'p-4' }],
      ['move_doc', { location: { kind: 'space', id: DOC_ID }, idempotencyKey: 'p-5' }],
      ['list_doc_versions', {}],
      ['get_doc_version', { versionId: NOTE_ID }],
    ] as const) {
      for (const doc of ['not-a-doc', 'doc-7', 'DOC-0', 'TASK-1', '']) {
        const refused = await callTool(app, tool, { doc, ...extra });
        expect(errorOf(refused), `${tool} ${doc}`).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'doc'] }] } });
      }
    }
    expect(calls).toHaveLength(1);
  });
});
