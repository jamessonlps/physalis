import './zod-runtime.ts';
import { z } from 'zod';
import { AiFailure } from './http.ts';
import { AiProviderId, AiProviderKind } from './ai.ts';
import { Cursor } from './cursor.ts';
import { StatusGroup } from './enums.ts';
import { DESCRIPTION_MAX_LENGTH, ESTIMATE_MAX_MINUTES, IsoDate, IsoDateTime, REVISION_MAX, TaskPriority, TaskType, TITLE_MAX_LENGTH } from './tasks.ts';
import { TraceId } from './context.ts';
import { DOC_REF_PATTERN, DocRef, FileRef, FolderId, ListId, SpaceId, TASK_REF_PATTERN } from './ids.ts';
import { DocListOrder, DocOperationError, EditDocFieldsShape, refineEditDocFields } from './docs.ts';
import { DocLocation } from './doc-location.ts';
import { AgentMoveFolderInput, AgentMoveListInput, AgentReorderSpaceInput, StructureName } from './structure.ts';
import { DocListState } from './archive-docs.ts';

export const CHAT_QUESTION_MAX = 8000;
export const CHAT_CONTEXT_ITEMS_MAX = 20;
export const CHAT_CONTEXT_ITEM_CHARS_MAX = 8000;
export const CHAT_TASK_DESCRIPTION_MAX = 4000;
export const CHAT_LIST_TASKS_MAX = 50;
export const CHAT_HISTORY_CHARS_MAX = 24000;
export const CHAT_TOOL_RESULT_CHARS_MAX = 8000;
export const CHAT_SOURCES_MAX = 30;
export const CHAT_EXCERPT_MAX = 300;
export const CHAT_SEARCH_RESULTS_MAX = 10;
export const CHAT_CONVERSATIONS_PAGE_MAX = 50;
export const CHAT_MESSAGES_PAGE = 100;
export const CHAT_CONTEXT_OPTIONS_MAX = 20;
export const CHAT_PREVIEW_MAX = 90;
export const CHAT_LISTS_MAX = 30;
export const CHAT_TOOL_LABEL_MAX = 300;
export const CHAT_FEEDBACK_NOTE_MAX = 1000;
export const CHAT_DEFAULT_TITLE = 'New conversation';

export const ConversationId = z.uuid();
export const ChatMessageId = z.uuid();

const ModelId = z.string().trim().min(1).max(200);

export const CHAT_CONTEXT_KINDS = ['task', 'list', 'doc', 'file'] as const;
export const ChatContextKind = z.enum(CHAT_CONTEXT_KINDS);
export type ChatContextKind = z.infer<typeof ChatContextKind>;

export const ChatContextRef = z.strictObject({ kind: ChatContextKind, id: z.uuid() });
export type ChatContextRef = z.infer<typeof ChatContextRef>;

export const ChatContextItem = z.strictObject({
  kind: ChatContextKind,
  id: z.uuid(),
  label: z.string().min(1).max(TITLE_MAX_LENGTH),
  hint: z.string().max(1000).nullable(),
});
export type ChatContextItem = z.infer<typeof ChatContextItem>;

const QuestionText = z.string().trim().min(1).max(CHAT_QUESTION_MAX);

export const ChatHere = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('list'), id: z.uuid() }),
  z.strictObject({ kind: z.literal('task'), id: z.union([z.uuid(), z.string().regex(TASK_REF_PATTERN)]) }),
  z.strictObject({ kind: z.literal('doc'), id: z.union([z.uuid(), z.string().regex(DOC_REF_PATTERN)]) }),
]);
export type ChatHere = z.infer<typeof ChatHere>;

export const ChatSendInput = z.strictObject({
  messageId: ChatMessageId,
  text: QuestionText,
  context: z.array(ChatContextRef).max(CHAT_CONTEXT_ITEMS_MAX),
  provider: AiProviderId,
  model: ModelId,
  here: ChatHere.optional(),
});
export type ChatSendInput = z.input<typeof ChatSendInput>;
export type ParsedChatSendInput = z.output<typeof ChatSendInput>;

export const ChatRetryInput = z.strictObject({ answerId: ChatMessageId, provider: AiProviderId, model: ModelId, here: ChatHere.optional() });
export type ChatRetryInput = z.infer<typeof ChatRetryInput>;

const ConversationTitle = z.string().trim().min(1).max(TITLE_MAX_LENGTH);

export const CreateConversationInput = z.strictObject({ title: ConversationTitle.optional() });
export type CreateConversationInput = z.input<typeof CreateConversationInput>;

export const RenameConversationInput = z.strictObject({ title: ConversationTitle });
export type RenameConversationInput = z.input<typeof RenameConversationInput>;

export const ListConversationsInput = z.strictObject({
  cursor: Cursor.nullish(),
  limit: z.coerce.number().int().min(1).max(CHAT_CONVERSATIONS_PAGE_MAX).default(CHAT_CONVERSATIONS_PAGE_MAX),
});
export type ListConversationsInput = z.input<typeof ListConversationsInput>;

export const GetConversationInput = z.strictObject({ before: Cursor.nullish() });
export type GetConversationInput = z.input<typeof GetConversationInput>;

export const CHAT_TOOL_KINDS = ['search', 'read', 'propose', 'write'] as const;
export const ChatToolKind = z.enum(CHAT_TOOL_KINDS);
export type ChatToolKind = z.infer<typeof ChatToolKind>;

export const CHAT_TOOL_STATUSES = ['running', 'done', 'failed'] as const;
export const ChatToolStatus = z.enum(CHAT_TOOL_STATUSES);
export type ChatToolStatus = z.infer<typeof ChatToolStatus>;

export const ChatToolCall = z.strictObject({
  id: z.string().min(1).max(200),
  kind: ChatToolKind,
  label: z.string().min(1).max(CHAT_TOOL_LABEL_MAX),
  status: ChatToolStatus,
  resultCount: z.int().min(0).nullable(),
});
export type ChatToolCall = z.infer<typeof ChatToolCall>;

export const CHAT_CITATION_KINDS = ['task', 'doc', 'file'] as const;
export const ChatCitationKind = z.enum(CHAT_CITATION_KINDS);
export type ChatCitationKind = z.infer<typeof ChatCitationKind>;

export const ChatCitation = z.strictObject({
  n: z.int().min(1).max(CHAT_SOURCES_MAX),
  kind: ChatCitationKind,
  ref: z.string().min(1).max(40),
  title: z.string().min(1).max(TITLE_MAX_LENGTH),
  revision: z.int().min(1),
  excerpt: z.string().max(CHAT_EXCERPT_MAX),
  where: z.string().max(1000).nullable(),
  fileId: z.uuid().nullable().default(null),
});
export type ChatCitation = z.infer<typeof ChatCitation>;

export const ChatTaskCard = z.strictObject({
  ref: z.string().min(1).max(40),
  title: z.string().min(1).max(TITLE_MAX_LENGTH),
  statusName: z.string().min(1).max(200),
  statusGroup: StatusGroup,
  priority: TaskPriority.nullable(),
  assigneeName: z.string().max(200).nullable(),
  dueDate: IsoDate.nullable(),
});
export type ChatTaskCard = z.infer<typeof ChatTaskCard>;

export const CHAT_PROPOSAL_TASKS_MAX = 20;
export const CHAT_PROPOSAL_TITLE_MAX = 200;
export const CHAT_PROPOSAL_DESCRIPTION_MAX = 2000;
export const CHAT_PROPOSAL_DECIDED = 'proposal_decided';
export const CHAT_PROPOSAL_INDEX_OUT_OF_RANGE = 'index_out_of_range';
export const CHAT_PROPOSAL_FILE_UNAVAILABLE = 'proposal_file_unavailable';
export const CHAT_PROPOSAL_FILES_MAX = 10;
export const CHAT_PROPOSAL_FILE_NAME_MAX = 255;

export const ChatProposalId = z.uuid();

export const ChatProposalFile = z.strictObject({
  fileId: z.uuid(),
  ref: FileRef,
  name: z.string().min(1).max(CHAT_PROPOSAL_FILE_NAME_MAX),
});
export type ChatProposalFile = z.infer<typeof ChatProposalFile>;

export const ChatProposedTask = z.strictObject({
  title: z.string().trim().min(1).max(CHAT_PROPOSAL_TITLE_MAX),
  description: z.string().trim().min(1).max(CHAT_PROPOSAL_DESCRIPTION_MAX).nullable(),
  dueDate: IsoDate.nullable(),
  priority: TaskPriority.nullable(),
  files: z.array(ChatProposalFile).max(CHAT_PROPOSAL_FILES_MAX).default([]),
});
export type ChatProposedTask = z.infer<typeof ChatProposedTask>;

export const ChatTaskProposal = z.strictObject({
  proposalId: ChatProposalId,
  listId: z.uuid().nullable(),
  tasks: z.array(ChatProposedTask).min(1).max(CHAT_PROPOSAL_TASKS_MAX),
  replaces: ChatProposalId.nullable().default(null),
});
export type ChatTaskProposal = z.infer<typeof ChatTaskProposal>;

export const CHAT_PROPOSAL_STATES = ['accepted', 'discarded', 'superseded'] as const;
export const ChatProposalState = z.enum(CHAT_PROPOSAL_STATES);
export type ChatProposalState = z.infer<typeof ChatProposalState>;

export const ChatProposalCreatedTask = z.strictObject({ id: z.uuid(), ref: z.string().min(1).max(40), title: z.string().min(1) });
export type ChatProposalCreatedTask = z.infer<typeof ChatProposalCreatedTask>;

export const ChatProposalOutcome = z.strictObject({
  state: ChatProposalState,
  listId: z.uuid().nullable(),
  tasks: z.array(ChatProposalCreatedTask).max(CHAT_PROPOSAL_TASKS_MAX),
});
export type ChatProposalOutcome = z.infer<typeof ChatProposalOutcome>;

export const ChatTaskProposalOutput = ChatTaskProposal.extend({ outcome: ChatProposalOutcome.nullable() });
export type ChatTaskProposalOutput = z.infer<typeof ChatTaskProposalOutput>;

export const ChatAcceptProposalInput = z.strictObject({
  listId: z.uuid(),
  taskIndexes: z
    .array(
      z
        .int()
        .min(0)
        .max(CHAT_PROPOSAL_TASKS_MAX - 1),
    )
    .min(1)
    .max(CHAT_PROPOSAL_TASKS_MAX)
    .refine((indexes) => new Set(indexes).size === indexes.length, { message: 'duplicate index' }),
});
export type ChatAcceptProposalInput = z.infer<typeof ChatAcceptProposalInput>;

export const ChatProposalDecisionResponse = z.strictObject({ proposalId: ChatProposalId, outcome: ChatProposalOutcome });
export type ChatProposalDecisionResponse = z.infer<typeof ChatProposalDecisionResponse>;

export const CHAT_EDITS_PER_ANSWER_MAX = 10;
export const CHAT_EDIT_CHANGED_AFTER = 'edit_changed_after';
export const CHAT_EDIT_NOT_APPLIED = 'edit_not_applied';
export const CHAT_EDIT_ALREADY_UNDONE = 'edit_already_undone';
export const CHAT_EDIT_VALUE_MAX = 300;
export const CHAT_EDIT_CHANGES_MAX = 9;

export const ChatTaskEditChanges = z
  .strictObject({
    title: z.string().trim().min(1).max(TITLE_MAX_LENGTH).optional(),
    descriptionMd: z.string().max(DESCRIPTION_MAX_LENGTH).nullable().optional(),
    status: z.string().trim().min(1).max(200).optional(),
    priority: TaskPriority.nullable().optional(),
    taskType: TaskType.optional(),
    startDate: IsoDate.nullable().optional(),
    dueDate: IsoDate.nullable().optional(),
    assignee: z.literal('me').nullable().optional(),
    estimateMinutes: z.int().min(0).max(ESTIMATE_MAX_MINUTES).nullable().optional(),
  })
  .refine((changes) => Object.values(changes).some((value) => value !== undefined), { message: 'no field to change' });
export type ChatTaskEditChanges = z.infer<typeof ChatTaskEditChanges>;

export const ChatTaskEditInput = z.strictObject({
  ref: z.string().trim().regex(TASK_REF_PATTERN),
  expectedRevision: z.int().min(1).max(REVISION_MAX),
  changes: ChatTaskEditChanges,
});
export type ChatTaskEditInput = z.infer<typeof ChatTaskEditInput>;

export const ChatTaskAttachInput = z.strictObject({
  ref: z.string().trim().regex(TASK_REF_PATTERN),
  fileRef: FileRef,
});
export type ChatTaskAttachInput = z.infer<typeof ChatTaskAttachInput>;

export const ChatTaskDocLinkInput = z.strictObject({
  ref: z.string().trim().regex(TASK_REF_PATTERN),
  docRef: DocRef,
});
export type ChatTaskDocLinkInput = z.infer<typeof ChatTaskDocLinkInput>;

export const ChatDocEditInput = z
  .strictObject({
    ref: DocRef,
    ...EditDocFieldsShape,
  })
  .superRefine(refineEditDocFields);
export type ChatDocEditInput = z.input<typeof ChatDocEditInput>;
export type ParsedChatDocEditInput = z.output<typeof ChatDocEditInput>;

export const CHAT_EDIT_FIELDS = ['title', 'descriptionMd', 'status', 'priority', 'taskType', 'startDate', 'dueDate', 'assignee', 'estimateMinutes', 'attachment', 'docLink'] as const;
export const ChatEditField = z.enum(CHAT_EDIT_FIELDS);
export type ChatEditField = z.infer<typeof ChatEditField>;

export const ChatTaskEditChange = z.strictObject({
  field: ChatEditField,
  label: z.string().min(1).max(40),
  before: z.string().min(1).max(CHAT_EDIT_VALUE_MAX),
  after: z.string().min(1).max(CHAT_EDIT_VALUE_MAX),
});
export type ChatTaskEditChange = z.infer<typeof ChatTaskEditChange>;

export const CHAT_EDIT_STATES = ['applied', 'undone'] as const;
export const ChatEditState = z.enum(CHAT_EDIT_STATES);
export type ChatEditState = z.infer<typeof ChatEditState>;

export const ChatEditId = z.uuid();

export const CHAT_EDIT_OCCURRENCE_OUTCOMES = ['archived', 'kept'] as const;
export const ChatEditOccurrence = z.strictObject({
  taskId: z.uuid(),
  ref: z.string().regex(TASK_REF_PATTERN),
  title: z.string().min(1).max(TITLE_MAX_LENGTH),
  outcome: z.enum(CHAT_EDIT_OCCURRENCE_OUTCOMES),
});
export type ChatEditOccurrence = z.infer<typeof ChatEditOccurrence>;

export const ChatTaskEdit = z.strictObject({
  editId: ChatEditId,
  taskId: z.uuid(),
  ref: z.string().regex(TASK_REF_PATTERN),
  title: z.string().min(1).max(TITLE_MAX_LENGTH),
  changes: z.array(ChatTaskEditChange).min(1).max(CHAT_EDIT_CHANGES_MAX),
  state: ChatEditState,
  occurrence: ChatEditOccurrence.optional(),
});
export type ChatTaskEdit = z.infer<typeof ChatTaskEdit>;

export const ChatUndoEditResponse = z.strictObject({ edit: ChatTaskEdit });
export type ChatUndoEditResponse = z.infer<typeof ChatUndoEditResponse>;

export const CHAT_DOC_ACTIONS = ['archive', 'delete', 'restore', 'restore_from_trash'] as const;
export const ChatDocActionKind = z.enum(CHAT_DOC_ACTIONS);
export type ChatDocActionKind = z.infer<typeof ChatDocActionKind>;

export const ChatDocLifecycleInput = z.strictObject({ ref: DocRef });
export type ChatDocLifecycleInput = z.infer<typeof ChatDocLifecycleInput>;

export const CHAT_LIST_DOCS_MAX = 50;

export const ChatListDocsInput = z
  .strictObject({
    state: DocListState.default('active'),
    query: z.string().trim().min(1).max(200).optional(),
    limit: z.int().min(1).max(CHAT_LIST_DOCS_MAX).default(20),
    location: DocLocation.optional().describe('Only the docs right in this space, folder or list.'),
    order: DocListOrder.default('recent').describe('recent: the last change first; manual: the order of the sidebar (needs location).'),
  })
  .refine((input) => input.order === 'recent' || input.location !== undefined, {
    message: 'manual order needs a location',
    path: ['location'],
  });
export type ChatListDocsInput = z.input<typeof ChatListDocsInput>;
export type ParsedChatListDocsInput = z.output<typeof ChatListDocsInput>;

export const ChatDocListItem = z.strictObject({
  ref: DocRef,
  title: z.string().min(1).max(TITLE_MAX_LENGTH),
  state: DocListState,
  updatedAt: IsoDateTime,
  archivedAt: IsoDateTime.nullable(),
  deletedAt: IsoDateTime.nullable(),
  daysLeft: z.int().min(0).nullable(),
});
export type ChatDocListItem = z.infer<typeof ChatDocListItem>;

export const CHAT_DOC_CARD_STATES = ['active', 'archived', 'trash', 'gone'] as const;
export const ChatDocCardState = z.enum(CHAT_DOC_CARD_STATES);
export type ChatDocCardState = z.infer<typeof ChatDocCardState>;

export const ChatDocActionId = z.uuid();

export const ChatDocAction = z.strictObject({
  actionId: ChatDocActionId,
  docId: z.uuid(),
  ref: DocRef,
  title: z.string().min(1).max(TITLE_MAX_LENGTH),
  action: ChatDocActionKind,
  state: ChatEditState,
  docState: ChatDocCardState,
});
export type ChatDocAction = z.infer<typeof ChatDocAction>;

export const ChatUndoDocActionResponse = z.strictObject({ action: ChatDocAction });
export type ChatUndoDocActionResponse = z.infer<typeof ChatUndoDocActionResponse>;

export const ChatDocEditId = z.uuid();

export const ChatDocEditStatus = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('pending') }),
  z.strictObject({ status: z.literal('applied') }),
  z.strictObject({ status: z.literal('failed'), code: DocOperationError }),
]);
export type ChatDocEditStatus = z.infer<typeof ChatDocEditStatus>;

export const ChatDocEditUndo = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('pending'), restored: z.int().min(1), kept: z.int().min(0) }),
  z.strictObject({ status: z.literal('applied'), restored: z.int().min(1), kept: z.int().min(0) }),
  z.strictObject({ status: z.literal('failed'), code: DocOperationError, restored: z.int().min(1), kept: z.int().min(0) }),
]);
export type ChatDocEditUndo = z.infer<typeof ChatDocEditUndo>;

export const ChatDocEdit = z.strictObject({
  editId: ChatDocEditId.describe('The id of the card in chat_doc_edits.'),
  docId: z.uuid(),
  ref: DocRef,
  title: z.string().min(1).max(TITLE_MAX_LENGTH),
  docState: ChatDocCardState,
  edit: ChatDocEditStatus.describe('Where the edit is: pending, applied or failed with the code.'),
  undo: ChatDocEditUndo.nullable().describe('The undo of the edit, with the passages that go back and the ones that stay; null while not undone.'),
});
export type ChatDocEdit = z.infer<typeof ChatDocEdit>;

export const ChatUndoDocEditResponse = z.strictObject({ edit: ChatDocEdit });
export type ChatUndoDocEditResponse = z.infer<typeof ChatUndoDocEditResponse>;

export const CHAT_STRUCTURE_ACTIONS = ['create_folder', 'create_list', 'move_folder', 'move_list', 'move_doc', 'reorder_space'] as const;
export const ChatStructureActionKind = z.enum(CHAT_STRUCTURE_ACTIONS);
export type ChatStructureActionKind = z.infer<typeof ChatStructureActionKind>;

export const CHAT_STRUCTURE_NODE_KINDS = ['folder', 'list', 'doc', 'space'] as const;
export const ChatStructureNodeKind = z.enum(CHAT_STRUCTURE_NODE_KINDS);
export type ChatStructureNodeKind = z.infer<typeof ChatStructureNodeKind>;

export const ChatListHierarchyInput = z.strictObject({});
export type ChatListHierarchyInput = z.infer<typeof ChatListHierarchyInput>;

export const CHAT_HIERARCHY_NODES_MAX = 300;

export const ChatHierarchyNode = z.strictObject({
  kind: z.enum(['space', 'folder', 'list']),
  id: z.uuid(),
  spaceId: SpaceId,
  name: z.string().min(1),
  path: z.array(z.string().min(1)).min(1),
  localOnly: z.literal(true).optional(),
});
export type ChatHierarchyNode = z.infer<typeof ChatHierarchyNode>;

export const ChatHierarchyOutput = z.strictObject({ nodes: z.array(ChatHierarchyNode).max(CHAT_HIERARCHY_NODES_MAX), truncated: z.boolean() });
export type ChatHierarchyOutput = z.infer<typeof ChatHierarchyOutput>;

export const ChatCreateFolderInput = z.strictObject({
  name: StructureName,
  spaceId: SpaceId.describe('The space of the new folder.'),
  parentFolderId: FolderId.nullable().default(null).describe('The parent folder; null right in the space.'),
});
export type ChatCreateFolderInput = z.input<typeof ChatCreateFolderInput>;
export type ParsedChatCreateFolderInput = z.output<typeof ChatCreateFolderInput>;

export const ChatCreateListInput = z.strictObject({
  name: StructureName,
  spaceId: SpaceId.describe('The space of the new list.'),
  folderId: FolderId.nullable().default(null).describe('The folder of the new list; null right in the space.'),
});
export type ChatCreateListInput = z.input<typeof ChatCreateListInput>;
export type ParsedChatCreateListInput = z.output<typeof ChatCreateListInput>;

export const ChatMoveFolderInput = z.strictObject({ folderId: FolderId.describe('The folder to move, with its subtree.'), ...AgentMoveFolderInput.shape });
export type ChatMoveFolderInput = z.input<typeof ChatMoveFolderInput>;
export type ParsedChatMoveFolderInput = z.output<typeof ChatMoveFolderInput>;

export const ChatMoveListInput = z.strictObject({ listId: ListId.describe('The list to move.'), ...AgentMoveListInput.shape });
export type ChatMoveListInput = z.input<typeof ChatMoveListInput>;
export type ParsedChatMoveListInput = z.output<typeof ChatMoveListInput>;

export const ChatMoveDocInput = z.strictObject({
  doc: DocRef.describe('The doc to move (DOC-n).'),
  location: DocLocation.describe('Destination of the doc: a space, a folder or a list.'),
  beforeDoc: DocRef.nullable().default(null).describe('The doc that sits right before the moved one (DOC-n); null at the start.'),
  afterDoc: DocRef.nullable().default(null).describe('The doc that sits right after the moved one (DOC-n); null at the end.'),
});
export type ChatMoveDocInput = z.input<typeof ChatMoveDocInput>;
export type ParsedChatMoveDocInput = z.output<typeof ChatMoveDocInput>;

export const ChatReorderSpaceInput = z.strictObject({ spaceId: SpaceId.describe('The space to reorder.'), ...AgentReorderSpaceInput.shape });
export type ChatReorderSpaceInput = z.input<typeof ChatReorderSpaceInput>;
export type ParsedChatReorderSpaceInput = z.output<typeof ChatReorderSpaceInput>;

export const ChatStructureRequest = z.discriminatedUnion('action', [
  ChatCreateFolderInput.extend({ action: z.literal('create_folder') }),
  ChatCreateListInput.extend({ action: z.literal('create_list') }),
  ChatMoveFolderInput.extend({ action: z.literal('move_folder') }),
  ChatMoveListInput.extend({ action: z.literal('move_list') }),
  ChatMoveDocInput.extend({ action: z.literal('move_doc') }),
  ChatReorderSpaceInput.extend({ action: z.literal('reorder_space') }),
]);
export type ChatStructureRequest = z.input<typeof ChatStructureRequest>;
export type ParsedChatStructureRequest = z.output<typeof ChatStructureRequest>;

export const ChatStructureActionId = z.uuid();

export const ChatStructureAction = z.strictObject({
  actionId: ChatStructureActionId,
  action: ChatStructureActionKind,
  nodeKind: ChatStructureNodeKind,
  nodeId: z.uuid(),
  ref: DocRef.nullable(),
  name: z.string().min(1).max(TITLE_MAX_LENGTH),
  from: z.array(z.string().min(1)).nullable(),
  to: z.array(z.string().min(1)).nullable(),
  reordered: z.boolean(),
  state: ChatEditState,
  nodeState: ChatDocCardState,
});
export type ChatStructureAction = z.infer<typeof ChatStructureAction>;

export const ChatUndoStructureActionResponse = z.strictObject({ action: ChatStructureAction });
export type ChatUndoStructureActionResponse = z.infer<typeof ChatUndoStructureActionResponse>;

export const ChatPart = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string() }),
  z.strictObject({ type: z.literal('context'), items: z.array(ChatContextItem).max(CHAT_CONTEXT_ITEMS_MAX) }),
  z.strictObject({ type: z.literal('tool_call'), call: ChatToolCall }),
  z.strictObject({ type: z.literal('citations'), items: z.array(ChatCitation).max(CHAT_SOURCES_MAX) }),
  z.strictObject({ type: z.literal('tasks'), items: z.array(ChatTaskCard).max(CHAT_SOURCES_MAX) }),
  z.strictObject({ type: z.literal('claims'), unsupported: z.int().min(0) }),
  z.strictObject({ type: z.literal('privacy'), localOnly: z.boolean() }),
  ChatTaskProposal.extend({ type: z.literal('task_proposal') }),
  ChatTaskEdit.extend({ type: z.literal('task_edit') }),
  ChatDocAction.extend({ type: z.literal('doc_action') }),
  ChatStructureAction.extend({ type: z.literal('structure_action') }),
  ChatDocEdit.extend({ type: z.literal('doc_edit') }),
]);
export type ChatPart = z.infer<typeof ChatPart>;

export const ChatParts = z.array(ChatPart);
export type ChatParts = z.infer<typeof ChatParts>;

export const CHAT_RATINGS = ['up', 'down'] as const;
export const ChatRatingValue = z.enum(CHAT_RATINGS);
export type ChatRatingValue = z.infer<typeof ChatRatingValue>;

export const CHAT_FEEDBACK_REASONS = ['not_found', 'wrong_source', 'missing_context', 'wrong_reasoning', 'outdated', 'other'] as const;
export const ChatFeedbackReason = z.enum(CHAT_FEEDBACK_REASONS);
export type ChatFeedbackReason = z.infer<typeof ChatFeedbackReason>;

export const ChatRateInput = z
  .strictObject({
    rating: ChatRatingValue,
    reason: ChatFeedbackReason.optional(),
    note: z.string().trim().min(1).max(CHAT_FEEDBACK_NOTE_MAX).optional(),
  })
  .refine((input) => input.rating === 'down' || (input.reason === undefined && input.note === undefined), {
    message: 'reason and note are only allowed on a negative rating',
    path: ['reason'],
  });
export type ChatRateInput = z.input<typeof ChatRateInput>;

export const ChatFeedback = z.strictObject({
  rating: ChatRatingValue,
  reason: ChatFeedbackReason.nullable(),
  note: z.string().nullable(),
});
export type ChatFeedback = z.infer<typeof ChatFeedback>;

export const CHAT_ROLES = ['user', 'assistant'] as const;
export const ChatRole = z.enum(CHAT_ROLES);
export type ChatRole = z.infer<typeof ChatRole>;

export const CHAT_MESSAGE_STATUSES = ['streaming', 'done', 'stopped', 'failed'] as const;
export const ChatMessageStatus = z.enum(CHAT_MESSAGE_STATUSES);
export type ChatMessageStatus = z.infer<typeof ChatMessageStatus>;

export const CHAT_PROVIDER_FAILURES = ['provider_auth', 'provider_rate_limit', 'provider_unavailable', 'timeout', 'provider_error'] as const;

export const CHAT_ERROR_CODES = [...CHAT_PROVIDER_FAILURES, 'ai_daily_limit', 'ai_too_many_calls', 'ai_policy_local_only', 'interrupted', 'internal'] as const;
export const ChatErrorCode = z.enum(CHAT_ERROR_CODES);
export type ChatErrorCode = z.infer<typeof ChatErrorCode>;

export const ChatMessageOutput = z.strictObject({
  id: ChatMessageId,
  role: ChatRole,
  status: ChatMessageStatus.nullable(),
  markdown: z.string(),
  createdAt: IsoDateTime,
  context: z.array(ChatContextItem).optional(),
  toolCalls: z.array(ChatToolCall).optional(),
  citations: z.array(ChatCitation).optional(),
  tasks: z.array(ChatTaskCard).optional(),
  unsupportedClaims: z.int().min(0).optional(),
  proposal: ChatTaskProposalOutput.optional(),
  edits: z.array(ChatTaskEdit).max(CHAT_EDITS_PER_ANSWER_MAX).optional(),
  docActions: z.array(ChatDocAction).max(CHAT_EDITS_PER_ANSWER_MAX).optional(),
  structureActions: z.array(ChatStructureAction).max(CHAT_EDITS_PER_ANSWER_MAX).optional(),
  docEdits: z.array(ChatDocEdit).max(CHAT_EDITS_PER_ANSWER_MAX).optional(),
  provider: AiProviderId.optional(),
  model: z.string().min(1).optional(),
  modelName: z.string().min(1).optional(),
  feedback: ChatFeedback.nullable(),
  errorCode: ChatErrorCode.optional(),
});
export type ChatMessageOutput = z.infer<typeof ChatMessageOutput>;

export const ChatConversationSummary = z.strictObject({
  id: ConversationId,
  title: z.string().min(1),
  updatedAt: IsoDateTime,
  preview: z.string().max(CHAT_PREVIEW_MAX),
});
export type ChatConversationSummary = z.infer<typeof ChatConversationSummary>;

export const ListConversationsOutput = z.strictObject({ items: z.array(ChatConversationSummary), nextCursor: z.string().nullable() });
export type ListConversationsOutput = z.infer<typeof ListConversationsOutput>;

export const ChatSelection = z.strictObject({ provider: AiProviderId, model: z.string().min(1) });
export type ChatSelection = z.infer<typeof ChatSelection>;

export const ChatConversationOutput = z.strictObject({
  id: ConversationId,
  title: z.string().min(1),
  selection: ChatSelection.nullable(),
  messages: z.array(ChatMessageOutput),
  earlierCursor: z.string().nullable(),
});
export type ChatConversationOutput = z.infer<typeof ChatConversationOutput>;

export const DeleteConversationResponse = z.strictObject({ id: ConversationId });
export type DeleteConversationResponse = z.infer<typeof DeleteConversationResponse>;

export const ChatRatingResponse = z.strictObject({ messageId: ChatMessageId, feedback: ChatFeedback.nullable() });
export type ChatRatingResponse = z.infer<typeof ChatRatingResponse>;

export const ChatContextOptionsInput = z.strictObject({
  q: z.string().trim().max(200).optional(),
  kind: ChatContextKind.optional(),
  limit: z.coerce.number().int().min(1).max(CHAT_CONTEXT_OPTIONS_MAX).default(CHAT_CONTEXT_OPTIONS_MAX),
});
export type ChatContextOptionsInput = z.input<typeof ChatContextOptionsInput>;

export const ChatContextOptionsOutput = z.strictObject({ items: z.array(ChatContextItem) });
export type ChatContextOptionsOutput = z.infer<typeof ChatContextOptionsOutput>;

export const ChatLimitReason = z.enum(['ai_daily_limit', 'ai_too_many_calls']);

export const ChatFailure = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('limit'),
    reason: ChatLimitReason,
    provider: AiProviderId,
    limitMicros: z.int().min(0),
    resetsAt: IsoDateTime,
  }),
  z.strictObject({ kind: z.literal('provider'), provider: AiProviderId, code: AiFailure }),
  z.strictObject({ kind: z.literal('policy') }),
  z.strictObject({ kind: z.literal('interrupted') }),
  z.strictObject({ kind: z.literal('internal') }),
]);
export type ChatFailure = z.infer<typeof ChatFailure>;

export const ChatStreamEvent = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('start'),
    conversationId: ConversationId,
    userMessage: ChatMessageOutput,
    assistantMessageId: ChatMessageId,
    provider: AiProviderId,
    model: z.string().min(1),
    traceId: TraceId,
  }),
  z.strictObject({ type: z.literal('tool'), call: ChatToolCall }),
  z.strictObject({ type: z.literal('delta'), text: z.string().min(1) }),
  z.strictObject({ type: z.literal('done'), message: ChatMessageOutput }),
  z.strictObject({ type: z.literal('failed'), message: ChatMessageOutput, failure: ChatFailure }),
]);
export type ChatStreamEvent = z.infer<typeof ChatStreamEvent>;

export const CHAT_SOURCE_KINDS = ['task', 'doc', 'file', 'list'] as const;
export const ChatSourceKind = z.enum(CHAT_SOURCE_KINDS);
export type ChatSourceKind = z.infer<typeof ChatSourceKind>;

export const ChatSource = z.strictObject({
  kind: ChatSourceKind,
  id: z.uuid(),
  ref: z.string().min(1).max(40).nullable(),
  title: z.string().min(1),
  revision: z.int().min(1),
  where: z.string().nullable(),
  body: z.string().max(CHAT_CONTEXT_ITEM_CHARS_MAX),
  excerpt: z.string().max(CHAT_EXCERPT_MAX),
  citable: z.boolean(),
  localOnly: z.boolean(),
  spaceIds: z.array(z.uuid()),
  mentions: z.array(z.string()),
  task: ChatTaskCard.nullable(),
});
export type ChatSource = z.infer<typeof ChatSource>;

export const CHAT_EXPORT_FORMATS = ['md'] as const;
export const ChatExportFormat = z.enum(CHAT_EXPORT_FORMATS);
export type ChatExportFormat = z.infer<typeof ChatExportFormat>;

export const ChatExportInput = z.strictObject({ format: ChatExportFormat });
export type ChatExportInput = z.input<typeof ChatExportInput>;

export const ChatExportOutput = z.strictObject({
  markdown: z.string(),
  fileName: z.string().min(1),
  displayName: z.string().min(1),
});
export type ChatExportOutput = z.infer<typeof ChatExportOutput>;

const UsageCount = z.int().min(0);

export const ChatUsageModel = z.strictObject({
  provider: AiProviderId,
  providerKind: AiProviderKind,
  model: z.string().min(1),
  modelName: z.string().min(1),
  calls: UsageCount,
  inputTokens: UsageCount,
  outputTokens: UsageCount,
  costMicros: UsageCount,
});
export type ChatUsageModel = z.infer<typeof ChatUsageModel>;

export const ChatUsageTotal = ChatUsageModel.pick({ calls: true, inputTokens: true, outputTokens: true, costMicros: true });
export type ChatUsageTotal = z.infer<typeof ChatUsageTotal>;

export const ChatUsageOutput = z.strictObject({ byModel: z.array(ChatUsageModel), total: ChatUsageTotal });
export type ChatUsageOutput = z.infer<typeof ChatUsageOutput>;
