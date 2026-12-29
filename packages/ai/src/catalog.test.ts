import { AI_PROVIDER_IDS, LOCALES } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { CATALOG, catalogModel, catalogProvider, costMicros, defaultChatModel, estimateCostMicros, estimateInputTokens, isOffered, offeredChatModel, offeredModels, type CatalogModel } from './catalog.ts';

const allModels = CATALOG.flatMap((provider) => provider.models.map((model) => ({ provider, model })));

describe('model catalog', () => {
  it('[ai:catalog-and-estimate] covers all the providers of the contract, without repeating a provider or a model', () => {
    expect(CATALOG.map((provider) => provider.id)).toEqual([...AI_PROVIDER_IDS]);
    for (const provider of CATALOG) {
      expect(new Set(provider.models.map((model) => model.id)).size).toBe(provider.models.length);
      expect(provider.models.length).toBeGreaterThan(0);
    }
    expect(new Set(allModels.map(({ model }) => model.id)).size).toBe(allModels.length);
  });

  it('[ai:catalog-locale] every model in the catalog, including retired and blocked ones, has non-empty descriptions in both locales', () => {
    for (const { model } of allModels) {
      for (const locale of LOCALES) {
        expect(model.description[locale].trim().length, `${model.id} (${locale})`).toBeGreaterThan(0);
      }
    }
    expect(allModels.some(({ model }) => model.lifecycle.status === 'retired')).toBe(true);
    expect(allModels.some(({ model }) => model.lifecycle.status === 'blocked')).toBe(true);
    expect(catalogModel('openai', 'text-embedding-3-small')?.name).toBe('Small embedding');
    expect(catalogModel('openai', 'text-embedding-3-large')?.name).toBe('Large embedding');
    expect(catalogProvider('fake')?.name).toBe('Test provider');
    expect(catalogProvider('fake_local')?.name).toBe('Local test provider');
    expect(catalogModel('fake', 'fake-chat')?.name).toBe('Test reply');
    expect(catalogModel('fake', 'fake-embedding')?.name).toBe('Test embedding');
    expect(catalogModel('fake_local', 'fake-local-chat')?.name).toBe('Local test reply');
    expect(catalogModel('fake_local', 'fake-local-embedding')?.name).toBe('Local test embedding');
  });

  it('[ai:catalog-and-estimate] prices are not negative and each model carries a name, a usage phrase and the check date', () => {
    for (const { model } of allModels) {
      expect(model.inputMicrosPerMTok).toBeGreaterThanOrEqual(0);
      expect(model.outputMicrosPerMTok).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(model.inputMicrosPerMTok) && Number.isInteger(model.outputMicrosPerMTok)).toBe(true);
      expect(model.name.length).toBeGreaterThan(0);
      expect(model.description.en.length).toBeGreaterThan(0);
      expect(model.description['pt-BR'].length).toBeGreaterThan(0);
      expect(model.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('[ai:catalog-and-estimate] Ollama and the local fake cost zero; embedding has no output and every chat model has an output cap', () => {
    for (const id of ['ollama', 'fake_local']) {
      for (const model of catalogProvider(id)?.models ?? []) expect([model.inputMicrosPerMTok, model.outputMicrosPerMTok]).toEqual([0, 0]);
    }
    expect(catalogProvider('ollama')?.kind).toBe('local');
    expect(catalogProvider('fake_local')?.kind).toBe('local');
    expect(catalogProvider('fake')?.kind).toBe('cloud');
    for (const { model } of allModels) {
      if (model.purpose === 'embedding') expect([model.outputMicrosPerMTok, model.maxOutputTokens]).toEqual([0, 0]);
      else expect(model.maxOutputTokens).toBeGreaterThan(0);
    }
    expect(catalogModel('fake', 'fake-chat')).toMatchObject({ inputMicrosPerMTok: 1_000_000, outputMicrosPerMTok: 2_000_000 });
  });

  it('[ai:catalog-and-estimate] the lookup by id finds the model of the provider and returns undefined for what does not exist', () => {
    expect(catalogModel('anthropic', 'claude-sonnet-5-5')?.purpose).toBe('chat');
    expect(catalogModel('openai', 'text-embedding-3-small')?.purpose).toBe('embedding');
    expect(catalogModel('anthropic', 'gpt-6-luna')).toBeUndefined();
    expect(catalogModel('mistral', 'x')).toBeUndefined();
  });

  it('[ai:catalog-and-estimate] the estimated input tokens are `ceil(characters / 3)` and the cost rounds up', () => {
    expect(estimateInputTokens(0)).toBe(0);
    expect(estimateInputTokens(1)).toBe(1);
    expect(estimateInputTokens(3)).toBe(1);
    expect(estimateInputTokens(4)).toBe(2);
    const sonnet = catalogModel('anthropic', 'claude-sonnet-5-5');
    if (sonnet === undefined) throw new Error('no model');
    expect(costMicros(sonnet, { inputTokens: 1, outputTokens: 0 })).toBe(2);
    expect(costMicros(sonnet, { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(12_000_000);
    expect(costMicros(sonnet, { inputTokens: 0, outputTokens: 0 })).toBe(0);
    const haiku = catalogModel('anthropic', 'claude-haiku-5-5');
    if (haiku === undefined) throw new Error('no model');
    expect(costMicros(haiku, { inputTokens: 1, outputTokens: 1 })).toBe(1);
  });

  it('[ai:catalog-and-estimate] the estimate is always a cap on the real cost computed with the same tokens (estimated input and output at most)', () => {
    const samples = [0, 1, 2, 3, 4, 7, 100, 999, 12_345, 400_000];
    for (const { model } of allModels) {
      for (const characters of samples) {
        const estimate = estimateCostMicros(model, characters);
        const inputTokens = estimateInputTokens(characters);
        for (const [input, output] of [[inputTokens, model.maxOutputTokens], [Math.floor(inputTokens / 2), 0], [inputTokens, 1], [0, model.maxOutputTokens]] as const) {
          expect(costMicros(model, { inputTokens: input, outputTokens: output })).toBeLessThanOrEqual(estimate);
        }
        expect(estimate).toBeGreaterThanOrEqual(0);
        expect(Number.isInteger(estimate)).toBe(true);
      }
    }
    const luna = catalogModel('openai', 'gpt-6-luna');
    if (luna === undefined) throw new Error('no model');
    expect(estimateCostMicros(luna, 3)).toBe(4097);
  });
});

describe('[ai:catalog-dimension] dimension of the embedding models', () => {
  it('[ai:catalog-dimension] every embedding model has a dimension between 1 and 16000, with the check date; the chat one has none', () => {
    for (const provider of CATALOG) {
      for (const model of provider.models) {
        if (model.purpose === 'embedding') {
          expect(model.dimension).toBeGreaterThanOrEqual(1);
          expect(model.dimension).toBeLessThanOrEqual(16000);
          expect(model.dimensionVerifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        } else expect([model.dimension, model.dimensionVerifiedAt]).toEqual([null, null]);
      }
    }
    expect(catalogModel('fake', 'fake-embedding')?.dimension).toBe(64);
    expect(catalogModel('openai', 'text-embedding-3-small')?.dimension).toBe(1536);
  });
});

describe('[ai:catalog-november] the catalog checked on 21/11/2026', () => {
  const chatModels = (id: string) =>
    (catalogProvider(id)?.models ?? [])
      .filter((model) => model.purpose === 'chat' && model.lifecycle.status !== 'retired')
      .map((model) => [model.id, model.name, model.inputMicrosPerMTok / 1_000_000, model.outputMicrosPerMTok / 1_000_000, model.lifecycle.status]);
  const embeddings = (id: string) => (catalogProvider(id)?.models ?? []).filter((model) => model.purpose === 'embedding').map((model) => model.id);

  it('[ai:catalog-november] the ids, names, prices and order of each cloud provider, with the check date', () => {
    expect(chatModels('anthropic')).toEqual([
      ['claude-haiku-5-5', 'Claude Haiku 5.5', 0.1, 0.5, 'offered'],
      ['claude-sonnet-5-5', 'Claude Sonnet 5.5', 2, 10, 'offered'],
      ['claude-opus-5-5', 'Claude Opus 5.5', 4, 20, 'blocked'],
    ]);
    expect(chatModels('openai')).toEqual([
      ['gpt-6.2-sol', 'GPT-6.2 Sol', 2, 10, 'offered'],
      ['gpt-6.2-astra', 'GPT-6.2 Astra', 8, 40, 'offered'],
      ['gpt-6.1-terra', 'GPT-6.1 Terra', 1, 5, 'offered'],
      ['gpt-6-luna', 'GPT-6 Luna', 0.1, 0.5, 'offered'],
    ]);
    expect(embeddings('openai')).toEqual(['text-embedding-3-small', 'text-embedding-3-large']);
    expect(chatModels('google')).toEqual([
      ['gemini-4-hydrogen', 'Gemini 4 Hydrogen', 1.5, 7.5, 'offered'],
      ['gemini-4-neon', 'Gemini 4 Neon', 3, 15, 'offered'],
    ]);
    expect(embeddings('google')).toEqual(['gemini-embedding-2', 'gemini-embedding-001']);
    for (const id of ['anthropic', 'openai', 'google']) {
      for (const model of offeredModels(catalogProvider(id)?.models ?? [])) {
        expect(model.verifiedAt).toBe(id === 'google' && model.purpose === 'chat' ? '2026-11-25' : '2026-11-21');
      }
    }
    expect(catalogModel('google', 'gemini-4-neon')?.description['pt-BR']).toBe('O mais cuidadoso, para análises longas');
    expect(catalogModel('openai', 'gpt-6.2-astra')?.description['pt-BR']).toBe('O mais cuidadoso, para análises longas');
    expect(catalogModel('openai', 'gpt-6-luna')?.description['pt-BR']).toBe('O mais barato, para tarefas simples');
    expect(catalogModel('google', 'gemini-4-neon')?.description.en).toBe('Most thorough, for long analyses');
    expect(catalogModel('openai', 'gpt-6.2-astra')?.description.en).toBe('Most thorough, for long analyses');
    expect(catalogModel('openai', 'gpt-6-luna')?.description.en).toBe('Cheapest, for simple tasks');
  });

  it('[ai:catalog-november] the models that never entered are not there: the discontinued Codex and the Gemini 4 besides Hydrogen and Neon', () => {
    for (const id of ['gpt-5.3-codex', 'gpt-6-sol']) expect(catalogModel('openai', id)).toBeUndefined();
    for (const id of ['gemini-4-carbon', 'gemini-4-argon']) expect(catalogModel('google', id)).toBeUndefined();
    expect(offeredModels(catalogProvider('google')?.models ?? []).filter((model) => model.purpose === 'chat').map((model) => model.id)).toEqual(['gemini-4-hydrogen', 'gemini-4-neon']);
  });

  it('[ai:catalog-november] the default of each provider is its first offered chat model', () => {
    expect(CATALOG.map((provider) => [provider.id, defaultChatModel(provider)?.id])).toEqual([
      ['anthropic', 'claude-haiku-5-5'],
      ['openai', 'gpt-6.2-sol'],
      ['google', 'gemini-4-hydrogen'],
      ['ollama', 'gemma4'],
      ['fake', 'fake-chat'],
      ['fake_local', 'fake-local-chat'],
    ]);
    expect(defaultChatModel({ id: 'anthropic', name: 'Claude', kind: 'cloud', models: [] })).toBeUndefined();
  });

  it('[ai:opus-blocked] Opus stays in the catalog only by name: it is not offered, and only it is blocked', () => {
    expect(catalogModel('anthropic', 'claude-opus-5-5')?.name).toBe('Claude Opus 5.5');
    expect(offeredChatModel('anthropic', 'claude-opus-5-5')).toBeUndefined();
    expect(offeredModels(catalogProvider('anthropic')?.models ?? []).map((model) => model.id)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
    expect(allModels.filter(({ model }) => model.lifecycle.status === 'blocked').map(({ model }) => model.id)).toEqual(['claude-opus-5-5']);
    expect(offeredChatModel('anthropic', 'claude-haiku-5-5')?.id).toBe('claude-haiku-5-5');
    expect(offeredChatModel('openai', 'text-embedding-3-small')).toBeUndefined();
    expect(offeredChatModel('openai', 'gpt-6.1-sol')).toBeUndefined();
  });
});

describe('[ai:model-retired] retired models stay in the catalog for the history', () => {
  const retired = allModels.filter(({ model }) => model.lifecycle.status === 'retired');
  const retiredAt = (model: CatalogModel) => (model.lifecycle.status === 'retired' ? model.lifecycle.retiredAt : null);

  it('[ai:model-retired] every model that left the offer is there, with the name, the retirement date and the date of its last check', () => {
    expect(retired.map(({ provider, model }) => [provider.id, model.id, model.name, retiredAt(model), model.verifiedAt])).toEqual([
      ['openai', 'gpt-6.1-sol', 'GPT-6.1 Sol', '2026-11-21', '2026-11-17'],
      ['openai', 'gpt-6-astra', 'GPT-6 Astra', '2026-11-21', '2026-11-17'],
      ['google', 'gemini-3.8-flash', 'Gemini 3.8 Flash', '2026-11-25', '2026-11-21'],
      ['google', 'gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite', '2026-11-25', '2026-11-21'],
    ]);
    expect(catalogModel('openai', 'gpt-6-astra')).toMatchObject({ inputMicrosPerMTok: 10_000_000, outputMicrosPerMTok: 50_000_000 });
  });

  it('[ai:model-retired] a retired model is never offered, nor the default, and is not accepted as a chat model', () => {
    for (const { provider, model } of retired) {
      expect(isOffered(model)).toBe(false);
      expect(offeredChatModel(provider.id, model.id)).toBeUndefined();
      expect(offeredModels(provider.models)).not.toContain(model);
    }
    for (const provider of CATALOG) {
      const fallback = defaultChatModel(provider);
      if (fallback !== undefined) expect(isOffered(fallback)).toBe(true);
    }
  });

  it('[ai:model-retired] only chat models retire or are blocked, and the retirement date is never before the last check', () => {
    for (const { model } of allModels) {
      if (model.purpose === 'embedding') expect(model.lifecycle.status).toBe('offered');
      const date = retiredAt(model);
      if (date !== null) {
        expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(date >= model.verifiedAt).toBe(true);
      }
    }
  });
});
