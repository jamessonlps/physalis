import type { ChatAttachOutcome, ChatDocActionOutcome, ChatDocEditOutcome, ChatDocLinkOutcome, ChatEditOutcome, ChatSession, ChatStructureOutcome, ChatToolName, ChatToolPort, ListTasksArgs } from '@physalis/ai';
import { AI_POLICY_CHANGE_UNCONFIRMED, BRAIN_ABILITY_OFF, CHAT_SEARCH_RESULTS_MAX, type ChatDocAction, type ChatDocEdit, type ChatStructureAction, type ChatStructureRequest, type DomainError, type ChatDocActionKind, type ChatDocEditInput, type ChatHere, type ChatSource, type ChatTaskAttachInput, type ChatTaskDocLinkInput, type ChatTaskEdit, type ChatTaskEditInput, type ExecutionContext, type UserId } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { flattenHierarchy, pickLists, resolvePage, type ChatHierarchy, type OpenTask } from './session.ts';

export interface ChatToolPortOptions {
  readonly core: ApiCore;
  readonly context: ExecutionContext;
  readonly hideLocalOnly: boolean;
  readonly question: string;
  readonly userId: UserId;
  readonly here: ChatHere | null;
  readonly conversationId: string;
  readonly answerId: string;
  readonly onEdit: (seq: number, edit: ChatTaskEdit) => void;
  readonly onDocAction: (seq: number, action: ChatDocAction) => void;
  readonly onStructureAction: (seq: number, action: ChatStructureAction) => void;
  readonly onDocEdit: (seq: number, edit: ChatDocEdit) => void;
}

function abilityOff(failure: DomainError): boolean {
  return failure.kind === 'forbidden' && failure.code === BRAIN_ABILITY_OFF;
}

function traced<T extends readonly ChatSource[] | ChatSource | null>(context: ExecutionContext, tool: ChatToolName, read: () => Promise<T>): Promise<T> {
  return withSpan(SPAN_NAMES.chatTool, { workspace_id: context.workspaceId, session_id: 'none', feature: 'chat', [ATTRIBUTES.chatToolName]: tool }, async (span) => {
    const result = await read();
    span.setAttribute(ATTRIBUTES.chatResultCount, result === null ? 0 : 'length' in result ? result.length : 1);
    return result;
  });
}

function tracedCount<T>(context: ExecutionContext, tool: ChatToolName, read: () => Promise<T>, count: (result: T) => number): Promise<T> {
  return withSpan(SPAN_NAMES.chatTool, { workspace_id: context.workspaceId, session_id: 'none', feature: 'chat', [ATTRIBUTES.chatToolName]: tool }, async (span) => {
    const result = await read();
    span.setAttribute(ATTRIBUTES.chatResultCount, count(result));
    return result;
  });
}

async function hierarchyOf(core: ApiCore, context: ExecutionContext): Promise<ChatHierarchy> {
  const [tree, policies] = await Promise.all([core.getHierarchy(context), core.getAiPolicies(context)]);
  return flattenHierarchy(tree, new Set(policies.spaces.filter((space) => space.aiPolicy === 'local_only').map((space) => space.spaceId)));
}

async function openTask(core: ApiCore, context: ExecutionContext, idOrRef: string): Promise<OpenTask | null> {
  try {
    const task = await core.getTask(context, idOrRef);
    return { ref: task.ref, title: task.title, listId: task.listId, archived: task.archivedAt !== null };
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'not_found') return null;
    throw error;
  }
}

async function readSession(options: ChatToolPortOptions): Promise<ChatSession> {
  const { core, context, here } = options;
  const workspaces = await core.listWorkspaces(options.userId);
  const workspace = workspaces.find((candidate) => candidate.id === context.workspaceId);
  if (workspace === undefined || workspace.actor === null) throw new Error('the conversation workspace does not belong to the person');
  const hierarchy = here === null ? null : await hierarchyOf(core, context);
  const task = here?.kind === 'task' ? await openTask(core, context, here.id) : null;
  const page = hierarchy === null ? null : resolvePage(here, hierarchy, task, options.hideLocalOnly);
  return { person: { name: workspace.actor.name, actorId: context.actorId }, workspaceName: workspace.name, page };
}

function refusalOf(error: unknown): ChatEditOutcome {
  if (!(error instanceof DomainFailure)) throw error;
  const failure = error.error;
  if (abilityOff(failure)) return { kind: 'ability_off' };
  if (failure.kind === 'not_found' && failure.resource === 'task') return { kind: 'not_found' };
  if (failure.kind === 'conflict' && failure.reason === 'revision') return { kind: 'conflict' };
  if (failure.kind === 'validation' && failure.issues.some((issue) => issue.code === 'task_archived')) return { kind: 'archived' };
  if (failure.kind === 'validation' && failure.issues.some((issue) => issue.code === 'start_after_due')) return { kind: 'invalid_dates' };
  throw error;
}

async function editTask(options: ChatToolPortOptions, input: ChatTaskEditInput, seq: number): Promise<ChatEditOutcome> {
  const { core, context, hideLocalOnly } = options;
  try {
    const result = await core.applyChatTaskEdit(context, { conversationId: options.conversationId, messageId: options.answerId, seq }, input, { hideLocalOnly });
    if (result.kind === 'applied') options.onEdit(seq, result.edit);
    return result;
  } catch (error) {
    return refusalOf(error);
  }
}

function attachRefusalOf(error: unknown): ChatAttachOutcome {
  if (!(error instanceof DomainFailure)) throw error;
  const failure = error.error;
  if (abilityOff(failure)) return { kind: 'ability_off' };
  if (failure.kind === 'not_found' && failure.resource === 'task') return { kind: 'task_not_found' };
  if (failure.kind === 'not_found' && failure.resource === 'file') return { kind: 'file_not_found' };
  if (failure.kind === 'validation' && failure.issues.some((issue) => issue.code === 'task_archived')) return { kind: 'archived' };
  throw error;
}

async function attachTaskFile(options: ChatToolPortOptions, input: ChatTaskAttachInput, seq: number): Promise<ChatAttachOutcome> {
  const { core, context, hideLocalOnly } = options;
  try {
    const result = await core.applyChatTaskAttach(context, { conversationId: options.conversationId, messageId: options.answerId, seq }, input, { hideLocalOnly });
    if (result.kind === 'applied') {
      options.onEdit(seq, result.edit);
      return result;
    }
    return { kind: 'already_attached' };
  } catch (error) {
    return attachRefusalOf(error);
  }
}

function docLinkRefusalOf(error: unknown): ChatDocLinkOutcome {
  if (!(error instanceof DomainFailure)) throw error;
  const failure = error.error;
  if (abilityOff(failure)) return { kind: 'ability_off' };
  if (failure.kind === 'not_found' && failure.resource === 'task') return { kind: 'task_not_found' };
  if (failure.kind === 'not_found' && failure.resource === 'doc') return { kind: 'doc_not_found' };
  if (failure.kind === 'validation') {
    const code = (wanted: string) => failure.issues.some((issue) => issue.code === wanted);
    if (code('task_archived')) return { kind: 'task_archived' };
    if (code('doc_archived')) return { kind: 'doc_archived' };
    if (code('links_limit')) return { kind: 'links_limit' };
  }
  throw error;
}

async function linkTaskDoc(options: ChatToolPortOptions, input: ChatTaskDocLinkInput, seq: number, linking: boolean): Promise<ChatDocLinkOutcome> {
  const { core, context, hideLocalOnly } = options;
  const target = { conversationId: options.conversationId, messageId: options.answerId, seq };
  try {
    const result = await (linking ? core.applyChatDocLink(context, target, input, { hideLocalOnly }) : core.applyChatDocUnlink(context, target, input, { hideLocalOnly }));
    if (result.kind === 'applied') {
      options.onEdit(seq, result.edit);
      return result;
    }
    return { kind: result.kind };
  } catch (error) {
    return docLinkRefusalOf(error);
  }
}

function docRefusalOf(error: unknown): ChatDocEditOutcome {
  if (!(error instanceof DomainFailure)) throw error;
  const failure = error.error;
  if (abilityOff(failure)) return { kind: 'ability_off' };
  if (failure.kind === 'not_found' && failure.resource === 'doc') return { kind: 'not_found' };
  if (failure.kind === 'validation' && failure.issues.some((issue) => issue.code === 'doc_archived')) return { kind: 'archived' };
  throw error;
}

async function editDoc(options: ChatToolPortOptions, input: ChatDocEditInput, seq: number): Promise<ChatDocEditOutcome> {
  const { core, context, hideLocalOnly } = options;
  try {
    const result = await core.applyChatDocEdit(context, { conversationId: options.conversationId, messageId: options.answerId, seq }, input, { hideLocalOnly });
    switch (result.kind) {
      case 'queued':
        options.onDocEdit(seq, result.edit);
        return { kind: 'applied', ref: result.ref, title: result.title };
      case 'unchanged':
        return { kind: 'no_change' };
      case 'text_not_found':
      case 'ambiguous_match':
      case 'too_big':
      case 'rewrite_too_long':
        return { kind: result.kind };
    }
  } catch (error) {
    return docRefusalOf(error);
  }
}

const DOC_ACTION_TOOL: Readonly<Record<ChatDocActionKind, ChatToolName>> = {
  archive: 'archive_doc',
  delete: 'delete_doc',
  restore: 'restore_doc',
  restore_from_trash: 'restore_doc_from_trash',
};

const DOC_ACTION_REFUSALS: Readonly<Record<string, ChatDocActionOutcome>> = {
  doc_archived: { kind: 'already_archived' },
  not_archived: { kind: 'not_archived' },
  not_in_trash: { kind: 'not_in_trash' },
  location_archived: { kind: 'location_archived' },
};

function docActionRefusalOf(error: unknown): ChatDocActionOutcome {
  if (!(error instanceof DomainFailure)) throw error;
  const failure = error.error;
  if (abilityOff(failure)) return { kind: 'ability_off' };
  if (failure.kind === 'not_found' && failure.resource === 'doc') return { kind: 'not_found' };
  if (failure.kind === 'validation') {
    const refusal = failure.issues.map((issue) => DOC_ACTION_REFUSALS[issue.code]).find((outcome) => outcome !== undefined);
    if (refusal !== undefined) return refusal;
  }
  throw error;
}

async function actOnDoc(options: ChatToolPortOptions, action: ChatDocActionKind, ref: string, seq: number): Promise<ChatDocActionOutcome> {
  const { core, context, hideLocalOnly } = options;
  try {
    const result = await core.applyChatDocAction(context, { conversationId: options.conversationId, messageId: options.answerId, seq }, { ref, action }, { hideLocalOnly });
    options.onDocAction(seq, result.action);
    return result;
  } catch (error) {
    return docActionRefusalOf(error);
  }
}

const STRUCTURE_REFUSALS: Readonly<Record<string, ChatStructureOutcome>> = {
  folder_cycle: { kind: 'folder_cycle' },
  folder_too_deep: { kind: 'folder_too_deep' },
  folder_outside_space: { kind: 'folder_outside_space' },
  [AI_POLICY_CHANGE_UNCONFIRMED]: { kind: 'policy_change' },
};

function structureRefusalOf(error: unknown): ChatStructureOutcome {
  if (!(error instanceof DomainFailure)) throw error;
  const failure = error.error;
  if (abilityOff(failure)) return { kind: 'ability_off' };
  if (failure.kind === 'forbidden') return { kind: 'local_only' };
  if (failure.kind === 'not_found' && (failure.resource === 'space' || failure.resource === 'folder' || failure.resource === 'list' || failure.resource === 'doc')) {
    return { kind: 'not_found', resource: failure.resource };
  }
  if (failure.kind === 'conflict' && failure.reason === 'order') return { kind: 'order' };
  if (failure.kind === 'validation') {
    const refusal = failure.issues.map((issue) => STRUCTURE_REFUSALS[issue.code]).find((outcome) => outcome !== undefined);
    if (refusal !== undefined) return refusal;
  }
  throw error;
}

async function actOnStructure(options: ChatToolPortOptions, request: ChatStructureRequest, seq: number): Promise<ChatStructureOutcome> {
  const { core, context, hideLocalOnly } = options;
  try {
    const result = await core.applyChatStructureAction(context, { conversationId: options.conversationId, messageId: options.answerId, seq }, request, { hideLocalOnly });
    if (result.kind === 'applied') options.onStructureAction(seq, result.action);
    return result;
  } catch (error) {
    return structureRefusalOf(error);
  }
}

export function chatToolPort(options: ChatToolPortOptions): ChatToolPort {
  const { core, context, hideLocalOnly } = options;
  return {
    search: (query) =>
      traced(context, 'search', async () => {
        const page = await core.search(context, { q: query, limit: CHAT_SEARCH_RESULTS_MAX }, { roots: [{ kind: 'workspace' }], hideLocalOnly });
        return core.describeChatSources(
          context,
          page.items.map((hit) => hit.ref),
          { hideLocalOnly },
        );
      }),
    readItem: (ref) => traced(context, 'read_item', () => core.readChatSource(context, ref, { hideLocalOnly, query: options.question })),
    listTasks: (args: ListTasksArgs) => traced(context, 'list_tasks', () => core.listChatTasks(context, args, { hideLocalOnly })),
    getContext: (ref, depth) => traced(context, 'get_context', () => core.expandChatContext(context, ref, depth, { hideLocalOnly })),
    proposalList: (listId) => core.chatProposalList(context, listId),
    proposalFiles: (refs) => tracedCount(context, 'propose_tasks', () => core.chatProposalFiles(context, refs, { hideLocalOnly }), (files) => files.length),
    proposalStatus: (proposalId) => core.chatProposalStatus(context, options.conversationId, proposalId),
    session: () => tracedCount(context, 'get_session', () => readSession(options), (session) => (session.page === null ? 0 : 1)),
    listLists: (query) => tracedCount(context, 'list_lists', async () => pickLists(await hierarchyOf(core, context), query, hideLocalOnly), (result) => result.lists.length),
    updateTask: (input, seq) => tracedCount(context, 'update_task', () => editTask(options, input, seq), (outcome) => (outcome.kind === 'applied' ? 1 : 0)),
    attachFile: (input, seq) => tracedCount(context, 'attach_file', () => attachTaskFile(options, input, seq), (outcome) => (outcome.kind === 'applied' ? 1 : 0)),
    editDoc: (input, seq) => tracedCount(context, 'edit_doc', () => editDoc(options, input, seq), (outcome) => (outcome.kind === 'applied' ? 1 : 0)),
    linkDoc: (input, seq) => tracedCount(context, 'link_doc', () => linkTaskDoc(options, input, seq, true), (outcome) => (outcome.kind === 'applied' ? 1 : 0)),
    unlinkDoc: (input, seq) => tracedCount(context, 'unlink_doc', () => linkTaskDoc(options, input, seq, false), (outcome) => (outcome.kind === 'applied' ? 1 : 0)),
    docAction: (action, ref, seq) => tracedCount(context, DOC_ACTION_TOOL[action], () => actOnDoc(options, action, ref, seq), (outcome) => (outcome.kind === 'applied' ? 1 : 0)),
    listDocs: (input) => tracedCount(context, 'list_docs', () => core.listChatDocs(context, input, { hideLocalOnly }), (docs) => docs.length),
    listHierarchy: () => tracedCount(context, 'list_hierarchy', () => core.listChatHierarchy(context, { hideLocalOnly }), (tree) => tree.nodes.length),
    structureAction: (request, seq) => tracedCount(context, request.action, () => actOnStructure(options, request, seq), (outcome) => (outcome.kind === 'applied' ? 1 : 0)),
  };
}
