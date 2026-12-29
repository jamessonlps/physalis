import {
  chatTitleFrom,
  findChatModel,
  NEW_CHAT,
  type ChatContextItem,
  type ChatFailure,
  type ChatFeedback,
  type ChatMessageData,
  type ChatSelection,
  type ChatTaskEditItem,
  type ChatTaskProposalItem,
  type ChatToolCall,
} from '@physalis/ui';

import { brainAbilityEnabled } from './ai-settings-store';
import { editRequestOf } from './chat-edit';
import { mockChatExport, type MockChatExport } from './chat-export';
import { proposalMarkdown, proposalOfTitles, proposalTitlesOf } from './chat-proposal';
import { mockChatUsage } from './chat-usage';
import { CHAT_DOCS_AND_FILES, CHAT_PROVIDERS, DEFAULT_SELECTION, seedConversations } from './seed/chat';
import { planAnswer, type AnswerPlan } from './chat-answers';
import { normalize } from '../normalize-text';
import { listOf, statusOf, taskByRef } from './selectors/base';
import { listOptions } from './selectors/lists';
import { createTask, getState, updateTask } from './engine/store';
import type { AppState, ChatStoreState, StoredConversation } from './engine/types';

const TOOL_CALL_MS = 650;
const CHUNK_MS = 38;
const WORDS_PER_CHUNK = 3;
const PROVIDER_FAILURE_MS = 900;

function createChatState(): ChatStoreState {
  return {
    conversations: seedConversations(new Date()),
    selection: DEFAULT_SELECTION,
    context: [],
    failures: {},
    lastOpened: NEW_CHAT,
    nextId: 1,
  };
}

let state: ChatStoreState = createChatState();
const listeners = new Set<() => void>();
const runs = new Map<string, number[]>();
const editLedger = new Map<string, { taskId: string; beforeStatusId: string; afterStatusId: string }>();

export function getChatState(): ChatStoreState {
  return state;
}

export function subscribeChat(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setState(next: ChatStoreState) {
  state = next;
  for (const listener of listeners) listener();
}

function clearRun(conversationId: string) {
  for (const timer of runs.get(conversationId) ?? []) window.clearTimeout(timer);
  runs.delete(conversationId);
}

function later(conversationId: string, ms: number, action: () => void) {
  const timer = window.setTimeout(action, ms);
  runs.set(conversationId, [...(runs.get(conversationId) ?? []), timer]);
}

export function resetChat() {
  for (const id of [...runs.keys()]) clearRun(id);
  editLedger.clear();
  setState(createChatState());
}

export function setSelection(selection: ChatSelection) {
  setState({ ...state, selection });
}

export function addContext(item: ChatContextItem) {
  if (state.context.some((entry) => entry.kind === item.kind && entry.id === item.id)) return;
  setState({ ...state, context: [...state.context, item] });
}

export function removeContext(item: ChatContextItem) {
  setState({ ...state, context: state.context.filter((entry) => !(entry.kind === item.kind && entry.id === item.id)) });
}

export function rememberOpened(id: string) {
  if (state.lastOpened !== id) setState({ ...state, lastOpened: id });
}

export function rememberClosed() {
}

function updateConversation(id: string, update: (conversation: StoredConversation) => StoredConversation) {
  setState({
    ...state,
    conversations: state.conversations.map((conversation) => (conversation.id === id ? update(conversation) : conversation)),
  });
}

function updateMessage(conversationId: string, messageId: string, update: (message: ChatMessageData) => ChatMessageData) {
  updateConversation(conversationId, (conversation) => ({
    ...conversation,
    updatedAt: new Date().toISOString(),
    messages: conversation.messages.map((message) => (message.id === messageId ? update(message) : message)),
  }));
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
}

function setFailure(key: string, failure: ChatFailure | null) {
  const failures = failure === null ? withoutKey(state.failures, key) : { ...state.failures, [key]: failure };
  setState({ ...state, failures });
}

function nextId(prefix: string): string {
  const id = `${prefix}-n${String(state.nextId)}`;
  state = { ...state, nextId: state.nextId + 1 };
  return id;
}

function tomorrowMidnight(): string {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(0, 0, 0, 0);
  return date.toISOString();
}

function chunksOf(markdown: string): string[] {
  const parts = markdown.split(/(\s+)/);
  const chunks: string[] = [];
  let current = '';
  let words = 0;
  for (const part of parts) {
    current += part;
    if (part.trim() !== '') words += 1;
    if (words >= WORDS_PER_CHUNK) {
      chunks.push(current);
      current = '';
      words = 0;
    }
  }
  if (current !== '') chunks.push(current);
  return chunks;
}

function toolCallsShown(plan: AnswerPlan, started: number, finished: boolean): ChatToolCall[] {
  return plan.toolCalls
    .slice(0, started)
    .map((call, index) => ({ ...call, status: !finished && index === started - 1 ? ('running' as const) : ('done' as const) }));
}

type ProposingPlan = AnswerPlan & { proposal?: ChatTaskProposalItem; edits?: ChatTaskEditItem[] };

function runAnswer(conversationId: string, plan: ProposingPlan, modelName: string) {
  const messageId = nextId('m');
  const total = plan.toolCalls.length;
  const message: ChatMessageData = {
    id: messageId,
    role: 'assistant',
    status: 'streaming',
    model: modelName,
    createdAt: new Date().toISOString(),
    markdown: '',
    ...(total > 0 ? { toolCalls: toolCallsShown(plan, 1, false) } : {}),
    ...(plan.citations ? { citations: plan.citations } : {}),
  };
  updateConversation(conversationId, (conversation) => ({
    ...conversation,
    updatedAt: message.createdAt,
    messages: [...conversation.messages, message],
  }));

  let elapsed = 0;
  for (let step = 1; step <= total; step += 1) {
    elapsed += TOOL_CALL_MS;
    later(conversationId, elapsed, () => {
      const finished = step === total;
      updateMessage(conversationId, messageId, (current) => ({
        ...current,
        toolCalls: toolCallsShown(plan, finished ? total : step + 1, finished),
        ...(finished && plan.edits ? { edits: plan.edits } : {}),
      }));
    });
  }

  const chunks = chunksOf(plan.markdown);
  let written = '';
  chunks.forEach((chunk, index) => {
    elapsed += CHUNK_MS;
    later(conversationId, elapsed, () => {
      written += chunk;
      const snapshot = written;
      const last = index === chunks.length - 1;
      updateMessage(conversationId, messageId, (current) => ({
        ...current,
        markdown: snapshot,
        ...(last
          ? {
              status: 'done' as const,
              ...(plan.tasks ? { tasks: plan.tasks } : {}),
              ...(plan.proposal ? { proposal: plan.proposal } : {}),
              ...(plan.unsupportedClaims ? { unsupportedClaims: plan.unsupportedClaims } : {}),
              ...(plan.followUps ? { followUps: plan.followUps } : {}),
            }
          : {}),
      }));
      if (last) clearRun(conversationId);
    });
  });
}

function planEdit(question: string): ProposingPlan | null {
  const request = editRequestOf(question);
  if (request === null) return null;
  const read = { id: 'e1', kind: 'read' as const, label: `Read ${request.ref}` };
  if (!brainAbilityEnabled('edit_tasks')) {
    return { toolCalls: [read], markdown: `I didn't change ${request.ref}: this is turned off in Settings › AI. Nothing was changed.` };
  }
  const app = getState();
  const task = taskByRef(app, request.ref);
  const list = task === undefined ? undefined : listOf(app, task.listId);
  const status = list?.statuses.find((item) => normalize(item.name) === normalize(request.statusName));
  if (task === undefined || list === undefined || status === undefined) {
    return { toolCalls: [read], markdown: `I didn't change ${request.ref}: the task or the status does not exist.` };
  }
  const before = statusOf(list, task.statusId);
  if (before.id === status.id) return { toolCalls: [read], markdown: `${request.ref} is already in ${status.name}; I changed nothing.` };
  const result = updateTask(task.id, { statusId: status.id }, task.revision);
  if (!result.ok || !result.changed) return { toolCalls: [read], markdown: `I didn't change ${request.ref}: the task changed since it was read.` };
  const editId = nextId('e');
  editLedger.set(editId, { taskId: task.id, beforeStatusId: before.id, afterStatusId: status.id });
  return {
    toolCalls: [read, { id: 'e2', kind: 'write', label: `Edited ${request.ref}` }],
    markdown: `I changed ${request.ref}: the status went from ${before.name} to ${status.name}.`,
    edits: [{ editId, taskId: task.id, ref: request.ref, title: task.title, changes: [{ field: 'status', label: 'Status', before: before.name, after: status.name }], state: 'applied' }],
  };
}

function answerWith(conversationId: string, question: string, key: string, sentContext: readonly ChatContextItem[] = state.context) {
  const selection = state.selection;
  const found = findChatModel(CHAT_PROVIDERS, selection);
  const modelName = found?.model.name ?? 'Brain';
  setFailure(key, null);

  if (selection.providerId === 'openai') {
    setFailure(key, { kind: 'limit', providerId: selection.providerId, limit: 'US$ 5,00', resetsAt: tomorrowMidnight() });
    return;
  }

  if (selection.providerId === 'google') {
    const messageId = nextId('m');
    const waiting: ChatMessageData = {
      id: messageId,
      role: 'assistant',
      status: 'streaming',
      model: modelName,
      createdAt: new Date().toISOString(),
      markdown: '',
    };
    updateConversation(conversationId, (conversation) => ({ ...conversation, messages: [...conversation.messages, waiting] }));
    later(conversationId, PROVIDER_FAILURE_MS, () => {
      updateMessage(conversationId, messageId, (current) => ({ ...current, status: 'failed' }));
      setFailure(key, { kind: 'retry', reason: 'provider' });
      clearRun(conversationId);
    });
    return;
  }

  const edit = planEdit(question);
  if (edit !== null) {
    runAnswer(conversationId, edit, modelName);
    return;
  }
  const titles = proposalTitlesOf(question);
  if (titles !== null) {
    const toolCalls: AnswerPlan['toolCalls'] = [{ id: 'p1', kind: 'propose', label: 'Proposed tasks', resultCount: titles.length }];
    runAnswer(conversationId, { toolCalls, markdown: proposalMarkdown(titles.length), proposal: proposalOfTitles(nextId('p'), titles, sentContext) }, modelName);
    return;
  }
  const plan = planAnswer(getState(), question, state.context);
  runAnswer(conversationId, plan, modelName);
}

export function sendQuestion(conversationId: string | null, text: string): string {
  const now = new Date().toISOString();
  const context = state.context;
  const userMessage: ChatMessageData = {
    id: nextId('m'),
    role: 'user',
    markdown: text,
    createdAt: now,
    ...(context.length > 0 ? { context } : {}),
  };
  let id = conversationId;
  if (id === null) {
    id = nextId('c');
    setState({
      ...state,
      conversations: [{ id, title: chatTitleFrom(text), updatedAt: now, messages: [userMessage] }, ...state.conversations],
      context: [],
      lastOpened: id,
    });
  } else {
    stopAnswer(id);
    updateConversation(id, (conversation) => ({ ...conversation, updatedAt: now, messages: [...conversation.messages, userMessage] }));
    setState({ ...state, context: [] });
  }
  answerWith(id, text, id, context);
  return id;
}

export function retryQuestion(conversationId: string) {
  const conversation = state.conversations.find((item) => item.id === conversationId);
  const messages = conversation?.messages ?? [];
  const last = messages[messages.length - 1];
  const asked = [...messages].reverse().find((message) => message.role === 'user');
  if (last === undefined || asked === undefined || (last.role === 'assistant' && last.status !== 'failed')) return;
  clearRun(conversationId);
  answerWith(conversationId, asked.markdown, conversationId);
}

export function stopAnswer(conversationId: string) {
  clearRun(conversationId);
  updateConversation(conversationId, (conversation) => ({
    ...conversation,
    messages: conversation.messages.map((message) =>
      message.role === 'assistant' && message.status === 'streaming'
        ? {
            ...message,
            status: 'stopped' as const,
            ...(message.toolCalls ? { toolCalls: message.toolCalls.filter((call) => call.status !== 'running') } : {}),
          }
        : message,
    ),
  }));
}

export function renameConversation(id: string, title: string) {
  setState({
    ...state,
    conversations: state.conversations.map((conversation) => (conversation.id === id ? { ...conversation, title } : conversation)),
  });
}

export function deleteConversation(id: string) {
  clearRun(id);
  setState({
    ...state,
    conversations: state.conversations.filter((conversation) => conversation.id !== id),
    failures: withoutKey(state.failures, id),
    lastOpened: state.lastOpened === id ? NEW_CHAT : state.lastOpened,
  });
}

export function rateAnswer(conversationId: string, messageId: string, feedback: ChatFeedback | null) {
  updateConversation(conversationId, (conversation) => ({
    ...conversation,
    messages: conversation.messages.map((message) => (message.id === messageId ? { ...message, feedback } : message)),
  }));
}

export type ProposalDecisionResult = 'ok' | 'decided' | 'not-found';

function proposalIn(conversationId: string, messageId: string, proposalId: string): ChatTaskProposalItem | null {
  const message = state.conversations.find((conversation) => conversation.id === conversationId)?.messages.find((item) => item.id === messageId);
  return message?.proposal?.proposalId === proposalId ? message.proposal : null;
}

export function acceptProposal(conversationId: string, messageId: string, proposalId: string, input: { listId: string; taskIndexes: readonly number[] }): ProposalDecisionResult {
  const proposal = proposalIn(conversationId, messageId, proposalId);
  if (proposal === null || !getState().lists.some((list) => list.id === input.listId)) return 'not-found';
  if (proposal.outcome !== null) return 'decided';
  const created: { id: string; ref: string; title: string }[] = [];
  proposal.tasks.forEach((task, index) => {
    if (!input.taskIndexes.includes(index)) return;
    const ref = createTask({
      listId: input.listId,
      title: task.title,
      ...(task.description === null ? {} : { descriptionMd: task.description }),
      ...(task.dueDate === null ? {} : { dueDate: task.dueDate }),
      ...(task.priority === null ? {} : { priority: task.priority }),
    });
    const made = ref === null ? undefined : taskByRef(getState(), ref);
    if (made !== undefined) created.push({ id: made.id, ref: made.ref, title: task.title });
  });
  updateMessage(conversationId, messageId, (message) => ({ ...message, proposal: { ...proposal, outcome: { state: 'accepted', listId: input.listId, tasks: created } } }));
  return 'ok';
}

export function discardProposal(conversationId: string, messageId: string, proposalId: string): ProposalDecisionResult {
  const proposal = proposalIn(conversationId, messageId, proposalId);
  if (proposal === null) return 'not-found';
  if (proposal.outcome !== null) return 'decided';
  updateMessage(conversationId, messageId, (message) => ({ ...message, proposal: { ...proposal, outcome: { state: 'discarded', listId: null, tasks: [] } } }));
  return 'ok';
}

export type UndoEditDecision = 'ok' | 'changed-after' | 'not-found';

export function undoEdit(conversationId: string, messageId: string, editId: string): UndoEditDecision {
  const message = state.conversations.find((conversation) => conversation.id === conversationId)?.messages.find((item) => item.id === messageId);
  const edit = message?.edits?.find((item) => item.editId === editId);
  const entry = editLedger.get(editId);
  if (edit === undefined || entry === undefined) return 'not-found';
  if (edit.state === 'undone') return 'ok';
  const task = getState().tasks[entry.taskId];
  if (task === undefined || task.archived) return 'not-found';
  if (task.statusId !== entry.afterStatusId) return 'changed-after';
  updateTask(task.id, { statusId: entry.beforeStatusId }, task.revision);
  updateMessage(conversationId, messageId, (current) => ({
    ...current,
    edits: (current.edits ?? []).map((item) => (item.editId === editId ? { ...item, state: 'undone' as const } : item)),
  }));
  return 'ok';
}

const DOC_STATE_AFTER_UNDO = { archive: 'active', delete: 'active', restore: 'archived', restore_from_trash: 'trash' } as const;

export function undoDocAction(conversationId: string, messageId: string, actionId: string): 'ok' | 'not-found' {
  const message = state.conversations.find((conversation) => conversation.id === conversationId)?.messages.find((item) => item.id === messageId);
  const action = message?.docActions?.find((item) => item.actionId === actionId);
  if (action === undefined) return 'not-found';
  if (action.state === 'undone') return 'ok';
  updateMessage(conversationId, messageId, (current) => ({
    ...current,
    docActions: (current.docActions ?? []).map((item) =>
      item.actionId === actionId ? { ...item, state: 'undone' as const, docState: DOC_STATE_AFTER_UNDO[item.action] } : item,
    ),
  }));
  return 'ok';
}

export function undoDocEdit(conversationId: string, messageId: string, editId: string): 'ok' | 'not-found' {
  const message = state.conversations.find((conversation) => conversation.id === conversationId)?.messages.find((item) => item.id === messageId);
  const edit = message?.docEdits?.find((item) => item.editId === editId);
  if (edit === undefined || edit.edit.status !== 'applied') return 'not-found';
  if (edit.undo !== null) return 'ok';
  updateMessage(conversationId, messageId, (current) => ({
    ...current,
    docEdits: (current.docEdits ?? []).map((item) => (item.editId === editId ? { ...item, undo: { status: 'applied' as const, restored: 1, kept: 0 } } : item)),
  }));
  return 'ok';
}

export function undoStructureAction(conversationId: string, messageId: string, actionId: string): 'ok' | 'not-found' {
  const message = state.conversations.find((conversation) => conversation.id === conversationId)?.messages.find((item) => item.id === messageId);
  const action = message?.structureActions?.find((item) => item.actionId === actionId);
  if (action === undefined) return 'not-found';
  if (action.state === 'undone') return 'ok';
  const created = action.action === 'create_folder' || action.action === 'create_list';
  updateMessage(conversationId, messageId, (current) => ({
    ...current,
    structureActions: (current.structureActions ?? []).map((item) =>
      item.actionId === actionId ? { ...item, state: 'undone' as const, nodeState: created ? ('archived' as const) : item.nodeState } : item,
    ),
  }));
  return 'ok';
}

export function exportConversation(conversationId: string): MockChatExport | null {
  const conversation = state.conversations.find((item) => item.id === conversationId);
  if (conversation === undefined) return null;
  return mockChatExport(conversation.title, conversation.messages[0]?.createdAt ?? conversation.updatedAt, conversation.messages);
}

export function usageOf(conversationId: string) {
  return mockChatUsage(state.conversations.find((item) => item.id === conversationId)?.messages ?? [], CHAT_PROVIDERS);
}

export function chatContextOptions(app: AppState, query: string): ChatContextItem[] {
  const tasks: ChatContextItem[] = Object.values(app.tasks)
    .filter((task) => !task.archived)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((task) => ({ kind: 'task', id: task.id, label: task.title, hint: task.ref }));
  const lists: ChatContextItem[] = listOptions(app).map((list) => ({ kind: 'list', id: list.id, label: list.name, hint: list.location }));
  const term = normalize(query);
  return [...tasks, ...lists, ...CHAT_DOCS_AND_FILES].filter((item) => term === '' || normalize(`${item.label} ${item.hint ?? ''}`).includes(term));
}
