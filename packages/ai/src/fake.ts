import { createHash } from 'node:crypto';
import type { AiProviderKind } from '@physalis/contracts';
import type {
  EmbeddingModelV4,
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4FinishReason,
  LanguageModelV4Prompt,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from '@ai-sdk/provider';
import { fakeChatParts, isChatPrompt } from './fake-chat.ts';

export const FAKE_EMBEDDING_DIMENSION = 64;

export const FAKE_STREAM_WORDS_PER_CHUNK = 3;

const SUFFIX = 'This is a test reply from the fake provider.';

const INTENTS: readonly { readonly pattern: RegExp; readonly answer: string }[] = [
  { pattern: /unassigned|without an? (?:owner|assignee)|no (?:owner|assignee)|not assigned/i, answer: `I found the open tasks with no assignee. ${SUFFIX}` },
  { pattern: /\bdue\b|deadline|overdue|urgent/i, answer: `Some tasks are due in the next seven days, from the most urgent to the least. ${SUFFIX}` },
  { pattern: /hybrid|pgvector|embedding|vector search/i, answer: `Hybrid search joins the lexical layer and the vector layer and merges the results. ${SUFFIX}` },
  { pattern: /changed|yesterday|summar.*(week|day)|what's new/i, answer: `Some tasks changed since yesterday, and new comments came in. ${SUFFIX}` },
  { pattern: /search|look for|\bfind\b/i, answer: `I searched your items and found some similar results. ${SUFFIX}` },
];

function textOf(message: LanguageModelV4Prompt[number]): string {
  if (message.role === 'system') return message.content;
  return message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

function lastUserText(prompt: LanguageModelV4Prompt): string {
  const last = prompt.findLast((message) => message.role === 'user');
  return last === undefined ? '' : textOf(last).trim();
}

function systemText(prompt: LanguageModelV4Prompt): string {
  const system = prompt.find((message) => message.role === 'system');
  return system === undefined ? '' : textOf(system);
}

export function fakeAnswer(request: string): string {
  return INTENTS.find((intent) => intent.pattern.test(request))?.answer ?? `I received your request: "${request}". ${SUFFIX}`;
}

export function fakeTokens(characters: number): number {
  return Math.ceil(characters / 4);
}

function usageOf(inputCharacters: number, outputCharacters: number): LanguageModelV4Usage {
  const input = fakeTokens(inputCharacters);
  const output = fakeTokens(outputCharacters);
  return {
    inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: output, text: output, reasoning: undefined },
  };
}

const STOP: LanguageModelV4FinishReason = { unified: 'stop', raw: 'stop' };

export function fakeChunks(answer: string): string[] {
  const words = answer.match(/\S+\s*/g) ?? [];
  const chunks: string[] = [];
  for (let index = 0; index < words.length; index += FAKE_STREAM_WORDS_PER_CHUNK) {
    chunks.push(words.slice(index, index + FAKE_STREAM_WORDS_PER_CHUNK).join(''));
  }
  return chunks;
}

function settled<T>(work: () => T): Promise<T> {
  return new Promise<T>((resolve) => {
    resolve(work());
  });
}

async function plan(options: LanguageModelV4CallOptions) {
  options.abortSignal?.throwIfAborted();
  const request = lastUserText(options.prompt);
  const { fakeAppAnswer } = await import('./fake-app.ts');
  const answer = fakeAppAnswer(systemText(options.prompt), request) ?? fakeAnswer(request);
  const inputCharacters = options.prompt.reduce((sum, message) => sum + textOf(message).length, 0);
  return { answer, usage: usageOf(inputCharacters, answer.length) };
}

function languageModel(provider: string, modelId: string): LanguageModelV4 {
  return {
    specificationVersion: 'v4',
    provider,
    modelId,
    supportedUrls: {},
    doGenerate: async (options) => {
      const { answer, usage } = await plan(options);
      return { content: [{ type: 'text', text: answer }], finishReason: STOP, usage, warnings: [] };
    },
    doStream: async (options) => {
      if (isChatPrompt(systemText(options.prompt))) return { stream: chatStream(options) };
      const { answer, usage } = await plan(options);
      const parts: LanguageModelV4StreamPart[] = [
        { type: 'stream-start', warnings: [] },
        { type: 'text-start', id: 'text-0' },
        ...fakeChunks(answer).map((delta): LanguageModelV4StreamPart => ({ type: 'text-delta', id: 'text-0', delta })),
        { type: 'text-end', id: 'text-0' },
        { type: 'finish', usage, finishReason: STOP },
      ];
      return { stream: streamOf(parts) };
    },
  };
}

function streamOf(parts: readonly LanguageModelV4StreamPart[]): ReadableStream<LanguageModelV4StreamPart> {
  return new ReadableStream<LanguageModelV4StreamPart>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
}

function heldStream(parts: readonly LanguageModelV4StreamPart[], signal: AbortSignal | undefined): ReadableStream<LanguageModelV4StreamPart> {
  return new ReadableStream<LanguageModelV4StreamPart>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      signal?.addEventListener('abort', () => {
        controller.error(signal.reason);
      });
    },
  });
}

function chatStream(options: LanguageModelV4CallOptions): ReadableStream<LanguageModelV4StreamPart> {
  options.abortSignal?.throwIfAborted();
  const inputCharacters = options.prompt.reduce((sum, message) => sum + textOf(message).length, 0);
  const { parts, hold } = fakeChatParts(options, { answer: fakeAnswer, chunks: fakeChunks, usage: (output) => usageOf(inputCharacters, output) });
  return hold ? heldStream(parts, options.abortSignal) : streamOf(parts);
}

export function fakeEmbedding(text: string): number[] {
  const bytes = [0, 1].flatMap((half) => [...createHash('sha256').update(`${String(half)}:${text}`, 'utf8').digest()]);
  const raw = bytes.map((byte) => (byte - 127.5) / 127.5);
  const norm = Math.sqrt(raw.reduce((sum, value) => sum + value * value, 0));
  return raw.map((value) => value / norm);
}

function embeddingModel(provider: string, modelId: string): EmbeddingModelV4 {
  return {
    specificationVersion: 'v4',
    provider,
    modelId,
    maxEmbeddingsPerCall: 100,
    supportsParallelCalls: true,
    doEmbed: (options) =>
      settled(() => {
        options.abortSignal?.throwIfAborted();
        const characters = options.values.reduce((sum, value) => sum + value.length, 0);
        return { embeddings: options.values.map(fakeEmbedding), usage: { tokens: fakeTokens(characters) }, warnings: [] };
      }),
  };
}

export interface FakeProvider {
  readonly kind: AiProviderKind;
  languageModel(modelId: string): LanguageModelV4;
  embeddingModel(modelId: string): EmbeddingModelV4;
}

export function createFakeProvider(options: { readonly kind: AiProviderKind }): FakeProvider {
  const name = options.kind === 'cloud' ? 'fake' : 'fake_local';
  return {
    kind: options.kind,
    languageModel: (modelId) => languageModel(name, modelId),
    embeddingModel: (modelId) => embeddingModel(name, modelId),
  };
}
