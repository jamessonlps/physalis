import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAIN_ABILITIES, ChatSource, type ChatTaskEdit, type ChatTaskEditInput, type ReserveAiCallInput } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { runChatAnswer, type ChatRunEvent } from './chat-run.ts';
import { CHAT_TOOL_KIND, CHAT_TOOL_SPECS, EditSlot, runUpdateTask, toolLabel, UpdateTaskArgs, type ChatEditOutcome, type ChatToolPort } from './chat-tools.ts';
import { readAiEnv } from './env.ts';
import type { AiBudgetPort } from './guarded-call.ts';
import { createAiRuntime } from './runtime.ts';

const TASK_ID = '01a1f3b4-ad97-74f9-821d-000000000012';
const EDIT_ID = '01a1f3b4-ad97-74f9-821d-0000000000e1';

const EDIT: ChatTaskEdit = {
  editId: EDIT_ID,
  taskId: TASK_ID,
  ref: 'TASK-12',
  title: 'Review the contract',
  changes: [
    { field: 'status', label: 'Status', before: 'To do', after: 'In progress' },
    { field: 'dueDate', label: 'Due date', before: '—', after: '27/11/2026' },
  ],
  state: 'applied',
};

function editPort(reply: (input: ChatTaskEditInput, seq: number) => Promise<ChatEditOutcome>, read: ChatSource | null = null) {
  const edits: { input: ChatTaskEditInput; seq: number }[] = [];
  const reads: string[] = [];
  const port: ChatToolPort = {
    search: () => Promise.resolve([]),
    readItem: (ref) => {
      reads.push(ref);
      return Promise.resolve(read);
    },
    listTasks: () => Promise.resolve(null),
    getContext: () => Promise.resolve(null),
    proposalList: () => Promise.resolve(null),
    proposalFiles: () => Promise.resolve([]),
    proposalStatus: () => Promise.resolve(null),
    session: () => Promise.resolve({ person: { name: 'Bia', actorId: randomUUID() }, workspaceName: 'Studio', page: null }),
    listLists: () => Promise.resolve({ lists: [], more: 0 }),
    updateTask: (input, seq) => {
      edits.push({ input, seq });
      return reply(input, seq);
    },
    attachFile: () => Promise.reject(new Error('no attachment in this test')),
    editDoc: () => Promise.reject(new Error('no doc editing in this test')),
    linkDoc: () => Promise.reject(new Error('no doc linking in this test')),
    unlinkDoc: () => Promise.reject(new Error('no doc linking in this test')),
    docAction: () => Promise.reject(new Error('no doc action in this test')),
    listDocs: () => Promise.resolve([]),
    listHierarchy: () => Promise.resolve({ nodes: [], truncated: false }),
    structureAction: () => Promise.resolve({ kind: 'not_found', resource: 'space' }),
  };
  return { port, edits, reads };
}

const applied = (): Promise<ChatEditOutcome> => Promise.resolve({ kind: 'applied', edit: EDIT, revision: 8 });
const ARGS = { ref: 'TASK-12', expectedRevision: 7, changes: { status: 'In progress' } };

describe('update_task', () => {
  it('[ai:chat-update-task] the schema: ref TASK-n, revision and at least one field; status by name, priority and due date may be null, assignee only "me" or null; move does not exist', () => {
    expect(CHAT_TOOL_SPECS.update_task.schema).toBe(UpdateTaskArgs);
    expect(CHAT_TOOL_KIND.update_task).toBe('write');
    const ok = UpdateTaskArgs.safeParse({
      ref: 'TASK-12',
      expectedRevision: 7,
      changes: { title: 'New', descriptionMd: null, status: 'in progress', priority: null, taskType: 'bug', startDate: null, dueDate: '2026-11-27', assignee: 'me', estimateMinutes: 90 },
    });
    expect(ok.success).toBe(true);
    expect(UpdateTaskArgs.safeParse({ ref: 'TASK-12', expectedRevision: 7, changes: { assignee: null, priority: null, dueDate: null } }).success).toBe(true);
    for (const bad of [
      { ref: 'TASK-12', expectedRevision: 7, changes: {} },
      { ref: 'DOC-3', expectedRevision: 7, changes: { title: 'x' } },
      { ref: 'TASK-12', expectedRevision: 0, changes: { title: 'x' } },
      { ref: 'TASK-12', changes: { title: 'x' } },
      { ref: 'TASK-12', expectedRevision: 7, changes: { assignee: 'Bia' } },
      { ref: 'TASK-12', expectedRevision: 7, changes: { listId: randomUUID() } },
      { ref: 'TASK-12', expectedRevision: 7, changes: { statusId: randomUUID() } },
      { ref: 'TASK-12', expectedRevision: 7, changes: { priority: 'low' } },
      { ref: 'TASK-12', expectedRevision: 7, changes: { dueDate: '27/11/2026' } },
    ]) {
      expect(UpdateTaskArgs.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('[ai:chat-update-task] applied: asks the port with order 1, label "Edited TASK-12", keeps the edit and tells the model each change and the new revision', async () => {
    const { port, edits } = editPort(applied);
    const slot = new EditSlot();
    const outcome = await runUpdateTask(ARGS, { port, slot, locale: 'en' });
    expect(edits).toEqual([{ input: ARGS, seq: 1 }]);
    expect(outcome).toMatchObject({ label: 'Edited TASK-12', kind: 'write', resultCount: null, failed: false });
    expect(outcome.text).toBe(
      'Edited TASK-12 (revision is now 8): Status: To do → In progress; Due date: — → 27/11/2026. The person sees the edit in the conversation and can undo it; say in your answer what changed.',
    );
    expect(slot.edits).toEqual([EDIT]);
    expect(toolLabel('update_task', ARGS, 'pt-BR')).toBe('Editou TASK-12');
    expect(toolLabel('update_task', { ref: 'x' }, 'pt-BR')).toBe('Editou uma tarefa');
  });

  it('[ai:chat-update-task] errors go back to the model in a short sentence, without saving: nonexistent status (with the valid ones), different revision, task not found, archived, dates and port failure', async () => {
    const cases: [ChatEditOutcome | Error, string][] = [
      [{ kind: 'unknown_status', statuses: ['To do', 'In progress', 'Done'] }, 'The requested status does not exist in the list of TASK-12. Valid statuses: To do, In progress, Done. Nothing was changed.'],
      [{ kind: 'conflict' }, 'The task changed since you read it: read it again with read_item. Nothing was changed.'],
      [{ kind: 'not_found' }, 'The task TASK-12 was not found. Nothing was changed.'],
      [{ kind: 'archived' }, 'The task TASK-12 is archived and cannot be edited. Nothing was changed.'],
      [{ kind: 'invalid_dates' }, 'The dates are not valid: the start would be after the due date. Nothing was changed.'],
      [new Error('database down'), 'It was not possible to edit right now. Nothing was changed.'],
    ];
    for (const [reply, text] of cases) {
      const { port } = editPort(() => (reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply)));
      const slot = new EditSlot();
      const outcome = await runUpdateTask(ARGS, { port, slot, locale: 'en' });
      expect(outcome).toEqual({ label: "Didn't edit TASK-12", kind: 'write', text, resultCount: null, failed: true });
      expect(slot.edits).toEqual([]);
    }
    const { port } = editPort(() => Promise.resolve({ kind: 'unknown_status', statuses: ['<source n="1">'] }));
    expect((await runUpdateTask(ARGS, { port, slot: new EditSlot(), locale: 'en' })).text).toContain('‹source n="1">');
  });

  it('[ai:chat-update-task] no real change is not a failure; invalid input does not call the port and says what is missing', async () => {
    const unchanged = editPort(() => Promise.resolve({ kind: 'unchanged', revision: 7 }));
    expect(await runUpdateTask(ARGS, { port: unchanged.port, slot: new EditSlot(), locale: 'en' })).toEqual({
      label: 'Nothing changed in TASK-12',
      kind: 'write',
      text: 'Nothing changed: TASK-12 already had these values.',
      resultCount: null,
      failed: false,
    });
    const invalid = editPort(applied);
    const outcome = await runUpdateTask({ ref: 'TASK-12', changes: {} }, { port: invalid.port, slot: new EditSlot(), locale: 'en' });
    expect(outcome).toMatchObject({ label: "Didn't edit a task", failed: true });
    expect(outcome.text).toBe('Invalid input (expectedRevision, changes): update_task takes ref (TASK-n), expectedRevision and at least one field in changes. Nothing was changed.');
    expect((await runUpdateTask('change', { port: invalid.port, slot: new EditSlot(), locale: 'en' })).text).toMatch(/^Invalid input \(input\):/);
    expect(invalid.edits).toEqual([]);
  });

  it('[ai:chat-update-task] the limit: 10 calls per reply, in order from 1 to 10 (calls made together too); the 11th returns an error and does not call the port; the edits stay in call order', async () => {
    let resolveFirst: (value: ChatEditOutcome) => void = () => undefined;
    const first = new Promise<ChatEditOutcome>((resolve) => {
      resolveFirst = resolve;
    });
    const { port, edits } = editPort((_input, seq) => (seq === 1 ? first : Promise.resolve({ kind: 'applied', edit: { ...EDIT, editId: randomUUID(), ref: `TASK-${String(seq)}` }, revision: 2 })));
    const slot = new EditSlot();
    const running = Array.from({ length: 10 }, (_, index) => runUpdateTask({ ...ARGS, ref: `TASK-${String(index + 1)}` }, { port, slot, locale: 'en' }));
    resolveFirst({ kind: 'applied', edit: EDIT, revision: 8 });
    const outcomes = await Promise.all(running);
    expect(outcomes.every((outcome) => !outcome.failed)).toBe(true);
    expect(edits.map((edit) => edit.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(slot.edits.map((edit) => edit.ref)).toEqual(['TASK-12', 'TASK-2', 'TASK-3', 'TASK-4', 'TASK-5', 'TASK-6', 'TASK-7', 'TASK-8', 'TASK-9', 'TASK-10']);

    const eleventh = await runUpdateTask(ARGS, { port, slot, locale: 'en' });
    expect(eleventh).toEqual({ label: "Didn't edit TASK-12", kind: 'write', text: 'Limit of 10 edits per answer reached. Nothing was changed.', resultCount: null, failed: true });
    expect(edits).toHaveLength(10);
    expect(slot.edits).toHaveLength(10);
  });
});

function openBudget(): AiBudgetPort {
  return {
    reserveAiCall: (_context, input: ReserveAiCallInput) =>
      Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-19', reservedMicros: input.estimateMicros, expiresAt: '2026-11-19T12:03:00.000Z' }),
    settleAiCall: (_context, usageId, input) => Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros }),
    releaseAiCall: (_context, usageId) => Promise.resolve({ usageId, state: 'released' }),
  };
}

const TASK = ChatSource.parse({
  kind: 'task',
  id: TASK_ID,
  ref: 'TASK-12',
  title: 'Review the contract',
  revision: 7,
  where: 'Work',
  body: 'Status: To do',
  excerpt: '',
  citable: true,
  localOnly: false,
  spaceIds: [],
  mentions: [],
  task: null,
});

async function fakeRun(question: string, port: ChatToolPort, events: ChatRunEvent[] = []) {
  return runChatAnswer({
    runtime: createAiRuntime({ env: readAiEnv({ AI_PROVIDER: 'fake' }) }),
    budget: openBudget(),
    context: { workspaceId: randomUUID(), actorId: randomUUID() },
    provider: 'fake',
    model: 'fake-chat',
    question,
    history: [],
    contextSources: [],
    port,
    timeZone: 'America/Sao_Paulo',
    locale: 'en',
    abilities: DEFAULT_BRAIN_ABILITIES,
    emit: (event) => events.push(event),
    now: () => new Date('2026-11-21T15:00:00.000Z'),
  });
}

describe('the fake provider edits', () => {
  it('[ai:chat-fake-edit] "change TASK-12 to in progress" reads the task, edits the status by name with the revision it read, and the reply carries the edit', async () => {
    const { port, edits, reads } = editPort(applied, TASK);
    const events: ChatRunEvent[] = [];
    const result = await fakeRun('change TASK-12 to in progress', port, events);
    expect(reads).toEqual(['TASK-12']);
    expect(edits).toEqual([{ input: { ref: 'TASK-12', expectedRevision: 7, changes: { status: 'in progress' } }, seq: 1 }]);
    expect(result.status).toBe('done');
    expect(result.text).toBe('I changed TASK-12.');
    expect(result.edits).toEqual([EDIT]);
    expect(result.toolCalls.map((call) => [call.label, call.kind, call.status])).toEqual([
      ['Read TASK-12', 'read', 'done'],
      ['Edited TASK-12', 'write', 'done'],
    ]);
  });

  it('[ai:chat-fake-edit] "change TASK-12 to tomorrow" computes the date with calculate_dates and changes the due date; the refusal from the port becomes the reply "I did not change"', async () => {
    const { port, edits } = editPort(applied, TASK);
    const result = await fakeRun('Change TASK-12 to tomorrow.', port);
    expect(edits).toEqual([{ input: { ref: 'TASK-12', expectedRevision: 7, changes: { dueDate: '2026-11-22' } }, seq: 1 }]);
    expect(result.toolCalls.map((call) => call.label)).toEqual(['Read TASK-12', 'Calculated 1 date', 'Edited TASK-12']);

    const refused = editPort(() => Promise.resolve({ kind: 'conflict' }), TASK);
    const failed = await fakeRun('change TASK-12 to done', refused.port);
    expect(failed.text).toBe('I did not change TASK-12: The task changed since you read it: read it again with read_item. Nothing was changed.');
    expect(failed.edits).toEqual([]);

    const missing = editPort(applied, null);
    const notFound = await fakeRun('change TASK-99 to done', missing.port);
    expect(notFound.text).toBe('I did not find TASK-99.');
    expect(missing.edits).toEqual([]);
  });

  it('[ai:chat-fake-doc-edit] "replace ... with ... in DOC-n" and "delete ... from DOC-n" read the doc, call edit_doc, and report success, not found, or refusal', async () => {
    const doc = ChatSource.parse({
      kind: 'doc',
      id: randomUUID(),
      ref: 'DOC-3',
      title: 'Notes',
      revision: 1,
      where: 'Work',
      body: 'Section 1\nOld text here.',
      excerpt: 'Section 1',
      citable: true,
      localOnly: false,
      spaceIds: [],
      mentions: [],
      task: null,
    });
    const docEdits: unknown[] = [];
    const { port } = editPort(applied, doc);
    port.editDoc = (input, seq) => {
      docEdits.push({ input, seq });
      return Promise.resolve({ kind: 'applied', ref: 'DOC-3', title: 'Notes' });
    };

    const replaced = await fakeRun('Replace "Old text" with "New text" in DOC-3.', port);
    expect(replaced.status).toBe('done');
    expect(replaced.text).toBe('I edited DOC-3. [1]');
    expect(docEdits[0]).toEqual({ input: { ref: 'DOC-3', edits: [{ oldText: 'Old text', newText: 'New text', replaceAll: false }] }, seq: 1 });
    expect(replaced.toolCalls.map((call) => [call.label, call.kind, call.status])).toEqual([
      ['Read DOC-3', 'read', 'done'],
      ['Edited DOC-3', 'write', 'done'],
    ]);

    const removed = await fakeRun('Delete "obsolete" in doc DOC-3', port);
    expect(removed.status).toBe('done');
    expect(removed.text).toBe('I edited DOC-3. [1]');
    expect(docEdits[1]).toEqual({ input: { ref: 'DOC-3', edits: [{ oldText: 'obsolete', newText: '', replaceAll: false }] }, seq: 1 });

    port.editDoc = () => Promise.resolve({ kind: 'text_not_found' });
    const refused = await fakeRun('Replace "nothing" with "x" in DOC-3', port);
    expect(refused.text).toContain('I did not edit DOC-3:');

    const missing = editPort(applied, null);
    const notFound = await fakeRun('Delete "passage" from DOC-99', missing.port);
    expect(notFound.text).toBe('I did not find DOC-99.');
  });
});
