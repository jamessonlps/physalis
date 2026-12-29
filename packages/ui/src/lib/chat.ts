import { m } from '@physalis/i18n';
import type { ChatDocCardState, ChatDocEditItem, LinkDestination, Priority, StatusGroup } from '#lib/domain';
import { formatFixedNumber, formatInteger, formatTimeLeft } from '#lib/format';

export type ChatContextKind = 'task' | 'list' | 'doc' | 'file';

export const CHAT_CONTEXT_KINDS: readonly ChatContextKind[] = ['task', 'list', 'doc', 'file'];

export const CHAT_CONTEXT_KIND_LABEL: Record<ChatContextKind, string> = {
  task: m.chat.contextKindTask,
  list: m.chat.contextKindList,
  doc: m.chat.contextKindDoc,
  file: m.chat.contextKindFile,
};

export const CHAT_CONTEXT_KIND_PLURAL_LABEL: Record<ChatContextKind, string> = {
  task: m.chat.contextKindTasks,
  list: m.chat.contextKindLists,
  doc: m.chat.contextKindDocs,
  file: m.chat.contextKindFiles,
};

export interface ChatContextItem {
  kind: ChatContextKind;
  id: string;
  label: string;
  hint?: string;
  upload?: ChatContextUpload;
}

export interface ChatContextUpload {
  status: 'uploading' | 'failed';
  progress: number;
  error: string | null;
}

export function isUploadingContext(items: readonly ChatContextItem[]): boolean {
  return items.some((item) => item.upload?.status === 'uploading');
}

export function contextKey(item: Pick<ChatContextItem, 'kind' | 'id'>): string {
  return `${item.kind}:${item.id}`;
}

export interface ChatModel {
  id: string;
  name: string;
  description?: string;
}

export interface ChatProvider {
  id: string;
  name: string;
  kind: 'cloud' | 'local';
  models: ChatModel[];
  unavailable?: string;
}

export interface ChatSelection {
  providerId: string;
  modelId: string;
}

export function findChatModel(
  providers: ChatProvider[],
  selection: ChatSelection,
): { provider: ChatProvider; model: ChatModel } | null {
  const provider = providers.find((item) => item.id === selection.providerId);
  const model = provider?.models.find((item) => item.id === selection.modelId);
  return provider && model ? { provider, model } : null;
}

export type CitationKind = 'task' | 'doc' | 'file' | 'note';

export const CITATION_KIND_LABEL: Record<CitationKind, string> = {
  task: m.chat.citationTask,
  doc: m.chat.citationDoc,
  file: m.chat.citationFile,
  note: m.chat.citationNote,
};

export interface ChatCitation {
  n: number;
  kind: CitationKind;
  ref: string;
  title: string;
  revision: number;
  excerpt: string;
  where?: string;
  downloadUrl?: string;
}

export function citationOpenAction(citation: Pick<ChatCitation, 'kind' | 'downloadUrl'>, canOpenItem: boolean): 'link' | 'button' | null {
  if (citation.kind === 'file') return citation.downloadUrl === undefined || citation.downloadUrl === '' ? null : 'link';
  if (citation.kind === 'note') return null;
  return canOpenItem ? 'button' : null;
}

export function citationOpenLabel(citation: Pick<ChatCitation, 'ref'>): string {
  return m.chat.openName({ name: citation.ref });
}

export type ChatPageLoadState = 'idle' | 'loading' | 'error';

export interface EarlierAnchor {
  conversationId: string | null;
  height: number;
  top: number;
}

export function earlierScrollTop(anchor: EarlierAnchor, conversationId: string | null, scrollHeight: number): number | null {
  return anchor.conversationId === conversationId ? anchor.top + (scrollHeight - anchor.height) : null;
}

export function moreConversationsText(state: ChatPageLoadState): string {
  if (state === 'loading') return m.chat.loadingConversations;
  if (state === 'error') return m.chat.conversationsFailed;
  return m.chat.moreConversations;
}

export function earlierMessagesText(state: ChatPageLoadState): string {
  if (state === 'loading') return m.chat.loadingEarlier;
  if (state === 'error') return m.chat.earlierFailed;
  return m.chat.earlierMessages;
}

export type ChatToolKind = 'search' | 'read' | 'write' | 'propose';

export type ChatToolStatus = 'running' | 'done' | 'failed';

export interface ChatToolCall {
  id: string;
  kind: ChatToolKind;
  label: string;
  resultCount?: number;
  status: ChatToolStatus;
}

export interface ChatTaskItem {
  ref: string;
  title: string;
  statusName: string;
  statusGroup: StatusGroup;
  priority?: Priority;
  assigneeName?: string;
  dueDate?: string;
}

export interface ChatProposalFile {
  ref: string;
  name: string;
}

export interface ChatProposalTask {
  title: string;
  description: string | null;
  dueDate: string | null;
  priority: 'urgent' | 'high' | 'normal' | null;
  files?: ChatProposalFile[];
}

export interface ChatProposalOutcome {
  state: 'accepted' | 'discarded' | 'superseded';
  listId: string | null;
  tasks: { id: string; ref: string; title: string }[];
}

export interface ChatTaskProposalItem {
  proposalId: string;
  listId: string | null;
  tasks: ChatProposalTask[];
  replaces?: boolean;
  outcome: ChatProposalOutcome | null;
}

export interface ChatProposalListOption {
  id: string;
  name: string;
  path: string;
}

export interface ChatProposalAcceptInput {
  listId: string;
  taskIndexes: number[];
}

export function proposalCreateLabel(count: number): string {
  return count <= 0 ? m.chat.createNoTasks : m.chat.createTasks({ count });
}

export function proposalAcceptedText(count: number, listName: string | null): string {
  return listName === null ? m.chat.createdCount({ count }) : m.chat.createdCountIn({ count, list: listName });
}

export function proposalDiscardedText(): string {
  return m.chat.proposalDiscarded;
}

export function proposalSupersededText(): string {
  return m.chat.proposalSuperseded;
}

export function proposalPendingHint(replaces: boolean): string {
  return replaces ? m.chat.proposalReplaces : m.chat.proposalPending;
}

export function proposalFilesLabel(title: string): string {
  return m.chat.proposalFiles({ title });
}

export function proposalListChoice(
  chosen: string | null,
  suggested: string | null,
  options: readonly ChatProposalListOption[],
): string | null {
  if (chosen !== null) return chosen;
  return suggested !== null && options.some((option) => option.id === suggested) ? suggested : null;
}

export function proposalAcceptInput(listId: string | null, checked: readonly boolean[]): ChatProposalAcceptInput | null {
  if (listId === null) return null;
  const taskIndexes = checked.flatMap((value, index) => (value ? [index] : []));
  return taskIndexes.length === 0 ? null : { listId, taskIndexes };
}

export function proposalPriorityBadge(priority: ChatProposalTask['priority']): 'urgent' | 'high' | null {
  return priority === 'urgent' || priority === 'high' ? priority : null;
}

export interface ChatTaskEditChange {
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface ChatTaskEditItem {
  editId: string;
  taskId: string;
  ref: string;
  title: string;
  changes: ChatTaskEditChange[];
  state: 'applied' | 'undone';
}

export function taskEditBadgeText(): string {
  return m.chat.editedByBrain;
}

export function taskEditStateText(state: ChatTaskEditItem['state']): string | null {
  return state === 'undone' ? m.chat.undone : null;
}

export function taskEditValueText(value: string): string {
  return value.trim() === '' ? '—' : value;
}

export function taskEditChangeText(change: Pick<ChatTaskEditChange, 'label' | 'before' | 'after'>): string {
  return `${change.label}: ${taskEditValueText(change.before)} → ${taskEditValueText(change.after)}`;
}

export function taskEditUndoLabel(undoing: boolean): string {
  return undoing ? m.chat.undoing : m.common.undo;
}

export type ChatDocActionKind = 'archive' | 'delete' | 'restore' | 'restore_from_trash';

export type { ChatDocCardState };

export interface ChatDocActionItem {
  actionId: string;
  docId: string;
  ref: string;
  title: string;
  action: ChatDocActionKind;
  state: 'applied' | 'undone';
  docState: ChatDocCardState;
}

const DOC_ACTION_TEXT: Record<ChatDocActionKind, string> = {
  archive: m.chat.docArchived,
  delete: m.chat.docTrashed,
  restore: m.chat.docRestoredArchived,
  restore_from_trash: m.chat.docRestoredTrash,
};

export function docActionText(action: ChatDocActionKind): string {
  return DOC_ACTION_TEXT[action];
}

export function docActionBadgeText(): string {
  return m.chat.doneByBrain;
}

export function docActionGoneText(): string {
  return m.chat.docGone;
}

export type ChatStructureActionKind = 'create_folder' | 'create_list' | 'move_folder' | 'move_list' | 'move_doc' | 'reorder_space';

export type ChatStructureNodeKind = 'space' | 'folder' | 'list' | 'doc';

export interface ChatStructureActionItem {
  actionId: string;
  action: ChatStructureActionKind;
  nodeKind: ChatStructureNodeKind;
  nodeId: string;
  ref: string | null;
  name: string;
  from: string[] | null;
  to: string[] | null;
  reordered: boolean;
  state: 'applied' | 'undone';
  nodeState: ChatDocCardState;
}

const STRUCTURE_ACTION_TEXT: Record<ChatStructureActionKind, string> = {
  create_folder: m.chat.createdFolder,
  create_list: m.chat.createdList,
  move_folder: m.chat.movedFolder,
  move_list: m.chat.movedList,
  move_doc: m.chat.movedDoc,
  reorder_space: m.chat.reorderedSpace,
};

const STRUCTURE_REORDER_TEXT: Record<ChatStructureNodeKind, string> = {
  space: m.chat.reorderedSpace,
  folder: m.chat.reorderedFolder,
  list: m.chat.reorderedList,
  doc: m.chat.reorderedDoc,
};

export function structureActionText(action: Pick<ChatStructureActionItem, 'action' | 'nodeKind' | 'reordered'>): string {
  return action.reordered ? STRUCTURE_REORDER_TEXT[action.nodeKind] : STRUCTURE_ACTION_TEXT[action.action];
}

function pathText(path: readonly string[]): string {
  return path.join(' › ');
}

export function structureActionPlaceText(action: Pick<ChatStructureActionItem, 'from' | 'to' | 'reordered'>): string | null {
  if (action.to === null) return null;
  if (action.from === null || action.reordered) return m.chat.placeIn({ path: pathText(action.to) });
  return m.chat.placeFromTo({ from: pathText(action.from), to: pathText(action.to) });
}

export function structureActionStateText(action: Pick<ChatStructureActionItem, 'action' | 'state'>): string | null {
  if (action.state !== 'undone') return null;
  if (action.action === 'create_folder') return m.chat.folderArchived;
  if (action.action === 'create_list') return m.chat.listArchived;
  return taskEditStateText(action.state);
}

export function structureActionName(action: Pick<ChatStructureActionItem, 'name' | 'ref' | 'nodeState'>): string {
  return action.nodeState === 'gone' && action.ref !== null ? action.ref : action.name;
}

export function structureActionLink(action: Pick<ChatStructureActionItem, 'nodeKind' | 'nodeId' | 'ref' | 'nodeState'>): LinkDestination | null {
  if (action.nodeState !== 'active') return null;
  switch (action.nodeKind) {
    case 'list':
      return { kind: 'list', listId: action.nodeId };
    case 'doc':
      return { kind: 'doc', docId: action.ref ?? action.nodeId };
    case 'folder':
    case 'space':
      return { kind: 'docs', location: { kind: action.nodeKind, id: action.nodeId } };
  }
}

export function structureActionUndoable(action: Pick<ChatStructureActionItem, 'state' | 'nodeState'>): boolean {
  return action.state === 'applied' && action.nodeState === 'active';
}

export interface ChatUsageRow {
  provider: string;
  providerName: string;
  providerKind: 'cloud' | 'local';
  model: string;
  modelName: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
}

export interface ChatUsage {
  rows: ChatUsageRow[];
  total: { calls: number; inputTokens: number; outputTokens: number; costMicros: number };
}

export function formatUsageCost(micros: number): string {
  return m.chat.usageAmount({ amount: formatFixedNumber(micros / 1_000_000, 4) });
}

export function formatUsageTokens(tokens: number): string {
  return formatInteger(tokens);
}

export function usageRowCostText(row: Pick<ChatUsageRow, 'providerKind' | 'costMicros'>): string {
  return row.providerKind === 'local' ? m.chat.usageFree : formatUsageCost(row.costMicros);
}

export function usageTotalCostText(usage: ChatUsage): string {
  const allLocal = usage.rows.length > 0 && usage.rows.every((row) => row.providerKind === 'local');
  return allLocal ? m.chat.usageFree : formatUsageCost(usage.total.costMicros);
}

export function usageButtonText(usage: ChatUsage | null | undefined): string | null {
  if (usage === null || usage === undefined || usage.rows.length === 0) return null;
  return usageTotalCostText(usage);
}

export function usageStateText(kind: 'loading' | 'error' | 'empty'): string {
  if (kind === 'loading') return m.chat.usageLoading;
  if (kind === 'error') return m.chat.usageFailed;
  return m.chat.usageEmpty;
}

export type ChatRating = 'up' | 'down';

export const CHAT_FEEDBACK_REASONS = [
  'not-found',
  'wrong-source',
  'missing-context',
  'wrong-reasoning',
  'outdated',
  'other',
] as const;

export type ChatFeedbackReason = (typeof CHAT_FEEDBACK_REASONS)[number];

export const CHAT_FEEDBACK_REASON_LABEL: Record<ChatFeedbackReason, string> = {
  'not-found': m.chat.reasonNotFound,
  'wrong-source': m.chat.reasonWrongSource,
  'missing-context': m.chat.reasonMissingContext,
  'wrong-reasoning': m.chat.reasonWrongReasoning,
  outdated: m.chat.reasonOutdated,
  other: m.chat.reasonOther,
};

export interface ChatFeedback {
  rating: ChatRating;
  reason?: ChatFeedbackReason;
  note?: string;
}

export type ChatMessageStatus = 'streaming' | 'done' | 'stopped' | 'failed';

export interface ChatMessageData {
  id: string;
  role: 'user' | 'assistant';
  markdown: string;
  createdAt: string;
  status?: ChatMessageStatus;
  context?: ChatContextItem[];
  toolCalls?: ChatToolCall[];
  citations?: ChatCitation[];
  tasks?: ChatTaskItem[];
  proposal?: ChatTaskProposalItem;
  edits?: ChatTaskEditItem[];
  docActions?: ChatDocActionItem[];
  docEdits?: readonly ChatDocEditItem[];
  structureActions?: ChatStructureActionItem[];
  unsupportedClaims?: number;
  model?: string;
  feedback?: ChatFeedback | null;
  followUps?: string[];
}

export interface ChatConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
  preview: string;
}

export interface ChatConversation {
  id: string | null;
  title: string;
  messages: ChatMessageData[];
}

export type ChatRetryReason = 'provider' | 'busy' | 'interrupted' | 'network' | 'unexpected';

export type ChatFailure =
  | { kind: 'limit'; providerId: string; limit?: string; resetsAt?: string }
  | { kind: 'retry'; reason: ChatRetryReason }
  | { kind: 'setup' }
  | { kind: 'policy' };

const RETRY_BODY: Record<ChatRetryReason, string> = {
  provider: m.chat.retryProvider,
  busy: m.chat.retryBusy,
  interrupted: m.chat.retryInterrupted,
  network: m.chat.retryNetwork,
  unexpected: m.chat.retryUnexpected,
};

export function chatFailureText(failure: ChatFailure, now: string): { title: string; body: string } {
  switch (failure.kind) {
    case 'limit':
      return {
        title: m.chat.limitTitle,
        body:
          failure.limit === undefined || failure.resetsAt === undefined
            ? m.chat.limitBody
            : m.chat.limitBodyRenews({ limit: failure.limit, left: formatTimeLeft(failure.resetsAt, now) }),
      };
    case 'retry':
      return { title: m.chat.noResponseTitle, body: RETRY_BODY[failure.reason] };
    case 'setup':
      return {
        title: m.chat.setupTitle,
        body: m.chat.setupBody,
      };
    case 'policy':
      return {
        title: m.chat.policyTitle,
        body: m.chat.policyBody,
      };
  }
}

export function chatFailureBlocks(failure: ChatFailure | null, selection: ChatSelection): boolean {
  if (failure?.kind !== 'limit') return false;
  const { providerId } = failure;
  return providerId === selection.providerId;
}

export interface ChatSuggestion {
  id: string;
  title: string;
  prompt: string;
}

export const CHAT_SUGGESTIONS: readonly ChatSuggestion[] = [
  { id: 's-due', title: m.chat.suggestDueTitle, prompt: m.chat.suggestDuePrompt },
  { id: 's-assignee', title: m.chat.suggestUnassignedTitle, prompt: m.chat.suggestUnassignedPrompt },
  { id: 's-overdue', title: m.chat.suggestOverdueTitle, prompt: m.chat.suggestOverduePrompt },
  { id: 's-changed', title: m.chat.suggestChangedTitle, prompt: m.chat.suggestChangedPrompt },
];

export const NEW_CHAT = 'new';

export const CITATION_LINK_PREFIX = '#cite:';
const CODE_SPLIT = /(```[\s\S]*?```|`[^`\n]*`)/;

export function citationOfHref(href: string | undefined): number | null {
  if (href === undefined || !href.startsWith(CITATION_LINK_PREFIX)) return null;
  const n = Number(href.slice(CITATION_LINK_PREFIX.length));
  return Number.isInteger(n) ? n : null;
}

export function linkCitations(markdown: string, numbers: readonly number[]): string {
  if (numbers.length === 0) return markdown;
  return markdown
    .split(CODE_SPLIT)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(/\[(\d{1,3})\](?!\()/g, (whole, digits: string, offset: number, text: string) => {
            const startsLine = offset === 0 || text[offset - 1] === '\n';
            if (startsLine && text[offset + whole.length] === ':') return whole;
            return numbers.includes(Number(digits)) ? `[${digits}](${CITATION_LINK_PREFIX}${digits})` : whole;
          }),
    )
    .join('');
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

export function filterConversations(conversations: ChatConversationSummary[], query: string): ChatConversationSummary[] {
  const term = normalize(query);
  if (term === '') return conversations;
  return conversations.filter((item) => normalize(`${item.title} ${item.preview}`).includes(term));
}

export type ConversationDayGroup = 'today' | 'yesterday' | 'week' | 'older';

export const CONVERSATION_DAY_GROUP_LABEL: Record<ConversationDayGroup, string> = {
  today: m.chat.today,
  yesterday: m.chat.yesterday,
  week: m.chat.lastSevenDays,
  older: m.chat.older,
};

function startOfDay(iso: string): number {
  const date = new Date(iso);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function conversationDayGroup(updatedAt: string, now: string): ConversationDayGroup {
  const days = Math.round((startOfDay(now) - startOfDay(updatedAt)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return 'week';
  return 'older';
}

export function groupConversations(
  conversations: ChatConversationSummary[],
  now: string,
): { group: ConversationDayGroup; items: ChatConversationSummary[] }[] {
  const sorted = [...conversations].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  const order: ConversationDayGroup[] = ['today', 'yesterday', 'week', 'older'];
  return order
    .map((group) => ({ group, items: sorted.filter((item) => conversationDayGroup(item.updatedAt, now) === group) }))
    .filter((entry) => entry.items.length > 0);
}

const TITLE_LIMIT = 48;

export function chatTitleFrom(text: string): string {
  const line = text.trim().split('\n')[0]?.trim() ?? '';
  if (line === '') return m.chat.newChatTitle;
  const clean = line.replace(/\s+/g, ' ');
  if (clean.length <= TITLE_LIMIT) return clean;
  const cut = clean.slice(0, TITLE_LIMIT);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 24 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

export function answerTextForCopy(markdown: string, citations: ChatCitation[] = []): string {
  const body = markdown.trim();
  if (citations.length === 0) return body;
  const sources = [...citations]
    .sort((a, b) => a.n - b.n)
    .map((item) => m.chat.sourceLine({ n: String(item.n), ref: item.ref, revision: String(item.revision), title: item.title }));
  return `${body}\n\n${m.chat.sourcesHeading}:\n${sources.join('\n')}`;
}

function plainLine(line: string): string {
  return line
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\d{1,3}\]/g, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function savedTitleFrom(markdown: string): string {
  const prose = markdown.replace(/```[\s\S]*?(?:```|$)/g, '\n');
  const first = prose.split('\n').map(plainLine).find((line) => line !== '') ?? '';
  return chatTitleFrom(first);
}

export function answerSavedMarkdown(markdown: string, citations: readonly ChatCitation[] = []): string {
  const body = markdown.trim();
  if (citations.length === 0) return body;
  const sources = [...citations]
    .sort((a, b) => a.n - b.n)
    .map((item) => m.chat.savedSourceLine({ n: String(item.n), ref: item.ref, title: item.title, revision: String(item.revision) }));
  return `${body}\n\n## ${m.chat.sourcesHeading}\n\n${sources.join('\n')}`;
}

export function isFeedbackReason(value: string): value is ChatFeedbackReason {
  return CHAT_FEEDBACK_REASONS.some((reason) => reason === value);
}

export function chatScrollSignature(last: ChatMessageData | undefined): string {
  if (last === undefined) return '';
  const states = (items: readonly { state: string }[] | undefined) => items?.map((item) => item.state).join(',') ?? '';
  const proposal = last.proposal === undefined ? '' : (last.proposal.outcome?.state ?? 'pending');
  const docEdits = last.docEdits?.map((item) => `${item.edit.status}/${item.undo?.status ?? ''}`).join(',') ?? '';
  return [
    last.id,
    String(last.markdown.length),
    String(last.toolCalls?.length ?? 0),
    last.status ?? '',
    proposal,
    states(last.edits),
    states(last.docActions),
    states(last.structureActions),
    docEdits,
  ].join(':');
}
