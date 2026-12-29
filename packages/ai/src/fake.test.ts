import type { LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { describe, expect, it } from 'vitest';
import { createFakeProvider, fakeAnswer, fakeChunks, fakeEmbedding, fakeTokens, FAKE_EMBEDDING_DIMENSION } from './fake.ts';

const user = (text: string): LanguageModelV4CallOptions['prompt'] => [{ role: 'user', content: [{ type: 'text', text }] }];

async function stream(options: LanguageModelV4CallOptions) {
  const { stream: source } = await createFakeProvider({ kind: 'cloud' }).languageModel('fake-chat').doStream(options);
  const parts: LanguageModelV4StreamPart[] = [];
  for await (const part of source) parts.push(part);
  return parts;
}

function textOf(parts: readonly LanguageModelV4StreamPart[]): string {
  return parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join('');
}

describe('fake provider', () => {
  const model = createFakeProvider({ kind: 'cloud' }).languageModel('fake-chat');

  it('[ai:fake-deterministic] the same request gives the same reply and the same tokens, across calls and across different instances', async () => {
    const options = { prompt: user('Which tasks have no assignee?') };
    const first = await model.doGenerate(options);
    const second = await model.doGenerate(options);
    const other = await createFakeProvider({ kind: 'local' }).languageModel('other-id').doGenerate(options);

    expect(second).toEqual(first);
    expect(other).toEqual(first);
    expect(first.content).toEqual([{ type: 'text', text: fakeAnswer('Which tasks have no assignee?') }]);
    expect(first.finishReason).toEqual({ unified: 'stop', raw: 'stop' });
    expect(first.warnings).toEqual([]);
    expect(model.provider).toBe('fake');
    expect(createFakeProvider({ kind: 'local' }).languageModel('x').provider).toBe('fake_local');
    expect(model.modelId).toBe('fake-chat');
    expect(model.specificationVersion).toBe('v4');
  });

  it('[ai:fake-deterministic] the reply is chosen by the intent of the request, without depending on capitalization', () => {
    const answers = [
      fakeAnswer('Which tasks were left with NO ASSIGNEE?'),
      fakeAnswer('What is due this week?'),
      fakeAnswer('How does vector search work?'),
      fakeAnswer('Give me a summary of the week'),
      fakeAnswer('Find the client contract'),
    ];
    expect(new Set(answers).size).toBe(5);
    expect(answers[0]).toContain('no assignee');
    expect(fakeAnswer('no assignee')).toBe(answers[0]);
    expect(fakeAnswer('DUE today')).toContain('due');
    expect(answers.every((answer) => answer.endsWith('a test reply from the fake provider.'))).toBe(true);
  });

  it('[ai:fake-deterministic] with no known intent, the reply repeats the request; with no message from the person, it repeats the empty text', async () => {
    expect(fakeAnswer('Good morning, Brain')).toBe('I received your request: "Good morning, Brain". This is a test reply from the fake provider.');
    const empty = await model.doGenerate({ prompt: [{ role: 'system', content: 'Be brief.' }] });
    expect(empty.content).toEqual([{ type: 'text', text: 'I received your request: "". This is a test reply from the fake provider.' }]);
  });

  it('[ai:fake-deterministic] the tokens are `ceil(characters / 4)` of everything sent and of everything returned', async () => {
    const prompt: LanguageModelV4CallOptions['prompt'] = [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: [{ type: 'text', text: 'Good morning' }, { type: 'file', mediaType: 'image/png', data: { type: 'text', text: 'content of the file' } }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Hello!' }] },
      { role: 'user', content: [{ type: 'text', text: 'How much is left?' }] },
    ];
    const result = await model.doGenerate({ prompt });
    const inputCharacters = 'Be brief.'.length + 'Good morning'.length + 'Hello!'.length + 'How much is left?'.length;
    const answer = fakeAnswer('How much is left?');
    expect(result.usage.inputTokens.total).toBe(Math.ceil(inputCharacters / 4));
    expect(result.usage.outputTokens.total).toBe(Math.ceil(answer.length / 4));
    expect(fakeTokens(1)).toBe(1);
    expect(fakeTokens(8)).toBe(2);
    expect(fakeTokens(9)).toBe(3);
  });

  it('[ai:fake-deterministic] the concatenated stream equals `generate`, in chunks of 3 words, with the same usage', async () => {
    const options = { prompt: user("What's due this week?") };
    const generated = await model.doGenerate(options);
    const parts = await stream(options);

    expect(textOf(parts)).toBe(fakeAnswer("What's due this week?"));
    const deltas = parts.flatMap((part) => (part.type === 'text-delta' ? [part.delta] : []));
    expect(deltas.length).toBeGreaterThan(1);
    for (const delta of deltas) expect(delta.trim().split(/\s+/).length).toBeLessThanOrEqual(3);
    expect(deltas.slice(0, -1).every((delta) => delta.trim().split(/\s+/).length === 3)).toBe(true);
    expect(parts.map((part) => part.type)).toEqual(['stream-start', 'text-start', ...deltas.map(() => 'text-delta'), 'text-end', 'finish']);
    const finish = parts.at(-1);
    expect(finish).toEqual({ type: 'finish', usage: generated.usage, finishReason: generated.finishReason });
    expect(fakeChunks('')).toEqual([]);
    expect(fakeChunks('one two three four').join('')).toBe('one two three four');
  });

  it('[ai:fake-deterministic] a request that is already aborted fails instead of answering', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(model.doGenerate({ prompt: user('oi'), abortSignal: controller.signal })).rejects.toThrow();
    await expect(model.doStream({ prompt: user('oi'), abortSignal: controller.signal })).rejects.toThrow();
    await expect(createFakeProvider({ kind: 'cloud' }).embeddingModel('x').doEmbed({ values: ['a'], abortSignal: controller.signal })).rejects.toThrow();
  });

  it('[ai:fake-deterministic] the embeddings have 64 dimensions, are unit vectors, are stable, and different texts give different vectors', async () => {
    const embedder = createFakeProvider({ kind: 'local' }).embeddingModel('fake-local-embedding');
    const first = await embedder.doEmbed({ values: ['client contract', 'second meeting', 'client contract'] });
    const again = await embedder.doEmbed({ values: ['client contract'] });

    expect(FAKE_EMBEDDING_DIMENSION).toBe(64);
    expect(first.embeddings).toHaveLength(3);
    for (const vector of first.embeddings) {
      expect(vector).toHaveLength(64);
      expect(vector.reduce((sum, value) => sum + value * value, 0)).toBeCloseTo(1, 10);
    }
    expect(first.embeddings[0]).toEqual(first.embeddings[2]);
    expect(first.embeddings[0]).toEqual(again.embeddings[0]);
    expect(first.embeddings[0]).not.toEqual(first.embeddings[1]);
    expect(fakeEmbedding('client contract')).toEqual(first.embeddings[0]);
    expect(first.usage).toEqual({ tokens: fakeTokens('client contract'.length + 'second meeting'.length + 'client contract'.length) });
    expect(first.warnings).toEqual([]);
    expect(embedder.provider).toBe('fake_local');
    expect(embedder.modelId).toBe('fake-local-embedding');
    expect(await embedder.maxEmbeddingsPerCall).toBe(100);
    expect(await embedder.supportsParallelCalls).toBe(true);
  });
});
