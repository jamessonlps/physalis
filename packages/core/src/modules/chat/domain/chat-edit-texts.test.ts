import { ActorId, CHAT_EDIT_VALUE_MAX, ChatMessageOutput, ChatTaskEditChange, StatusId, type ChatTaskEdit } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { historyOf, messageOutputOf } from './chat.ts';
import {
  attachmentEditChange,
  AttachmentEditAfter,
  CHAT_LINK_DOC_OPERATION,
  CHAT_UNLINK_DOC_OPERATION,
  ChatDocLinkResult,
  ChatTaskAttachResult,
  DocLinkEditAfter,
  docLinkEditChange,
  ChatTaskEditResult,
  editChanges,
  editHistoryNote,
  estimateText,
  fieldsStillAfter,
  statusByName,
  statusKey,
  type EditTextLookup,
} from './chat-edit-texts.ts';
import { chatMarkdown } from './chat-markdown.ts';

const PERSON = ActorId.parse('01a1f3b4-ad97-74f9-821d-0000000000b1');
const OTHER = ActorId.parse('01a1f3b4-ad97-74f9-821d-0000000000b2');
const STATUS_A = StatusId.parse('01a1f3b4-ad97-74f9-821d-0000000000c1');
const STATUS_B = StatusId.parse('01a1f3b4-ad97-74f9-821d-0000000000c2');

const lookup: EditTextLookup = {
  statusNames: new Map([
    [STATUS_A, 'To do'],
    [STATUS_B, 'In progress'],
  ]),
  actorNames: new Map([[OTHER, 'Carla']]),
  personActorId: PERSON,
};

describe('the Brain edit: pure rules', () => {
  it('[ai:chat-update-task] the status by name, ignoring case, accents and spaces; what does not exist is null', () => {
    const statuses = [{ name: 'Para fazer' }, { name: 'Em andamento' }, { name: 'Concluída' }];
    expect(statusKey('  CONCLUÍDA ')).toBe('concluida');
    expect(statusByName(statuses, 'concluida')).toEqual({ name: 'Concluída' });
    expect(statusByName(statuses, 'em   ANDAMENTO')).toEqual({ name: 'Em andamento' });
    expect(statusByName(statuses, 'Bloqueada')).toBeNull();
  });

  it('[ai:chat-update-task] the text changes: in the order of the card, only the changed fields, with the status name, the Brazilian date, the priority and the type in Portuguese, "You", "—" and the description without its text', () => {
    const changes = editChanges(
      { title: 'Before', descriptionMd: '', statusId: STATUS_A, priority: null, taskType: 'task', startDate: '2026-11-20', dueDate: null, assigneeActorId: OTHER, estimateMinutes: null },
      { title: 'After', descriptionMd: 'New text', statusId: STATUS_B, priority: 'urgent', taskType: 'milestone', startDate: null, dueDate: '2026-11-27', assigneeActorId: PERSON, estimateMinutes: 45 },
      lookup,
      'pt-BR',
    );
    expect(changes).toEqual([
      { field: 'title', label: 'Título', before: 'Before', after: 'After' },
      { field: 'descriptionMd', label: 'Descrição', before: '—', after: 'alterada' },
      { field: 'status', label: 'Status', before: 'To do', after: 'In progress' },
      { field: 'priority', label: 'Prioridade', before: '—', after: 'Urgente' },
      { field: 'taskType', label: 'Tipo', before: 'Tarefa', after: 'Marco' },
      { field: 'startDate', label: 'Início', before: '20/11/2026', after: '—' },
      { field: 'dueDate', label: 'Prazo', before: '—', after: '27/11/2026' },
      { field: 'assignee', label: 'Responsável', before: 'Carla', after: 'Você' },
      { field: 'estimateMinutes', label: 'Estimativa', before: '—', after: '45 min' },
    ]);
    expect(editChanges({ descriptionMd: 'Text', assigneeActorId: PERSON, estimateMinutes: 120 }, { descriptionMd: '', assigneeActorId: null, estimateMinutes: 135 }, lookup, 'pt-BR')).toEqual([
      { field: 'descriptionMd', label: 'Descrição', before: 'previous', after: '—' },
      { field: 'assignee', label: 'Responsável', before: 'Você', after: '—' },
      { field: 'estimateMinutes', label: 'Estimativa', before: '2 h', after: '2 h 15' },
    ]);
    expect(editChanges({ statusId: StatusId.parse('01a1f3b4-ad97-74f9-821d-0000000000c9'), assigneeActorId: ActorId.parse('01a1f3b4-ad97-74f9-821d-0000000000b9'), title: 'x'.repeat(400) }, { statusId: STATUS_A, assigneeActorId: OTHER, title: 'short' }, lookup, 'pt-BR')).toEqual([
      { field: 'title', label: 'Título', before: `${'x'.repeat(299)}…`, after: 'short' },
      { field: 'status', label: 'Status', before: '—', after: 'To do' },
      { field: 'assignee', label: 'Responsável', before: '—', after: 'Carla' },
    ]);
    expect(editChanges({}, { priority: 'high', taskType: 'bug', statusId: STATUS_B }, lookup, 'pt-BR')).toEqual([
      { field: 'status', label: 'Status', before: '—', after: 'In progress' },
      { field: 'priority', label: 'Prioridade', before: '—', after: 'Alta' },
      { field: 'taskType', label: 'Tipo', before: '—', after: 'Bug' },
    ]);
    expect(editChanges({}, { title: 'New', descriptionMd: 'x', startDate: '2026-11-01', dueDate: '2026-11-02', estimateMinutes: 60 }, lookup, 'pt-BR').map((change) => change.before)).toEqual(['—', '—', '—', '—', '—']);
    expect(estimateText(0, 'pt-BR')).toBe('0 min');
    expect(ChatTaskEditResult.safeParse({ kind: 'unknown_status', ref: 'TASK-1', statuses: ['A'] }).success).toBe(true);
    expect(attachmentEditChange('FILE-1', 'proposta.pdf', 'pt-BR')).toEqual({
      field: 'attachment',
      label: 'Anexo',
      before: '—',
      after: 'proposta.pdf (FILE-1)',
    });
    expect(
      AttachmentEditAfter.safeParse({
        attachmentId: '01a1f3b4-ad97-74f9-821d-0000000000e1',
        fileId: '01a1f3b4-ad97-74f9-821d-0000000000f1',
        fileRef: 'FILE-1',
        name: 'proposta.pdf',
      }).success,
    ).toBe(true);
    expect(ChatTaskAttachResult.safeParse({ kind: 'already_attached', ref: 'TASK-1', fileRef: 'FILE-1' }).success).toBe(true);
  });

  const EDIT: ChatTaskEdit = {
    editId: '01a1f3b4-ad97-74f9-821d-0000000000e1',
    taskId: '01a1f3b4-ad97-74f9-821d-000000000012',
    ref: 'TASK-12',
    title: 'Review the contract',
    changes: [{ field: 'status', label: 'Status', before: 'To do', after: 'In progress' }],
    state: 'applied',
  };

  it('[ai:chat-update-task] the read reply brings the task_edit parts as edits, in order; without an edit, the field does not appear', () => {
    const stored = (parts: unknown[]) => ({ id: '01a1f3b4-ad97-74f9-821d-0000000000a1', seq: 2, role: 'assistant' as const, status: 'done' as const, parts, createdAt: new Date('2026-11-21T12:00:00Z'), provider: 'fake', model: 'fake-chat', errorCode: null });
    const second = { ...EDIT, editId: '01a1f3b4-ad97-74f9-821d-0000000000e2', state: 'undone' as const };
    const output = messageOutputOf(stored([{ type: 'text', text: 'I changed it.' }, { type: 'task_edit', ...EDIT }, { type: 'task_edit', ...second }]), null);
    expect(output.edits).toEqual([EDIT, second]);
    expect(messageOutputOf(stored([{ type: 'text', text: 'Oi' }]), null)).not.toHaveProperty('edits');
  });

  it('[ai:chat-update-task] the exported Markdown shows each edit with its changes, and the undone one carries the mark', () => {
    const answer = ChatMessageOutput.parse({
      id: '01a1f3b4-ad97-74f9-821d-0000000000a1',
      role: 'assistant',
      status: 'done',
      markdown: 'I changed it.',
      createdAt: '2026-11-21T12:00:00.000Z',
      feedback: null,
      edits: [EDIT, { ...EDIT, ref: 'TASK-13', state: 'undone' }],
    });
    const plain = ChatMessageOutput.parse({ ...answer, id: '01a1f3b4-ad97-74f9-821d-0000000000a2', edits: undefined, markdown: 'No edit.' });
    const text = chatMarkdown({ title: 'Adjustments', timeZone: 'America/Sao_Paulo', locale: 'pt-BR', messages: [answer, plain] });
    expect(text).toContain('No edit.');
    expect(text.match(/Edição do Brain/g)).toHaveLength(2);
    expect(text).toContain('**Edição do Brain:** TASK-12 — Review the contract\n- Status: To do → In progress');
    expect(text).toContain('**Edição do Brain:** TASK-13 — Review the contract (desfeita)\n- Status: To do → In progress');
  });

  it('[ai:chat-update-task] the undo checks field by field: it holds while each field of the edit still has the value from after; another field does not matter', () => {
    const current = { title: 'New', descriptionMd: '', statusId: STATUS_B, priority: null, taskType: 'task', startDate: null, dueDate: '2026-11-27', assigneeActorId: null, estimateMinutes: null } as const;
    expect(fieldsStillAfter(current, { statusId: STATUS_B, dueDate: '2026-11-27' })).toBe(true);
    expect(fieldsStillAfter(current, { priority: null })).toBe(true);
    expect(fieldsStillAfter(current, { statusId: STATUS_A })).toBe(false);
    expect(fieldsStillAfter(current, { title: 'Old', statusId: STATUS_B })).toBe(false);
  });

  it('[ai:chat-update-task] the history of the model carries the edits with the current state, even in the response that failed; without a note, as before', () => {
    const kept = { ...EDIT, state: 'undone' as const, occurrence: { taskId: EDIT.taskId, ref: 'TASK-13', title: 'Next one', outcome: 'kept' as const } };
    const archived = { ...kept, occurrence: { ...kept.occurrence, outcome: 'archived' as const } };
    expect(editHistoryNote([EDIT])).toBe('[Brain edit on TASK-12: Status: To do → In progress.]');
    expect(editHistoryNote([kept, archived])).toBe(
      '[Brain edit on TASK-12 (undone by the person): Status: To do → In progress. The next occurrence TASK-13, created by the edit, was kept: it changed after being created.]\n' +
        '[Brain edit on TASK-12 (undone by the person): Status: To do → In progress. The next occurrence TASK-13, created by the edit, was archived on undo.]',
    );
    const base = { parts: [{ type: 'text', text: 'Oi' }], createdAt: new Date('2026-11-21T12:00:00Z'), provider: null, model: null, errorCode: null };
    const messages = [
      { ...base, id: 'q1', seq: 1, role: 'user' as const, status: null },
      { ...base, id: 'a1', seq: 2, role: 'assistant' as const, status: 'failed' as const, parts: [] },
      { ...base, id: 'a2', seq: 3, role: 'assistant' as const, status: 'done' as const, parts: [{ type: 'text', text: 'I changed it.' }] },
      { ...base, id: 'a3', seq: 4, role: 'assistant' as const, status: 'failed' as const, parts: [] },
    ];
    expect(historyOf(messages, 10_000, new Map([['a1', 'note 1'], ['a2', 'note 2']])).map((turn) => turn.text)).toEqual(['Oi', 'note 1', 'I changed it.\n\nnote 2']);
    expect(historyOf(messages, 10_000).map((turn) => turn.text)).toEqual(['Oi', 'I changed it.']);
  });
});

describe('the Brain link between a task and a doc: pure rules', () => {
  const EDIT = '01a1f3b4-ad97-74f9-821d-0000000000e1';
  const DOC = '01a1f3b4-ad97-74f9-821d-0000000000f1';

  it('[core:chat-edit-texts-locale] formats every edit card field, priority, task type, estimate, date, attachment and doc link in both locales', () => {
    const enChanges = editChanges(
      { title: 'Before', descriptionMd: 'Old text', statusId: STATUS_A, priority: 'normal', taskType: 'improvement', startDate: '2026-10-27', dueDate: null, assigneeActorId: OTHER, estimateMinutes: 120 },
      { title: 'After', descriptionMd: 'New text', statusId: STATUS_B, priority: 'urgent', taskType: 'research', startDate: null, dueDate: '2026-11-05', assigneeActorId: PERSON, estimateMinutes: 90 },
      lookup,
      'en',
    );
    expect(enChanges).toEqual([
      { field: 'title', label: 'Title', before: 'Before', after: 'After' },
      { field: 'descriptionMd', label: 'Description', before: 'previous', after: 'changed' },
      { field: 'status', label: 'Status', before: 'To do', after: 'In progress' },
      { field: 'priority', label: 'Priority', before: 'Normal', after: 'Urgent' },
      { field: 'taskType', label: 'Type', before: 'Improvement', after: 'Research' },
      { field: 'startDate', label: 'Start date', before: 'Oct 27, 2026', after: '—' },
      { field: 'dueDate', label: 'Due date', before: '—', after: 'Nov 5, 2026' },
      { field: 'assignee', label: 'Assignee', before: 'Carla', after: 'You' },
      { field: 'estimateMinutes', label: 'Estimate', before: '2 h', after: '1 h 30 min' },
    ]);
    expect(editChanges({ priority: 'high', taskType: 'task' }, { priority: null, taskType: 'milestone' }, lookup, 'en')).toEqual([
      { field: 'priority', label: 'Priority', before: 'High', after: '—' },
      { field: 'taskType', label: 'Type', before: 'Task', after: 'Milestone' },
    ]);
    expect(editChanges({}, { taskType: 'bug' }, lookup, 'en')).toEqual([{ field: 'taskType', label: 'Type', before: '—', after: 'Bug' }]);
    expect(estimateText(45, 'en')).toBe('45 min');
    expect(estimateText(60, 'en')).toBe('1 h');
    expect(estimateText(125, 'en')).toBe('2 h 05 min');
    expect(estimateText(125, 'pt-BR')).toBe('2 h 05');
    expect(attachmentEditChange('FILE-1', 'proposal.pdf', 'en')).toEqual({
      field: 'attachment',
      label: 'Attachment',
      before: '—',
      after: 'proposal.pdf (FILE-1)',
    });
    expect(docLinkEditChange(true, 'DOC-5', 'Launch plan', 'en')).toEqual({
      field: 'docLink',
      label: 'Linked doc',
      before: '—',
      after: 'DOC-5 · Launch plan',
    });
    expect(docLinkEditChange(false, 'DOC-5', 'Launch plan', 'en')).toEqual({
      field: 'docLink',
      label: 'Linked doc',
      before: 'DOC-5 · Launch plan',
      after: '—',
    });
  });

  it('[core:chat-doc-link-texts] the card says "Doc linked" from nothing to "DOC-5 · title" on linking, and the reverse on unlinking', () => {
    expect(docLinkEditChange(true, 'DOC-5', 'Plano de lançamento', 'pt-BR')).toEqual({ field: 'docLink', label: 'Doc ligado', before: '—', after: 'DOC-5 · Plano de lançamento' });
    expect(docLinkEditChange(false, 'DOC-5', 'Plano de lançamento', 'pt-BR')).toEqual({ field: 'docLink', label: 'Doc ligado', before: 'DOC-5 · Plano de lançamento', after: '—' });
  });

  it('[core:chat-doc-link-texts] a long title is cut to the limit of the card value, with the mark of the cut, and the card still parses', () => {
    const change = docLinkEditChange(true, 'DOC-12', 'T'.repeat(400), 'pt-BR');
    expect(change.after).toHaveLength(CHAT_EDIT_VALUE_MAX);
    expect(change.after.startsWith('DOC-12 · TTT')).toBe(true);
    expect(change.after.endsWith('…')).toBe(true);
    expect(ChatTaskEditChange.safeParse(change).success).toBe(true);
  });

  it('[core:chat-doc-link-texts] the operations of the two writes, and the shape of the stored edit apart from the attachment and field edits', () => {
    expect([CHAT_LINK_DOC_OPERATION, CHAT_UNLINK_DOC_OPERATION]).toEqual(['chat_link_doc', 'chat_unlink_doc']);
    const shape = { docLinkId: EDIT, docId: DOC, docRef: 'DOC-5', linked: true };
    expect(DocLinkEditAfter.safeParse(shape).success).toBe(true);
    expect(DocLinkEditAfter.safeParse({ ...shape, linked: false }).success).toBe(true);
    expect(DocLinkEditAfter.safeParse({ ...shape, extra: 1 }).success).toBe(false);
    expect(DocLinkEditAfter.safeParse({ ...shape, docRef: 'TASK-5' }).success).toBe(false);
    expect(DocLinkEditAfter.safeParse({ title: 'x' }).success).toBe(false);
    expect(AttachmentEditAfter.safeParse(shape).success).toBe(false);
  });

  it('[core:chat-doc-link-texts] the results: applied (with the card), already linked and not linked', () => {
    expect(ChatDocLinkResult.safeParse({ kind: 'already_linked', ref: 'TASK-1', docRef: 'DOC-5' }).success).toBe(true);
    expect(ChatDocLinkResult.safeParse({ kind: 'not_linked', ref: 'TASK-1', docRef: 'DOC-5' }).success).toBe(true);
    expect(ChatDocLinkResult.safeParse({ kind: 'not_linked', ref: 'TASK-1', docRef: 'FILE-5' }).success).toBe(false);
    expect(ChatDocLinkResult.safeParse({ kind: 'applied' }).success).toBe(false);
  });
});
