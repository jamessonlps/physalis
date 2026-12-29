import { randomUUID } from 'node:crypto';
import type {
  AiProviderId,
  AiRelease,
  AiReservation,
  AiSettlement,
  ExecutionContextInput,
  ReleaseAiCallInput,
  ReserveAiCallInput,
  SettleAiCallInput,
} from '@physalis/contracts';
import { GEN_AI_ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan, type createLogger } from '@physalis/telemetry';
import type { EmbeddingModelV4, LanguageModelV4 } from '@ai-sdk/provider';
import { recordAiDuration, recordAiSpend, type GuardedMetricLabels } from './guarded-metrics.ts';
import { catalogModel, costMicros, estimateCostMicros, isOffered, type CatalogModel } from './catalog.ts';
import { AiCallError, AiFailedAfterUsage, AiModelNotInCatalogError, classifyFailure, type AbortState } from './errors.ts';
import type { AiRuntime } from './runtime.ts';

export const RESERVATION_GRACE_SECONDS = 60;

export interface AiBudgetPort {
  reserveAiCall(context: ExecutionContextInput, input: ReserveAiCallInput, now: Date): Promise<AiReservation>;
  settleAiCall(context: ExecutionContextInput, usageId: string, input: SettleAiCallInput, now: Date): Promise<AiSettlement>;
  releaseAiCall(context: ExecutionContextInput, usageId: string, input: ReleaseAiCallInput, now: Date): Promise<AiRelease>;
}

export interface GuardedRun<T> {
  readonly value: T;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
  readonly finishReason?: string;
}

export interface GuardedOutcome<T> {
  readonly value: T;
  readonly costMicros: number;
  readonly callId: string;
}

interface GuardedBase {
  readonly runtime: AiRuntime;
  readonly budget: AiBudgetPort;
  readonly context: ExecutionContextInput;
  readonly provider: AiProviderId;
  readonly model: string;
  readonly feature: string;
  readonly inputCharacters: number;
  readonly scopeSpaceIds?: readonly string[];
  readonly signal?: AbortSignal;
  readonly callId?: string;
  readonly now?: () => Date;
  readonly logger?: ReturnType<typeof createLogger>;
  readonly partialUsage?: () => GuardedRun<unknown>['usage'] | null;
}

export interface GuardedGenerate<T> extends GuardedBase {
  readonly operation: 'generate';
  run(call: { readonly model: LanguageModelV4; readonly catalog: CatalogModel; readonly signal: AbortSignal }): Promise<GuardedRun<T>>;
}

export interface GuardedEmbed<T> extends GuardedBase {
  readonly operation: 'embed';
  run(call: { readonly model: EmbeddingModelV4; readonly catalog: CatalogModel; readonly signal: AbortSignal }): Promise<GuardedRun<T>>;
}

function deadline(timeoutMs: number, parent: AbortSignal | undefined) {
  const controller = new AbortController();
  const state = { timedOut: false, aborted: false };
  const timer = setTimeout(() => {
    state.timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onParentAbort = () => {
    state.aborted = true;
    controller.abort();
  };
  const expired = new Promise<never>((_, reject) => {
    controller.signal.addEventListener(
      'abort',
      () => {
        reject(new AiCallError(state.timedOut ? 'timeout' : 'aborted'));
      },
      { once: true },
    );
  });
  if (parent?.aborted === true) onParentAbort();
  else parent?.addEventListener('abort', onParentAbort, { once: true });
  return {
    signal: controller.signal,
    state: (): AbortState => state,
    expired,
    stop: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}

export function guardedCall<T>(options: GuardedGenerate<T> | GuardedEmbed<T>): Promise<GuardedOutcome<T>> {
  const generate = options.operation === 'generate';
  const attributes = {
    workspace_id: options.context.workspaceId,
    session_id: options.context.sessionId ?? NO_SESSION,
    feature: 'ai',
    [GEN_AI_ATTRIBUTES.operationName]: generate ? 'chat' : 'embeddings',
    [GEN_AI_ATTRIBUTES.providerName]: options.provider,
    [GEN_AI_ATTRIBUTES.requestModel]: options.model,
  };
  return withSpan(generate ? SPAN_NAMES.aiGenerate : SPAN_NAMES.aiEmbed, attributes, async (span) => {
    const entry = options.runtime.provider(options.provider);
    const catalog = catalogModel(options.provider, options.model);
    if (entry === undefined || catalog === undefined || !isOffered(catalog) || catalog.purpose !== (generate ? 'chat' : 'embedding')) throw new AiModelNotInCatalogError();
    if (entry.unavailable !== null) throw new AiCallError('provider_unavailable');
    if (options.signal?.aborted === true) throw new AiCallError('aborted');

    const now = options.now ?? (() => new Date());
    const callId = options.callId ?? randomUUID();
    const { limits } = options.runtime;
    const reservation = await options.budget.reserveAiCall(
      options.context,
      {
        callId,
        provider: options.provider,
        providerKind: entry.kind,
        model: options.model,
        feature: options.feature,
        estimateMicros: estimateCostMicros(catalog, options.inputCharacters),
        scopeSpaceIds: [...(options.scopeSpaceIds ?? [])],
        limitMicros: entry.limitMicros,
        maxInFlight: limits.maxInFlight,
        expiresInSeconds: limits.callTimeoutSeconds + RESERVATION_GRACE_SECONDS,
      },
      now(),
    );

    const labels: GuardedMetricLabels = { operation: generate ? 'chat' : 'embeddings', provider: options.provider, model: options.model, feature: options.feature };
    const started = performance.now();
    const guard = deadline(limits.callTimeoutSeconds * 1000, options.signal);
    let result: GuardedRun<T>;
    try {
      const work = generate
        ? (async () => options.run({ model: await entry.languageModel(options.model), catalog, signal: guard.signal }))()
        : (async () => options.run({ model: await entry.embeddingModel(options.model), catalog, signal: guard.signal }))();
      result = await Promise.race([work, guard.expired]);
    } catch (error) {
      const failure = classifyFailure(error, guard.state());
      recordAiDuration(labels, (performance.now() - started) / 1000, failure.code);
      options.logger?.warn({ provider: options.provider, error_code: failure.code }, 'AI call failed');
      const spent = options.partialUsage?.() ?? null;
      if (spent !== null) {
        const cost = costMicros(catalog, spent);
        const settled = await options.budget
          .settleAiCall(options.context, reservation.usageId, { costMicros: cost, inputTokens: spent.inputTokens, outputTokens: spent.outputTokens }, now())
          .then(
            () => true,
            () => false,
          );
        if (settled) {
          recordAiSpend(labels, { ...spent, costMicros: cost });
          throw new AiFailedAfterUsage(failure.code, reservation.usageId, cost);
        }
      }
      await options.budget.releaseAiCall(options.context, reservation.usageId, { errorCode: failure.code }, now()).catch(() => undefined);
      throw failure;
    } finally {
      guard.stop();
    }
    recordAiDuration(labels, (performance.now() - started) / 1000);

    const cost = costMicros(catalog, result.usage);
    await options.budget.settleAiCall(
      options.context,
      reservation.usageId,
      { costMicros: cost, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens },
      now(),
    );
    recordAiSpend(labels, { ...result.usage, costMicros: cost });
    span.setAttribute(GEN_AI_ATTRIBUTES.usageInputTokens, result.usage.inputTokens);
    span.setAttribute(GEN_AI_ATTRIBUTES.usageOutputTokens, result.usage.outputTokens);
    if (result.finishReason !== undefined) span.setAttribute(GEN_AI_ATTRIBUTES.responseFinishReasons, [result.finishReason]);
    return { value: result.value, costMicros: cost, callId };
  });
}
