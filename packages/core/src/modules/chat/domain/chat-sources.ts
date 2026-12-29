import {
  CHAT_CONTEXT_ITEM_CHARS_MAX,
  CHAT_EXCERPT_MAX,
  CHAT_LIST_TASKS_MAX,
  CHAT_TASK_DESCRIPTION_MAX,
  ChatSource,
  type ChatContextItem,
  type Locale,
  type ReferenceOrigin,
  type StatusGroup,
  type TaskPriority,
} from '@physalis/contracts';
import { stripMarkdown } from '../../brain/domain/search-snippet.ts';
import { joinNamePath } from '../../hierarchy/domain/list-path.ts';

export type SourceDetail = 'full' | 'brief';

const PRIORITY_LABEL: Readonly<Record<TaskPriority, string>> = { urgent: 'urgent', high: 'high', normal: 'normal' };

export function brazilianDate(iso: string): string {
  const [year, month, day] = iso.split('-');
  return `${String(day)}/${String(month)}/${String(year)}`;
}

export function englishDate(iso: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(`${iso}T00:00:00Z`));
}

export function excerptOf(markdown: string): string {
  return stripMarkdown(markdown).replace(/\s+/g, ' ').trim().slice(0, CHAT_EXCERPT_MAX);
}

export function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export function placePath(parts: readonly (string | null)[]): string {
  return joinNamePath(parts.filter((part): part is string => part !== null));
}

export interface AttachmentLine {
  readonly ref: string;
  readonly name: string;
}

function attachmentsLine(attachments: readonly AttachmentLine[]): string {
  return attachments.length === 0 ? '' : `Attachments: ${attachments.map((file) => `${file.ref} (${file.name})`).join(', ')}`;
}

export const CHAT_REFERENCES_MAX = 20;

const REFERENCE_TITLE_MAX = 60;

export interface ReferenceLine {
  readonly ref: string;
  readonly title: string;
  readonly origins: readonly ReferenceOrigin[];
}

const ORIGIN_TEXT: Readonly<Record<ReferenceOrigin, string>> = { linked: 'linked', mentions: 'mentioned here', mentioned_by: 'mentions this item' };

export function referencesLine(references: readonly ReferenceLine[]): string {
  if (references.length === 0) return '';
  return `References: ${references.map((item) => `${item.ref} (${cut(item.title, REFERENCE_TITLE_MAX)}): ${item.origins.map((origin) => ORIGIN_TEXT[origin]).join(', ')}`).join('; ')}`;
}

function compose(blocks: readonly string[]): string {
  return cut(blocks.filter((block) => block !== '').join('\n\n'), CHAT_CONTEXT_ITEM_CHARS_MAX);
}

export interface TaskSourceRow {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
  readonly revision: number;
  readonly description: string;
  readonly statusName: string;
  readonly statusGroup: StatusGroup;
  readonly priority: TaskPriority | null;
  readonly assigneeName: string | null;
  readonly dueDate: string | null;
  readonly spaceId: string;
  readonly path: string;
  readonly localOnly: boolean;
  readonly attachments: readonly AttachmentLine[];
  readonly references: readonly ReferenceLine[];
}

function taskFields(row: TaskSourceRow): string {
  return [
    `Status: ${row.statusName}`,
    ...(row.priority === null ? [] : [`Priority: ${PRIORITY_LABEL[row.priority]}`]),
    `Assignee: ${row.assigneeName ?? 'nobody'}`,
    ...(row.dueDate === null ? [] : [`Due date: ${englishDate(row.dueDate)}`]),
  ].join(' · ');
}

export function taskSource(row: TaskSourceRow, detail: SourceDetail): ChatSource {
  const description = row.description.trim();
  const blocks =
    detail === 'full'
      ? [taskFields(row), description === '' ? '' : `Description:\n${cut(description, CHAT_TASK_DESCRIPTION_MAX)}`, attachmentsLine(row.attachments), referencesLine(row.references)]
      : [taskFields(row), excerptOf(description)];
  return ChatSource.parse({
    kind: 'task',
    id: row.id,
    ref: row.ref,
    title: row.title,
    revision: row.revision,
    where: row.path,
    body: compose(blocks),
    excerpt: excerptOf(description === '' ? row.title : description),
    citable: true,
    localOnly: row.localOnly,
    spaceIds: [row.spaceId],
    mentions: [...row.attachments.map((file) => file.ref), ...row.references.map((item) => item.ref)],
    task: {
      ref: row.ref,
      title: row.title,
      statusName: row.statusName,
      statusGroup: row.statusGroup,
      priority: row.priority,
      assigneeName: row.assigneeName,
      dueDate: row.dueDate,
    },
  });
}

export interface DocSourceRow {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
  readonly revision: number;
  readonly projection: string;
  readonly spaceId: string;
  readonly path: string;
  readonly localOnly: boolean;
  readonly attachments: readonly AttachmentLine[];
  readonly references: readonly ReferenceLine[];
}

function docTrailer(attachments: readonly AttachmentLine[], references: readonly ReferenceLine[]): string[] {
  return [attachmentsLine(attachments), referencesLine(references)].filter((block) => block !== '');
}

function docTextRoom(trailer: readonly string[]): number {
  return CHAT_CONTEXT_ITEM_CHARS_MAX - trailer.join('\n\n').length - 2;
}

export function docReadingIsWhole(markdown: string, attachments: readonly AttachmentLine[], references: readonly ReferenceLine[]): boolean {
  return markdown.trim().length <= docTextRoom(docTrailer(attachments, references));
}

export function docSource(row: DocSourceRow, detail: SourceDetail): ChatSource {
  const trailer = docTrailer(row.attachments, row.references);
  const room = docTextRoom(trailer);
  const text = row.projection.trim();
  return ChatSource.parse({
    kind: 'doc',
    id: row.id,
    ref: row.ref,
    title: row.title,
    revision: row.revision,
    where: row.path,
    body: detail === 'full' ? compose([cut(text, room), ...trailer]) : excerptOf(text),
    excerpt: excerptOf(text === '' ? row.title : text),
    citable: true,
    localOnly: row.localOnly,
    spaceIds: [row.spaceId],
    mentions: [...row.attachments.map((file) => file.ref), ...row.references.map((item) => item.ref)],
    task: null,
  });
}

const NO_TEXT = 'the file has no text';

const NO_TEXT_REASONS: ReadonlyMap<string, string> = new Map([
  ['empty', NO_TEXT],
  ['unsupported', 'the file type has no text reading'],
  ['too_large', 'the file is too large to read its text'],
  ['failed', 'the text of the file could not be read'],
]);

export const FILE_PENDING_NOTE = 'The text is still being read (up to 1 minute after attaching).';

export interface FileChunkRow {
  readonly ordinal: number;
  readonly text: string;
  readonly revision: number;
  readonly extraction: string | null;
  readonly rank: number;
}

export interface FileSourceRow {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
  readonly revision: number;
  readonly mimeType: string;
  readonly ownerRef: string | null;
  readonly spaceIds: readonly string[];
  readonly localOnly: boolean;
  readonly chunks: readonly FileChunkRow[];
}

export function chunkBody(text: string): string {
  const gap = text.indexOf('\n\n');
  return gap < 0 ? '' : text.slice(gap + 2).trim();
}

export function pickFileChunks(chunks: readonly FileChunkRow[], max: number): { readonly text: string; readonly revision: number | null } {
  const ranked = chunks
    .map((chunk) => ({ ...chunk, body: chunkBody(chunk.text) }))
    .filter((chunk) => chunk.body !== '')
    .sort((a, b) => b.rank - a.rank || a.ordinal - b.ordinal);
  const picked: typeof ranked = [];
  let used = 0;
  for (const chunk of ranked) {
    const size = chunk.body.length + 2;
    if (used + size > max) continue;
    picked.push(chunk);
    used += size;
  }
  if (picked.length === 0) return { text: '', revision: null };
  picked.sort((a, b) => a.ordinal - b.ordinal);
  return { text: picked.map((chunk) => chunk.body).join('\n\n'), revision: Math.max(...picked.map((chunk) => chunk.revision)) };
}

const ATTACHMENT_PLACES: Readonly<Record<Locale, (ownerRef: string | null) => string>> = {
  en: (ownerRef) => (ownerRef === null ? 'Conversation attachment' : `Attachment of ${ownerRef}`),
  'pt-BR': (ownerRef) => (ownerRef === null ? 'Anexo da conversa' : `Anexo de ${ownerRef}`),
};

export function fileSource(row: FileSourceRow, detail: SourceDetail, locale: Locale): ChatSource {
  const max = detail === 'full' ? CHAT_CONTEXT_ITEM_CHARS_MAX : CHAT_EXCERPT_MAX * 2;
  const picked = pickFileChunks(row.chunks, max);
  const reason = row.chunks.map((chunk) => NO_TEXT_REASONS.get(chunk.extraction ?? '')).find((value) => value !== undefined) ?? NO_TEXT;
  const note = row.chunks.length === 0 ? FILE_PENDING_NOTE : `No text: ${reason}.`;
  const citable = picked.text !== '';
  return ChatSource.parse({
    kind: 'file',
    id: row.id,
    ref: row.ref,
    title: row.title,
    revision: picked.revision ?? row.revision,
    where: ATTACHMENT_PLACES[locale](row.ownerRef),
    body: citable ? cut(picked.text, CHAT_CONTEXT_ITEM_CHARS_MAX) : note,
    excerpt: citable ? excerptOf(picked.text) : '',
    citable,
    localOnly: row.localOnly,
    spaceIds: row.spaceIds,
    mentions: [],
    task: null,
  });
}

export interface ListTaskLine {
  readonly ref: string;
  readonly title: string;
  readonly statusName: string;
  readonly dueDate: string | null;
}

export interface ListSourceRow {
  readonly id: string;
  readonly name: string;
  readonly spaceId: string;
  readonly path: string;
  readonly localOnly: boolean;
  readonly tasks: readonly ListTaskLine[];
}

export function listSource(row: ListSourceRow): ChatSource {
  const tasks = row.tasks.slice(0, CHAT_LIST_TASKS_MAX);
  const lines = tasks.map((task) => `- ${task.ref} · ${task.title} · ${task.statusName}${task.dueDate === null ? '' : ` · due ${englishDate(task.dueDate)}`}`);
  return ChatSource.parse({
    kind: 'list',
    id: row.id,
    ref: null,
    title: row.name,
    revision: 1,
    where: row.path,
    body: compose([tasks.length === 0 ? 'No open tasks.' : `Open tasks:\n${lines.join('\n')}`]),
    excerpt: '',
    citable: false,
    localOnly: row.localOnly,
    spaceIds: [row.spaceId],
    mentions: tasks.map((task) => task.ref),
    task: null,
  });
}

export function contextItemOf(source: ChatSource): ChatContextItem {
  return { kind: source.kind, id: source.id, label: source.title, hint: source.ref ?? source.where };
}
