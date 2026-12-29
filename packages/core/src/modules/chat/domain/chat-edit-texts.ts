import {
  CHAT_EDIT_FIELDS,
  CHAT_EDIT_VALUE_MAX,
  ChatDocEdit,
  ChatTaskEdit,
  ChatTaskEditChange,
  DocOperationId,
  DocRef,
  FileRef,
  TASK_CHANGE_FIELDS,
  type ChatEditField,
  type Locale,
  type TaskPriority,
  type TaskType,
} from '@physalis/contracts';
import { z } from 'zod';
import { brazilianDate, cut, englishDate } from './chat-sources.ts';
import type { TaskFieldChanges, TaskFieldValues } from '../../tasks/domain/update-task.ts';

export const CHAT_EDIT_OPERATION = 'chat_edit_task';
export const CHAT_EDIT_DOC_OPERATION = 'chat_edit_doc';
export const CHAT_ATTACH_OPERATION = 'chat_attach_file';
export const CHAT_LINK_DOC_OPERATION = 'chat_link_doc';
export const CHAT_UNLINK_DOC_OPERATION = 'chat_unlink_doc';
export const UNDO_CHAT_EDIT_OPERATION = 'undo_chat_edit';
export const BRAIN_SYSTEM_KEY = 'brain';
export const BRAIN_ACTOR_NAME = 'Brain';

export const EMPTY_VALUE = '—';

export function statusKey(name: string): string {
  return name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function statusByName<Status extends { readonly name: string }>(statuses: readonly Status[], name: string): Status | null {
  const key = statusKey(name);
  return statuses.find((status) => statusKey(status.name) === key) ?? null;
}

type TaskFieldEditKey = Exclude<ChatEditField, 'attachment' | 'docLink'>;
const TASK_EDIT_FIELDS = CHAT_EDIT_FIELDS.filter((field): field is TaskFieldEditKey => field !== 'attachment' && field !== 'docLink');

interface EditCardTexts {
  readonly fields: Readonly<Record<TaskFieldEditKey, string>>;
  readonly priority: Readonly<Record<TaskPriority, string>>;
  readonly taskType: Readonly<Record<TaskType, string>>;
  readonly descriptionChanged: string;
  readonly descriptionPrevious: string;
  readonly you: string;
  readonly attachment: string;
  readonly linkedDoc: string;
  readonly date: (iso: string) => string;
  readonly estimate: (minutes: number) => string;
}

const EDIT_CARD_TEXT: Readonly<Record<Locale, EditCardTexts>> = {
  en: {
    fields: {
      title: 'Title',
      descriptionMd: 'Description',
      status: 'Status',
      priority: 'Priority',
      taskType: 'Type',
      startDate: 'Start date',
      dueDate: 'Due date',
      assignee: 'Assignee',
      estimateMinutes: 'Estimate',
    },
    priority: { urgent: 'Urgent', high: 'High', normal: 'Normal' },
    taskType: { task: 'Task', bug: 'Bug', improvement: 'Improvement', research: 'Research', milestone: 'Milestone' },
    descriptionChanged: 'changed',
    descriptionPrevious: 'previous',
    you: 'You',
    attachment: 'Attachment',
    linkedDoc: 'Linked doc',
    date: englishDate,
    estimate: (minutes) => {
      if (minutes < 60) return `${String(minutes)} min`;
      const hours = Math.floor(minutes / 60);
      const rest = minutes % 60;
      return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest).padStart(2, '0')} min`;
    },
  },
  'pt-BR': {
    fields: {
      title: 'Título',
      descriptionMd: 'Descrição',
      status: 'Status',
      priority: 'Prioridade',
      taskType: 'Tipo',
      startDate: 'Início',
      dueDate: 'Prazo',
      assignee: 'Responsável',
      estimateMinutes: 'Estimativa',
    },
    priority: { urgent: 'Urgente', high: 'Alta', normal: 'Normal' },
    taskType: { task: 'Tarefa', bug: 'Bug', improvement: 'Melhoria', research: 'Pesquisa', milestone: 'Marco' },
    descriptionChanged: 'alterada',
    descriptionPrevious: 'previous',
    you: 'Você',
    attachment: 'Anexo',
    linkedDoc: 'Doc ligado',
    date: brazilianDate,
    estimate: (minutes) => {
      if (minutes < 60) return `${String(minutes)} min`;
      const hours = Math.floor(minutes / 60);
      const rest = minutes % 60;
      return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest).padStart(2, '0')}`;
    },
  },
};

export function estimateText(minutes: number, locale: Locale): string {
  return EDIT_CARD_TEXT[locale].estimate(minutes);
}

export interface EditTextLookup {
  readonly statusNames: ReadonlyMap<string, string>;
  readonly actorNames: ReadonlyMap<string, string>;
  readonly personActorId: string;
}

const orEmpty = (text: string | null): string => (text === null || text.trim() === '' ? EMPTY_VALUE : cut(text, CHAT_EDIT_VALUE_MAX));

function valueText(field: TaskFieldEditKey, values: TaskFieldChanges, side: 'before' | 'after', lookup: EditTextLookup, texts: EditCardTexts): string {
  switch (field) {
    case 'title':
      return orEmpty(values.title ?? null);
    case 'descriptionMd': {
      const empty = (values.descriptionMd ?? '').trim() === '';
      if (empty) return EMPTY_VALUE;
      return side === 'after' ? texts.descriptionChanged : texts.descriptionPrevious;
    }
    case 'status':
      return values.statusId === undefined ? EMPTY_VALUE : orEmpty(lookup.statusNames.get(values.statusId) ?? '');
    case 'priority':
      return values.priority === undefined || values.priority === null ? EMPTY_VALUE : texts.priority[values.priority];
    case 'taskType':
      return values.taskType === undefined ? EMPTY_VALUE : texts.taskType[values.taskType];
    case 'startDate':
      return values.startDate === undefined || values.startDate === null ? EMPTY_VALUE : texts.date(values.startDate);
    case 'dueDate':
      return values.dueDate === undefined || values.dueDate === null ? EMPTY_VALUE : texts.date(values.dueDate);
    case 'assignee': {
      const actorId = values.assigneeActorId;
      if (actorId === undefined || actorId === null) return EMPTY_VALUE;
      return actorId === lookup.personActorId ? texts.you : orEmpty(lookup.actorNames.get(actorId) ?? '');
    }
    case 'estimateMinutes':
      return values.estimateMinutes === undefined || values.estimateMinutes === null ? EMPTY_VALUE : texts.estimate(values.estimateMinutes);
  }
}

const SOURCE_FIELD: Readonly<Record<TaskFieldEditKey, keyof TaskFieldChanges>> = {
  title: 'title',
  descriptionMd: 'descriptionMd',
  status: 'statusId',
  priority: 'priority',
  taskType: 'taskType',
  startDate: 'startDate',
  dueDate: 'dueDate',
  assignee: 'assigneeActorId',
  estimateMinutes: 'estimateMinutes',
};

export function editChanges(before: TaskFieldChanges, after: TaskFieldChanges, lookup: EditTextLookup, locale: Locale): ChatTaskEditChange[] {
  const texts = EDIT_CARD_TEXT[locale];
  return TASK_EDIT_FIELDS.filter((field) => SOURCE_FIELD[field] in after).map((field) =>
    ChatTaskEditChange.parse({ field, label: texts.fields[field], before: valueText(field, before, 'before', lookup, texts), after: valueText(field, after, 'after', lookup, texts) }),
  );
}

export function attachmentEditChange(fileRef: string, fileName: string, locale: Locale): ChatTaskEditChange {
  return ChatTaskEditChange.parse({
    field: 'attachment',
    label: EDIT_CARD_TEXT[locale].attachment,
    before: EMPTY_VALUE,
    after: cut(`${fileName} (${fileRef})`, CHAT_EDIT_VALUE_MAX),
  });
}

export function docLinkEditChange(linking: boolean, docRef: string, docTitle: string, locale: Locale): ChatTaskEditChange {
  const doc = cut(`${docRef} · ${docTitle}`, CHAT_EDIT_VALUE_MAX);
  return ChatTaskEditChange.parse({ field: 'docLink', label: EDIT_CARD_TEXT[locale].linkedDoc, before: linking ? EMPTY_VALUE : doc, after: linking ? doc : EMPTY_VALUE });
}

export const ChatTaskEditResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('applied'), edit: ChatTaskEdit, revision: z.int().min(2) }),
  z.strictObject({ kind: z.literal('unchanged'), ref: z.string(), revision: z.int().min(1) }),
  z.strictObject({ kind: z.literal('unknown_status'), ref: z.string(), statuses: z.array(z.string()) }),
]);
export type ChatTaskEditResult = z.infer<typeof ChatTaskEditResult>;

export const ChatTaskAttachResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('applied'), edit: ChatTaskEdit }),
  z.strictObject({ kind: z.literal('already_attached'), ref: z.string(), fileRef: FileRef }),
]);
export type ChatTaskAttachResult = z.infer<typeof ChatTaskAttachResult>;

export const ChatDocLinkResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('applied'), edit: ChatTaskEdit }),
  z.strictObject({ kind: z.literal('already_linked'), ref: z.string(), docRef: DocRef }),
  z.strictObject({ kind: z.literal('not_linked'), ref: z.string(), docRef: DocRef }),
]);
export type ChatDocLinkResult = z.infer<typeof ChatDocLinkResult>;

export const ChatDocEditResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('queued'), ref: DocRef, title: z.string(), operationId: DocOperationId, edit: ChatDocEdit }),
  z.strictObject({ kind: z.literal('unchanged'), ref: DocRef, title: z.string() }),
  z.strictObject({ kind: z.literal('text_not_found'), ref: DocRef }),
  z.strictObject({ kind: z.literal('ambiguous_match'), ref: DocRef }),
  z.strictObject({ kind: z.literal('too_big'), ref: DocRef }),
  z.strictObject({ kind: z.literal('rewrite_too_long'), ref: DocRef }),
]);
export type ChatDocEditResult = z.infer<typeof ChatDocEditResult>;

export const AttachmentEditAfter = z.strictObject({
  attachmentId: z.uuid(),
  fileId: z.uuid(),
  fileRef: FileRef,
  name: z.string(),
});

export const DocLinkEditAfter = z.strictObject({
  docLinkId: z.uuid(),
  docId: z.uuid(),
  docRef: DocRef,
  linked: z.boolean(),
});
export type DocLinkEditAfter = z.infer<typeof DocLinkEditAfter>;

export interface ChatEditTarget {
  readonly conversationId: string;
  readonly messageId: string;
  readonly seq: number;
}

export interface ChatEditOptions {
  readonly hideLocalOnly: boolean;
  readonly now?: Date;
}

export function fieldsStillAfter(current: TaskFieldValues, after: Readonly<Record<string, unknown>>): boolean {
  return TASK_CHANGE_FIELDS.every((field) => !(field in after) || (after[field] ?? null) === (current[field] ?? null));
}

function editLine(edit: ChatTaskEdit): string {
  const changes = edit.changes.map((change) => `${change.label}: ${change.before} → ${change.after}`).join('; ');
  const state = edit.state === 'undone' ? ' (undone by the person)' : '';
  const occurrence =
    edit.occurrence === undefined
      ? ''
      : edit.occurrence.outcome === 'archived'
        ? ` The next occurrence ${edit.occurrence.ref}, created by the edit, was archived on undo.`
        : ` The next occurrence ${edit.occurrence.ref}, created by the edit, was kept: it changed after being created.`;
  return `[Brain edit on ${edit.ref}${state}: ${changes}.${occurrence}]`;
}

export function editHistoryNote(edits: readonly ChatTaskEdit[]): string {
  return edits.map(editLine).join('\n');
}
