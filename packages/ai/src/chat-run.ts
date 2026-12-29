import { randomUUID } from 'node:crypto';
import {
  AI_SCOPE_SPACES_MAX,
  CHAT_TOOL_RESULT_CHARS_MAX,
  type AiProviderId,
  type BrainAbilities,
  type ChatSource,
  type ChatTaskCard,
  type ChatTaskEdit,
  type ChatTaskProposal,
  type ChatToolCall,
  type Locale,
  type ExecutionContextInput,
} from '@physalis/contracts';
import type { createLogger } from '@physalis/telemetry';
import type { JSONSchema7, ModelMessage, ToolSet } from 'ai';
import { z } from 'zod';
import { estimateInputTokens, generationProviderOptions } from './catalog.ts';
import { verifyCitations, type NumberedSource } from './chat-citations.ts';
import { recordChatToolCall } from './chat-metrics.ts';
import { chatSystemPrompt, chatUserMessage, sourceBlock } from './chat-prompt.ts';
import {
  CHAT_TOOL_KIND,
  CHAT_TOOL_NAMES,
  CHAT_TOOL_SPECS,
  EditSlot,
  ProposalSlot,
  runAttachFile,
  runDocLink,
  runBasicTool,
  runChatTool,
  runDocLifecycle,
  runEditDoc,
  runProposeTasks,
  runStructureAction,
  runUpdateTask,
  abilityRefusal,
  SourceRegistry,
  toolLabel,
  type ChatBasicToolName,
  type ChatDocLifecycleToolName,
  type ChatDocLinkToolName,
  type ChatStructureToolName,
  type ChatToolName,
  type ChatToolPort,
  type ToolOutcome,
} from './chat-tools.ts';
import { AiCallError, AiFailedAfterUsage, type AiCallErrorCode } from './errors.ts';
import { guardedCall, type AiBudgetPort } from './guarded-call.ts';
import type { AiRuntime } from './runtime.ts';

export type ChatRunEvent = { readonly type: 'tool'; readonly call: ChatToolCall } | { readonly type: 'delta'; readonly text: string };

export interface ChatHistoryTurn {
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

export interface ChatRunOptions {
  readonly runtime: AiRuntime;
  readonly budget: AiBudgetPort;
  readonly context: ExecutionContextInput;
  readonly provider: AiProviderId;
  readonly model: string;
  readonly question: string;
  readonly history: readonly ChatHistoryTurn[];
  readonly contextSources: readonly ChatSource[];
  readonly port: ChatToolPort;
  readonly timeZone: string;
  readonly locale: Locale;
  readonly abilities: BrainAbilities;
  readonly emit: (event: ChatRunEvent) => void;
  readonly signal?: AbortSignal;
  readonly callId?: string;
  readonly now?: () => Date;
  readonly logger?: ReturnType<typeof createLogger>;
}

export type ChatRunFailure = { readonly kind: 'provider'; readonly code: Exclude<AiCallErrorCode, 'aborted'> } | { readonly kind: 'refused'; readonly error: unknown };

export interface ChatRunResult {
  readonly status: 'done' | 'stopped' | 'failed';
  readonly text: string;
  readonly toolCalls: ChatToolCall[];
  readonly sources: NumberedSource[];
  readonly citations: ReturnType<typeof verifyCitations>['citations'];
  readonly tasks: ChatTaskCard[];
  readonly unsupported: number;
  readonly localOnly: boolean;
  readonly proposal: ChatTaskProposal | null;
  readonly edits: ChatTaskEdit[];
  readonly usageId: string | null;
  readonly stepCount: number;
  readonly failure: ChatRunFailure | null;
}

class ReserveRefused extends Error {
  override readonly name = 'ReserveRefused';
  readonly refusal: unknown;

  constructor(refusal: unknown) {
    super('AI reservation refused');
    this.refusal = refusal;
  }
}

class RunState {
  text = '';
  steps = 0;
  inputTokens = 0;
  outputTokens = 0;
  readonly calls = new Map<string, ChatToolCall>();

  call(call: ChatToolCall): ChatToolCall {
    this.calls.set(call.id, call);
    return call;
  }

  finished(): ChatToolCall[] {
    return [...this.calls.values()].filter((call) => call.status !== 'running');
  }
}

const JsonSchema7 = z.custom<JSONSchema7>((value) => typeof value === 'object' && value !== null);

export function tokensOr(reported: number | undefined, characters: number): number {
  return reported ?? estimateInputTokens(characters);
}

function chatMessages(history: readonly ChatHistoryTurn[], user: string): ModelMessage[] {
  return [...history.map((turn): ModelMessage => ({ role: turn.role, content: turn.text })), { role: 'user', content: user }];
}

function scopeOf(sources: readonly ChatSource[]): string[] {
  return [...new Set(sources.flatMap((source) => source.spaceIds))].slice(0, AI_SCOPE_SPACES_MAX);
}

function isToolName(name: string): name is ChatToolName {
  return CHAT_TOOL_NAMES.some((tool) => tool === name);
}

function isBasicTool(name: ChatToolName): name is ChatBasicToolName {
  return name === 'get_current_time' || name === 'calculate_dates' || name === 'get_session' || name === 'list_lists' || name === 'list_docs' || name === 'list_hierarchy';
}

function isDocLifecycleTool(name: ChatToolName): name is ChatDocLifecycleToolName {
  return name === 'archive_doc' || name === 'delete_doc' || name === 'restore_doc' || name === 'restore_doc_from_trash';
}

function isDocLinkTool(name: ChatToolName): name is ChatDocLinkToolName {
  return name === 'link_doc' || name === 'unlink_doc';
}

function isStructureTool(name: ChatToolName): name is ChatStructureToolName {
  return name === 'create_folder' || name === 'create_list' || name === 'move_folder' || name === 'move_list' || name === 'move_doc' || name === 'reorder_space';
}

export async function runChatAnswer(options: ChatRunOptions): Promise<ChatRunResult> {
  const registry = new SourceRegistry(options.contextSources);
  const contextBlocks = registry.entries().map((entry) => sourceBlock(entry.n, entry.source));
  const system = chatSystemPrompt();
  const user = chatUserMessage(options.question, contextBlocks);
  const messages = chatMessages(options.history, user);
  const historyChars = options.history.reduce((sum, turn) => sum + turn.text.length, 0);
  const { maxSteps } = options.runtime.limits;
  const inputCharacters = system.length + historyChars + user.length + CHAT_TOOL_RESULT_CHARS_MAX * maxSteps;
  const callId = options.callId ?? randomUUID();
  const state = new RunState();
  const slot = new ProposalSlot();
  const editSlot = new EditSlot();
  const cloud = options.runtime.provider(options.provider)?.kind !== 'local';
  const now = options.now ?? (() => new Date());
  const writes = { port: options.port, slot: editSlot, locale: options.locale };
  const runTool = (name: ChatToolName, input: unknown): Promise<ToolOutcome> => {
    const off = abilityRefusal(name, input, options.locale, options.abilities);
    if (off !== null) return Promise.resolve(off);
    if (name === 'propose_tasks') return runProposeTasks(input, { port: options.port, slot, cloud, newId: randomUUID, locale: options.locale });
    if (name === 'update_task') return runUpdateTask(input, writes);
    if (name === 'attach_file') return runAttachFile(input, writes);
    if (name === 'edit_doc') return runEditDoc(input, writes);
    if (isDocLifecycleTool(name)) return runDocLifecycle(name, input, writes);
    if (isDocLinkTool(name)) return runDocLink(name, input, writes);
    if (isStructureTool(name)) return runStructureAction(name, input, writes);
    if (isBasicTool(name)) return runBasicTool(name, input, { port: options.port, now, timeZone: options.timeZone, locale: options.locale, registry });
    return runChatTool(name, input, options.port, registry, options.locale);
  };

  const budget: AiBudgetPort = {
    reserveAiCall: (context, input, now) =>
      options.budget.reserveAiCall(context, input, now).catch((error: unknown) => {
        throw new ReserveRefused(error);
      }),
    settleAiCall: (context, usageId, input, now) => options.budget.settleAiCall(context, usageId, input, now),
    releaseAiCall: (context, usageId, input, now) => options.budget.releaseAiCall(context, usageId, input, now),
  };

  const tools = (sdk: Awaited<ReturnType<AiRuntime['loadSdk']>>): ToolSet =>
    Object.fromEntries(
      CHAT_TOOL_NAMES.map((name) => [
        name,
        {
          description: CHAT_TOOL_SPECS[name].description,
          inputSchema: sdk.jsonSchema(JsonSchema7.parse(z.toJSONSchema(CHAT_TOOL_SPECS[name].schema, { io: 'input' }))),
          execute: async (input: unknown, execution: { readonly toolCallId: string }) => {
            const running = { id: execution.toolCallId, kind: CHAT_TOOL_KIND[name], label: toolLabel(name, input, options.locale), status: 'running', resultCount: null } as const;
            options.emit({ type: 'tool', call: state.call(running) });
            const outcome = await runTool(name, input);
            recordChatToolCall(name, outcome.failed);
            options.emit({
              type: 'tool',
              call: state.call({ id: execution.toolCallId, kind: outcome.kind, label: outcome.label, status: outcome.failed ? 'failed' : 'done', resultCount: outcome.resultCount }),
            });
            return outcome.text;
          },
        },
      ]),
    );

  const result = (status: ChatRunResult['status'], usageId: string | null, failure: ChatRunFailure | null): ChatRunResult => {
    const sources = registry.entries();
    const verified = verifyCitations(state.text, sources);
    return {
      status,
      text: state.text,
      toolCalls: state.finished(),
      sources,
      citations: verified.citations,
      tasks: verified.tasks,
      unsupported: verified.unsupported,
      localOnly: registry.localOnly,
      proposal: slot.proposal,
      edits: editSlot.edits,
      usageId,
      stepCount: state.steps,
      failure,
    };
  };

  try {
    const outcome = await guardedCall({
      runtime: options.runtime,
      budget,
      context: options.context,
      operation: 'generate',
      provider: options.provider,
      model: options.model,
      feature: 'chat',
      inputCharacters,
      scopeSpaceIds: scopeOf(options.contextSources),
      callId,
      partialUsage: () => (state.steps > 0 ? { inputTokens: state.inputTokens, outputTokens: state.outputTokens } : null),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      now,
      ...(options.logger === undefined ? {} : { logger: options.logger }),
      run: async ({ model, catalog, signal }) => {
        const sdk = await options.runtime.loadSdk();
        const providerOptions = generationProviderOptions(catalog);
        const stream = sdk.streamText({
          model,
          instructions: system,
          messages,
          tools: tools(sdk),
          stopWhen: sdk.stepCountIs(maxSteps),
          maxRetries: 0,
          maxOutputTokens: catalog.maxOutputTokens,
          ...(providerOptions === undefined ? {} : { providerOptions }),
          abortSignal: signal,
        });
        let stepChars = 0;
        let finishReason = 'unknown';
        for await (const part of stream.stream) {
          if (part.type === 'text-delta' && part.text !== '') {
            state.text += part.text;
            stepChars += part.text.length;
            options.emit({ type: 'delta', text: part.text });
          } else if (part.type === 'tool-error' && isToolName(part.toolName)) {
            options.emit({ type: 'tool', call: state.call({ id: part.toolCallId, kind: CHAT_TOOL_KIND[part.toolName], label: toolLabel(part.toolName, undefined, options.locale), status: 'failed', resultCount: 0 }) });
          } else if (part.type === 'finish-step') {
            state.steps += 1;
            state.inputTokens += tokensOr(part.usage.inputTokens, inputCharacters);
            state.outputTokens += tokensOr(part.usage.outputTokens, stepChars);
            stepChars = 0;
            finishReason = part.finishReason;
          } else if (part.type === 'error') {
            throw part.error;
          }
        }
        signal.throwIfAborted();
        return { value: null, usage: { inputTokens: state.inputTokens, outputTokens: state.outputTokens }, finishReason };
      },
    });
    return result('done', outcome.callId, null);
  } catch (error) {
    if (error instanceof ReserveRefused) return result('failed', null, { kind: 'refused', error: error.refusal });
    if (error instanceof AiCallError) {
      const usageId = error instanceof AiFailedAfterUsage ? error.callId : null;
      return error.code === 'aborted' ? result('stopped', usageId, null) : result('failed', usageId, { kind: 'provider', code: error.code });
    }
    throw error;
  }
}
