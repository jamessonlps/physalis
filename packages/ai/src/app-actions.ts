import type { AiListContext, AiProviderId, AiProviderKind, AiTaskContext, ExecutionContextInput, FilterDraftGroup, Locale } from '@physalis/contracts';
import type { createLogger } from '@physalis/telemetry';
import { estimateInputTokens, generationProviderOptions } from './catalog.ts';
import { parseDescriptionOutput, parseFilterOutput, parseSubtasksOutput } from './app-output.ts';
import { APP_FEATURES, appSystemPrompt, filterUserMessage, promptCharacters, taskUserMessage, type AppAction } from './app-prompts.ts';
import { guardedCall, type AiBudgetPort } from './guarded-call.ts';
import type { AiRuntime } from './runtime.ts';

export interface AppModelChoice {
  readonly provider: AiProviderId;
  readonly model: string;
  readonly kind: AiProviderKind;
}

export type AppModelRefusal = 'not_configured' | 'ai_policy_local_only';

export type AppModelSelection = { readonly ok: true; readonly choice: AppModelChoice } | { readonly ok: false; readonly reason: AppModelRefusal };

export function selectAppModel(runtime: AiRuntime, options: { readonly localOnly: boolean }): AppModelSelection {
  const { cloud, local } = runtime.appModels;
  const ref = options.localOnly ? local : (cloud ?? local);
  if (ref === null) return { ok: false, reason: options.localOnly && cloud !== null ? 'ai_policy_local_only' : 'not_configured' };
  const entry = runtime.provider(ref.provider);
  if (entry === undefined || entry.unavailable !== null) return { ok: false, reason: 'not_configured' };
  return { ok: true, choice: { provider: ref.provider, model: ref.model, kind: entry.kind } };
}

export interface AppActionBase {
  readonly runtime: AiRuntime;
  readonly budget: AiBudgetPort;
  readonly context: ExecutionContextInput;
  readonly choice: Pick<AppModelChoice, 'provider' | 'model'>;
  readonly spaceId: string;
  readonly language: Locale;
  readonly signal?: AbortSignal;
  readonly callId?: string;
  readonly now?: () => Date;
  readonly logger?: ReturnType<typeof createLogger>;
}

export interface AppActionResult<T> {
  readonly output: T;
  readonly provider: AiProviderId;
  readonly model: string;
  readonly costMicros: number;
  readonly callId: string;
}

async function callModel<T>(base: AppActionBase, action: AppAction, system: string, user: string, parse: (text: string) => T): Promise<AppActionResult<T>> {
  const inputCharacters = promptCharacters(system, user);
  const outcome = await guardedCall({
    runtime: base.runtime,
    budget: base.budget,
    context: base.context,
    operation: 'generate',
    provider: base.choice.provider,
    model: base.choice.model,
    feature: APP_FEATURES[action],
    inputCharacters,
    scopeSpaceIds: [base.spaceId],
    ...(base.signal === undefined ? {} : { signal: base.signal }),
    ...(base.callId === undefined ? {} : { callId: base.callId }),
    ...(base.now === undefined ? {} : { now: base.now }),
    ...(base.logger === undefined ? {} : { logger: base.logger }),
    run: async ({ model, catalog, signal }) => {
      const sdk = await base.runtime.loadSdk();
      const providerOptions = generationProviderOptions(catalog);
      const result = await sdk.generateText({
        model,
        instructions: system,
        prompt: user,
        maxOutputTokens: catalog.maxOutputTokens,
        maxRetries: 0,
        ...(providerOptions === undefined ? {} : { providerOptions }),
        abortSignal: signal,
      });
      return {
        value: result.text,
        usage: {
          inputTokens: result.usage.inputTokens ?? estimateInputTokens(inputCharacters),
          outputTokens: result.usage.outputTokens ?? estimateInputTokens(result.text.length),
        },
        finishReason: result.finishReason,
      };
    },
  });
  return { output: parse(outcome.value), provider: base.choice.provider, model: base.choice.model, costMicros: outcome.costMicros, callId: outcome.callId };
}

export function runDescription(base: AppActionBase, task: AiTaskContext): Promise<AppActionResult<{ readonly markdown: string }>> {
  return callModel(base, 'description', appSystemPrompt('description'), taskUserMessage(task, base.language), parseDescriptionOutput);
}

export function runSubtasks(base: AppActionBase, task: AiTaskContext): Promise<AppActionResult<{ readonly titles: readonly string[] }>> {
  return callModel(base, 'subtasks', appSystemPrompt('subtasks'), taskUserMessage(task, base.language), parseSubtasksOutput);
}

export function runFilter(
  base: AppActionBase,
  list: AiListContext,
  input: { readonly phrase: string; readonly today: string },
): Promise<AppActionResult<{ readonly filter: FilterDraftGroup | null }>> {
  return callModel(base, 'filter', appSystemPrompt('filter'), filterUserMessage(list, input.phrase, input.today), parseFilterOutput);
}
