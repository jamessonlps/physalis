import { GetContextToolOutput, GetSessionToolOutput, ListActorsToolOutput, ListDocsToolOutput, ListHierarchyToolOutput, ListTagsToolOutput, MCP_TOOL_NAMES, SearchToolOutput, type AgentRootInput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { buildWorld, createAgentActor, createField, grantAgentSession, insertFileRow, KEYWORD, openTestDb, sessionUsage, taskState, type AgentGrant, type TestDb, type World } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseFingerprint } from '../../../../test-kit/db-fingerprint.ts';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, recordingJobQueue, startApi, structured, jsonOf, type McpClient, type RunningApi, type ToolReply } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());
const key = () => `matrix-${randomUUID()}`;
const nowhere = randomUUID();

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let world: World;

interface Target {
  readonly id: string;
  readonly ref: string;
}

interface Side {
  readonly list: string;
  readonly space: string;
  readonly folder: string | null;
  readonly task: Target;
  readonly doc: Target;
  readonly plan: string;
}

let inside: Side;
let outside: Side;
let insideField: string;
let insideChild: Target;
let outsideFileRef: string;
let insideFileRef: string;
let rooted: AgentGrant;
let wide: AgentGrant;
let outsideArchivedDoc: Target;
let outsideTrashedDoc: Target;
let rootedImport: string;
let wideImport: string;
let wideInsidePlan: string;

async function newGrant(root: AgentRootInput): Promise<AgentGrant> {
  const agent = await createAgentActor(testDb.db, { workspaceId: world.fx.workspaceId, name: `Agent ${root.kind} ${randomUUID().slice(0, 6)}` });
  return grantAgentSession(testDb.db, { ctx: world.fx.ctx, agentActorId: agent.id, now: clock.now(), root });
}

async function docIn(location: { kind: 'space' | 'folder' | 'list'; id: string }, title: string): Promise<Target> {
  const doc = (await core.createDoc(world.fx.ctx, { title: `${title} ${KEYWORD}`, location, contentMd: `Text of ${title} ${KEYWORD}` }, key())).response;
  return { id: doc.id, ref: doc.ref };
}

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db, { jobQueue: recordingJobQueue() });
  api = await startApi(core, clock);
  world = await buildWorld(testDb);
  rooted = await newGrant({ kind: 'list', id: world.listInFolder });
  wide = await newGrant({ kind: 'workspace' });

  await core.createTaskLink(world.fx.ctx, world.tasks.inFolder.id, { relation: 'related', otherTaskId: world.tasks.inOtherSpace.id }, key());
  const planOf = async (grant: AgentGrant, taskId: string) => (await core.proposePlan(grant.ctx, { kind: 'archive', title: 'Plan of the matrix', taskIds: [taskId] }, key(), clock.now())).response.id;
  inside = {
    list: world.listInFolder,
    space: world.space,
    folder: world.folder,
    task: world.tasks.inFolder,
    doc: await docIn({ kind: 'list', id: world.listInFolder }, 'Inside doc'),
    plan: await planOf(rooted, world.tasks.inFolder.id),
  };
  outside = {
    list: world.listInOtherSpace,
    space: world.otherSpace,
    folder: (await core.createFolder(world.fx.ctx, { spaceId: world.otherSpace, name: `Folder from outside ${KEYWORD}` }, key())).response.id,
    task: world.tasks.inOtherSpace,
    doc: await docIn({ kind: 'space', id: world.otherSpace }, 'Outside doc'),
    plan: await planOf(wide, world.tasks.inOtherSpace.id),
  };
  wideInsidePlan = await planOf(wide, world.tasks.inFolder.id);
  outsideArchivedDoc = await docIn({ kind: 'space', id: world.otherSpace }, 'Doc archived from outside');
  await core.archiveDoc(world.fx.ctx, outsideArchivedDoc.id, key());
  outsideTrashedDoc = await docIn({ kind: 'space', id: world.otherSpace }, 'Outside doc in Trash');
  await core.deleteDoc(world.fx.ctx, outsideTrashedDoc.id, key());
  insideField = (await createField(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Field of the matrix', type: 'text', listIds: [world.listInFolder] })).field.id;
  const child = (await core.createTask(world.fx.ctx, { listId: world.listInFolder, title: 'Child of the matrix' }, key())).response;
  insideChild = { id: child.id, ref: child.ref };
  let fileSeq = 900;
  const nextFileRef = () => `FILE-${String(++fileSeq)}`;
  const seedAttachedFile = async (ownerItemId: string, _ownerItemType: 'task' | 'doc', title: string) => {
    const { item } = await insertFileRow(testDb.db, {
      workspaceId: world.fx.workspaceId,
      authorActorId: world.fx.actorId,
      title,
      ref: nextFileRef(),
      state: 'available',
      availableAt: new Date(),
      sizeBytes: 64,
      sha256: 'b'.repeat(64),
    });
    await core.addAttachment(world.fx.ctx, ownerItemId, { fileId: item.id }, key());
    return item.ref;
  };
  outsideFileRef = await seedAttachedFile(outside.task.id, 'task', 'outside.pdf');
  insideFileRef = await seedAttachedFile(inside.doc.id, 'doc', 'inside.pdf');
  rootedImport = (await core.beginImport(rooted.ctx, { vault: 'Vault of the root', total: 2 }, key(), clock.now())).response.importId;
  wideImport = (await core.beginImport(wide.ctx, { vault: 'Vault of the workspace', total: 2 }, key(), clock.now())).response.importId;
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
});

async function withClient<T>(token: string, fn: (mcp: McpClient) => Promise<T>): Promise<T> {
  const mcp = await connectClient(api.mcpUrl, token);
  try {
    return await fn(mcp);
  } finally {
    await mcp.close();
  }
}

const REMINDER_AT = { kind: 'at', at: '2099-01-01T00:00:00Z' } as const;

const freshInside = async (ins: Side) => (await core.createTask(world.fx.ctx, { listId: ins.list, title: 'Neighbor of the matrix' }, key())).response;

const freshInsideDoc = async (ins: Side) =>
  (await core.createDoc(world.fx.ctx, { title: 'Neighbor doc of the matrix', location: { kind: 'list', id: ins.list }, contentMd: 'Text.' }, key())).response;

const revisionOf = async (taskId: string) => (await taskState(testDb.db, world.fx.workspaceId, taskId)).revision;

function refusal(reply: ToolReply) {
  const { traceId, ...error } = errorOf(reply);
  expect(traceId).toMatch(/^[0-9a-f]{32}$/);
  return error;
}

function expectNothingOf(side: Side, reply: ToolReply, what: string) {
  const exposed = jsonOf(reply);
  for (const leak of [side.task.id, side.task.ref, side.doc.id, side.doc.ref, side.list, side.plan]) expect(exposed, what).not.toContain(leak);
}

interface Probe {
  readonly tool: string;
  readonly what: string;
  readonly outside: Record<string, unknown>;
  readonly expected: 'missing' | 'forbidden';
  readonly missing?: Record<string, unknown>;
  readonly inside: Record<string, unknown> | (() => Promise<Record<string, unknown>>) | null;
}

function probes(out: Side, ins: Side, importId: string, options: { readonly structureInside: boolean; readonly insideRevision: number; readonly insidePlan: string; readonly localOnly: boolean }): Probe[] {
  const createTask = (listId: string) => ({ listId, title: 'Task of the matrix', idempotencyKey: key() });
  const updateTask = (taskId: string, expectedRevision: number) => ({ taskId, expectedRevision, changes: { priority: 'high' }, idempotencyKey: key() });
  const insideContent = async (target: Target, extra: Record<string, unknown>) => content(target.ref, { expectedRevision: await revisionOf(target.id), ...extra });
  const content = (ref: string, extra: Record<string, unknown>) => ({ ref, expectedRevision: 1, idempotencyKey: key(), ...extra });
  const taskWrite = (ref: string, extra: Record<string, unknown>) => ({ ref, idempotencyKey: key(), ...extra });
  const comment = (taskId: string) => ({ taskId, bodyMd: 'Comment of the matrix', idempotencyKey: key() });
  const createDoc = (kind: string, id: string) => ({ title: 'Doc of the matrix', location: { kind, id }, contentMd: 'Text.', idempotencyKey: key() });
  const append = (doc: string) => ({ doc, contentMd: 'More text of the matrix', idempotencyKey: key() });
  const editDoc = (doc: string) => ({ doc, contentMd: `Edited by the matrix (${doc})`, idempotencyKey: key() });
  const plan = (taskId: string) => ({ kind: 'archive', title: 'Plan of the matrix', taskIds: [taskId], idempotencyKey: key() });
  const onTarget = (missing: Record<string, unknown>) => (options.localOnly ? { expected: 'forbidden' as const } : { expected: 'missing' as const, missing });
  const rename = (id: string) => ({ id, name: `Renamed by the matrix ${randomUUID().slice(0, 6)}`, idempotencyKey: key() });
  const renameDoc = (doc: string) => ({ doc, title: `Doc renamed by the matrix ${randomUUID().slice(0, 6)}`, idempotencyKey: key() });
  const lifecycle = (ref: string) => ({ ref, idempotencyKey: key() });
  const note = (location: Record<string, unknown>) => ({ importId, path: `Note ${randomUUID().slice(0, 6)}.md`, title: 'Note', kind: 'doc', status: 'failed', errorCode: 'other', location, idempotencyKey: key() });
  return [
    { tool: 'get_item', what: 'the task by ref', outside: { ref: out.task.ref }, expected: 'missing', missing: { ref: 'TASK-999999' }, inside: { ref: ins.task.ref } },
    { tool: 'get_item', what: 'the task by id', outside: { id: out.task.id }, expected: 'missing', missing: { id: nowhere }, inside: { id: ins.task.id } },
    { tool: 'get_item', what: 'the doc by ref', outside: { ref: out.doc.ref }, expected: 'missing', missing: { ref: 'DOC-999999' }, inside: { ref: ins.doc.ref } },
    { tool: 'list_tasks', what: 'the list', outside: { listId: out.list }, expected: 'missing', missing: { listId: nowhere }, inside: { listId: ins.list } },
    { tool: 'find_tasks', what: 'the list', outside: { listIds: [out.list] }, expected: 'missing', missing: { listIds: [nowhere] }, inside: { listIds: [ins.list] } },
    { tool: 'get_context', what: 'the task', outside: { ref: out.task.ref }, expected: 'missing', missing: { ref: 'TASK-999999' }, inside: { ref: ins.task.ref } },
    { tool: 'get_context', what: 'o doc', outside: { ref: out.doc.ref }, expected: 'missing', missing: { ref: 'DOC-999999' }, inside: { ref: ins.doc.ref } },
    { tool: 'list_doc_versions', what: 'o doc', outside: { doc: out.doc.ref }, expected: 'missing', missing: { doc: 'DOC-999999' }, inside: { doc: ins.doc.ref } },
    { tool: 'get_doc_version', what: 'o doc', outside: { doc: out.doc.ref, versionId: nowhere }, expected: 'missing', missing: { doc: 'DOC-999999', versionId: nowhere }, inside: null },
    { tool: 'get_list', what: 'the list', outside: { listId: out.list }, expected: 'missing', missing: { listId: nowhere }, inside: { listId: ins.list } },
    { tool: 'list_comments', what: 'the task', outside: { ref: out.task.ref }, expected: 'missing', missing: { ref: 'TASK-999999' }, inside: { ref: ins.task.ref } },
    { tool: 'get_task_activity', what: 'the task', outside: { ref: out.task.ref }, expected: 'missing', missing: { ref: 'TASK-999999' }, inside: { ref: ins.task.ref } },
    { tool: 'list_docs', what: 'the place (list)', outside: { location: { kind: 'list', id: out.list } }, expected: 'missing', missing: { location: { kind: 'list', id: nowhere } }, inside: { location: { kind: 'list', id: ins.list } } },
    { tool: 'get_plan', what: 'the plan', outside: { planId: out.plan }, expected: 'missing', missing: { planId: nowhere }, inside: { planId: options.insidePlan } },
    {
      tool: 'create_folder',
      what: 'in the space',
      outside: { spaceId: out.space, name: 'Folder of the matrix', idempotencyKey: key() },
      ...onTarget({ spaceId: nowhere, name: 'Folder of the matrix', idempotencyKey: key() }),
      inside: options.structureInside ? { spaceId: ins.space, name: 'Folder of the matrix', idempotencyKey: key() } : null,
    },
    {
      tool: 'create_list',
      what: 'in the space',
      outside: { spaceId: out.space, name: 'List of the matrix', idempotencyKey: key() },
      ...onTarget({ spaceId: nowhere, name: 'List of the matrix', idempotencyKey: key() }),
      inside: options.structureInside ? { spaceId: ins.space, name: 'List of the matrix', idempotencyKey: key() } : null,
    },
    { tool: 'create_task', what: 'in the list', outside: createTask(out.list), ...onTarget(createTask(nowhere)), inside: createTask(ins.list) },
    { tool: 'update_task', what: 'the task', outside: updateTask(out.task.id, 1), ...onTarget(updateTask(nowhere, 1)), inside: updateTask(ins.task.id, options.insideRevision) },
    { tool: 'update_task', what: 'the task by ref', outside: updateTask(out.task.ref, 1), ...onTarget(updateTask('TASK-999999', 1)), inside: null },
    { tool: 'set_task_tags', what: 'on the task', outside: content(out.task.ref, { add: ['Matrix'] }), ...onTarget(content('TASK-999999', { add: ['Matrix'] })), inside: () => insideContent(ins.task, { add: ['Matrix'] }) },
    {
      tool: 'set_task_fields',
      what: 'on the task',
      outside: content(out.task.ref, { values: [{ fieldId: nowhere, value: 'x' }] }),
      ...onTarget(content('TASK-999999', { values: [{ fieldId: nowhere, value: 'x' }] })),
      inside: () => insideContent(ins.task, { values: [{ fieldId: insideField, value: `matrix ${randomUUID().slice(0, 6)}` }] }),
    },
    {
      tool: 'update_checklist',
      what: 'on the task',
      outside: content(out.task.ref, { ops: [{ op: 'create_checklist', name: 'Matrix' }] }),
      ...onTarget(content('TASK-999999', { ops: [{ op: 'create_checklist', name: 'Matrix' }] })),
      inside: () => insideContent(ins.task, { ops: [{ op: 'create_checklist', name: 'Matrix' }] }),
    },
    { tool: 'set_task_parent', what: 'on the task', outside: content(out.task.ref, { parentRef: null }), ...onTarget(content('TASK-999999', { parentRef: null })), inside: () => insideContent(insideChild, { parentRef: ins.task.ref }) },
    {
      tool: 'set_task_parent',
      what: 'with the parent outside the root or in the space Local only',
      outside: content(insideChild.ref, { parentRef: out.task.ref }),
      expected: 'missing',
      missing: content(insideChild.ref, { parentRef: 'TASK-999999' }),
      inside: null,
    },
    {
      tool: 'link_tasks',
      what: 'on the task',
      outside: taskWrite(out.task.ref, { otherRef: ins.task.ref, kind: 'related' }),
      ...onTarget(taskWrite('TASK-999999', { otherRef: ins.task.ref, kind: 'related' })),
      inside: async () => taskWrite(ins.task.ref, { otherRef: (await freshInside(ins)).ref, kind: 'related' }),
    },
    {
      tool: 'link_tasks',
      what: 'with another outside the root or in the space Local only',
      outside: taskWrite(ins.task.ref, { otherRef: out.task.ref, kind: 'blocks' }),
      expected: 'missing',
      missing: taskWrite(ins.task.ref, { otherRef: 'TASK-999999', kind: 'blocks' }),
      inside: null,
    },
    {
      tool: 'unlink_tasks',
      what: 'on the task',
      outside: taskWrite(out.task.ref, { linkId: nowhere }),
      ...onTarget(taskWrite('TASK-999999', { linkId: nowhere })),
      inside: async () => {
        const other = await freshInside(ins);
        const link = (await core.createTaskLink(world.fx.ctx, ins.task.id, { relation: 'related', otherTaskId: other.id }, key())).response;
        return taskWrite(ins.task.ref, { linkId: link.id });
      },
    },
    {
      tool: 'set_task_recurrence',
      what: 'on the task',
      outside: taskWrite(out.task.ref, { recurrence: null }),
      ...onTarget(taskWrite('TASK-999999', { recurrence: null })),
      inside: taskWrite(ins.task.ref, { recurrence: { rule: { kind: 'daily' }, from: 'closed' } }),
    },
    {
      tool: 'add_reminder',
      what: 'on the task',
      outside: taskWrite(out.task.ref, { trigger: REMINDER_AT }),
      ...onTarget(taskWrite('TASK-999999', { trigger: REMINDER_AT })),
      inside: taskWrite(ins.task.ref, { trigger: REMINDER_AT }),
    },
    {
      tool: 'remove_reminder',
      what: 'on the task',
      outside: taskWrite(out.task.ref, { reminderId: nowhere }),
      ...onTarget(taskWrite('TASK-999999', { reminderId: nowhere })),
      inside: async () => {
        const reminder = (await core.createReminder(world.fx.ctx, ins.task.id, REMINDER_AT, key(), clock.now())).response;
        return taskWrite(ins.task.ref, { reminderId: reminder.id });
      },
    },
    {
      tool: 'link_doc',
      what: 'on the task',
      outside: taskWrite(out.task.ref, { doc: ins.doc.ref }),
      ...onTarget(taskWrite('TASK-999999', { doc: ins.doc.ref })),
      inside: async () => taskWrite(ins.task.ref, { doc: (await freshInsideDoc(ins)).ref }),
    },
    {
      tool: 'link_doc',
      what: 'with the doc outside the root or in the space Local only',
      outside: taskWrite(ins.task.ref, { doc: out.doc.ref }),
      expected: 'missing',
      missing: taskWrite(ins.task.ref, { doc: 'DOC-999999' }),
      inside: null,
    },
    {
      tool: 'unlink_doc',
      what: 'on the task',
      outside: taskWrite(out.task.ref, { linkId: nowhere }),
      ...onTarget(taskWrite('TASK-999999', { linkId: nowhere })),
      inside: async () => {
        const doc = await freshInsideDoc(ins);
        const link = (await core.createTaskDocLink(world.fx.ctx, ins.task.id, { docId: doc.id }, key())).response;
        return taskWrite(ins.task.ref, { linkId: link.id });
      },
    },
    { tool: 'list_references', what: 'the task', outside: { ref: out.task.ref }, expected: 'missing', missing: { ref: 'TASK-999999' }, inside: { ref: ins.task.ref } },
    { tool: 'list_references', what: 'o doc', outside: { ref: out.doc.ref }, expected: 'missing', missing: { ref: 'DOC-999999' }, inside: { ref: ins.doc.ref } },
    { tool: 'list_references', what: 'the doc by id', outside: { ref: out.doc.id }, expected: 'missing', missing: { ref: nowhere }, inside: { ref: ins.doc.id } },
    { tool: 'add_comment', what: 'on the task', outside: comment(out.task.id), expected: 'missing', missing: comment(nowhere), inside: comment(ins.task.id) },
    { tool: 'add_comment', what: 'on the task by ref', outside: comment(out.task.ref), expected: 'missing', missing: comment('TASK-999999'), inside: comment(ins.task.ref) },
    { tool: 'create_doc', what: 'in the space', outside: createDoc('space', out.space), ...onTarget(createDoc('space', nowhere)), inside: createDoc('list', ins.list) },
    { tool: 'append_to_doc', what: 'the doc by ref', outside: append(out.doc.ref), expected: 'missing', missing: append('DOC-999999'), inside: append(ins.doc.ref) },
    { tool: 'append_to_doc', what: 'the doc by id', outside: append(out.doc.id), expected: 'missing', missing: append(nowhere), inside: append(ins.doc.id) },
    { tool: 'edit_doc', what: 'the doc by ref', outside: editDoc(out.doc.ref), expected: 'missing', missing: editDoc('DOC-999999'), inside: editDoc(ins.doc.ref) },
    { tool: 'edit_doc', what: 'the doc by id', outside: editDoc(out.doc.id), expected: 'missing', missing: editDoc(nowhere), inside: editDoc(ins.doc.id) },
    { tool: 'propose_plan', what: 'about the task', outside: plan(out.task.id), ...onTarget(plan(nowhere)), inside: plan(ins.task.id) },
    { tool: 'propose_plan', what: 'about the task by ref', outside: plan(out.task.ref), ...onTarget(plan('TASK-999999')), inside: plan(ins.task.ref) },
    { tool: 'rename_space', what: 'the space', outside: rename(out.space), ...onTarget(rename(nowhere)), inside: options.structureInside ? rename(ins.space) : null },
    { tool: 'rename_folder', what: 'the folder', outside: rename(out.folder ?? nowhere), ...onTarget(rename(nowhere)), inside: options.structureInside && ins.folder !== null ? rename(ins.folder) : null },
    { tool: 'rename_list', what: 'the list', outside: rename(out.list), ...onTarget(rename(nowhere)), inside: rename(ins.list) },
    { tool: 'rename_doc', what: 'the doc by ref', outside: renameDoc(out.doc.ref), ...onTarget(renameDoc('DOC-999999')), inside: renameDoc(ins.doc.ref) },
    { tool: 'rename_doc', what: 'the doc by id', outside: renameDoc(out.doc.id), ...onTarget(renameDoc(nowhere)), inside: renameDoc(ins.doc.id) },
    {
      tool: 'move_folder',
      what: 'the folder',
      outside: { id: out.folder ?? nowhere, spaceId: out.space, parentFolderId: null, idempotencyKey: key() },
      ...onTarget({ id: nowhere, spaceId: out.space, parentFolderId: null, idempotencyKey: key() }),
      inside: options.structureInside && ins.folder !== null ? { id: ins.folder, spaceId: ins.space, parentFolderId: null, idempotencyKey: key() } : null,
    },
    {
      tool: 'move_list',
      what: 'the list',
      outside: { id: out.list, spaceId: ins.space, folderId: null, idempotencyKey: key() },
      ...onTarget({ id: nowhere, spaceId: ins.space, folderId: null, idempotencyKey: key() }),
      inside: options.structureInside ? { id: ins.list, spaceId: ins.space, folderId: ins.folder, idempotencyKey: key() } : null,
    },
    {
      tool: 'move_doc',
      what: 'the doc by ref',
      outside: { doc: out.doc.ref, location: { kind: 'list', id: ins.list }, idempotencyKey: key() },
      ...onTarget({ doc: 'DOC-999999', location: { kind: 'list', id: ins.list }, idempotencyKey: key() }),
      inside: { doc: ins.doc.ref, location: { kind: 'list', id: ins.list }, idempotencyKey: key() },
    },
    { tool: 'reorder_space', what: 'the space', outside: { id: out.space, idempotencyKey: key() }, ...onTarget({ id: nowhere, idempotencyKey: key() }), inside: options.structureInside ? { id: ins.space, idempotencyKey: key() } : null },
    { tool: 'archive_doc', what: 'the doc by ref', outside: lifecycle(out.doc.ref), ...onTarget(lifecycle('DOC-999999')), inside: async () => lifecycle((await docIn({ kind: 'list', id: ins.list }, 'Archivable')).ref) },
    { tool: 'delete_doc', what: 'the doc by ref', outside: lifecycle(out.doc.ref), ...onTarget(lifecycle('DOC-999999')), inside: async () => lifecycle((await docIn({ kind: 'list', id: ins.list }, 'Deletable')).ref) },
    {
      tool: 'restore_doc',
      what: 'the doc archived by ref',
      outside: lifecycle(outsideArchivedDoc.ref),
      ...onTarget(lifecycle('DOC-999999')),
      inside: async () => {
        const doc = await docIn({ kind: 'list', id: ins.list }, 'Archived from inside');
        await core.archiveDoc(world.fx.ctx, doc.id, key());
        return lifecycle(doc.ref);
      },
    },
    {
      tool: 'restore_doc_from_trash',
      what: 'the doc from Trash by ref',
      outside: lifecycle(outsideTrashedDoc.ref),
      ...onTarget(lifecycle('DOC-999999')),
      inside: async () => {
        const doc = await docIn({ kind: 'list', id: ins.list }, 'In Trash from inside');
        await core.deleteDoc(world.fx.ctx, doc.id, key());
        return lifecycle(doc.ref);
      },
    },
    {
      tool: 'attach_file',
      what: 'on the outside task',
      outside: { ref: out.task.ref, fileRef: insideFileRef, idempotencyKey: key() },
      ...onTarget({ ref: 'TASK-999999', fileRef: insideFileRef, idempotencyKey: key() }),
      inside: async () => {
        const { item } = await insertFileRow(testDb.db, { workspaceId: world.fx.workspaceId, authorActorId: world.fx.actorId, title: 'anexavel.pdf', ref: `FILE-${String(Math.floor(Math.random() * 100_000) + 1000)}`, state: 'available', availableAt: new Date(), sizeBytes: 16, sha256: 'c'.repeat(64) });
        await core.addAttachment(world.fx.ctx, ins.doc.id, { fileId: item.id }, key());
        return { ref: ins.task.ref, fileRef: item.ref, idempotencyKey: key() };
      },
    },
    {
      tool: 'attach_file',
      what: 'with the file only from outside',
      outside: { ref: ins.task.ref, fileRef: outsideFileRef, idempotencyKey: key() },
      expected: 'missing',
      missing: { ref: ins.task.ref, fileRef: 'FILE-999999', idempotencyKey: key() },
      inside: null,
    },
    {
      tool: 'detach_file',
      what: 'on the outside task',
      outside: { ref: out.task.ref, attachmentId: nowhere, idempotencyKey: key() },
      ...onTarget({ ref: 'TASK-999999', attachmentId: nowhere, idempotencyKey: key() }),
      inside: async () => {
        const { item } = await insertFileRow(testDb.db, { workspaceId: world.fx.workspaceId, authorActorId: world.fx.actorId, title: 'desanexavel.pdf', ref: `FILE-${String(Math.floor(Math.random() * 100_000) + 200_000)}`, state: 'available', availableAt: new Date(), sizeBytes: 16, sha256: 'd'.repeat(64) });
        const added = (await core.addAttachment(world.fx.ctx, ins.task.id, { fileId: item.id }, key())).response;
        return { ref: ins.task.ref, attachmentId: added.id, idempotencyKey: key() };
      },
    },
    {
      tool: 'upload_attachment',
      what: 'on the outside task',
      outside: { ref: out.task.ref, name: 'matrix.txt', contentText: 'oi', idempotencyKey: key() },
      ...onTarget({ ref: 'TASK-999999', name: 'matrix.txt', contentText: 'oi', idempotencyKey: key() }),
      inside: null,
    },
    {
      tool: 'begin_upload',
      what: 'on the outside task',
      outside: { ref: out.task.ref, name: 'matrix.txt' },
      ...onTarget({ ref: 'TASK-999999', name: 'matrix.txt' }),
      inside: null,
    },
    {
      tool: 'begin_download',
      what: 'with the file only from outside',
      outside: { fileRef: outsideFileRef },
      expected: 'missing',
      missing: { fileRef: 'FILE-999999' },
      inside: null,
    },
    {
      tool: 'read_attachment',
      what: 'with the file only from outside',
      outside: { fileRef: outsideFileRef },
      expected: 'missing',
      missing: { fileRef: 'FILE-999999' },
      inside: { fileRef: insideFileRef },
    },
    {
      tool: 'record_import_note',
      what: 'with the intended place',
      outside: note({ kind: 'space', id: out.space }),
      ...onTarget(note({ kind: 'space', id: nowhere })),
      inside: note({ kind: 'list', id: ins.list }),
    },
  ];
}

async function runProbes(mcp: McpClient, grant: AgentGrant, list: readonly Probe[], out: Side): Promise<Set<string>> {
  const checked = new Set<string>();
  const usage = await sessionUsage(testDb.db, grant.sessionId);
  const before = await databaseFingerprint(testDb.db.$client);
  for (const probe of list) {
    const what = `${probe.tool} ${probe.what}`;
    const reply = await mcp.call(probe.tool, probe.outside);
    const got = refusal(reply);
    if (probe.expected === 'missing') {
      expect(got.code, what).toBe('not_found');
      expect(got, what).toEqual(refusal(await mcp.call(probe.tool, probe.missing)));
    } else {
      expect(got.code, what).toBe('forbidden');
    }
    expectNothingOf(out, reply, what);
    checked.add(probe.tool);
  }
  expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);
  expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usage);
  for (const probe of list) {
    if (probe.inside === null) continue;
    const reply = await mcp.call(probe.tool, typeof probe.inside === 'function' ? await probe.inside() : probe.inside);
    expect(reply.isError, `${probe.tool} ${probe.what} inside: ${JSON.stringify(reply.structuredContent)}`).not.toBe(true);
  }
  return checked;
}

async function resourceFailure(mcp: McpClient, uri: string) {
  try {
    await mcp.readResource(uri);
  } catch (error) {
    if (error instanceof McpError) return { code: error.code, message: error.message, data: JSON.stringify(error.data).replace(/"traceId":"[0-9a-f]{32}"/, '"traceId":"?"') };
    throw error;
  }
  throw new Error('the read should have failed');
}

async function readsShowNothingOf(mcp: McpClient, out: Side, ins: Side) {
  const found = structured(await mcp.call('search', { q: KEYWORD, limit: 50 }), SearchToolOutput).items.map((item) => item.ref);
  expect(found).toContain(ins.task.ref);
  for (const ref of [out.task.ref, out.doc.ref]) expect(found).not.toContain(ref);
  for (const query of [out.task.ref, out.doc.ref, out.task.id]) expect(structured(await mcp.call('search', { q: query }), SearchToolOutput).items).toEqual([]);
  const context = await mcp.call('get_context', { ref: ins.task.ref, depth: 2 });
  structured(context, GetContextToolOutput);
  expectNothingOf(out, context, 'get_context of the task from inside');
}

async function navigationShowsNothingOf(mcp: McpClient, out: Side, ins: Side, checked: Set<string>) {
  const session = await mcp.call('get_session');
  expect(structured(session, GetSessionToolOutput).workspaceId).toBe(world.fx.workspaceId);
  expectNothingOf(out, session, 'get_session');

  const tree = await mcp.call('list_hierarchy');
  const ids = structured(tree, ListHierarchyToolOutput).items.map((node) => node.id);
  expect(ids, 'list_hierarchy from inside').toContain(ins.list);
  for (const hidden of [out.list, out.space]) expect(ids, 'list_hierarchy').not.toContain(hidden);
  expectNothingOf(out, tree, 'list_hierarchy');

  const docs = await mcp.call('list_docs');
  const refs = structured(docs, ListDocsToolOutput).items.map((doc) => doc.ref);
  expect(refs, 'list_docs from inside').toContain(ins.doc.ref);
  expect(refs, 'list_docs').not.toContain(out.doc.ref);
  expectNothingOf(out, docs, 'list_docs');

  for (const [tool, schema] of [['list_actors', ListActorsToolOutput], ['list_tags', ListTagsToolOutput]] as const) {
    const reply = await mcp.call(tool);
    structured(reply, schema);
    expectNothingOf(out, reply, tool);
    checked.add(tool);
  }
  for (const tool of ['get_session', 'list_hierarchy', 'list_docs']) checked.add(tool);
}

async function resourceRefuses(mcp: McpClient, out: Side, ins: Side) {
  const foreign = await resourceFailure(mcp, `app://doc/${out.doc.ref}`);
  expect(foreign).toEqual(await resourceFailure(mcp, 'app://doc/DOC-999999'));
  expect(foreign.code).toBe(-32002);
  expect((await mcp.readResource(`app://doc/${ins.doc.ref}`)).text).toContain('Inside doc');
}

describe('[mcp:token-root-all-tools] the token with a root on a list does not reach anything outside it', () => {
  it('[mcp:token-root-all-tools] each tool and the resource, with the target outside the root, give the refusal of a target that does not exist, without writing or debiting', async () => {
    await withClient(rooted.token, async (mcp) => {
      const checked = await runProbes(mcp, rooted, probes(outside, inside, rootedImport, { structureInside: false, insideRevision: await revisionOf(inside.task.id), insidePlan: inside.plan, localOnly: false }), outside);

      await readsShowNothingOf(mcp, outside, inside);
      checked.add('search');
      await navigationShowsNothingOf(mcp, outside, inside, checked);
      await resourceRefuses(mcp, outside, inside);

      const usage = await sessionUsage(testDb.db, rooted.sessionId);
      const before = await databaseFingerprint(testDb.db.$client);
      expect(refusal(await mcp.call('create_space', { name: 'Space of the matrix', idempotencyKey: key() })).code).toBe('forbidden');
      expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);
      expect(await sessionUsage(testDb.db, rooted.sessionId)).toEqual(usage);
      checked.add('create_space');

      const begun = await mcp.call('begin_import', { vault: 'Another vault', total: 1, idempotencyKey: key() });
      expect(begun.isError).not.toBe(true);
      const finished = await mcp.call('finish_import', { importId: rootedImport, idempotencyKey: key() });
      expect(finished.isError).not.toBe(true);
      expect(await sessionUsage(testDb.db, rooted.sessionId)).toEqual(usage);
      checked.add('begin_import');
      checked.add('finish_import');

      expect([...checked].sort()).toEqual([...MCP_TOOL_NAMES].sort());
    });
  });
});

describe('[mcp:local-only-all-tools] the local_only space stays out of the MCP in all tools', () => {
  it('[mcp:local-only-all-tools] each tool and the resource, with the target in the local_only space, give not_found on read and the refusal on write, without debit; search and context without anything from the space', async () => {
    await core.setSpaceAiPolicy(world.fx.ctx, outside.space, { aiPolicy: 'local_only' }, key());
    try {
      await withClient(wide.token, async (mcp) => {
        const checked = await runProbes(mcp, wide, probes(outside, inside, wideImport, { structureInside: true, insideRevision: await revisionOf(inside.task.id), insidePlan: wideInsidePlan, localOnly: true }), outside);

        await readsShowNothingOf(mcp, outside, inside);
        checked.add('search');
        await navigationShowsNothingOf(mcp, outside, inside, checked);
        await resourceRefuses(mcp, outside, inside);

        const usage = await sessionUsage(testDb.db, wide.sessionId);
        expect((await mcp.call('begin_import', { vault: 'Another vault', total: 1, idempotencyKey: key() })).isError).not.toBe(true);
        expect((await mcp.call('finish_import', { importId: wideImport, idempotencyKey: key() })).isError).not.toBe(true);
        expect(await sessionUsage(testDb.db, wide.sessionId)).toEqual(usage);
        const space = await mcp.call('create_space', { name: 'Brand new space of the matrix', idempotencyKey: key() });
        expect(space.isError).not.toBe(true);
        expectNothingOf(outside, space, 'create_space');
        for (const tool of ['create_space', 'begin_import', 'finish_import']) checked.add(tool);

        expect([...checked].sort()).toEqual([...MCP_TOOL_NAMES].sort());
      });
    } finally {
      await core.setSpaceAiPolicy(world.fx.ctx, outside.space, { aiPolicy: 'allowed' }, key());
    }
  });
});
