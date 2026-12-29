import {
  AddReminderToolOutput,
  ArchiveDocToolOutput,
  AttachFileToolOutput,
  BeginImportToolOutput,
  BeginUploadToolOutput,
  CreateDocToolOutput,
  DeleteDocToolOutput,
  DetachFileToolOutput,
  DocLocation,
  GetContextToolOutput,
  GetItemDocResult,
  GetItemToolOutput,
  GetTaskActivityToolOutput,
  LinkTasksToolOutput,
  ListCommentsToolOutput,
  RecordImportNoteToolOutput,
  RemoveReminderToolOutput,
  RestoreDocFromTrashToolOutput,
  RestoreDocToolOutput,
  SetTaskFieldsToolOutput,
  SetTaskParentToolOutput,
  SetTaskRecurrenceToolOutput,
  SetTaskTagsToolOutput,
  UnlinkTasksToolOutput,
  UpdateChecklistToolOutput,
  UploadAttachmentToolOutput,
  type TaskOutput,
} from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import {
  buildWorld,
  createField,
  createTaskViaCore,
  insertFileRow,
  newAgentGrant,
  openTestDb,
  sessionUsage,
  startTestS3,
  type RunningTestS3,
  type TestDb,
  type World,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, recordingJobQueue, startApi, structured, type McpClient, type RunningApi, type ToolReply } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());

let testDb: TestDb;
let s3: RunningTestS3;
let core: ApiCore;
let api: RunningApi;
let world: World;

beforeAll(async () => {
  [testDb, s3] = await Promise.all([openTestDb({ max: 20 }), startTestS3()]);
  const storage = { endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey, region: s3.region, retryDelaysMs: [100, 300] };
  core = createCore(testDb.db, { jobQueue: recordingJobQueue(), storage });
  api = await startApi(core, clock);
  world = await buildWorld(testDb);
}, 360_000);

afterAll(async () => {
  await api.close();
  await s3.stop();
  await testDb.dispose();
});

const key = () => randomUUID();
type Mode = 'id' | 'ref';
type Item = { readonly id: string; readonly ref: string };
const at = (item: Item, mode: Mode): string => (mode === 'id' ? item.id : item.ref);

interface Agent {
  readonly mcp: McpClient;
  readonly actorId: string;
  readonly sessionId: string;
}

async function asAgent<T>(fn: (agent: Agent) => Promise<T>, overrides: Parameters<typeof newAgentGrant>[2] = {}): Promise<T> {
  const { grant, agentActorId } = await newAgentGrant(testDb, world, { now: clock.now(), ...overrides });
  const mcp = await connectClient(api.mcpUrl, grant.token);
  try {
    return await fn({ mcp, actorId: agentActorId, sessionId: grant.sessionId });
  } finally {
    await mcp.close();
  }
}

const newTask = (title: string, listId = world.listDirect): Promise<TaskOutput> => createTaskViaCore(testDb.db, { ...world.fx.ctx, listId, title });
const newDoc = async (title: string, listId = world.listDirect) =>
  (await core.createDoc(world.fx.ctx, { title, location: DocLocation.parse({ kind: 'list', id: listId }), contentMd: 'Text.' }, key())).response;
async function newFile(agent: Agent, name = 'file.pdf'): Promise<Item> {
  const { item } = await insertFileRow(testDb.db, {
    workspaceId: world.fx.workspaceId,
    authorActorId: agent.actorId,
    title: name,
    ref: `FILE-${String(Math.floor(Math.random() * 900_000) + 100_000)}`,
    state: 'available',
    availableAt: new Date(),
    sizeBytes: 64,
    sha256: 'a'.repeat(64),
  });
  return item;
}

const write = async <S extends z.ZodType>(agent: Agent, name: string, args: Record<string, unknown>, schema: S): Promise<z.output<S>> =>
  structured(await agent.mcp.call(name, { ...args, idempotencyKey: key() }), schema);
const read = async <S extends z.ZodType>(agent: Agent, name: string, args: Record<string, unknown>, schema: S): Promise<z.output<S>> => structured(await agent.mcp.call(name, args), schema);

function shapeOf(reply: ToolReply) {
  const { code, message, details } = errorOf(reply);
  return { code, message, details };
}

const attachmentNames = async (owner: Item) => (await core.listItemAttachments(world.fx.ctx, owner.id)).items.map((entry) => entry.file.name);

interface Case {
  readonly tool: string;
  readonly run: (agent: Agent, mode: Mode) => Promise<unknown>;
  readonly leaves: unknown;
}

const RECURRENCE = { rule: { kind: 'daily' }, from: 'due' } as const;
const AT = { kind: 'at', at: new Date(Date.now() + 30 * 86_400_000).toISOString() } as const;

const CASES: readonly Case[] = [
  {
    tool: 'list_comments',
    leaves: ['First', 'Second'],
    run: async (agent, mode) => {
      const task = await newTask('Commented');
      for (const bodyMd of ['First', 'Second']) await core.addComment(world.fx.ctx, task.id, { bodyMd }, key());
      return (await read(agent, 'list_comments', { ref: at(task, mode) }, ListCommentsToolOutput)).items.map((comment) => comment.bodyMd);
    },
  },
  {
    tool: 'get_task_activity',
    leaves: ['create_task'],
    run: async (agent, mode) => {
      const task = await newTask('With history');
      return (await read(agent, 'get_task_activity', { ref: at(task, mode) }, GetTaskActivityToolOutput)).items.map((entry) => entry.operation);
    },
  },
  {
    tool: 'set_task_tags',
    leaves: { tags: ['Urgent'], revision: 2 },
    run: async (agent, mode) => {
      const task = await newTask('Tagged');
      const done = await write(agent, 'set_task_tags', { ref: at(task, mode), expectedRevision: task.revision, add: ['Urgent'] }, SetTaskTagsToolOutput);
      return { tags: done.tags.map((tag) => tag.name), revision: done.revision };
    },
  },
  {
    tool: 'set_task_fields',
    leaves: { values: ['Acme'], revision: 2 },
    run: async (agent, mode) => {
      const task = await newTask('With field');
      const field = await createField(testDb.db, { workspaceId: world.fx.workspaceId, name: `Client ${randomUUID()}`, type: 'text', listIds: [world.listDirect] });
      const done = await write(agent, 'set_task_fields', { ref: at(task, mode), expectedRevision: task.revision, values: [{ fieldId: field.field.id, value: 'Acme' }] }, SetTaskFieldsToolOutput);
      return { values: Object.values(done.fields), revision: done.revision };
    },
  },
  {
    tool: 'update_checklist',
    leaves: { results: [['create_checklist', true], ['add_item', true]], revision: 2 },
    run: async (agent, mode) => {
      const task = await newTask('Com checklist');
      const ops = [{ op: 'create_checklist', name: 'Plan' }, { op: 'add_item', checklistName: 'Plan', text: 'First' }];
      const done = await write(agent, 'update_checklist', { ref: at(task, mode), expectedRevision: task.revision, ops }, UpdateChecklistToolOutput);
      return { results: done.results.map((result) => [result.op, result.changed]), revision: done.revision };
    },
  },
  {
    tool: 'set_task_parent',
    leaves: { parentIsMother: true, revision: 2 },
    run: async (agent, mode) => {
      const [child, mother] = [await newTask('Child'), await newTask('Parent')];
      const done = await write(agent, 'set_task_parent', { ref: at(child, mode), expectedRevision: child.revision, parentRef: at(mother, mode) }, SetTaskParentToolOutput);
      return { parentIsMother: (await core.getTask(world.fx.ctx, child.id)).parentTaskId === mother.id && done.parentTaskId === mother.id && done.parentRef === mother.ref, revision: done.revision };
    },
  },
  {
    tool: 'link_tasks',
    leaves: { relation: 'blocks', links: ['blocks'] },
    run: async (agent, mode) => {
      const [one, other] = [await newTask('Blocks'), await newTask('Blocked')];
      const done = await write(agent, 'link_tasks', { ref: at(one, mode), otherRef: at(other, mode), kind: 'blocks' }, LinkTasksToolOutput);
      return { relation: done.link.relation, links: (await core.listTaskLinks(world.fx.ctx, one.id)).items.map((link) => link.relation) };
    },
  },
  {
    tool: 'unlink_tasks',
    leaves: { links: [] },
    run: async (agent, mode) => {
      const [one, other] = [await newTask('Linked'), await newTask('Other linked')];
      const linked = await write(agent, 'link_tasks', { ref: one.ref, otherRef: other.ref, kind: 'related' }, LinkTasksToolOutput);
      await write(agent, 'unlink_tasks', { ref: at(one, mode), linkId: linked.link.id }, UnlinkTasksToolOutput);
      return { links: (await core.listTaskLinks(world.fx.ctx, one.id)).items };
    },
  },
  {
    tool: 'set_task_recurrence',
    leaves: { recurrence: RECURRENCE },
    run: async (agent, mode) => {
      const task = await newTask('Recurring');
      const done = await write(agent, 'set_task_recurrence', { ref: at(task, mode), recurrence: RECURRENCE }, SetTaskRecurrenceToolOutput);
      return { recurrence: done.recurrence };
    },
  },
  {
    tool: 'add_reminder',
    leaves: { trigger: AT, state: 'scheduled', reminders: 1 },
    run: async (agent, mode) => {
      const task = await newTask('With reminder');
      const done = await write(agent, 'add_reminder', { ref: at(task, mode), trigger: AT }, AddReminderToolOutput);
      return { trigger: done.reminder.trigger, state: done.reminder.state, reminders: (await core.listTaskReminderSummaries(world.fx.ctx, task.id)).length };
    },
  },
  {
    tool: 'remove_reminder',
    leaves: { reminders: 0 },
    run: async (agent, mode) => {
      const task = await newTask('Reminder to remove');
      const added = await write(agent, 'add_reminder', { ref: task.ref, trigger: AT }, AddReminderToolOutput);
      await write(agent, 'remove_reminder', { ref: at(task, mode), reminderId: added.reminder.id }, RemoveReminderToolOutput);
      return { reminders: (await core.listTaskReminderSummaries(world.fx.ctx, task.id)).length };
    },
  },
  {
    tool: 'archive_doc',
    leaves: { state: 'archived', revision: 2 },
    run: async (agent, mode) => {
      const doc = await newDoc('Doc to archive');
      const done = await write(agent, 'archive_doc', { ref: at(doc, mode) }, ArchiveDocToolOutput);
      return { state: done.state, revision: done.revision };
    },
  },
  {
    tool: 'delete_doc',
    leaves: { state: 'trash', revision: 2 },
    run: async (agent, mode) => {
      const doc = await newDoc('Doc to delete');
      const done = await write(agent, 'delete_doc', { ref: at(doc, mode) }, DeleteDocToolOutput);
      return { state: done.state, revision: done.revision };
    },
  },
  {
    tool: 'restore_doc',
    leaves: { state: 'active', revision: 3 },
    run: async (agent, mode) => {
      const doc = await newDoc('Doc to restore');
      await write(agent, 'archive_doc', { ref: doc.ref }, ArchiveDocToolOutput);
      const done = await write(agent, 'restore_doc', { ref: at(doc, mode) }, RestoreDocToolOutput);
      return { state: done.state, revision: done.revision };
    },
  },
  {
    tool: 'restore_doc_from_trash',
    leaves: { state: 'active', revision: 3 },
    run: async (agent, mode) => {
      const doc = await newDoc('Doc from Trash');
      await write(agent, 'delete_doc', { ref: doc.ref }, DeleteDocToolOutput);
      const done = await write(agent, 'restore_doc_from_trash', { ref: at(doc, mode) }, RestoreDocFromTrashToolOutput);
      return { state: done.state, revision: done.revision };
    },
  },
  {
    tool: 'get_item (ref, task)',
    leaves: { kind: 'task', title: 'Task read' },
    run: async (agent, mode) => {
      const task = await newTask('Task read');
      return { kind: 'task', title: (await read(agent, 'get_item', { ref: at(task, mode) }, GetItemToolOutput)).item.title };
    },
  },
  {
    tool: 'get_item (id, task)',
    leaves: { kind: 'task', title: 'Task read by id' },
    run: async (agent, mode) => {
      const task = await newTask('Task read by id');
      return { kind: 'task', title: (await read(agent, 'get_item', { id: at(task, mode) }, GetItemToolOutput)).item.title };
    },
  },
  {
    tool: 'get_item (ref, doc)',
    leaves: { kind: 'doc', resource: true },
    run: async (agent, mode) => {
      const doc = await newDoc('Doc read');
      const read1 = await read(agent, 'get_item', { ref: at(doc, mode) }, GetItemDocResult);
      return { kind: 'doc', resource: read1.doc.resource === `app://doc/${doc.ref}` && read1.doc.id === doc.id };
    },
  },
  {
    tool: 'get_item (id, doc)',
    leaves: { kind: 'doc', resource: true },
    run: async (agent, mode) => {
      const doc = await newDoc('Doc read by id');
      const read1 = await read(agent, 'get_item', { id: at(doc, mode) }, GetItemDocResult);
      return { kind: 'doc', resource: read1.doc.resource === `app://doc/${doc.ref}` && read1.doc.id === doc.id };
    },
  },
  {
    tool: 'get_context',
    leaves: { center: ['task', 'Center'], neighbors: [['related', 'Neighbor']] },
    run: async (agent, mode) => {
      const [center, near] = [await newTask('Center'), await newTask('Neighbor')];
      await core.createTaskLink(world.fx.ctx, center.id, { relation: 'related', otherTaskId: near.id }, key());
      const context = await read(agent, 'get_context', { ref: at(center, mode) }, GetContextToolOutput);
      return { center: [context.center.kind, context.center.title], neighbors: context.neighbors.map((neighbor) => [neighbor.relation, neighbor.node.title]) };
    },
  },
  {
    tool: 'record_import_note',
    leaves: { status: 'imported' },
    run: async (agent, mode) => {
      const vault = `Vault ${randomUUID()}`;
      const begun = await write(agent, 'begin_import', { vault, total: 1 }, BeginImportToolOutput);
      const doc = await write(agent, 'create_doc', { title: 'Note', location: { kind: 'space', id: world.space }, source: { system: 'obsidian', account: vault, externalId: 'Note.md' } }, CreateDocToolOutput);
      const note = await write(agent, 'record_import_note', { importId: begun.importId, path: 'Note.md', title: 'Note', kind: 'doc', status: 'imported', ref: at(doc, mode) }, RecordImportNoteToolOutput);
      return { status: note.status };
    },
  },
  {
    tool: 'attach_file (task, file by ref)',
    leaves: ['task.pdf'],
    run: async (agent, mode) => {
      const [task, file] = [await newTask('Attached'), await newFile(agent, 'task.pdf')];
      await write(agent, 'attach_file', { ref: at(task, mode), fileRef: at(file, mode) }, AttachFileToolOutput);
      return attachmentNames(task);
    },
  },
  {
    tool: 'attach_file (doc)',
    leaves: ['doc.pdf'],
    run: async (agent, mode) => {
      const [doc, file] = [await newDoc('Doc attached'), await newFile(agent, 'doc.pdf')];
      const done = await write(agent, 'attach_file', { ref: at(doc, mode), fileRef: at(file, mode) }, AttachFileToolOutput);
      expect(done).toMatchObject({ ownerId: doc.id, ownerRef: doc.ref });
      return attachmentNames(doc);
    },
  },
  {
    tool: 'detach_file',
    leaves: { before: ['loose.pdf'], after: [] },
    run: async (agent, mode) => {
      const [doc, file] = [await newDoc('Doc with attachment'), await newFile(agent, 'loose.pdf')];
      const attached = await write(agent, 'attach_file', { ref: doc.ref, fileRef: file.ref }, AttachFileToolOutput);
      const before = await attachmentNames(doc);
      await write(agent, 'detach_file', { ref: at(doc, mode), attachmentId: attached.attachment.id }, DetachFileToolOutput);
      return { before, after: await attachmentNames(doc) };
    },
  },
  {
    tool: 'upload_attachment',
    leaves: { task: ['t.txt'], doc: ['d.txt'] },
    run: async (agent, mode) => {
      const [task, doc] = [await newTask('Inline upload'), await newDoc('Inline upload to the doc')];
      await write(agent, 'upload_attachment', { ref: at(task, mode), name: 't.txt', contentText: 'oi' }, UploadAttachmentToolOutput);
      await write(agent, 'upload_attachment', { ref: at(doc, mode), name: 'd.txt', contentText: 'oi' }, UploadAttachmentToolOutput);
      return { task: await attachmentNames(task), doc: await attachmentNames(doc) };
    },
  },
  {
    tool: 'begin_upload',
    leaves: { owners: ['task', 'doc'], url: true },
    run: async (agent, mode) => {
      const [task, doc] = [await newTask('Stream upload'), await newDoc('Stream upload to the doc')];
      const forTask = await write(agent, 'begin_upload', { ref: at(task, mode), name: 'a.pdf' }, BeginUploadToolOutput);
      const forDoc = await write(agent, 'begin_upload', { ref: at(doc, mode), name: 'b.pdf' }, BeginUploadToolOutput);
      return { owners: [forTask.ownerRef === task.ref ? 'task' : '?', forDoc.ownerRef === doc.ref ? 'doc' : '?'], url: forTask.uploadUrl.includes('/mcp/uploads/') };
    },
  },
];

describe('[api:mcp-ref-fields-accept-id] the 22 tools that took only the ref take the id in the same field', () => {
  it('[api:mcp-ref-fields-accept-id] the table covers the 22 tools', () => {
    const tools = new Set(CASES.map((entry) => entry.tool.replace(/ \(.*\)$/, '')));
    expect([...tools].sort()).toEqual(
      [
        'list_comments', 'get_task_activity', 'set_task_tags', 'set_task_fields', 'update_checklist', 'set_task_parent', 'link_tasks', 'unlink_tasks',
        'set_task_recurrence', 'add_reminder', 'remove_reminder', 'archive_doc', 'delete_doc', 'restore_doc', 'restore_doc_from_trash', 'get_item',
        'get_context', 'record_import_note', 'attach_file', 'detach_file', 'upload_attachment', 'begin_upload',
      ].sort(),
    );
  });

  it.each(CASES)('[api:mcp-ref-fields-accept-id] $tool with the id leaves what it leaves with the ref', async (entry) => {
    await asAgent(async (agent) => {
      const byId = await entry.run(agent, 'id');
      const byRef = await entry.run(agent, 'ref');
      expect(byId).toEqual(entry.leaves);
      expect(byRef).toEqual(entry.leaves);
    });
  }, 60_000);

  it('[api:mcp-ref-fields-accept-id] the six doc fields that took free text refuse a malformed text with validation at doc, and take the id', async () => {
    const doc = await newDoc('Doc of the six fields');
    await asAgent(async (agent) => {
      for (const [tool, extra] of [
        ['append_to_doc', { contentMd: 'x' }],
        ['edit_doc', { contentMd: 'x' }],
        ['rename_doc', { title: 'x' }],
        ['move_doc', { location: { kind: 'list', id: world.listDirect } }],
        ['list_doc_versions', {}],
        ['get_doc_version', { versionId: randomUUID() }],
      ] as const) {
        for (const text of ['not-a-doc', 'doc-7', 'DOC-0', 'TASK-1', '']) {
          const reply = await agent.mcp.call(tool, { doc: text, ...extra, idempotencyKey: key() });
          const { code, details } = errorOf(reply);
          expect({ tool, text, code, path: z.array(z.object({ path: z.array(z.string()) })).parse(details?.issues)[0]?.path }, `${tool} ${text}`).toEqual({ tool, text, code: 'validation', path: ['arguments', 'doc'] });
        }
      }
      const renamed = await agent.mcp.call('rename_doc', { doc: doc.id, title: 'Renamed by id', idempotencyKey: key() });
      expect(renamed.isError).toBeUndefined();
      expect((await core.getDoc(world.fx.ctx, doc.id)).title).toBe('Renamed by id');
    });
  });
});

describe('[api:mcp-id-same-outcome] the same outcome with the id and with the ref', () => {
  const setPolicy = (spaceId: string, aiPolicy: 'allowed' | 'local_only') => core.setSpaceAiPolicy(world.fx.ctx, spaceId, { aiPolicy }, key());

  it('[api:mcp-id-same-outcome] outside the token root it is not_found by id and by ref; in a field of task or doc the id of a doc is the not_found of a task, never of a doc', async () => {
    const [outsideTask, outsideDoc] = [await newTask('Outside the root'), await newDoc('Doc outside the root')];
    await asAgent(
      async (agent) => {
        const file = await newFile(agent, 'outside.pdf');
        const calls: ((item: Item, mode: Mode) => { name: string; args: Record<string, unknown> })[] = [
          (item, mode) => ({ name: 'list_comments', args: { ref: at(item, mode) } }),
          (item, mode) => ({ name: 'get_task_activity', args: { ref: at(item, mode) } }),
          (item, mode) => ({ name: 'set_task_tags', args: { ref: at(item, mode), expectedRevision: 1, add: ['x'], idempotencyKey: key() } }),
          (item, mode) => ({ name: 'add_reminder', args: { ref: at(item, mode), trigger: AT, idempotencyKey: key() } }),
          (item, mode) => ({ name: 'link_tasks', args: { ref: at(item, mode), otherRef: at(item, mode), kind: 'related', idempotencyKey: key() } }),
        ];
        for (const call of calls) {
          const byId = await agent.mcp.call(call(outsideTask, 'id').name, call(outsideTask, 'id').args);
          const byRef = await agent.mcp.call(call(outsideTask, 'ref').name, call(outsideTask, 'ref').args);
          expect(shapeOf(byId)).toEqual(shapeOf(byRef));
          expect(errorOf(byId)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
          const docAsTask = call(outsideDoc, 'id');
          expect(errorOf(await agent.mcp.call(docAsTask.name, docAsTask.args))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
        }

        const docCalls: ((item: Item, mode: Mode) => { name: string; args: Record<string, unknown> })[] = [
          (item, mode) => ({ name: 'archive_doc', args: { ref: at(item, mode), idempotencyKey: key() } }),
          (item, mode) => ({ name: 'delete_doc', args: { ref: at(item, mode), idempotencyKey: key() } }),
        ];
        for (const call of docCalls) {
          const byId = await agent.mcp.call(call(outsideDoc, 'id').name, call(outsideDoc, 'id').args);
          const byRef = await agent.mcp.call(call(outsideDoc, 'ref').name, call(outsideDoc, 'ref').args);
          expect(shapeOf(byId)).toEqual(shapeOf(byRef));
          expect(errorOf(byId)).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });
        }

        const eitherCalls: ((item: Item, mode: Mode) => { name: string; args: Record<string, unknown> })[] = [
          (item, mode) => ({ name: 'get_item', args: { ref: at(item, mode) } }),
          (item, mode) => ({ name: 'get_context', args: { ref: at(item, mode) } }),
          (item, mode) => ({ name: 'attach_file', args: { ref: at(item, mode), fileRef: file.ref, idempotencyKey: key() } }),
          (item, mode) => ({ name: 'upload_attachment', args: { ref: at(item, mode), name: 'x.txt', contentText: 'oi', idempotencyKey: key() } }),
          (item, mode) => ({ name: 'begin_upload', args: { ref: at(item, mode), name: 'x.pdf' } }),
        ];
        for (const call of eitherCalls) {
          const resourceOf = async (item: Item, mode: Mode) => {
            const { name, args } = call(item, mode);
            const error = errorOf(await agent.mcp.call(name, args));
            return { code: error.code, resource: error.details?.['resource'] };
          };
          expect(await resourceOf(outsideDoc, 'ref'), call(outsideDoc, 'ref').name).toEqual({ code: 'not_found', resource: 'doc' });
          expect(await resourceOf(outsideDoc, 'id'), call(outsideDoc, 'id').name).toEqual({ code: 'not_found', resource: 'task' });
          expect(await resourceOf(outsideTask, 'ref')).toEqual({ code: 'not_found', resource: 'task' });
          expect(await resourceOf(outsideTask, 'id')).toEqual({ code: 'not_found', resource: 'task' });
          expect(await resourceOf({ id: file.id, ref: 'TASK-999999' }, 'id'), 'a file is not an item').toEqual({ code: 'not_found', resource: 'task' });
          expect(await resourceOf({ id: randomUUID(), ref: 'DOC-999999' }, 'id'), 'nothing').toEqual({ code: 'not_found', resource: 'task' });
        }
      },
      { root: { kind: 'list', id: world.listInFolder } },
    );
    expect(outsideTask.id).not.toBe(outsideDoc.id);
  });

  it('[api:mcp-id-same-outcome] in a "Local only" space the answer by id is the one by ref, tool by tool (the type of the not_found aside)', async () => {
    const hiddenTask = world.tasks.inOtherSpace;
    const hiddenDoc = await newDoc('Doc local only', world.listInOtherSpace);
    await setPolicy(world.otherSpace, 'local_only');
    try {
      await asAgent(async (agent) => {
        const file = await newFile(agent, 'so-local.pdf');
        const revision = (await core.getTask(world.fx.ctx, hiddenTask.id)).revision;
        const calls: [string, (item: Item, mode: Mode) => Record<string, unknown>, Item][] = [
          ['list_comments', (item, mode) => ({ ref: at(item, mode) }), hiddenTask],
          ['get_task_activity', (item, mode) => ({ ref: at(item, mode) }), hiddenTask],
          ['set_task_tags', (item, mode) => ({ ref: at(item, mode), expectedRevision: revision, add: ['x'], idempotencyKey: key() }), hiddenTask],
          ['set_task_recurrence', (item, mode) => ({ ref: at(item, mode), recurrence: RECURRENCE, idempotencyKey: key() }), hiddenTask],
          ['add_reminder', (item, mode) => ({ ref: at(item, mode), trigger: AT, idempotencyKey: key() }), hiddenTask],
          ['archive_doc', (item, mode) => ({ ref: at(item, mode), idempotencyKey: key() }), hiddenDoc],
          ['restore_doc', (item, mode) => ({ ref: at(item, mode), idempotencyKey: key() }), hiddenDoc],
          ['get_item', (item, mode) => ({ ref: at(item, mode) }), hiddenTask],
          ['get_item', (item, mode) => ({ ref: at(item, mode) }), hiddenDoc],
          ['get_context', (item, mode) => ({ ref: at(item, mode) }), hiddenTask],
          ['get_context', (item, mode) => ({ ref: at(item, mode) }), hiddenDoc],
          ['attach_file', (item, mode) => ({ ref: at(item, mode), fileRef: at(file, mode), idempotencyKey: key() }), hiddenTask],
          ['attach_file', (item, mode) => ({ ref: at(item, mode), fileRef: at(file, mode), idempotencyKey: key() }), hiddenDoc],
          ['begin_upload', (item, mode) => ({ ref: at(item, mode), name: 'x.pdf' }), hiddenTask],
          ['upload_attachment', (item, mode) => ({ ref: at(item, mode), name: 'x.txt', contentText: 'oi', idempotencyKey: key() }), hiddenDoc],
        ];
        for (const [name, args, item] of calls) {
          const byRef = errorOf(await agent.mcp.call(name, args(item, 'ref')));
          const byId = errorOf(await agent.mcp.call(name, args(item, 'id')));
          expect({ name, code: byId.code }, name).toEqual({ name, code: byRef.code });
          if (byRef.code === 'not_found' && item === hiddenDoc && (name === 'get_item' || name === 'get_context' || name === 'attach_file' || name === 'upload_attachment' || name === 'begin_upload')) {
            expect(byRef.details).toMatchObject({ resource: 'doc' });
            expect(byId.details).toMatchObject({ resource: 'task' });
          } else {
            expect({ name, message: byId.message, details: byId.details }, name).toEqual({ name, message: byRef.message, details: byRef.details });
          }
        }
        expect(errorOf(await agent.mcp.call('set_task_tags', calls[2]?.[1](hiddenTask, 'id') ?? {})).code).toBe('forbidden');
        expect(errorOf(await agent.mcp.call('archive_doc', { ref: hiddenDoc.id, idempotencyKey: key() })).code).toBe('forbidden');
        expect(errorOf(await agent.mcp.call('list_comments', { ref: hiddenTask.id })).code).toBe('not_found');
      });
    } finally {
      await setPolicy(world.otherSpace, 'allowed');
    }
  });

  it('[api:mcp-id-same-outcome] a wrong revision is conflict revision and an archived task is task_archived, by id and by ref', async () => {
    const stale = await newTask('Review wrong by id');
    const old = await newTask('Archived one by id');
    await core.archiveTasks(world.fx.ctx, { tasks: [{ taskId: old.id, expectedRevision: old.revision }] }, key());
    await asAgent(async (agent) => {
      const both = async (name: string, args: (locator: string) => Record<string, unknown>, item: Item) => {
        const byRef = await agent.mcp.call(name, { ...args(item.ref), idempotencyKey: key() });
        const byId = await agent.mcp.call(name, { ...args(item.id), idempotencyKey: key() });
        expect(shapeOf(byId)).toEqual(shapeOf(byRef));
        return errorOf(byId);
      };
      expect(await both('set_task_tags', (locator) => ({ ref: locator, expectedRevision: stale.revision + 4, add: ['x'] }), stale)).toMatchObject({ code: 'conflict', details: { reason: 'revision' } });
      expect(await both('add_reminder', (locator) => ({ ref: locator, trigger: AT }), old)).toMatchObject({ code: 'validation', details: { issues: [{ code: 'task_archived' }] } });
      expect(await both('set_task_tags', (locator) => ({ ref: locator, expectedRevision: old.revision, add: ['x'] }), old)).toMatchObject({ code: 'validation', details: { issues: [{ code: 'task_archived' }] } });
      expect((await sessionUsage(testDb.db, agent.sessionId)).used.update_task).toBe(0);
    });
  });
});

describe('[api:mcp-id-idempotency] the key is the request as it was sent', () => {
  it('[api:mcp-id-idempotency] the same key with the same id repeats the answer with no new effect or debit, in a task write, a doc lifecycle write and an attachment', async () => {
    const [task, doc, target] = [await newTask('Key by id'), await newDoc('Doc of the key by id'), await newTask('Attachment of the key by id')];
    await asAgent(async (agent) => {
      const file = await newFile(agent, 'key.pdf');
      const used = async () => (await sessionUsage(testDb.db, agent.sessionId)).used;

      const tags = { ref: task.id, expectedRevision: task.revision, add: ['Once'], idempotencyKey: key() };
      const first = structured(await agent.mcp.call('set_task_tags', tags), SetTaskTagsToolOutput);
      const again = structured(await agent.mcp.call('set_task_tags', tags), SetTaskTagsToolOutput);
      expect(first.replayed).toBe(false);
      expect(again).toMatchObject({ id: first.id, revision: first.revision, replayed: true });
      expect((await core.getTask(world.fx.ctx, task.id)).revision).toBe(task.revision + 1);

      const archive = { ref: doc.id, idempotencyKey: key() };
      const archived = structured(await agent.mcp.call('archive_doc', archive), ArchiveDocToolOutput);
      expect(structured(await agent.mcp.call('archive_doc', archive), ArchiveDocToolOutput)).toMatchObject({ id: archived.id, revision: archived.revision, replayed: true });
      expect(errorOf(await agent.mcp.call('archive_doc', { ...archive, ref: doc.ref }))).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });

      const attach = { ref: target.id, fileRef: file.id, idempotencyKey: key() };
      const attached = structured(await agent.mcp.call('attach_file', attach), AttachFileToolOutput);
      expect(structured(await agent.mcp.call('attach_file', attach), AttachFileToolOutput)).toMatchObject({ attachment: { id: attached.attachment.id }, replayed: true });
      expect(errorOf(await agent.mcp.call('attach_file', { ...attach, ref: target.ref }))).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
      expect(errorOf(await agent.mcp.call('attach_file', { ...attach, fileRef: file.ref }))).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
      expect(await attachmentNames(target)).toEqual(['key.pdf']);

      expect(await used()).toMatchObject({ update_task: 2, archive_doc: 1 });
    });
  });
});
