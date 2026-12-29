import type { AiProviderEntry, AiRuntime, AiRuntimeResolver } from '@physalis/ai';
import { ChatStreamEvent } from '@physalis/contracts';

type LanguageModelV4 = Awaited<ReturnType<AiProviderEntry['languageModel']>>;
type LanguageModelV4CallOptions = Parameters<LanguageModelV4['doStream']>[0];
type StreamOf<T> = T extends ReadableStream<infer Part> ? Part : never;
export type LanguageModelV4StreamPart = StreamOf<Awaited<ReturnType<LanguageModelV4['doStream']>>['stream']>;

function runtimeOf(ai: AiRuntime | AiRuntimeResolver): AiRuntime {
  return 'runtimeFor' in ai ? ai.base : ai;
}

export function wrapAiRuntime(ai: AiRuntime | AiRuntimeResolver, wrap: (providerId: string, model: LanguageModelV4) => LanguageModelV4): AiRuntime {
  const base = runtimeOf(ai);
  const wrapped = (entry: AiProviderEntry): AiProviderEntry => ({
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    unavailable: entry.unavailable,
    limitMicros: entry.limitMicros,
    models: entry.models,
    languageModel: async (modelId) => wrap(entry.id, await entry.languageModel(modelId)),
    embeddingModel: (modelId) => entry.embeddingModel(modelId),
    toJSON: () => entry.toJSON(),
  });
  const providers = base.providers.map(wrapped);
  return {
    mode: base.mode,
    limits: base.limits,
    appModels: base.appModels,
    providers,
    provider: (id) => providers.find((entry) => entry.id === id),
    loadSdk: () => base.loadSdk(),
  };
}

export function spyAiRuntime(base: AiRuntime | AiRuntimeResolver): { readonly runtime: AiRuntime; readonly prompts: Map<string, string[]> } {
  const prompts = new Map<string, string[]>();
  const record = (providerId: string, options: LanguageModelV4CallOptions) => {
    prompts.set(providerId, [...(prompts.get(providerId) ?? []), JSON.stringify(options.prompt)]);
  };
  const runtime = wrapAiRuntime(base, (providerId, model) => ({
    ...model,
    doGenerate: (options) => {
      record(providerId, options);
      return model.doGenerate(options);
    },
    doStream: (options) => {
      record(providerId, options);
      return model.doStream(options);
    },
  }));
  return { runtime, prompts };
}

export type ScriptedStep = (options: LanguageModelV4CallOptions) => ReadableStream<LanguageModelV4StreamPart>;

export function scriptedAiRuntime(base: AiRuntime | AiRuntimeResolver, steps: readonly ScriptedStep[]): AiRuntime {
  let index = 0;
  return wrapAiRuntime(base, (_providerId, model) => ({
    ...model,
    doStream: (options) => {
      const step = steps[index];
      index += 1;
      if (step === undefined) return Promise.reject(new Error('the script ran out'));
      return Promise.resolve({ stream: step(options) });
    },
  }));
}

export function partsStep(parts: readonly LanguageModelV4StreamPart[]): ScriptedStep {
  return () =>
    new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    });
}

export function hangingStep(text: string): ScriptedStep {
  return (options) =>
    new ReadableStream<LanguageModelV4StreamPart>({
      start(controller) {
        controller.enqueue({ type: 'stream-start', warnings: [] });
        controller.enqueue({ type: 'text-start', id: 't' });
        controller.enqueue({ type: 'text-delta', id: 't', delta: text });
        options.abortSignal?.addEventListener('abort', () => {
          controller.error(options.abortSignal?.reason);
        });
      },
    });
}

export function slowStep(text: string, ms: number): ScriptedStep {
  return (options) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return new ReadableStream<LanguageModelV4StreamPart>({
      start(controller) {
        controller.enqueue({ type: 'stream-start', warnings: [] });
        controller.enqueue({ type: 'text-start', id: 't' });
        controller.enqueue({ type: 'text-delta', id: 't', delta: text });
        timer = setTimeout(() => {
          controller.enqueue({ type: 'text-end', id: 't' });
          controller.enqueue({
            type: 'finish',
            usage: { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 5, text: 5, reasoning: undefined } },
            finishReason: { unified: 'stop', raw: 'stop' },
          });
          controller.close();
        }, ms);
        options.abortSignal?.addEventListener('abort', () => {
          clearTimeout(timer);
          controller.error(options.abortSignal?.reason);
        });
      },
      cancel() {
        clearTimeout(timer);
      },
    });
  };
}

export function parseSse(text: string): { readonly events: ChatStreamEvent[]; readonly comments: string[]; readonly names: string[] } {
  const events: ChatStreamEvent[] = [];
  const comments: string[] = [];
  const names: string[] = [];
  for (const frame of text.split('\n\n').filter((chunk) => chunk !== '')) {
    for (const line of frame.split('\n')) {
      if (line.startsWith(':')) comments.push(line);
      if (line.startsWith('event: ')) names.push(line.slice('event: '.length));
      if (line.startsWith('data: ')) events.push(ChatStreamEvent.parse(JSON.parse(line.slice('data: '.length))));
    }
  }
  return { events, comments, names };
}

export async function readSse(response: Response): Promise<ReturnType<typeof parseSse> & { readonly text: string }> {
  const text = await response.text();
  return { ...parseSse(text), text };
}
