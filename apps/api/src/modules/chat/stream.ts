import { catalogModel, runChatAnswer, type AiProviderEntry, type AiRuntime, type ChatRunResult } from '@physalis/ai';
import {
  AiProviderId,
  CHAT_EDITS_PER_ANSWER_MAX,
  type AuthUser,
  type ChatErrorCode,
  type ChatFailure,
  type ChatHere,
  type ChatMessageOutput,
  type ChatPart,
  type ChatStreamEvent,
  type ChatDocAction,
  type ChatDocEdit,
  type BrainAbilities,
  type ChatStructureAction,
  type ChatTaskEdit,
  type ExecutionContext,
} from '@physalis/contracts';
import { z } from 'zod';
import { DomainFailure, type ReplayedChatTurn, type StartedChatTurn } from '@physalis/core';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { chatToolPort } from './tools.ts';
import type { AppDeps } from '../../platform/deps.ts';
import { errorLogFields } from '../../platform/http/errors.ts';
import { recordChatAnswer } from './metrics.ts';

export const SSE_PING_MS = 15_000;

export const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Accel-Buffering': 'no',
} as const;

export function sseFrame(event: ChatStreamEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function sseResponse(produce: (send: (event: ChatStreamEvent) => void) => Promise<void>, options: { readonly pingMs: number; readonly onCancel: () => void }): Response {
  const encoder = new TextEncoder();
  let closed = false;
  let ping: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => {
        if (!closed) controller.enqueue(encoder.encode(text));
      };
      ping = setInterval(() => {
        write(': ping\n\n');
      }, options.pingMs);
      void produce((event) => {
        write(sseFrame(event));
      }).finally(() => {
        clearInterval(ping);
        if (!closed) {
          closed = true;
          controller.close();
        }
      });
    },
    cancel() {
      closed = true;
      clearInterval(ping);
      options.onCancel();
    },
  });
  return new Response(stream, { status: 200, headers: SSE_HEADERS });
}

interface RunningAnswer {
  readonly actorId: string;
  readonly ids: readonly [string, string];
  readonly controller: AbortController;
  readonly finished: Promise<undefined>;
}

export class ChatRuns {
  readonly #byConversation = new Map<string, RunningAnswer>();
  readonly #queues = new Map<string, Promise<void>>();

  async exclusive<T>(conversationId: string, work: () => Promise<T>): Promise<T> {
    const before = this.#queues.get(conversationId) ?? Promise.resolve();
    const mine = before.then(work);
    const settled = mine.then(NO_RUN, NO_RUN);
    this.#queues.set(conversationId, settled);
    try {
      return await mine;
    } finally {
      if (this.#queues.get(conversationId) === settled) this.#queues.delete(conversationId);
    }
  }

  runningAnswer(conversationId: string, actorId: string): string | null {
    return this.#mine(conversationId, actorId)?.ids[1] ?? null;
  }

  #mine(conversationId: string, actorId: string): RunningAnswer | undefined {
    const current = this.#byConversation.get(conversationId);
    return current?.actorId === actorId ? current : undefined;
  }

  running(conversationId: string, actorId: string, id: string): boolean {
    return this.#mine(conversationId, actorId)?.ids.includes(id) === true;
  }

  async takeOver(conversationId: string, actorId: string): Promise<void> {
    const current = this.#mine(conversationId, actorId);
    if (current === undefined) return;
    current.controller.abort();
    await current.finished;
  }

  register(conversationId: string, actorId: string, ids: readonly [string, string]): { readonly controller: AbortController; readonly release: () => void } {
    const controller = new AbortController();
    const { promise: finished, resolve } = Promise.withResolvers<undefined>();
    const release = () => {
      if (this.#byConversation.get(conversationId)?.controller === controller) this.#byConversation.delete(conversationId);
      resolve(undefined);
    };
    this.#byConversation.set(conversationId, { actorId, ids, controller, finished });
    return { controller, release };
  }
}

export function withModelName(message: ChatMessageOutput): ChatMessageOutput {
  const model = catalogModel(String(message.provider), String(message.model));
  return model === undefined ? message : { ...message, modelName: model.name };
}

export function editParts(edits: readonly ChatTaskEdit[]): ChatPart[] {
  return edits.map((edit): ChatPart => ({ type: 'task_edit', ...edit }));
}

export function docActionParts(actions: readonly ChatDocAction[]): ChatPart[] {
  return actions.map((action): ChatPart => ({ type: 'doc_action', ...action }));
}

export function structureActionParts(actions: readonly ChatStructureAction[]): ChatPart[] {
  return actions.map((action): ChatPart => ({ type: 'structure_action', ...action }));
}

export function docEditParts(edits: readonly ChatDocEdit[]): ChatPart[] {
  return edits.map((edit): ChatPart => ({ type: 'doc_edit', ...edit }));
}

export function answerParts(result: ChatRunResult): ChatPart[] {
  const proposal: ChatPart[] = result.proposal === null ? [] : [{ type: 'task_proposal', ...result.proposal }];
  return [
    ...result.toolCalls.map((call): ChatPart => ({ type: 'tool_call', call })),
    { type: 'text', text: result.text },
    { type: 'citations', items: result.citations },
    { type: 'tasks', items: result.tasks },
    { type: 'claims', unsupported: result.unsupported },
    { type: 'privacy', localOnly: result.localOnly },
    ...proposal,
    ...editParts(result.edits),
  ];
}

interface Outcome {
  readonly status: 'done' | 'stopped' | 'failed';
  readonly errorCode: ChatErrorCode | null;
  readonly failure: ChatFailure | null;
}

async function limitFailure(deps: AppDeps, ctx: ExecutionContext, provider: AiProviderId, reason: 'ai_daily_limit' | 'ai_too_many_calls'): Promise<ChatFailure> {
  const usage = await deps.core.getAiUsage(ctx, { now: deps.clock.now() });
  const limitMicros = usage.budgets.find((budget) => budget.provider === provider)?.limitMicros ?? deps.ai.base.provider(provider)?.limitMicros ?? 0;
  return { kind: 'limit', reason, provider, limitMicros, resetsAt: usage.resetsAt };
}

async function outcomeOf(deps: AppDeps, ctx: ExecutionContext, entry: AiProviderEntry, result: ChatRunResult): Promise<Outcome> {
  const failure = result.failure;
  if (failure === null) return { status: result.status, errorCode: null, failure: null };
  if (failure.kind === 'provider') return { status: 'failed', errorCode: failure.code, failure: { kind: 'provider', provider: entry.id, code: failure.code } };
  const refusal = failure.error instanceof DomainFailure && failure.error.error.kind === 'conflict' ? failure.error.error.reason : null;
  if (refusal === 'ai_daily_limit' || refusal === 'ai_too_many_calls') return { status: 'failed', errorCode: refusal, failure: await limitFailure(deps, ctx, entry.id, refusal) };
  if (refusal === 'ai_policy_local_only') return { status: 'failed', errorCode: refusal, failure: { kind: 'policy' } };
  deps.logger.error({ trace_id: ctx.traceId, provider: entry.id, ...errorLogFields(failure.error) }, 'chat reservation refused for an unknown reason');
  return { status: 'failed', errorCode: 'internal', failure: { kind: 'internal' } };
}

const INTERNAL: Outcome = { status: 'failed', errorCode: 'internal', failure: { kind: 'internal' } };

export interface ChatTurnStream {
  readonly deps: AppDeps;
  readonly runs: ChatRuns;
  readonly context: ExecutionContext;
  readonly runtime: AiRuntime;
  readonly abilities: BrainAbilities;
  readonly entry: AiProviderEntry;
  readonly model: string;
  readonly traceId: string;
  readonly user: AuthUser;
  readonly here: ChatHere | null;
  readonly requestSignal: AbortSignal;
  readonly pingMs: number;
}

export function startedStream(options: ChatTurnStream, turn: StartedChatTurn): Response {
  const { deps, context, entry } = options;
  const run = options.runs.register(turn.conversationId, context.actorId, [turn.userMessage.id, turn.assistantMessageId]);
  const onRequestAbort = () => {
    run.controller.abort();
  };
  options.requestSignal.addEventListener('abort', onRequestAbort);
  if (options.requestSignal.aborted) onRequestAbort();
  const produce = async (send: (event: ChatStreamEvent) => void): Promise<void> => {
    try {
      send({
        type: 'start',
        conversationId: turn.conversationId,
        userMessage: turn.userMessage,
        assistantMessageId: turn.assistantMessageId,
        provider: entry.id,
        model: options.model,
        traceId: options.traceId,
      });
      await withSpan(SPAN_NAMES.chatAnswer, { workspace_id: context.workspaceId, session_id: 'none', feature: 'chat' }, async (span) => {
        let result: ChatRunResult | null = null;
        let outcome = INTERNAL;
        const edits = new Map<number, ChatTaskEdit>();
        const collected = () => Array.from({ length: CHAT_EDITS_PER_ANSWER_MAX }, (_, index) => edits.get(index + 1)).filter((edit) => edit !== undefined);
        const docActions = new Map<number, ChatDocAction>();
        const collectedActions = () => Array.from({ length: CHAT_EDITS_PER_ANSWER_MAX }, (_, index) => docActions.get(index + 1)).filter((action) => action !== undefined);
        const structureActions = new Map<number, ChatStructureAction>();
        const collectedStructure = () => Array.from({ length: CHAT_EDITS_PER_ANSWER_MAX }, (_, index) => structureActions.get(index + 1)).filter((action) => action !== undefined);
        const docEdits = new Map<number, ChatDocEdit>();
        const collectedDocEdits = () => Array.from({ length: CHAT_EDITS_PER_ANSWER_MAX }, (_, index) => docEdits.get(index + 1)).filter((edit) => edit !== undefined);
        try {
          result = await runChatAnswer({
            runtime: options.runtime,
            budget: deps.core,
            context,
            provider: entry.id,
            model: options.model,
            question: turn.question,
            history: turn.history,
            contextSources: turn.contextSources,
            port: chatToolPort({
              core: deps.core,
              context,
              hideLocalOnly: entry.kind === 'cloud',
              question: turn.question,
              userId: options.user.id,
              here: options.here,
              conversationId: turn.conversationId,
              answerId: turn.assistantMessageId,
              onEdit: (seq, edit) => edits.set(seq, edit),
              onDocAction: (seq, action) => docActions.set(seq, action),
              onStructureAction: (seq, action) => structureActions.set(seq, action),
              onDocEdit: (seq, edit) => docEdits.set(seq, edit),
            }),
            timeZone: options.user.timezone,
            locale: options.user.locale,
            abilities: options.abilities,
            emit: (event) => {
              send(event.type === 'tool' ? { type: 'tool', call: event.call } : { type: 'delta', text: event.text });
            },
            signal: run.controller.signal,
            now: () => deps.clock.now(),
            logger: deps.logger,
          });
          outcome = await outcomeOf(deps, context, entry, result);
        } catch (error) {
          deps.logger.error({ trace_id: options.traceId, provider: entry.id, ...errorLogFields(error) }, 'chat answer failed for an unknown reason');
        }
        recordChatAnswer(outcome, entry.kind);
        span.setAttribute(ATTRIBUTES.chatOutcome, outcome.status);
        span.setAttribute(ATTRIBUTES.chatStepCount, result?.stepCount ?? 0);
        span.setAttribute(ATTRIBUTES.chatSourceCount, result?.sources.length ?? 0);
        span.setAttribute(ATTRIBUTES.chatCitationCount, result?.citations.length ?? 0);
        span.setAttribute(ATTRIBUTES.chatUnsupportedCount, result?.unsupported ?? 0);
        const finished = await deps.core.finishChatTurn(context, turn.conversationId, turn.assistantMessageId, {
          status: outcome.status,
          parts: [
            ...(result === null ? [{ type: 'text', text: '' } satisfies ChatPart, ...editParts(collected())] : answerParts({ ...result, edits: collected() })),
            ...docActionParts(collectedActions()),
            ...structureActionParts(collectedStructure()),
            ...docEditParts(collectedDocEdits()),
          ],
          usageId: result?.usageId ?? null,
          traceId: options.traceId,
          errorCode: outcome.errorCode,
        });
        const message = withModelName(finished.message);
        const failure = finished.changed ? outcome.failure : await storedFailure(deps, context, message);
        send(failure === null ? { type: 'done', message } : { type: 'failed', message, failure });
      });
    } catch (error) {
      deps.logger.error({ trace_id: options.traceId, provider: entry.id, ...errorLogFields(error) }, 'chat answer end not saved');
    } finally {
      options.requestSignal.removeEventListener('abort', onRequestAbort);
      run.release();
    }
  };
  return sseResponse(produce, { pingMs: options.pingMs, onCancel: onRequestAbort });
}

export const NO_RUN = (): void => undefined;

async function storedFailure(deps: AppDeps, ctx: ExecutionContext, answer: ChatMessageOutput): Promise<ChatFailure | null> {
  if (answer.status !== 'failed' && answer.status !== 'streaming') return null;
  const provider = AiProviderId.parse(answer.provider);
  const code = answer.errorCode;
  if (code === 'ai_daily_limit' || code === 'ai_too_many_calls') return limitFailure(deps, ctx, provider, code);
  if (code === 'ai_policy_local_only') return { kind: 'policy' };
  if (code === 'internal') return { kind: 'internal' };
  if (code === 'interrupted' || code === undefined) return { kind: 'interrupted' };
  return { kind: 'provider', provider, code };
}

export async function replayStream(deps: AppDeps, ctx: ExecutionContext, options: { readonly traceId: string; readonly pingMs: number }, turn: ReplayedChatTurn): Promise<Response> {
  const answer = withModelName(turn.answer);
  const failure = await storedFailure(deps, ctx, answer);
  const start: ChatStreamEvent = {
    type: 'start',
    conversationId: turn.conversationId,
    userMessage: turn.userMessage,
    assistantMessageId: answer.id,
    provider: AiProviderId.parse(answer.provider),
    model: z.string().parse(answer.model),
    traceId: options.traceId,
  };
  const end: ChatStreamEvent = failure === null ? { type: 'done', message: answer } : { type: 'failed', message: answer, failure };
  return sseResponse(
    (send) => {
      send(start);
      send(end);
      return Promise.resolve();
    },
    { pingMs: options.pingMs, onCancel: NO_RUN },
  );
}
