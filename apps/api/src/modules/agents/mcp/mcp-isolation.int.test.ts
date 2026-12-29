import { CreateSpaceToolOutput, GetSessionToolOutput, ListActorsToolOutput, ListDocsToolOutput, ListHierarchyToolOutput, ListTagsToolOutput, ListTasksToolOutput, MCP_TOOL_NAMES, SearchToolOutput, type AgentRootInput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import {
  createAgentActor,
  createCoreFixture,
  createFolder,
  createList,
  createTaskViaCore,
  grantAgentSession,
  insertFileRow,
  openTestDb,
  sessionUsage,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseFingerprint } from '../../../../test-kit/db-fingerprint.ts';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, recordingJobQueue, startApi, structured, jsonOf, type McpClient, type RunningApi, type ToolReply } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let mcp: McpClient;
let grant: AgentGrant;
let importInA: string;
let importInB: string;
let a: CoreFixture & { task: { id: string; ref: string } };
let b: CoreFixture & { folderId: string; secret: string; task: { id: string; ref: string }; refOnlyInB: string; doc: { id: string; ref: string }; docRefOnlyInB: string; fileRef: string; planId: string };

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db, { jobQueue: recordingJobQueue() });
  api = await startApi(core, clock);

  const fixtureA = await createCoreFixture(testDb.db, 'Workspace A');
  const taskA = await createTaskViaCore(testDb.db, { workspaceId: fixtureA.workspaceId, actorId: fixtureA.actorId, listId: fixtureA.listId, title: 'Task of A' });
  a = { ...fixtureA, task: { id: taskA.id, ref: taskA.ref } };

  const fixtureB = await createCoreFixture(testDb.db, 'Workspace B');
  const folder = await createFolder(testDb.db, { workspaceId: fixtureB.workspaceId, spaceId: fixtureB.spaceId, name: 'Folder of B' });
  const secret = `Secret${randomUUID().slice(0, 8)}`;
  const createInB = (title: string) => createTaskViaCore(testDb.db, { workspaceId: fixtureB.workspaceId, actorId: fixtureB.actorId, listId: fixtureB.listId, title });
  const firstB = await createInB(`${secret} first`);
  await createInB(`${secret} second`);
  const thirdB = await createInB(`${secret} third`);
  const docInB = async (title: string) => (await core.createDoc(fixtureB.ctx, { title: `${secret} ${title}`, location: { kind: 'space', id: fixtureB.spaceId }, contentMd: `${secret} text` }, randomUUID())).response;
  const firstDocB = await docInB('doc one');
  const secondDocB = await docInB('doc two');
  const fileB = await insertFileRow(testDb.db, { workspaceId: fixtureB.workspaceId, authorActorId: fixtureB.actorId, title: `${secret} attachment.pdf`, ref: 'FILE-901', state: 'available', availableAt: new Date(), sizeBytes: 32, sha256: 'e'.repeat(64) });
  await core.addAttachment(fixtureB.ctx, firstB.id, { fileId: fileB.item.id }, randomUUID());
  const agentB = await createAgentActor(testDb.db, { workspaceId: fixtureB.workspaceId, name: 'Agent of B' });
  const grantB = await grantAgentSession(testDb.db, { ctx: fixtureB.ctx, agentActorId: agentB.id, now: clock.now() });
  const planB = (await core.proposePlan(grantB.ctx, { kind: 'archive', title: `${secret} plan`, taskIds: [firstB.id] }, randomUUID(), clock.now())).response;
  b = {
    ...fixtureB,
    folderId: folder.id,
    secret,
    task: { id: firstB.id, ref: firstB.ref },
    refOnlyInB: thirdB.ref,
    doc: { id: firstDocB.id, ref: firstDocB.ref },
    docRefOnlyInB: secondDocB.ref,
    fileRef: fileB.item.ref,
    planId: planB.id,
  };

  const agent = await createAgentActor(testDb.db, { workspaceId: a.workspaceId, name: 'Agent of A' });
  grant = await grantAgentSession(testDb.db, { ctx: a.ctx, agentActorId: agent.id, now: clock.now() });
  importInA = (await core.beginImport(grant.ctx, { vault: 'Vault of A', total: 1 }, randomUUID(), clock.now())).response.importId;
  importInB = (await core.beginImport(grantB.ctx, { vault: 'Vault of B', total: 1 }, randomUUID(), clock.now())).response.importId;
  mcp = await connectClient(api.mcpUrl, grant.token);
});

afterAll(async () => {
  await mcp.close();
  await api.close();
  await testDb.dispose();
});

function refusal(reply: ToolReply) {
  const { traceId, ...error } = errorOf(reply);
  expect(traceId).toMatch(/^[0-9a-f]{32}$/);
  return error;
}

function expectNothingOfB(reply: ToolReply) {
  const exposed = jsonOf(reply);
  for (const leak of [b.secret, b.workspaceId, b.task.id, b.listId, b.spaceId, b.folderId, b.statusIds.notStarted, b.actorId]) expect(exposed).not.toContain(leak);
}

interface Probe {
  readonly tool: string;
  readonly what: string;
  readonly foreign: Record<string, unknown>;
  readonly missing: Record<string, unknown>;
}

function probes(): Probe[] {
  const key = () => `isolation-${randomUUID()}`;
  const nowhere = randomUUID();
  const createTask = (extra: Record<string, unknown>) => ({ listId: a.listId, title: 'Intrusion', idempotencyKey: key(), ...extra });
  const updateTask = (taskId: string, changes: Record<string, unknown>) => ({ taskId, expectedRevision: 1, changes, idempotencyKey: key() });
  const createDoc = (location: Record<string, unknown>) => ({ title: 'Intrusion', location, contentMd: 'Text.', idempotencyKey: key() });
  const appendToDoc = (doc: string) => ({ doc, contentMd: 'Intrusion', idempotencyKey: key() });
  const editDoc = (doc: string) => ({ doc, contentMd: 'Intrusion', idempotencyKey: key() });
  const proposePlan = (extra: Record<string, unknown>) => ({ kind: 'archive', title: 'Intrusion', taskIds: [a.task.id], idempotencyKey: key(), ...extra });
  const contentOf = (ref: string, extra: Record<string, unknown>) => ({ ref, expectedRevision: 1, idempotencyKey: key(), ...extra });
  const taskWrite = (ref: string, extra: Record<string, unknown>) => ({ ref, idempotencyKey: key(), ...extra });
  const renameOf = (id: string) => ({ id, name: 'Intrusion', idempotencyKey: key() });
  const renameDocOf = (doc: string) => ({ doc, title: 'Intrusion', idempotencyKey: key() });
  const recordNote = (importId: string, extra: Record<string, unknown>) => ({ importId, path: 'Note.md', title: 'Intrusion', kind: 'doc', idempotencyKey: key(), ...extra });
  return [
    { tool: 'get_item', what: 'by id', foreign: { id: b.task.id }, missing: { id: nowhere } },
    { tool: 'get_item', what: 'by the ref that only exists in B', foreign: { ref: b.refOnlyInB }, missing: { ref: 'TASK-999999' } },
    { tool: 'get_item', what: 'by the ref of a doc that only exists in B', foreign: { ref: b.docRefOnlyInB }, missing: { ref: 'DOC-999999' } },
    { tool: 'get_context', what: 'by the ref of a task that only exists in B', foreign: { ref: b.refOnlyInB }, missing: { ref: 'TASK-999999' } },
    { tool: 'get_context', what: 'by the ref of a doc that only exists in B', foreign: { ref: b.docRefOnlyInB }, missing: { ref: 'DOC-999999' } },
    { tool: 'list_doc_versions', what: 'by the ref of a doc that only exists in B', foreign: { doc: b.docRefOnlyInB }, missing: { doc: 'DOC-999999' } },
    { tool: 'get_doc_version', what: 'by the ref of a doc that only exists in B', foreign: { doc: b.docRefOnlyInB, versionId: nowhere }, missing: { doc: 'DOC-999999', versionId: nowhere } },
    { tool: 'list_tasks', what: 'the list', foreign: { listId: b.listId }, missing: { listId: nowhere } },
    { tool: 'find_tasks', what: 'the list', foreign: { listIds: [b.listId] }, missing: { listIds: [nowhere] } },
    { tool: 'create_folder', what: 'in the space', foreign: { spaceId: b.spaceId, name: 'Intrusion', idempotencyKey: key() }, missing: { spaceId: nowhere, name: 'Intrusion', idempotencyKey: key() } },
    { tool: 'create_list', what: 'in the space', foreign: { spaceId: b.spaceId, name: 'Intrusion', idempotencyKey: key() }, missing: { spaceId: nowhere, name: 'Intrusion', idempotencyKey: key() } },
    {
      tool: 'create_list',
      what: 'in the folder',
      foreign: { spaceId: a.spaceId, folderId: b.folderId, name: 'Intrusion', idempotencyKey: key() },
      missing: { spaceId: a.spaceId, folderId: nowhere, name: 'Intrusion', idempotencyKey: key() },
    },
    { tool: 'create_task', what: 'in the list', foreign: createTask({ listId: b.listId }), missing: createTask({ listId: nowhere }) },
    { tool: 'create_task', what: 'with the status', foreign: createTask({ statusId: b.statusIds.notStarted }), missing: createTask({ statusId: nowhere }) },
    { tool: 'create_task', what: 'as subtask', foreign: createTask({ parentTaskId: b.task.id }), missing: createTask({ parentTaskId: nowhere }) },
    { tool: 'create_task', what: 'with the assignee', foreign: createTask({ assigneeActorId: b.actorId }), missing: createTask({ assigneeActorId: nowhere }) },
    { tool: 'update_task', what: 'the task', foreign: updateTask(b.task.id, { title: 'Invaded' }), missing: updateTask(nowhere, { title: 'Invaded' }) },
    { tool: 'update_task', what: 'with the status', foreign: updateTask(a.task.id, { statusId: b.statusIds.active }), missing: updateTask(a.task.id, { statusId: nowhere }) },
    { tool: 'update_task', what: 'with the assignee', foreign: updateTask(a.task.id, { assigneeActorId: b.actorId }), missing: updateTask(a.task.id, { assigneeActorId: nowhere }) },
    { tool: 'create_doc', what: 'in the space', foreign: createDoc({ kind: 'space', id: b.spaceId }), missing: createDoc({ kind: 'space', id: nowhere }) },
    { tool: 'create_doc', what: 'in the folder', foreign: createDoc({ kind: 'folder', id: b.folderId }), missing: createDoc({ kind: 'folder', id: nowhere }) },
    { tool: 'create_doc', what: 'in the list', foreign: createDoc({ kind: 'list', id: b.listId }), missing: createDoc({ kind: 'list', id: nowhere }) },
    { tool: 'append_to_doc', what: 'by id', foreign: appendToDoc(b.doc.id), missing: appendToDoc(nowhere) },
    { tool: 'append_to_doc', what: 'by the ref that only exists in B', foreign: appendToDoc(b.docRefOnlyInB), missing: appendToDoc('DOC-999999') },
    { tool: 'edit_doc', what: 'by id', foreign: editDoc(b.doc.id), missing: editDoc(nowhere) },
    { tool: 'edit_doc', what: 'by the ref that only exists in B', foreign: editDoc(b.docRefOnlyInB), missing: editDoc('DOC-999999') },
    { tool: 'propose_plan', what: 'about the task', foreign: proposePlan({ taskIds: [b.task.id] }), missing: proposePlan({ taskIds: [nowhere] }) },
    {
      tool: 'propose_plan',
      what: 'to move to the list',
      foreign: proposePlan({ kind: 'move', toListId: b.listId }),
      missing: proposePlan({ kind: 'move', toListId: nowhere }),
    },
    { tool: 'set_task_tags', what: 'on the task by the ref that only exists in B', foreign: contentOf(b.refOnlyInB, { add: ['Intrusion'] }), missing: contentOf('TASK-999999', { add: ['Intrusion'] }) },
    { tool: 'set_task_fields', what: 'on the task by the ref that only exists in B', foreign: contentOf(b.refOnlyInB, { values: [{ fieldId: nowhere, value: 'x' }] }), missing: contentOf('TASK-999999', { values: [{ fieldId: nowhere, value: 'x' }] }) },
    { tool: 'update_checklist', what: 'on the task by the ref that only exists in B', foreign: contentOf(b.refOnlyInB, { ops: [{ op: 'create_checklist', name: 'Intrusion' }] }), missing: contentOf('TASK-999999', { ops: [{ op: 'create_checklist', name: 'Intrusion' }] }) },
    { tool: 'set_task_parent', what: 'on the task by the ref that only exists in B', foreign: contentOf(b.refOnlyInB, { parentRef: null }), missing: contentOf('TASK-999999', { parentRef: null }) },
    { tool: 'set_task_parent', what: 'with the parent by the ref that only exists in B', foreign: contentOf(a.task.ref, { parentRef: b.refOnlyInB }), missing: contentOf(a.task.ref, { parentRef: 'TASK-999999' }) },
    { tool: 'get_list', what: 'the list', foreign: { listId: b.listId }, missing: { listId: nowhere } },
    { tool: 'list_comments', what: 'the task by the ref that only exists in B', foreign: { ref: b.refOnlyInB }, missing: { ref: 'TASK-999999' } },
    { tool: 'get_task_activity', what: 'the task by the ref that only exists in B', foreign: { ref: b.refOnlyInB }, missing: { ref: 'TASK-999999' } },
    { tool: 'list_docs', what: 'the space of B', foreign: { location: { kind: 'space', id: b.spaceId } }, missing: { location: { kind: 'space', id: nowhere } } },
    { tool: 'list_docs', what: 'the folder of B', foreign: { location: { kind: 'folder', id: b.folderId } }, missing: { location: { kind: 'folder', id: nowhere } } },
    { tool: 'list_docs', what: 'the list of B', foreign: { location: { kind: 'list', id: b.listId } }, missing: { location: { kind: 'list', id: nowhere } } },
    { tool: 'link_tasks', what: 'on the task by the ref that only exists in B', foreign: taskWrite(b.refOnlyInB, { otherRef: a.task.ref, kind: 'related' }), missing: taskWrite('TASK-999999', { otherRef: a.task.ref, kind: 'related' }) },
    { tool: 'link_tasks', what: 'with another by the ref that only exists in B', foreign: taskWrite(a.task.ref, { otherRef: b.refOnlyInB, kind: 'blocks' }), missing: taskWrite(a.task.ref, { otherRef: 'TASK-999999', kind: 'blocks' }) },
    { tool: 'unlink_tasks', what: 'on the task by the ref that only exists in B', foreign: taskWrite(b.refOnlyInB, { linkId: nowhere }), missing: taskWrite('TASK-999999', { linkId: nowhere }) },
    { tool: 'link_doc', what: 'on the task by the ref that only exists in B', foreign: taskWrite(b.refOnlyInB, { doc: b.docRefOnlyInB }), missing: taskWrite('TASK-999999', { doc: 'DOC-999999' }) },
    { tool: 'link_doc', what: 'with the doc by the ref that only exists in B', foreign: taskWrite(a.task.ref, { doc: b.docRefOnlyInB }), missing: taskWrite(a.task.ref, { doc: 'DOC-999999' }) },
    { tool: 'link_doc', what: 'with the doc by id of B', foreign: taskWrite(a.task.ref, { doc: b.doc.id }), missing: taskWrite(a.task.ref, { doc: nowhere }) },
    { tool: 'unlink_doc', what: 'on the task by the ref that only exists in B', foreign: taskWrite(b.refOnlyInB, { linkId: nowhere }), missing: taskWrite('TASK-999999', { linkId: nowhere }) },
    { tool: 'list_references', what: 'the task by the ref that only exists in B', foreign: { ref: b.refOnlyInB }, missing: { ref: 'TASK-999999' } },
    { tool: 'list_references', what: 'the doc by the ref that only exists in B', foreign: { ref: b.docRefOnlyInB }, missing: { ref: 'DOC-999999' } },
    { tool: 'list_references', what: 'by id of a doc of B', foreign: { ref: b.doc.id }, missing: { ref: nowhere } },
    { tool: 'set_task_recurrence', what: 'on the task by the ref that only exists in B', foreign: taskWrite(b.refOnlyInB, { recurrence: null }), missing: taskWrite('TASK-999999', { recurrence: null }) },
    { tool: 'add_reminder', what: 'on the task by the ref that only exists in B', foreign: taskWrite(b.refOnlyInB, { trigger: { kind: 'at', at: '2099-01-01T00:00:00Z' } }), missing: taskWrite('TASK-999999', { trigger: { kind: 'at', at: '2099-01-01T00:00:00Z' } }) },
    { tool: 'remove_reminder', what: 'on the task by the ref that only exists in B', foreign: taskWrite(b.refOnlyInB, { reminderId: nowhere }), missing: taskWrite('TASK-999999', { reminderId: nowhere }) },
    { tool: 'rename_space', what: 'the space', foreign: renameOf(b.spaceId), missing: renameOf(nowhere) },
    { tool: 'rename_folder', what: 'the folder', foreign: renameOf(b.folderId), missing: renameOf(nowhere) },
    { tool: 'rename_list', what: 'the list', foreign: renameOf(b.listId), missing: renameOf(nowhere) },
    { tool: 'rename_doc', what: 'by id', foreign: renameDocOf(b.doc.id), missing: renameDocOf(nowhere) },
    { tool: 'rename_doc', what: 'by the ref that only exists in B', foreign: renameDocOf(b.docRefOnlyInB), missing: renameDocOf('DOC-999999') },
    { tool: 'archive_doc', what: 'by the ref that only exists in B', foreign: { ref: b.docRefOnlyInB, idempotencyKey: key() }, missing: { ref: 'DOC-999999', idempotencyKey: key() } },
    { tool: 'delete_doc', what: 'by the ref that only exists in B', foreign: { ref: b.docRefOnlyInB, idempotencyKey: key() }, missing: { ref: 'DOC-999999', idempotencyKey: key() } },
    { tool: 'restore_doc', what: 'by the ref that only exists in B', foreign: { ref: b.docRefOnlyInB, idempotencyKey: key() }, missing: { ref: 'DOC-999999', idempotencyKey: key() } },
    { tool: 'restore_doc_from_trash', what: 'by the ref that only exists in B', foreign: { ref: b.docRefOnlyInB, idempotencyKey: key() }, missing: { ref: 'DOC-999999', idempotencyKey: key() } },
    { tool: 'move_folder', what: 'the folder of B', foreign: { id: b.folderId, spaceId: a.spaceId, parentFolderId: null, idempotencyKey: key() }, missing: { id: nowhere, spaceId: a.spaceId, parentFolderId: null, idempotencyKey: key() } },
    { tool: 'move_list', what: 'the list of B', foreign: { id: b.listId, spaceId: a.spaceId, folderId: null, idempotencyKey: key() }, missing: { id: nowhere, spaceId: a.spaceId, folderId: null, idempotencyKey: key() } },
    { tool: 'move_list', what: 'to the space of B', foreign: { id: a.listId, spaceId: b.spaceId, folderId: null, idempotencyKey: key() }, missing: { id: a.listId, spaceId: nowhere, folderId: null, idempotencyKey: key() } },
    { tool: 'move_list', what: 'to the folder of B', foreign: { id: a.listId, spaceId: a.spaceId, folderId: b.folderId, idempotencyKey: key() }, missing: { id: a.listId, spaceId: a.spaceId, folderId: nowhere, idempotencyKey: key() } },
    { tool: 'move_doc', what: 'by the ref that only exists in B', foreign: { doc: b.docRefOnlyInB, location: { kind: 'space', id: a.spaceId }, idempotencyKey: key() }, missing: { doc: 'DOC-999999', location: { kind: 'space', id: a.spaceId }, idempotencyKey: key() } },
    { tool: 'reorder_space', what: 'the space of B', foreign: { id: b.spaceId, idempotencyKey: key() }, missing: { id: nowhere, idempotencyKey: key() } },
    { tool: 'list_docs', what: 'the Trash, in the space of B', foreign: { state: 'trash', location: { kind: 'space', id: b.spaceId } }, missing: { state: 'trash', location: { kind: 'space', id: nowhere } } },
    { tool: 'attach_file', what: 'on the task by the ref that only exists in B', foreign: taskWrite(b.refOnlyInB, { fileRef: 'FILE-999999' }), missing: taskWrite('TASK-999999', { fileRef: 'FILE-999999' }) },
    { tool: 'attach_file', what: 'with the file of B', foreign: taskWrite(a.task.ref, { fileRef: b.fileRef }), missing: taskWrite(a.task.ref, { fileRef: 'FILE-999999' }) },
    { tool: 'detach_file', what: 'on the task by the ref that only exists in B', foreign: taskWrite(b.refOnlyInB, { attachmentId: nowhere }), missing: taskWrite('TASK-999999', { attachmentId: nowhere }) },
    { tool: 'upload_attachment', what: 'on the task by the ref that only exists in B', foreign: taskWrite(b.refOnlyInB, { name: 'x.txt', contentText: 'Intrusion' }), missing: taskWrite('TASK-999999', { name: 'x.txt', contentText: 'Intrusion' }) },
    { tool: 'begin_upload', what: 'on the task by the ref that only exists in B', foreign: { ref: b.refOnlyInB, name: 'x.txt' }, missing: { ref: 'TASK-999999', name: 'x.txt' } },
    { tool: 'begin_download', what: 'with the file of B', foreign: { fileRef: b.fileRef }, missing: { fileRef: 'FILE-999999' } },
    { tool: 'read_attachment', what: 'with the file of B', foreign: { fileRef: b.fileRef }, missing: { fileRef: 'FILE-999999' } },
    { tool: 'get_plan', what: 'by id', foreign: { planId: b.planId }, missing: { planId: nowhere } },
    { tool: 'record_import_note', what: 'in the job of B', foreign: recordNote(importInB, { status: 'failed', errorCode: 'other' }), missing: recordNote(nowhere, { status: 'failed', errorCode: 'other' }) },
    { tool: 'record_import_note', what: 'with the ref of a doc that only exists in B', foreign: recordNote(importInA, { status: 'imported', ref: b.docRefOnlyInB }), missing: recordNote(importInA, { status: 'imported', ref: 'DOC-999999' }) },
    { tool: 'record_import_note', what: 'with the intended place in B', foreign: recordNote(importInA, { status: 'failed', errorCode: 'other', location: { kind: 'space', id: b.spaceId } }), missing: recordNote(importInA, { status: 'failed', errorCode: 'other', location: { kind: 'space', id: nowhere } }) },
    { tool: 'finish_import', what: 'the job of B', foreign: { importId: importInB, idempotencyKey: key() }, missing: { importId: nowhere, idempotencyKey: key() } },
    {
      tool: 'add_comment',
      what: 'on the task',
      foreign: { taskId: b.task.id, bodyMd: 'Intrusion', idempotencyKey: key() },
      missing: { taskId: nowhere, bodyMd: 'Intrusion', idempotencyKey: key() },
    },
  ];
}

describe('[mcp:workspace-isolation] the token of one workspace does not reach another', () => {
  it('[mcp:workspace-isolation] by id and by ref, reading and writing B give the same not_found as an item that does not exist, without writing anything or debiting the quota', async () => {
    const usage = await sessionUsage(testDb.db, grant.sessionId);
    const before = await databaseFingerprint(testDb.db.$client);
    const checked = new Set<string>();

    for (const probe of probes()) {
      const foreign = await mcp.call(probe.tool, probe.foreign);
      const missing = await mcp.call(probe.tool, probe.missing);

      expect(refusal(foreign), `${probe.tool} ${probe.what}`).toEqual(refusal(missing));
      expect(refusal(foreign).code, `${probe.tool} ${probe.what}`).toBe('not_found');
      expectNothingOfB(foreign);
      checked.add(probe.tool);
    }

    expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);
    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usage);
    const withoutId = ['search', 'create_space', 'begin_import', 'get_session', 'list_hierarchy', 'list_actors', 'list_tags'];
    expect([...checked].sort()).toEqual(MCP_TOOL_NAMES.filter((tool) => !withoutId.includes(tool)).sort());
  });

  it('[mcp:workspace-isolation] the session, the tree, the people, the tags and the docs of A’s token do not bring anything from B', async () => {
    await core.createTag(b.ctx, { name: `${b.secret}-tag`, color: 'red' }, randomUUID());
    const before = await databaseFingerprint(testDb.db.$client);

    const session = await mcp.call('get_session');
    const tree = await mcp.call('list_hierarchy');
    const actorsReply = await mcp.call('list_actors');
    const tagsReply = await mcp.call('list_tags');
    const docsReply = await mcp.call('list_docs', { limit: 100 });

    expect(structured(session, GetSessionToolOutput).workspaceId).toBe(a.workspaceId);
    expect(structured(tree, ListHierarchyToolOutput).items.map((node) => node.id)).toEqual(expect.arrayContaining([a.spaceId, a.listId]));
    expect(structured(actorsReply, ListActorsToolOutput).items.map((actor) => actor.id)).toContain(a.actorId);
    expect(structured(tagsReply, ListTagsToolOutput).items).toEqual([]);
    expect(structured(docsReply, ListDocsToolOutput).items).toEqual([]);
    for (const reply of [session, tree, actorsReply, tagsReply, docsReply]) expectNothingOfB(reply);
    for (const reply of [session, tree, actorsReply, tagsReply, docsReply]) {
      expect(jsonOf(reply)).not.toMatch(/Agent of B|doc one|doc two|-tag/);
    }
    expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);
  });

  it('[mcp:workspace-isolation] the search by title, ref or id of B finds nothing, like a search with no result', async () => {
    const before = await databaseFingerprint(testDb.db.$client);

    const replies = [
      await mcp.call('search', { q: b.secret }),
      await mcp.call('search', { q: b.refOnlyInB }),
      await mcp.call('search', { q: b.task.id }),
      await mcp.call('search', { q: 'TASK-999999' }),
    ];

    for (const reply of replies) {
      expect(structured(reply, SearchToolOutput).items).toEqual([]);
      expectNothingOfB(reply);
    }
    expect(structured(await mcp.call('search', { q: a.task.ref }), SearchToolOutput).items.map((item) => item.id)).toEqual([a.task.id]);
    expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);
  });

  it('[mcp:workspace-isolation] the app://doc/DOC-n resource of B gives the same not_found as a ref that does not exist, with nothing from B', async () => {
    const before = await databaseFingerprint(testDb.db.$client);
    const failureOf = async (uri: string) => {
      try {
        await mcp.readResource(uri);
      } catch (error) {
        if (error instanceof McpError) return { code: error.code, message: error.message, data: JSON.stringify(error.data).replace(/"traceId":"[0-9a-f]{32}"/, '"traceId":"?"') };
        throw error;
      }
      throw new Error('the read should have failed');
    };

    const foreign = [await failureOf(`app://doc/${b.doc.ref}`), await failureOf(`app://doc/${b.docRefOnlyInB}`)];
    const missing = await failureOf('app://doc/DOC-999999');

    for (const failure of foreign) {
      expect(failure).toEqual(missing);
      expect(failure.code).toBe(-32002);
      for (const leak of [b.secret, b.workspaceId, b.doc.id, b.spaceId]) expect(`${failure.message}${failure.data}`).not.toContain(leak);
    }
    expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);
  });

  it('[mcp:small-reads-isolation] A’s list_tasks with a list from B gives the not_found of a list that does not exist, without B’s statuses, and a space or folder root of A does not reach a list of B', async () => {
    const folderOfA = await createFolder(testDb.db, { workspaceId: a.workspaceId, spaceId: a.spaceId, name: 'Folder of A' });
    const listInFolderOfA = await createList(testDb.db, { workspaceId: a.workspaceId, spaceId: a.spaceId, folderId: folderOfA.id, name: 'Folder list of A' });
    const nowhere = randomUUID();
    const statusesOfA = [a.statusIds.notStarted, a.statusIds.active, a.statusIds.closed].sort();
    const statusesOfB = [b.statusIds.notStarted, b.statusIds.active, b.statusIds.closed];
    const withRoot = async (root: AgentRootInput) => {
      const agent = await createAgentActor(testDb.db, { workspaceId: a.workspaceId, name: `Agent of the root ${root.kind}` });
      const rooted = await grantAgentSession(testDb.db, { ctx: a.ctx, agentActorId: agent.id, now: clock.now(), root });
      return connectClient(api.mcpUrl, rooted.token);
    };
    const clients: [string, McpClient, string][] = [
      ['workspace', mcp, a.listId],
      ['space', await withRoot({ kind: 'space', id: a.spaceId }), a.listId],
      ['folder', await withRoot({ kind: 'folder', id: folderOfA.id }), listInFolderOfA.list.id],
    ];
    try {
      for (const [root, client, ownList] of clients) {
        const own = structured(await client.call('list_tasks', { listId: ownList }), ListTasksToolOutput);
        expect(own.statuses.length, root).toBe(3);
        for (const status of own.statuses) expect(statusesOfB, root).not.toContain(status.id);
        if (ownList === a.listId) expect(own.statuses.map((status) => status.id).sort(), root).toEqual(statusesOfA);

        const foreign = await client.call('list_tasks', { listId: b.listId });
        const missing = await client.call('list_tasks', { listId: nowhere });
        expect(refusal(foreign), root).toEqual(refusal(missing));
        expect(refusal(foreign).code, root).toBe('not_found');
        expect(foreign.isError, root).toBe(true);
        expectNothingOfB(foreign);
        for (const statusId of statusesOfB) expect(jsonOf(foreign), root).not.toContain(statusId);
      }
    } finally {
      for (const [, client] of clients.slice(1)) await client.close();
    }
  });

  it('[mcp:workspace-isolation] create_space, which takes no id, creates in A and nothing in B', async () => {
    const hierarchyOfB = await core.getHierarchy(b.ctx);

    const created = structured(await mcp.call('create_space', { name: 'Agent space of A', idempotencyKey: `isolation-${randomUUID()}` }), CreateSpaceToolOutput);

    expect((await core.getHierarchy(a.ctx)).spaces.map((space) => space.id)).toContain(created.id);
    expect(await core.getHierarchy(b.ctx)).toEqual(hierarchyOfB);
  });
});
