import { describe, expect, it } from 'vitest';
import {
  CHAT_EDIT_CHANGED_AFTER,
  CHAT_EDITS_PER_ANSWER_MAX,
  ChatTaskAttachInput,
  ChatTaskEdit,
  ChatTaskEditInput,
  ChatUndoEditResponse,
  CHAT_CONTEXT_ITEMS_MAX,
  CHAT_PROPOSAL_FILE_UNAVAILABLE,
  CHAT_PROPOSAL_FILES_MAX,
  CHAT_PROPOSAL_TASKS_MAX,
  CHAT_QUESTION_MAX,
  CHAT_TOOL_KINDS,
  ChatAcceptProposalInput,
  ChatExportInput,
  ChatExportOutput,
  ChatProposedTask,
  ChatUsageOutput,
  ChatCitation,
  ChatHere,
  ChatMessageOutput,
  ChatPart,
  ChatParts,
  ChatProposalDecisionResponse,
  ChatRateInput,
  ChatRetryInput,
  ChatSendInput,
  ChatStreamEvent,
  CreateConversationInput,
  DOMAIN_RESOURCES,
  ListConversationsInput,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';
const OTHER = '019a0000-0000-7000-8000-000000001101';
const SEND = { messageId: ID, text: "What's due this week?", context: [{ kind: 'task', id: OTHER }], provider: 'fake', model: 'fake-chat' };
const CALL = { id: 'call-1', kind: 'search', label: 'Searched tasks and docs for "deadline"', status: 'done', resultCount: 2 };
const CITATION = { n: 1, kind: 'task', ref: 'TASK-12', title: 'Review deadline', revision: 3, excerpt: 'The deadline is Friday.', where: 'Product › Backend', fileId: null };
const CARD = { ref: 'TASK-12', title: 'Review deadline', statusName: 'To do', statusGroup: 'not_started', priority: 'high', assigneeName: null, dueDate: '2026-11-20' };
const ANSWER = {
  id: ID,
  role: 'assistant',
  status: 'done',
  markdown: 'Due Friday [1].',
  createdAt: '2026-11-19T12:00:00.000Z',
  toolCalls: [CALL],
  citations: [CITATION],
  tasks: [CARD],
  unsupportedClaims: 0,
  provider: 'fake',
  model: 'fake-chat',
  modelName: 'Test reply',
  feedback: null,
};

describe('[contracts:chat] chat contract', () => {
  it('[contracts:chat] the send accepts the right format and refuses an extra field, an empty or long question, context above the limit and an unknown type', () => {
    expect(ChatSendInput.parse(SEND)).toEqual(SEND);
    expect(ChatSendInput.parse({ ...SEND, text: '  with space  ' }).text).toBe('with space');
    expect(ChatSendInput.safeParse({ ...SEND, extra: 1 }).success).toBe(false);
    expect(ChatSendInput.safeParse({ ...SEND, text: '   ' }).success).toBe(false);
    expect(ChatSendInput.safeParse({ ...SEND, text: 'a'.repeat(CHAT_QUESTION_MAX + 1) }).success).toBe(false);
    expect(ChatSendInput.safeParse({ ...SEND, text: 'a'.repeat(CHAT_QUESTION_MAX) }).success).toBe(true);
    const many = Array.from({ length: CHAT_CONTEXT_ITEMS_MAX + 1 }, () => ({ kind: 'doc', id: OTHER }));
    expect(ChatSendInput.safeParse({ ...SEND, context: many }).success).toBe(false);
    expect(ChatSendInput.safeParse({ ...SEND, context: many.slice(1) }).success).toBe(true);
    expect(ChatSendInput.safeParse({ ...SEND, context: [{ kind: 'meeting', id: OTHER }] }).success).toBe(false);
    expect(ChatSendInput.safeParse({ ...SEND, context: [{ kind: 'task', id: OTHER, label: 'from the client' }] }).success).toBe(false);
    expect(ChatSendInput.safeParse({ ...SEND, provider: 'other' }).success).toBe(false);
    expect(ChatRetryInput.safeParse({ answerId: ID, provider: 'fake', model: 'fake-chat' }).success).toBe(true);
    expect(ChatRetryInput.safeParse({ answerId: ID, provider: 'fake', model: 'fake-chat', text: 'x' }).success).toBe(false);
    expect(CreateConversationInput.parse({})).toEqual({});
    expect(CreateConversationInput.safeParse({ title: ' ' }).success).toBe(false);
    expect(ListConversationsInput.parse({ limit: '10' })).toEqual({ limit: 10 });
    expect(ListConversationsInput.safeParse({ limit: '51' }).success).toBe(false);
    expect(DOMAIN_RESOURCES).toContain('conversation');
    expect(DOMAIN_RESOURCES).toContain('chat_message');
  });

  it('[contracts:chat-open-page] the send and the retry accept an optional `here` with a list, task or doc (id or ref), and refuse an invalid kind, id or field', () => {
    const RETRY = { answerId: ID, provider: 'fake', model: 'fake-chat' };
    const pages = [
      { kind: 'list', id: OTHER },
      { kind: 'task', id: OTHER },
      { kind: 'task', id: 'TASK-12' },
      { kind: 'doc', id: OTHER },
      { kind: 'doc', id: 'DOC-3' },
    ];
    expect(ChatSendInput.parse(SEND)).not.toHaveProperty('here');
    expect(ChatRetryInput.parse(RETRY)).not.toHaveProperty('here');
    for (const here of pages) {
      expect(ChatHere.parse(here)).toEqual(here);
      expect(ChatSendInput.parse({ ...SEND, here })).toEqual({ ...SEND, here });
      expect(ChatRetryInput.parse({ ...RETRY, here })).toEqual({ ...RETRY, here });
    }
    const invalid: unknown[] = [
      { kind: 'file', id: OTHER },
      { kind: 'chat', id: OTHER },
      { kind: 'list', id: 'TASK-12' },
      { kind: 'list', id: 'list-1' },
      { kind: 'task', id: 'DOC-3' },
      { kind: 'task', id: 'TASK-0' },
      { kind: 'task', id: 'TASK-012' },
      { kind: 'doc', id: 'TASK-12' },
      { kind: 'doc', id: 'DOC-' },
      { kind: 'doc', id: '' },
      { kind: 'list' },
      { id: OTHER },
      { kind: 'list', id: OTHER, label: 'Scripts' },
      null,
      'list',
    ];
    for (const here of invalid) {
      expect(ChatHere.safeParse(here).success).toBe(false);
      expect(ChatSendInput.safeParse({ ...SEND, here }).success).toBe(false);
      expect(ChatRetryInput.safeParse({ ...RETRY, here }).success).toBe(false);
    }
  });

  it('[contracts:chat] the parts accept each kind and refuse an unknown kind or an extra field', () => {
    const parts = [
      { type: 'text', text: 'Due Friday [1].' },
      { type: 'context', items: [{ kind: 'task', id: OTHER, label: 'Review it', hint: 'TASK-12' }] },
      { type: 'tool_call', call: CALL },
      { type: 'citations', items: [CITATION] },
      { type: 'tasks', items: [CARD] },
      { type: 'claims', unsupported: 2 },
      { type: 'privacy', localOnly: true },
    ];
    expect(ChatParts.parse(parts)).toEqual(parts);
    expect(ChatPart.safeParse({ type: 'image', url: 'x' }).success).toBe(false);
    expect(ChatPart.safeParse({ type: 'text', text: 'a', extra: true }).success).toBe(false);
    expect(ChatPart.safeParse({ type: 'citations', items: [{ ...CITATION, excerpt: 'x'.repeat(301) }] }).success).toBe(false);
    expect(ChatPart.safeParse({ type: 'tool_call', call: { ...CALL, kind: 'write' } }).success).toBe(true);
    expect(ChatPart.safeParse({ type: 'tool_call', call: { ...CALL, kind: 'delete' } }).success).toBe(false);
  });

  it('[contracts:chat] the message and the stream events accept the right format and refuse an extra field', () => {
    expect(ChatMessageOutput.parse(ANSWER)).toEqual(ANSWER);
    expect(ChatMessageOutput.safeParse({ ...ANSWER, followUps: [] }).success).toBe(false);
    const failed = { ...ANSWER, status: 'failed', errorCode: 'provider_unavailable' };
    expect(ChatMessageOutput.safeParse(failed).success).toBe(true);
    expect(ChatMessageOutput.safeParse({ ...failed, errorCode: 'other' }).success).toBe(false);
    const user = { id: OTHER, role: 'user', status: null, markdown: 'Question', createdAt: '2026-11-19T12:00:00.000Z', context: [], feedback: null };
    const events = [
      { type: 'start', conversationId: ID, userMessage: user, assistantMessageId: ID, provider: 'fake', model: 'fake-chat', traceId: 'a'.repeat(32) },
      { type: 'tool', call: { ...CALL, status: 'running', resultCount: null } },
      { type: 'delta', text: 'Due ' },
      { type: 'done', message: ANSWER },
      { type: 'failed', message: failed, failure: { kind: 'provider', provider: 'fake', code: 'provider_unavailable' } },
      { type: 'failed', message: failed, failure: { kind: 'limit', reason: 'ai_daily_limit', provider: 'fake', limitMicros: 5_000_000, resetsAt: '2026-11-20T03:00:00.000Z' } },
      { type: 'failed', message: failed, failure: { kind: 'interrupted' } },
    ];
    for (const event of events) expect(ChatStreamEvent.parse(event)).toEqual(event);
    expect(ChatStreamEvent.safeParse({ type: 'delta', text: '' }).success).toBe(false);
    expect(ChatStreamEvent.safeParse({ type: 'delta', text: 'a', extra: 1 }).success).toBe(false);
    expect(ChatStreamEvent.safeParse({ type: 'ping' }).success).toBe(false);
  });

  it('[contracts:chat] the rating carries a reason and a note only on a negative one', () => {
    expect(ChatRateInput.parse({ rating: 'up' })).toEqual({ rating: 'up' });
    expect(ChatRateInput.parse({ rating: 'down', reason: 'not_found', note: ' was missing ' })).toEqual({ rating: 'down', reason: 'not_found', note: 'was missing' });
    expect(ChatRateInput.parse({ rating: 'down' })).toEqual({ rating: 'down' });
    expect(ChatRateInput.safeParse({ rating: 'up', reason: 'other' }).success).toBe(false);
    expect(ChatRateInput.safeParse({ rating: 'up', note: 'good' }).success).toBe(false);
    expect(ChatRateInput.safeParse({ rating: 'down', reason: 'not-found' }).success).toBe(false);
    expect(ChatRateInput.safeParse({ rating: 'down', extra: 1 }).success).toBe(false);
  });
});

describe('[contracts:chat-adjustments] the file citation with the id', () => {
  it('[contracts:chat-adjustments] fileId is a uuid or null; a citation stored without the key reads a null fileId; an extra field is refused', () => {
    const file = { ...CITATION, kind: 'file', ref: 'FILE-3', fileId: OTHER };
    expect(ChatCitation.parse(file)).toEqual(file);
    expect(ChatCitation.parse({ ...file, fileId: null }).fileId).toBeNull();
    const stored = { n: 1, kind: 'file', ref: 'FILE-3', title: 'contract.pdf', revision: 1, excerpt: 'passage', where: null };
    expect(ChatCitation.parse(stored)).toEqual({ ...stored, fileId: null });
    expect(ChatParts.parse([{ type: 'citations', items: [stored] }])).toEqual([{ type: 'citations', items: [{ ...stored, fileId: null }] }]);
    expect(ChatCitation.safeParse({ ...file, fileId: 'FILE-3' }).success).toBe(false);
    expect(ChatCitation.safeParse({ ...file, fileId: 3 }).success).toBe(false);
    expect(ChatCitation.safeParse({ ...file, downloadUrl: '/api/x' }).success).toBe(false);
  });
});

describe('[contracts:chat-proposal] the task proposal and accepting it', () => {
  const FILE = { fileId: ID, ref: 'FILE-3', name: 'contract.pdf' };
  const TASK = { title: 'Review the contract', description: null, dueDate: '2026-11-27', priority: 'high', files: [FILE] };
  const PROPOSAL = { proposalId: OTHER, listId: ID, tasks: [TASK], replaces: null };
  const PART = { type: 'task_proposal', ...PROPOSAL };

  it('[contracts:chat-proposal] the task_proposal part accepts 1 to 20 tasks, a null list and null fields, and refuses what goes beyond the limits', () => {
    expect(ChatPart.parse(PART)).toEqual(PART);
    expect(ChatPart.parse({ ...PART, listId: null }).type).toBe('task_proposal');
    const bare = { title: 'Title only', description: null, dueDate: null, priority: null };
    expect(ChatPart.safeParse({ ...PART, tasks: [bare] }).success).toBe(true);
    expect(ChatPart.parse({ ...PART, tasks: [{ ...bare, title: '  trimmed  ' }] })).toMatchObject({ tasks: [{ title: 'trimmed' }] });
    expect(ChatPart.safeParse({ ...PART, tasks: [] }).success).toBe(false);
    expect(ChatPart.safeParse({ ...PART, tasks: Array.from({ length: CHAT_PROPOSAL_TASKS_MAX }, () => bare) }).success).toBe(true);
    expect(ChatPart.safeParse({ ...PART, tasks: Array.from({ length: CHAT_PROPOSAL_TASKS_MAX + 1 }, () => bare) }).success).toBe(false);
    expect(ChatPart.safeParse({ ...PART, tasks: [{ ...bare, title: 'a'.repeat(200) }] }).success).toBe(true);
    expect(ChatPart.safeParse({ ...PART, tasks: [{ ...bare, title: 'a'.repeat(201) }] }).success).toBe(false);
    expect(ChatPart.safeParse({ ...PART, tasks: [{ ...bare, title: '   ' }] }).success).toBe(false);
    expect(ChatPart.safeParse({ ...PART, tasks: [{ ...bare, description: 'd'.repeat(2000) }] }).success).toBe(true);
    expect(ChatPart.safeParse({ ...PART, tasks: [{ ...bare, description: 'd'.repeat(2001) }] }).success).toBe(false);
    expect(ChatPart.safeParse({ ...PART, tasks: [{ ...bare, dueDate: '27/11/2026' }] }).success).toBe(false);
    expect(ChatPart.safeParse({ ...PART, tasks: [{ ...bare, priority: 'low' }] }).success).toBe(false);
    expect(ChatPart.safeParse({ ...PART, tasks: [{ ...bare, subtasks: [] }] }).success).toBe(false);
    expect(ChatPart.safeParse({ ...PART, proposalId: 'p-1' }).success).toBe(false);
    expect(ChatPart.safeParse({ ...PART, outcome: null }).success).toBe(false);
    expect(CHAT_TOOL_KINDS).toEqual(['search', 'read', 'propose', 'write']);
  });

  it('[contracts:chat-proposal-files] a proposed task carries up to 10 checked files, and the proposal the pending one it replaces; parts stored before both read as none', () => {
    const withoutFiles = { title: TASK.title, description: TASK.description, dueDate: TASK.dueDate, priority: TASK.priority };
    const older = { type: PART.type, proposalId: PART.proposalId, listId: PART.listId };
    expect(ChatPart.parse({ ...older, tasks: [withoutFiles] })).toEqual({ ...PART, tasks: [{ ...TASK, files: [] }] });
    expect(ChatPart.parse({ ...PART, replaces: ID })).toMatchObject({ replaces: ID });
    expect(ChatPart.safeParse({ ...PART, replaces: 'p-1' }).success).toBe(false);
    expect(ChatPart.safeParse({ ...PART, tasks: [{ ...TASK, files: Array.from({ length: CHAT_PROPOSAL_FILES_MAX }, () => FILE) }] }).success).toBe(true);
    expect(ChatPart.safeParse({ ...PART, tasks: [{ ...TASK, files: Array.from({ length: CHAT_PROPOSAL_FILES_MAX + 1 }, () => FILE) }] }).success).toBe(false);
    for (const file of [{ ...FILE, ref: 'TASK-3' }, { ...FILE, fileId: 'x' }, { ...FILE, name: '' }, { ...FILE, name: 'n'.repeat(256) }, { ...FILE, mimeType: 'application/pdf' }]) {
      expect(ChatPart.safeParse({ ...PART, tasks: [{ ...TASK, files: [file] }] }).success).toBe(false);
    }
    expect(CHAT_PROPOSAL_FILE_UNAVAILABLE).toBe('proposal_file_unavailable');
  });

  it('[contracts:chat-proposal] the message carries the proposal with its outcome (pending, accepted, discarded or superseded)', () => {
    const proposal = PROPOSAL;
    const pending = { ...ANSWER, proposal: { ...proposal, outcome: null } };
    expect(ChatMessageOutput.parse(pending)).toEqual(pending);
    const accepted = { ...ANSWER, proposal: { ...proposal, outcome: { state: 'accepted', listId: ID, tasks: [{ id: OTHER, ref: 'TASK-40', title: 'Review the contract' }] } } };
    expect(ChatMessageOutput.parse(accepted)).toEqual(accepted);
    const discarded = { ...ANSWER, proposal: { ...proposal, outcome: { state: 'discarded', listId: null, tasks: [] } } };
    expect(ChatMessageOutput.parse(discarded)).toEqual(discarded);
    const superseded = { ...ANSWER, proposal: { ...proposal, outcome: { state: 'superseded', listId: null, tasks: [] } } };
    expect(ChatMessageOutput.parse(superseded)).toEqual(superseded);
    expect(ChatMessageOutput.safeParse({ ...ANSWER, proposal: { ...proposal, outcome: { state: 'pending', listId: null, tasks: [] } } }).success).toBe(false);
    expect(ChatProposalDecisionResponse.parse({ proposalId: OTHER, outcome: discarded.proposal.outcome })).toEqual({ proposalId: OTHER, outcome: discarded.proposal.outcome });
  });

  it('[contracts:chat-proposal] accepting carries the list and 1 to 20 indexes, with no repeats, from 0 to 19', () => {
    expect(ChatAcceptProposalInput.parse({ listId: ID, taskIndexes: [2, 0] })).toEqual({ listId: ID, taskIndexes: [2, 0] });
    const all = Array.from({ length: CHAT_PROPOSAL_TASKS_MAX }, (_, index) => index);
    expect(ChatAcceptProposalInput.safeParse({ listId: ID, taskIndexes: all }).success).toBe(true);
    expect(ChatAcceptProposalInput.safeParse({ listId: ID, taskIndexes: [...all, 0] }).success).toBe(false);
    expect(ChatAcceptProposalInput.safeParse({ listId: ID, taskIndexes: [] }).success).toBe(false);
    expect(ChatAcceptProposalInput.safeParse({ listId: ID, taskIndexes: [1, 1] }).success).toBe(false);
    expect(ChatAcceptProposalInput.safeParse({ listId: ID, taskIndexes: [-1] }).success).toBe(false);
    expect(ChatAcceptProposalInput.safeParse({ listId: ID, taskIndexes: [CHAT_PROPOSAL_TASKS_MAX] }).success).toBe(false);
    expect(ChatAcceptProposalInput.safeParse({ listId: ID, taskIndexes: [0.5] }).success).toBe(false);
    expect(ChatAcceptProposalInput.safeParse({ listId: 'list', taskIndexes: [0] }).success).toBe(false);
    expect(ChatAcceptProposalInput.safeParse({ taskIndexes: [0] }).success).toBe(false);
    expect(ChatAcceptProposalInput.safeParse({ listId: ID, taskIndexes: [0], titles: [] }).success).toBe(false);
  });

  it('[contracts:chat-export-usage] the export only accepts the md format', () => {
    expect(ChatExportInput.parse({ format: 'md' })).toEqual({ format: 'md' });
    for (const format of ['pdf', 'json', '', 'MD']) expect(ChatExportInput.safeParse({ format }).success).toBe(false);
    expect(ChatExportInput.safeParse({}).success).toBe(false);
    expect(ChatExportInput.safeParse({ format: 'md', extra: 1 }).success).toBe(false);
    expect(ChatExportOutput.safeParse({ markdown: '# T\n', fileName: 't-2026-11-21.md', displayName: 'T-2026-11-21.md' }).success).toBe(true);
    expect(ChatExportOutput.safeParse({ markdown: '', fileName: '', displayName: 'T.md' }).success).toBe(false);
  });

  it('[contracts:chat-export-usage] the usage carries provider, kind, model, model name and the counts per row, plus the total, with no extra field nor negative value', () => {
    const model = { provider: 'openai', providerKind: 'cloud', model: 'gpt-6.2-sol', modelName: 'GPT-6.2 Sol', calls: 2, inputTokens: 1200, outputTokens: 300, costMicros: 5400 };
    const usage = {
      byModel: [model, { ...model, provider: 'ollama', providerKind: 'local', model: 'gemma4', modelName: 'Gemma 4', costMicros: 0 }],
      total: { calls: 4, inputTokens: 2400, outputTokens: 600, costMicros: 5400 },
    };
    expect(ChatUsageOutput.parse(usage)).toEqual(usage);
    expect(ChatUsageOutput.parse({ byModel: [], total: { calls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 } }).byModel).toEqual([]);
    expect(ChatUsageOutput.safeParse({ ...usage, byModel: [{ ...model, costMicros: -1 }] }).success).toBe(false);
    expect(ChatUsageOutput.safeParse({ ...usage, byModel: [{ ...model, providerKind: 'edge' }] }).success).toBe(false);
    expect(ChatUsageOutput.safeParse({ ...usage, byModel: [{ ...model, provider: 'made-up' }] }).success).toBe(false);
    expect(ChatUsageOutput.safeParse({ ...usage, byModel: [{ ...model, modelName: '' }] }).success).toBe(false);
    expect(ChatUsageOutput.safeParse({ ...usage, total: { ...usage.total, model: 'x' } }).success).toBe(false);
  });

  it('[contracts:chat-edit] the task_edit part carries the edit, the task, 1 to 9 changes with their texts and the state; the message carries up to 10 edits', () => {
    const edit = {
      editId: '01a1f3b4-ad97-74f9-821d-0000000000e1',
      taskId: '01a1f3b4-ad97-74f9-821d-000000000012',
      ref: 'TASK-12',
      title: 'Review the contract',
      changes: [
        { field: 'status', label: 'Status', before: 'To do', after: 'In progress' },
        { field: 'dueDate', label: 'Due date', before: '—', after: '27/11/2026' },
      ],
      state: 'applied',
    } as const;
    expect(ChatTaskEdit.parse(edit)).toEqual(edit);
    expect(ChatPart.parse({ type: 'task_edit', ...edit })).toEqual({ type: 'task_edit', ...edit });
    expect(ChatTaskEdit.safeParse({ ...edit, state: 'undone' }).success).toBe(true);
    for (const bad of [
      { ...edit, state: 'pending' },
      { ...edit, changes: [] },
      { ...edit, ref: 'DOC-3' },
      { ...edit, changes: [{ field: 'listId', label: 'List', before: 'A', after: 'B' }] },
      { ...edit, changes: [{ field: 'status', label: 'Status', before: '', after: 'B' }] },
      { ...edit, changes: [{ field: 'status', label: 'Status', before: 'A', after: 'B', value: 'x' }] },
      { ...edit, extra: 1 },
    ]) {
      expect(ChatTaskEdit.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const message = { id: '01a1f3b4-ad97-74f9-821d-0000000000a1', role: 'assistant', status: 'done', markdown: 'I changed it.', createdAt: '2026-11-21T12:00:00.000Z', feedback: null };
    expect(ChatMessageOutput.parse({ ...message, edits: [edit] }).edits).toEqual([edit]);
    expect(CHAT_EDITS_PER_ANSWER_MAX).toBe(10);
    expect(ChatMessageOutput.safeParse({ ...message, edits: Array.from({ length: 11 }, () => edit) }).success).toBe(false);
  });

  it('[contracts:chat-edit] the model request: ref TASK-n, revision and at least one field; status by name and assignee only "me" or none', () => {
    expect(ChatTaskEditInput.parse({ ref: ' TASK-12 ', expectedRevision: 7, changes: { status: 'In progress', assignee: 'me' } })).toEqual({
      ref: 'TASK-12',
      expectedRevision: 7,
      changes: { status: 'In progress', assignee: 'me' },
    });
    expect(ChatTaskEditInput.safeParse({ ref: 'TASK-12', expectedRevision: 7, changes: {} }).success).toBe(false);
    expect(ChatTaskEditInput.safeParse({ ref: 'TASK-12', expectedRevision: 7, changes: { assignee: 'another' } }).success).toBe(false);
    expect(ChatTaskEditInput.safeParse({ ref: 'TASK-12', expectedRevision: 7, changes: { status: '' } }).success).toBe(false);
  });

  it('[contracts:chat-edit] the undo route returns the undone edit, and a change after the edit is the edit_changed_after code', () => {
    const edit = {
      editId: '01a1f3b4-ad97-74f9-821d-0000000000e1',
      taskId: '01a1f3b4-ad97-74f9-821d-000000000012',
      ref: 'TASK-12',
      title: 'Review the contract',
      changes: [{ field: 'priority', label: 'Priority', before: '—', after: 'High' }],
      state: 'undone',
    } as const;
    expect(ChatUndoEditResponse.parse({ edit })).toEqual({ edit });
    expect(ChatUndoEditResponse.safeParse({ edit, replayed: true }).success).toBe(false);
    expect(ChatUndoEditResponse.safeParse({}).success).toBe(false);
    expect(CHAT_EDIT_CHANGED_AFTER).toBe('edit_changed_after');
  });

  it('[contracts:chat-attachments] ChatTaskAttachInput requires TASK-n and FILE-n and ChatTaskEdit caps changes at CHAT_EDIT_CHANGES_MAX', () => {
    expect(ChatTaskAttachInput.parse({ ref: ' TASK-7 ', fileRef: 'FILE-1' })).toEqual({ ref: 'TASK-7', fileRef: 'FILE-1' });
    expect(ChatTaskAttachInput.safeParse({ ref: 'DOC-1', fileRef: 'FILE-1' }).success).toBe(false);
    expect(ChatTaskAttachInput.safeParse({ ref: 'TASK-7', fileRef: 'DOC-1' }).success).toBe(false);
    expect(ChatProposedTask.safeParse({ title: 'Read', description: null, dueDate: null, priority: null, fileRefs: ['FILE-1'] }).success).toBe(false);
    expect(ChatProposedTask.parse({ title: 'Read', description: null, dueDate: null, priority: null }).files).toEqual([]);
    const changes = Array.from({ length: 10 }, () => ({ field: 'priority' as const, label: 'Priority', before: '—', after: 'High' }));
    expect(
      ChatUndoEditResponse.safeParse({
        edit: { editId: ID, taskId: OTHER, ref: 'TASK-1', title: 'T', changes, state: 'applied' },
      }).success,
    ).toBe(false);
  });
});
