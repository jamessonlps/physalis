import { m } from '@physalis/i18n';
import type { ChatHere, ChatStreamEvent } from '@physalis/contracts';
import { chatTitleFrom, findChatModel, NEW_CHAT, toast, type ChatContextItem, type ChatConversation, type ChatFailure, type ChatSelection } from '@physalis/ui';
import { infiniteQueryOptions, keepPreviousData, skipToken, useInfiniteQuery, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState, useSyncExternalStore } from 'react';

import type { UploadQueue } from '../../api/workflows/attachment-uploads';
import { uploadFile } from '../../api/workflows/attachments';
import { deleteConversation, retryAnswer, sendFirstQuestion, sendQuestion } from '../../api/endpoints/chat';
import { chatFailureOfCode } from '../../api/presenters/chat';
import {
  createChatUploadQueue,
  createConversation,
  fetchChatProviders,
  fetchContextOptions,
  fetchConversation,
  fetchConversations,
  rateOutcome,
  renameConversation,
  type ChatCatalog,
  type ConversationRead,
} from '../../api/workflows/chat';
import {
  earlierParamOf,
  hasEarlierPages,
  historyItemsOf,
  moreParamOf,
  nextPageState,
  pagedScreenState,
  readOfPages,
  singlePage,
  withFinalMessages,
  withLatestPage,
  withPageEdit,
  withPageDocAction,
  withPageDocEdit,
  withPageStructureAction,
  withPageFeedback,
  withPageProposalOutcome,
  withPageTitle,
  type ConversationPages,
} from '../../api/workflows/chat-pages';
import { chatExportPath, fetchChatUsage } from '../../api/endpoints/chat-conversation';
import { chatUsageOf } from '../../api/mappers/chat-conversation';
import { keysAfterChatAnswer } from '../../api/query-keys/chat-conversation';
import { answerEdited, startDownload } from '../../api/workflows/chat-conversation';
import { keysAfterChatDocAction, keysAfterChatDocEdit, keysAfterChatEdit, keysAfterChatStructureAction } from '../../api/query-keys/chat-edits';
import { undoEditOutcome } from '../../api/workflows/chat-edits';
import { undoDocActionOutcome } from '../../api/workflows/chat-doc-actions';
import { DOC_EDIT_POLL_MS, docEditsNeedPolling, keysAfterDocEditRefusal, pendingDocEditsSignature, undoDocEditOutcome } from '../../api/workflows/chat-doc-edits';
import { undoStructureActionOutcome } from '../../api/workflows/chat-structure-actions';
import { keysAfterProposalDecision } from '../../api/query-keys/chat-proposals';
import { acceptOutcome, discardOutcome, type ProposalDecision } from '../../api/workflows/chat-proposals';
import { addContextItem, chatSelectionOf, contextToSend, contextWithUploads, feedbackIn, newChatId, removeContextItem } from '../../api/workflows/chat-client';
import {
  liveMessagesOf,
  overlayMessages,
  placeholderAnswerOf,
  questionMessageOf,
  rereadUntilStopped,
  runChatTurn,
  settlementOf,
  stoppedAnswerIdOf,
  type ChatLive,
  type ChatTurnOutcome,
  type PendingQuestion,
} from '../../api/realtime/chat-run';
import { isApiError } from '../../api/core/errors';
import { queryKeys } from '../../api/query-keys/index';
import type { ChatActions, ChatData, ChatProposalActions, ChatUsageData, DataHooks, ProposalResult, WriteResult } from '../hook-types';
import { routeWriteError } from '../query-client';
import { api } from '../source';
import { failureOf, NONE, useActiveWorkspaceId, useDebounced, useMe } from './shared';

const CHAT_QUERY_META = { routeOnError: 'unauthenticated-only' } as const;
const STREAMING_POLL_MS = 2000;
const CONTEXT_QUERY_DEBOUNCE_MS = 250;

const NEW_CONVERSATION: ChatConversation = { id: null, title: m.chat.newChatTitle, messages: [] };

interface ClientState {
  chosen: ChatSelection | null;
  context: readonly ChatContextItem[];
  lastOpened: string;
}

const INITIAL_CLIENT: ClientState = { chosen: null, context: [], lastOpened: NEW_CHAT };

const clients = new Map<string, ClientState>();
const lives = new Map<string, ChatLive>();
const runs = new Map<string, AbortController>();
const turns = new Map<string, AbortController>();
const forwards = new Map<string, string>();
const panels = new Map<string, string | null>();
const inFlight = new Set<Promise<void>>();
const queues = new Map<string, UploadQueue>();
const listeners = new Set<() => void>();
let version = 0;
let epoch = 0;

function notify() {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getVersion = () => version;
const keyOf = (workspaceId: string, conversationId: string) => `${workspaceId}:${conversationId}`;
const clientOf = (owner: string): ClientState => clients.get(owner) ?? INITIAL_CLIENT;

function setClient(owner: string, next: ClientState) {
  clients.set(owner, next);
  notify();
}

export function chatLiveOf(workspaceId: string, conversationId: string): ChatLive | null {
  return lives.get(keyOf(workspaceId, conversationId)) ?? null;
}

function useChatOwner(): { owner: string; workspaceId: string | null } {
  const me = useMe();
  const workspaceId = useActiveWorkspaceId();
  return { owner: `${me.data?.user.id ?? ''}:${workspaceId ?? ''}`, workspaceId };
}

function setLive(key: string, live: ChatLive | null) {
  if (live === null) lives.delete(key);
  else lives.set(key, live);
  notify();
}

export function chatShownId(workspaceId: string, chatParam: string): string {
  return chatParam === NEW_CHAT ? (forwards.get(workspaceId) ?? NEW_CHAT) : chatParam;
}

export function resetChat() {
  epoch += 1;
  for (const controller of runs.values()) controller.abort();
  runs.clear();
  turns.clear();
  forwards.clear();
  panels.clear();
  for (const queue of queues.values()) for (const entry of queue.getState()) queue.cancel(entry.localId);
  queues.clear();
  lives.clear();
  clients.clear();
  notify();
}

function queueFor(owner: string, workspaceId: string, conversationId: string): UploadQueue {
  const key = keyOf(workspaceId, conversationId);
  const existing = queues.get(key);
  if (existing !== undefined) return existing;
  const createdIn = epoch;
  const created = createChatUploadQueue(api, workspaceId, conversationId, {
    onFile: (item) => {
      if (epoch !== createdIn) return;
      const current = clientOf(owner);
      setClient(owner, { ...current, context: addContextItem(current.context, item) });
    },
    newId: newChatId,
    upload: (file, hooks) => uploadFile({}, workspaceId, file, hooks),
  });
  created.subscribe(notify);
  queues.set(key, created);
  return created;
}

export async function chatTurnsSettled(): Promise<void> {
  await Promise.all([...inFlight]);
}

const FIRST_PAGE: string | null = null;

export function conversationQuery(workspaceId: string | null, conversationId: string) {
  return infiniteQueryOptions({
    queryKey: queryKeys.chatConversation(workspaceId ?? '', conversationId),
    queryFn:
      workspaceId === null || conversationId === NEW_CHAT
        ? skipToken
        : ({ pageParam, signal }: { pageParam: string | null; signal: AbortSignal }) => fetchConversation(api, workspaceId, conversationId, pageParam, signal),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: earlierParamOf,
    meta: CHAT_QUERY_META,
  });
}

export function historyQuery(workspaceId: string | null) {
  return infiniteQueryOptions({
    queryKey: queryKeys.chatConversations(workspaceId ?? ''),
    queryFn: workspaceId === null ? skipToken : ({ pageParam, signal }: { pageParam: string | null; signal: AbortSignal }) => fetchConversations(api, workspaceId, pageParam, signal),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: moreParamOf,
    meta: CHAT_QUERY_META,
  });
}

function readOf(queryClient: QueryClient, workspaceId: string, conversationId: string) {
  return readOfPages(queryClient.getQueryData<ConversationPages>(queryKeys.chatConversation(workspaceId, conversationId)));
}

function updatePages(queryClient: QueryClient, workspaceId: string, conversationId: string, update: (data: ConversationPages | undefined) => ConversationPages | undefined) {
  queryClient.setQueryData<ConversationPages>(queryKeys.chatConversation(workspaceId, conversationId), update);
}

function catalogOf(queryClient: QueryClient, workspaceId: string): ChatCatalog | undefined {
  return queryClient.getQueryData<ChatCatalog>(queryKeys.chatProviders(workspaceId));
}

function selectionFor(queryClient: QueryClient, owner: string, workspaceId: string, conversationId: string): ChatSelection {
  const catalog = catalogOf(queryClient, workspaceId);
  return chatSelectionOf(clientOf(owner).chosen, readOf(queryClient, workspaceId, conversationId)?.selection ?? null, catalog?.providers ?? [], catalog?.workspaceDefault ?? null);
}

function modelNameOf(queryClient: QueryClient, workspaceId: string, selection: ChatSelection): string | undefined {
  return findChatModel(catalogOf(queryClient, workspaceId)?.providers ?? [], selection)?.model.name;
}

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function routeSession(queryClient: QueryClient, error: unknown) {
  if (isApiError(error) && error.kind === 'unauthenticated') routeWriteError(queryClient, error);
}

interface TurnStanding {
  current: () => boolean;
  ownsLive: () => boolean;
}

async function settleTurn(queryClient: QueryClient, workspaceId: string, conversationId: string, outcome: ChatTurnOutcome, standing: TurnStanding) {
  const conversationKey = queryKeys.chatConversation(workspaceId, conversationId);
  const plan = settlementOf(outcome);
  if (plan.final !== null) {
    const final = plan.final;
    await queryClient.cancelQueries({ queryKey: conversationKey });
    if (!standing.current()) return;
    updatePages(queryClient, workspaceId, conversationId, (data) => withFinalMessages(data, final));
  }
  const stoppedAnswerId = stoppedAnswerIdOf(outcome);
  if (stoppedAnswerId !== null && standing.ownsLive()) {
    setLive(keyOf(workspaceId, conversationId), outcome.live);
    const latest: { read: ConversationRead | null } = { read: null };
    const confirmed = await rereadUntilStopped(
      async () => {
        latest.read = await fetchConversation(api, workspaceId, conversationId, null);
        return latest.read;
      },
      stoppedAnswerId,
      pause,
      standing.ownsLive,
    );
    if (!standing.current()) return;
    if (confirmed && latest.read !== null) {
      const confirmedRead = latest.read;
      await queryClient.cancelQueries({ queryKey: conversationKey });
      if (!standing.current()) return;
      updatePages(queryClient, workspaceId, conversationId, (data) => withLatestPage(data, confirmedRead));
    }
  }
  if (standing.ownsLive()) {
    turns.delete(keyOf(workspaceId, conversationId));
    setLive(keyOf(workspaceId, conversationId), plan.live);
  }
  if (plan.contextGone) toast.error(m.chat.contextGoneTitle, { description: m.chat.contextGoneDescription });
  if (plan.session && outcome.kind === 'refused') routeWriteError(queryClient, outcome.error);
  const answerKeys = plan.rereadProviders ? [queryKeys.chatProviders(workspaceId), ...keysAfterChatAnswer(workspaceId, conversationId, answerEdited(plan.final ?? []))] : [];
  const keys = [conversationKey, queryKeys.chatConversations(workspaceId), ...answerKeys];
  for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
}

interface TurnPlace {
  conversationId: string;
}

function moveToConversation(queryClient: QueryClient, workspaceId: string, conversationId: string, live: ChatLive, controller: AbortController, selection: ChatSelection): boolean {
  const from = keyOf(workspaceId, NEW_CHAT);
  const to = keyOf(workspaceId, conversationId);
  if (runs.get(from) === controller) runs.delete(from);
  if (turns.get(from) === controller) turns.delete(from);
  lives.delete(from);
  runs.set(to, controller);
  turns.set(to, controller);
  const inNew = (panels.has(workspaceId) ? panels.get(workspaceId) : NEW_CHAT) === NEW_CHAT;
  if (inNew) forwards.set(workspaceId, conversationId);
  const title = chatTitleFrom(live.question?.markdown ?? '');
  if (queryClient.getQueryData(queryKeys.chatConversation(workspaceId, conversationId)) === undefined) {
    updatePages(queryClient, workspaceId, conversationId, () => singlePage({ conversation: { id: conversationId, title, messages: [] }, selection, earlierCursor: null, failures: {} }));
  }
  setLive(to, live);
  return inNew;
}

async function startTurn(
  queryClient: QueryClient,
  workspaceId: string,
  place: TurnPlace,
  initial: ChatLive,
  open: (signal: AbortSignal) => Promise<AsyncGenerator<ChatStreamEvent>>,
  onStarted: (conversationId: string) => void,
  selection: ChatSelection,
) {
  const controller = new AbortController();
  const startedIn = epoch;
  const keyNow = () => keyOf(workspaceId, place.conversationId);
  runs.set(keyNow(), controller);
  turns.set(keyNow(), controller);
  setLive(keyNow(), initial);
  const outcome = await runChatTurn({
    live: initial,
    place: { workspaceId },
    open: () => open(controller.signal),
    signal: controller.signal,
    onChange: (live) => {
      if (runs.get(keyNow()) !== controller) return;
      if (place.conversationId === NEW_CHAT && live.conversationId !== undefined) {
        place.conversationId = live.conversationId;
        if (moveToConversation(queryClient, workspaceId, live.conversationId, live, controller, selection)) onStarted(live.conversationId);
        return;
      }
      setLive(keyNow(), live);
    },
  });
  if (runs.get(keyNow()) === controller) runs.delete(keyNow());
  const current = () => epoch === startedIn;
  if (!current()) return;
  await settleTurn(queryClient, workspaceId, place.conversationId, outcome, { current, ownsLive: () => current() && turns.get(keyNow()) === controller });
}

function track(turn: Promise<void>) {
  inFlight.add(turn);
  void turn.finally(() => {
    inFlight.delete(turn);
  });
}

function ask(queryClient: QueryClient, owner: string, workspaceId: string, conversationId: string | null, question: PendingQuestion, here: ChatHere | null): Promise<string | null> {
  const place: TurnPlace = { conversationId: conversationId ?? NEW_CHAT };
  const selection = selectionFor(queryClient, owner, workspaceId, place.conversationId);
  const now = new Date().toISOString();
  const initial: ChatLive = {
    question: questionMessageOf(question, now),
    answer: placeholderAnswerOf(`answer-to-${question.messageId}`, now, modelNameOf(queryClient, workspaceId, selection)),
    started: false,
    failure: null,
    pending: question,
  };
  const body = { messageId: question.messageId, text: question.text, context: question.context, selection, here };
  if (conversationId === null) forwards.delete(workspaceId);
  return new Promise((resolve) => {
    if (conversationId !== null) resolve(conversationId);
    const turn = startTurn(
      queryClient,
      workspaceId,
      place,
      initial,
      (signal) => (conversationId === null ? sendFirstQuestion(workspaceId, body, { signal }) : sendQuestion(workspaceId, conversationId, body, { signal })),
      resolve,
      selection,
    );
    track(turn);
    void turn.then(() => {
      resolve(null);
    });
  });
}

async function newConversation(queryClient: QueryClient, workspaceId: string): Promise<string | null> {
  try {
    const created = await createConversation(api, workspaceId);
    const read: ConversationRead = { conversation: { id: created.id, title: created.title, messages: [] }, selection: null, earlierCursor: null, failures: {} };
    updatePages(queryClient, workspaceId, created.id, () => singlePage(read));
    void queryClient.invalidateQueries({ queryKey: queryKeys.chatConversations(workspaceId) });
    return created.id;
  } catch (error) {
    routeSession(queryClient, error);
    return null;
  }
}

function refreshGoldenQueue(queryClient: QueryClient, workspaceId: string) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.goldenReview(workspaceId) });
}

const NO_WORKSPACE: WriteResult = { ok: false, reason: 'failed', traceId: null };

export function chatActionsFor(queryClient: QueryClient, workspaceId: string | null, owner: string): ChatActions {
  const client = () => clientOf(owner);
  return {
    send: (conversationId, text, here = null) => {
      if (workspaceId === null) return Promise.resolve(null);
      const question: PendingQuestion = { messageId: newChatId(), text, context: contextToSend(client().context) };
      setClient(owner, { ...client(), context: [] });
      return ask(queryClient, owner, workspaceId, conversationId, question, here);
    },
    retry: (conversationId, onStarted, here = null) => {
      if (workspaceId === null) return Promise.resolve(NO_WORKSPACE);
      const pending = lives.get(keyOf(workspaceId, conversationId ?? NEW_CHAT))?.pending ?? null;
      if (pending !== null) {
        void ask(queryClient, owner, workspaceId, conversationId, pending, here).then((id) => {
          if (id !== null) onStarted?.(id);
        });
        return Promise.resolve({ ok: true });
      }
      if (conversationId === null) return Promise.resolve(NO_WORKSPACE);
      const answerId = newChatId();
      const selection = selectionFor(queryClient, owner, workspaceId, conversationId);
      const initial: ChatLive = {
        question: null,
        answer: placeholderAnswerOf(answerId, new Date().toISOString(), modelNameOf(queryClient, workspaceId, selection)),
        started: false,
        failure: null,
        pending: null,
      };
      track(
        startTurn(
          queryClient,
          workspaceId,
          { conversationId },
          initial,
          (signal) => retryAnswer(workspaceId, conversationId, answerId, selection, here, { signal }),
          () => undefined,
          selection,
        ),
      );
      onStarted?.(conversationId);
      return Promise.resolve({ ok: true });
    },
    stop: (conversationId) => {
      if (workspaceId !== null) runs.get(keyOf(workspaceId, conversationId))?.abort();
      return Promise.resolve({ ok: true });
    },
    rename: async (id, title) => {
      if (workspaceId === null) return NO_WORKSPACE;
      try {
        const renamed = await renameConversation(api, workspaceId, id, title);
        updatePages(queryClient, workspaceId, id, (data) => withPageTitle(data, renamed.title));
        refreshGoldenQueue(queryClient, workspaceId);
        return { ok: true };
      } catch (error) {
        routeSession(queryClient, error);
        return failureOf(error);
      } finally {
        void queryClient.invalidateQueries({ queryKey: queryKeys.chatConversations(workspaceId) });
      }
    },
    remove: async (id) => {
      if (workspaceId === null) return NO_WORKSPACE;
      try {
        await deleteConversation(api, workspaceId, id);
        const key = keyOf(workspaceId, id);
        runs.get(key)?.abort();
        runs.delete(key);
        turns.delete(key);
        if (forwards.get(workspaceId) === id) forwards.delete(workspaceId);
        queryClient.removeQueries({ queryKey: queryKeys.chatConversation(workspaceId, id) });
        setLive(key, null);
        if (client().lastOpened === id) setClient(owner, { ...client(), lastOpened: NEW_CHAT });
        refreshGoldenQueue(queryClient, workspaceId);
        return { ok: true };
      } catch (error) {
        routeSession(queryClient, error);
        return failureOf(error);
      } finally {
        void queryClient.invalidateQueries({ queryKey: queryKeys.chatConversations(workspaceId) });
      }
    },
    rate: async (conversationId, messageId, feedback) => {
      if (workspaceId === null) return { ok: false, reason: 'failed' };
      const previous = feedbackIn(readOf(queryClient, workspaceId, conversationId), messageId);
      const mark = (next: typeof feedback) => {
        updatePages(queryClient, workspaceId, conversationId, (data) => withPageFeedback(data, messageId, next));
      };
      mark(feedback);
      const outcome = await rateOutcome(api, workspaceId, conversationId, messageId, feedback);
      if (outcome.ok) {
        mark(outcome.feedback);
        refreshGoldenQueue(queryClient, workspaceId);
        return { ok: true };
      }
      mark(previous);
      routeSession(queryClient, outcome.error);
      return { ok: false, reason: outcome.reason };
    },
    select: (selection) => {
      setClient(owner, { ...client(), chosen: selection });
    },
    addContext: (item) => {
      setClient(owner, { ...client(), context: addContextItem(client().context, item) });
    },
    removeContext: (item) => {
      if (item.upload === undefined) {
        setClient(owner, { ...client(), context: removeContextItem(client().context, item) });
        return;
      }
      for (const queue of queues.values()) if (queue.getState().some((entry) => entry.localId === item.id)) queue.cancel(item.id);
    },
    attachFiles: async (conversationId, files) => {
      if (workspaceId === null) return null;
      const id = conversationId ?? (await newConversation(queryClient, workspaceId));
      if (id !== null) queueFor(owner, workspaceId, id).enqueue(files);
      return id;
    },
    rememberClosed: () => {
      if (workspaceId !== null) panels.set(workspaceId, null);
    },
    rememberOpened: (id) => {
      if (workspaceId === null) return;
      panels.set(workspaceId, id);
      if (id === NEW_CHAT) return;
      if (forwards.has(workspaceId)) {
        forwards.delete(workspaceId);
        notify();
      }
      if (client().lastOpened !== id) setClient(owner, { ...client(), lastOpened: id });
    },
    reset: resetChat,
    undoEdit: async (conversationId, messageId, editId) => {
      if (workspaceId === null) return { ok: false, reason: 'failed', traceId: null };
      const outcome = await undoEditOutcome(api, workspaceId, conversationId, messageId, editId);
      if (!outcome.ok) {
        if (isApiError(outcome.error) && (outcome.error.kind === 'unauthenticated' || outcome.error.kind === 'unavailable')) routeWriteError(queryClient, outcome.error);
        return outcome.reason === 'failed' ? { ok: false, reason: 'failed', traceId: outcome.traceId } : { ok: false, reason: outcome.reason };
      }
      updatePages(queryClient, workspaceId, conversationId, (data) => withPageEdit(data, messageId, outcome.edit));
      for (const queryKey of keysAfterChatEdit(workspaceId, conversationId)) void queryClient.invalidateQueries({ queryKey });
      return { ok: true, notice: outcome.notice };
    },
    undoDocAction: async (conversationId, messageId, actionId) => {
      if (workspaceId === null) return { ok: false, reason: 'failed', traceId: null };
      const outcome = await undoDocActionOutcome(api, workspaceId, conversationId, messageId, actionId);
      if (!outcome.ok) {
        if (isApiError(outcome.error) && (outcome.error.kind === 'unauthenticated' || outcome.error.kind === 'unavailable')) routeWriteError(queryClient, outcome.error);
        return outcome.reason === 'failed' ? { ok: false, reason: 'failed', traceId: outcome.traceId } : { ok: false, reason: outcome.reason };
      }
      updatePages(queryClient, workspaceId, conversationId, (data) => withPageDocAction(data, messageId, outcome.action));
      for (const queryKey of keysAfterChatDocAction(workspaceId, conversationId)) void queryClient.invalidateQueries({ queryKey });
      return { ok: true, notice: null };
    },
    undoDocEdit: async (conversationId, messageId, editId) => {
      if (workspaceId === null) return { ok: false, reason: 'failed', traceId: null };
      const outcome = await undoDocEditOutcome(api, workspaceId, conversationId, messageId, editId);
      if (!outcome.ok) {
        if (isApiError(outcome.error) && (outcome.error.kind === 'unauthenticated' || outcome.error.kind === 'unavailable')) routeWriteError(queryClient, outcome.error);
        for (const queryKey of keysAfterDocEditRefusal(workspaceId, conversationId, outcome)) void queryClient.invalidateQueries({ queryKey });
        return outcome.reason === 'failed' ? { ok: false, reason: 'failed', traceId: outcome.traceId } : { ok: false, reason: outcome.reason };
      }
      updatePages(queryClient, workspaceId, conversationId, (data) => withPageDocEdit(data, messageId, outcome.edit));
      for (const queryKey of keysAfterChatDocEdit(workspaceId, conversationId, outcome.edit.ref)) void queryClient.invalidateQueries({ queryKey });
      return { ok: true, notice: null };
    },
    undoStructureAction: async (conversationId, messageId, actionId) => {
      if (workspaceId === null) return { ok: false, reason: 'failed', traceId: null };
      const outcome = await undoStructureActionOutcome(api, workspaceId, conversationId, messageId, actionId);
      if (!outcome.ok) {
        if (isApiError(outcome.error) && (outcome.error.kind === 'unauthenticated' || outcome.error.kind === 'unavailable')) routeWriteError(queryClient, outcome.error);
        return outcome.reason === 'failed' ? { ok: false, reason: 'failed', traceId: outcome.traceId } : { ok: false, reason: outcome.reason };
      }
      updatePages(queryClient, workspaceId, conversationId, (data) => withPageStructureAction(data, messageId, outcome.action));
      for (const queryKey of keysAfterChatStructureAction(workspaceId, conversationId)) void queryClient.invalidateQueries({ queryKey });
      return { ok: true, notice: null };
    },
    exportConversation: (conversationId) => {
      if (workspaceId !== null) startDownload(chatExportPath(workspaceId, conversationId));
    },
  };
}

function proposalResultOf(decision: Exclude<ProposalDecision, { ok: true }>): ProposalResult {
  if (decision.reason === 'failed') return { ok: false, reason: 'failed', traceId: decision.traceId };
  return { ok: false, reason: decision.reason };
}

export function chatProposalActionsFor(queryClient: QueryClient, workspaceId: string | null): ChatProposalActions {
  const settle = (workspace: string, conversationId: string, messageId: string, proposalId: string, decision: ProposalDecision, accepted: { listId: string } | null): ProposalResult => {
    if (!decision.ok) {
      if (isApiError(decision.error) && (decision.error.kind === 'unauthenticated' || decision.error.kind === 'unavailable')) routeWriteError(queryClient, decision.error);
      return proposalResultOf(decision);
    }
    updatePages(queryClient, workspace, conversationId, (data) => withPageProposalOutcome(data, messageId, proposalId, decision.outcome));
    for (const queryKey of keysAfterProposalDecision(workspace, conversationId, accepted)) void queryClient.invalidateQueries({ queryKey });
    return { ok: true };
  };
  return {
    accept: async (conversationId, messageId, proposalId, input) => {
      if (workspaceId === null) return NO_WORKSPACE;
      return settle(workspaceId, conversationId, messageId, proposalId, await acceptOutcome(api, workspaceId, conversationId, messageId, proposalId, input), { listId: input.listId });
    },
    discard: async (conversationId, messageId, proposalId) => {
      if (workspaceId === null) return NO_WORKSPACE;
      return settle(workspaceId, conversationId, messageId, proposalId, await discardOutcome(api, workspaceId, conversationId, messageId, proposalId), null);
    },
  };
}

export const chatHooks: Pick<DataHooks, 'useChat' | 'useChatReopenId' | 'useChatContextOptions' | 'useChatActions' | 'useChatUsage'> = {
  useChat: (chatParam) => {
    const { owner, workspaceId } = useChatOwner();
    const ws = workspaceId ?? '';
    const current = useSyncExternalStore(subscribe, getVersion);
    const shownId = chatShownId(ws, chatParam);
    const isNew = shownId === NEW_CHAT;
    const key = keyOf(ws, shownId);
    const docEditWait = useRef<{ signature: string; since: number | null }>({ signature: '', since: null });
    const conversation = useInfiniteQuery({
      ...conversationQuery(workspaceId, shownId),
      refetchInterval: (query) => {
        const messages = readOfPages(query.state.data)?.conversation.messages ?? [];
        const last = messages[messages.length - 1];
        if (last?.role === 'assistant' && last.status === 'streaming' && !runs.has(key)) return STREAMING_POLL_MS;
        const now = Date.now();
        const signature = pendingDocEditsSignature(messages);
        if (signature !== docEditWait.current.signature) docEditWait.current = { signature, since: signature === '' ? null : now };
        return docEditsNeedPolling(messages, docEditWait.current.since, now) ? DOC_EDIT_POLL_MS : false;
      },
    });
    const catalog = useQuery({
      queryKey: queryKeys.chatProviders(ws),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchChatProviders(api, workspaceId, signal),
      meta: CHAT_QUERY_META,
    });
    const history = useInfiniteQuery(historyQuery(workspaceId));
    const { data: pages, status: readStatus, refetch: refetchConversation, fetchNextPage: fetchEarlier, isFetchingNextPage: earlierLoading, isFetchNextPageError: earlierError } = conversation;
    const { data: catalogData, status: catalogStatus, refetch: refetchCatalog } = catalog;
    const { data: historyData, status: historyStatus, refetch: refetchHistory, fetchNextPage: fetchMore, hasNextPage: hasMore, isFetchingNextPage: moreLoading, isFetchNextPageError: moreError } = history;

    return useMemo((): ChatData => {
      const live = lives.get(key) ?? null;
      const client = clientOf(owner);
      const read = readOfPages(pages);
      const providers = catalogData?.providers ?? NONE;
      const base = isNew || read === null || read === undefined ? NEW_CONVERSATION : read.conversation;
      const earlierQuery = { status: readStatus, hasData: pages !== undefined, isFetchingNextPage: earlierLoading, isFetchNextPageError: earlierError };
      const historyQueryState = { status: historyStatus, hasData: historyData !== undefined, isFetchingNextPage: moreLoading, isFetchNextPageError: moreError };
      const conversationState = isNew ? 'ready' : pagedScreenState(earlierQuery);
      const catalogState = pagedScreenState({ status: catalogStatus, hasData: false, isFetchingNextPage: false, isFetchNextPageError: false });
      let failure: ChatFailure | null = live?.failure ?? null;
      if (live === null && read !== null && read !== undefined) {
        const last = read.conversation.messages[read.conversation.messages.length - 1];
        const stored = last?.status === 'failed' ? read.failures[last.id] : undefined;
        if (stored !== undefined) failure = chatFailureOfCode(stored.code, stored.providerId, catalogData?.budgets ?? {});
      }
      return {
        state: conversationState === 'error' || catalogState === 'error' ? 'error' : conversationState === 'loading' || catalogState === 'loading' ? 'loading' : 'ready',
        conversation: live === null ? base : { ...base, messages: overlayMessages(base.messages, liveMessagesOf(live)) },
        history: {
          state: pagedScreenState(historyQueryState),
          items: historyData === undefined ? NONE : historyItemsOf(historyData),
          reload: () => {
            void refetchHistory();
          },
          hasMore,
          moreState: nextPageState(historyQueryState),
          loadMore: () => {
            void fetchMore();
          },
        },
        earlier: {
          has: !isNew && hasEarlierPages(pages),
          state: nextPageState(earlierQuery),
          load: () => {
            void fetchEarlier();
          },
        },
        providers,
        selection: chatSelectionOf(client.chosen, read?.selection ?? null, providers, catalogData?.workspaceDefault ?? null),
        context: contextWithUploads(client.context, queues.get(key)?.getState() ?? []),
        failure,
        reload: () => {
          if (!isNew) void refetchConversation();
          void refetchCatalog();
        },
      };
    }, [
      current,
      owner,
      key,
      isNew,
      pages,
      readStatus,
      earlierLoading,
      earlierError,
      refetchConversation,
      fetchEarlier,
      catalogData,
      catalogStatus,
      refetchCatalog,
      historyData,
      historyStatus,
      refetchHistory,
      fetchMore,
      hasMore,
      moreLoading,
      moreError,
    ]);
  },
  useChatReopenId: () => {
    const { owner } = useChatOwner();
    return useSyncExternalStore(subscribe, () => clientOf(owner).lastOpened);
  },
  useChatContextOptions: (query) => {
    const workspaceId = useActiveWorkspaceId();
    const typed = query.trim();
    const settled = useDebounced(typed, CONTEXT_QUERY_DEBOUNCE_MS);
    const options = useQuery({
      queryKey: queryKeys.chatContextOptions(workspaceId ?? '', settled, null),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchContextOptions(api, workspaceId, { q: settled }, signal),
      placeholderData: keepPreviousData,
      meta: CHAT_QUERY_META,
    });
    const { data, isFetching, isError, refetch } = options;
    return useMemo(
      () => ({
        items: data ?? NONE,
        loading: isFetching || settled !== typed,
        error: isError,
        retry: () => {
          void refetch();
        },
      }),
      [data, isFetching, isError, refetch, settled, typed],
    );
  },
  useChatActions: () => {
    const queryClient = useQueryClient();
    const { owner, workspaceId } = useChatOwner();
    return useMemo(() => ({ ...chatActionsFor(queryClient, workspaceId, owner), ...chatProposalActionsFor(queryClient, workspaceId) }), [queryClient, workspaceId, owner]);
  },
  useChatUsage: (conversationId) => {
    const workspaceId = useActiveWorkspaceId();
    const [requestedFor, setRequestedFor] = useState<string | null>(null);
    const requested = conversationId !== null && requestedFor === conversationId;
    const usage = useQuery({
      queryKey: queryKeys.chatUsage(workspaceId ?? '', conversationId ?? ''),
      queryFn: workspaceId === null || conversationId === null ? skipToken : ({ signal }) => fetchChatUsage(api, workspaceId, conversationId, signal),
      enabled: requested,
      meta: CHAT_QUERY_META,
    });
    const catalog = useQuery({
      queryKey: queryKeys.chatProviders(workspaceId ?? ''),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchChatProviders(api, workspaceId, signal),
      meta: CHAT_QUERY_META,
    });
    const { data, isError, isPending, refetch } = usage;
    const providers = catalog.data?.providers ?? NONE;
    return useMemo(
      (): ChatUsageData => ({
        usage: data === undefined ? null : chatUsageOf(data, providers),
        loading: requested && isPending && !isError,
        error: isError,
        load: () => {
          if (conversationId === null) return;
          if (requested) void refetch();
          else setRequestedFor(conversationId);
        },
      }),
      [data, providers, requested, isPending, isError, refetch, conversationId],
    );
  },
};
