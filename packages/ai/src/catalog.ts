import type { SharedV4ProviderOptions } from '@ai-sdk/provider';
import type { AiModelPurpose, AiProviderId, AiProviderKind, Locale } from '@physalis/contracts';

export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ClaudeEffort = (typeof CLAUDE_EFFORTS)[number];

export const GEMINI_THINKING_LEVELS = ['low', 'medium', 'high'] as const;
export type GeminiThinkingLevel = (typeof GEMINI_THINKING_LEVELS)[number];

export type ModelLifecycle =
  | { readonly status: 'offered' }
  | { readonly status: 'retired'; readonly retiredAt: string }
  | { readonly status: 'blocked' };

export type LocalizedText = Readonly<Record<Locale, string>>;

export interface CatalogModel {
  readonly id: string;
  readonly name: string;
  readonly description: LocalizedText;
  readonly purpose: AiModelPurpose;
  readonly inputMicrosPerMTok: number;
  readonly outputMicrosPerMTok: number;
  readonly maxOutputTokens: number;
  readonly verifiedAt: string;
  readonly dimension: number | null;
  readonly dimensionVerifiedAt: string | null;
  readonly lifecycle: ModelLifecycle;
  readonly effort?: ClaudeEffort;
  readonly thinkingLevel?: GeminiThinkingLevel;
}

export interface CatalogProvider {
  readonly id: AiProviderId;
  readonly name: string;
  readonly kind: AiProviderKind;
  readonly models: readonly CatalogModel[];
}

const VERIFIED = '2026-11-21';
const GEMINI_VERIFIED = '2026-11-25';
const CHAT_MAX_OUTPUT_TOKENS = 8192;
const FAKE_MAX_OUTPUT_TOKENS = 1024;
const HAIKU_MAX_OUTPUT_TOKENS = 32_768;
const GEMINI_MAX_OUTPUT_TOKENS = 16_384;

const OFFERED: ModelLifecycle = { status: 'offered' };
const BLOCKED: ModelLifecycle = { status: 'blocked' };
const retiredOn = (retiredAt: string): ModelLifecycle => ({ status: 'retired', retiredAt });

interface ChatOptions {
  readonly maxOutputTokens?: number;
  readonly lifecycle?: ModelLifecycle;
  readonly verifiedAt?: string;
}

function chat(id: string, name: string, description: LocalizedText, inputUsd: number, outputUsd: number, options: ChatOptions = {}): CatalogModel {
  return {
    id,
    name,
    description,
    purpose: 'chat',
    inputMicrosPerMTok: Math.round(inputUsd * 1_000_000),
    outputMicrosPerMTok: Math.round(outputUsd * 1_000_000),
    maxOutputTokens: options.maxOutputTokens ?? CHAT_MAX_OUTPUT_TOKENS,
    verifiedAt: options.verifiedAt ?? VERIFIED,
    dimension: null,
    dimensionVerifiedAt: null,
    lifecycle: options.lifecycle ?? OFFERED,
  };
}

const DIMENSION_VERIFIED = '2026-11-18';

function embedding(id: string, name: string, description: LocalizedText, inputUsd: number, dimension: number): CatalogModel {
  return {
    id,
    name,
    description,
    purpose: 'embedding',
    inputMicrosPerMTok: Math.round(inputUsd * 1_000_000),
    outputMicrosPerMTok: 0,
    maxOutputTokens: 0,
    verifiedAt: VERIFIED,
    dimension,
    dimensionVerifiedAt: DIMENSION_VERIFIED,
    lifecycle: OFFERED,
  };
}

function claudeChat(
  id: string,
  name: string,
  description: LocalizedText,
  inputUsd: number,
  outputUsd: number,
  options: ChatOptions & { readonly effort?: ClaudeEffort } = {},
): CatalogModel {
  const { effort, ...rest } = options;
  return { ...chat(id, name, description, inputUsd, outputUsd, rest), ...(effort === undefined ? {} : { effort }) };
}

function geminiChat(
  id: string,
  name: string,
  description: LocalizedText,
  inputUsd: number,
  outputUsd: number,
  options: ChatOptions & { readonly thinkingLevel?: GeminiThinkingLevel } = {},
): CatalogModel {
  const { thinkingLevel, ...rest } = options;
  return { ...chat(id, name, description, inputUsd, outputUsd, rest), ...(thinkingLevel === undefined ? {} : { thinkingLevel }) };
}

const BALANCED: LocalizedText = { en: 'Balanced: good for most questions', 'pt-BR': 'Equilibrado: bom para a maioria das perguntas' };
const FAST: LocalizedText = { en: 'Fast, for short questions', 'pt-BR': 'Rápido, para perguntas curtas' };
const CAREFUL: LocalizedText = { en: 'Most thorough, for long analyses', 'pt-BR': 'O mais cuidadoso, para análises longas' };
const CHEAPEST: LocalizedText = { en: 'Cheapest, for simple tasks', 'pt-BR': 'O mais barato, para tarefas simples' };
const LOCAL: LocalizedText = { en: 'Runs on this machine; nothing leaves it', 'pt-BR': 'Roda nesta máquina; nada sai dela' };

export const CATALOG: readonly CatalogProvider[] = [
  {
    id: 'anthropic',
    name: 'Claude',
    kind: 'cloud',
    models: [
      claudeChat('claude-haiku-5-5', 'Claude Haiku 5.5', FAST, 0.1, 0.5, { effort: 'xhigh', maxOutputTokens: HAIKU_MAX_OUTPUT_TOKENS }),
      claudeChat('claude-sonnet-5-5', 'Claude Sonnet 5.5', BALANCED, 2, 10),
      claudeChat('claude-opus-5-5', 'Claude Opus 5.5', CAREFUL, 4, 20, { lifecycle: BLOCKED }),
    ],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    kind: 'cloud',
    models: [
      chat('gpt-6.2-sol', 'GPT-6.2 Sol', BALANCED, 2, 10),
      chat('gpt-6.2-astra', 'GPT-6.2 Astra', CAREFUL, 8, 40),
      chat('gpt-6.1-terra', 'GPT-6.1 Terra', FAST, 1, 5),
      chat('gpt-6-luna', 'GPT-6 Luna', CHEAPEST, 0.1, 0.5),
      embedding('text-embedding-3-small', 'Small embedding', { en: 'Search by meaning, at the lowest cost', 'pt-BR': 'Busca por significado, ao menor custo' }, 0.02, 1536),
      embedding('text-embedding-3-large', 'Large embedding', { en: 'Search by meaning, more accurate', 'pt-BR': 'Busca por significado, mais precisa' }, 0.13, 3072),
      chat('gpt-6.1-sol', 'GPT-6.1 Sol', BALANCED, 2, 10, { verifiedAt: '2026-11-17', lifecycle: retiredOn('2026-11-21') }),
      chat('gpt-6-astra', 'GPT-6 Astra', CAREFUL, 10, 50, { verifiedAt: '2026-11-17', lifecycle: retiredOn('2026-11-21') }),
    ],
  },
  {
    id: 'google',
    name: 'Gemini',
    kind: 'cloud',
    models: [
      geminiChat('gemini-4-hydrogen', 'Gemini 4 Hydrogen', BALANCED, 1.5, 7.5, {
        thinkingLevel: 'high',
        maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS,
        verifiedAt: GEMINI_VERIFIED,
      }),
      geminiChat('gemini-4-neon', 'Gemini 4 Neon', CAREFUL, 3, 15, { maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS, verifiedAt: GEMINI_VERIFIED }),
      embedding('gemini-embedding-2', 'Gemini Embedding 2', { en: 'Search by meaning, the latest', 'pt-BR': 'Busca por significado, a mais recente' }, 0.2, 3072),
      embedding('gemini-embedding-001', 'Gemini Embedding', { en: 'Search by meaning, at the lowest cost', 'pt-BR': 'Busca por significado, ao menor custo' }, 0.15, 3072),
      chat('gemini-3.8-flash', 'Gemini 3.8 Flash', FAST, 1.5, 7.5, { lifecycle: retiredOn('2026-11-25') }),
      chat('gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite', CHEAPEST, 0.3, 2.5, { lifecycle: retiredOn('2026-11-25') }),
    ],
  },
  {
    id: 'ollama',
    name: 'Ollama',
    kind: 'local',
    models: [
      chat('gemma4', 'Gemma 4', LOCAL, 0, 0),
      chat('llama3.1', 'Llama 3.1', LOCAL, 0, 0),
      embedding('nomic-embed-text', 'Nomic Embed Text', LOCAL, 0, 768),
      embedding('bge-m3', 'BGE-M3', LOCAL, 0, 1024),
    ],
  },
  {
    id: 'fake',
    name: 'Test provider',
    kind: 'cloud',
    models: [
      chat('fake-chat', 'Test reply', { en: 'Fixed replies, without calling any service', 'pt-BR': 'Respostas fixas, sem chamar nenhum serviço' }, 1, 2, { maxOutputTokens: FAKE_MAX_OUTPUT_TOKENS }),
      embedding('fake-embedding', 'Test embedding', { en: 'Fixed vectors, without calling any service', 'pt-BR': 'Vetores fixos, sem chamar nenhum serviço' }, 0.1, 64),
    ],
  },
  {
    id: 'fake_local',
    name: 'Local test provider',
    kind: 'local',
    models: [
      chat('fake-local-chat', 'Local test reply', { en: 'Fixed replies, without leaving this machine', 'pt-BR': 'Respostas fixas, sem sair desta máquina' }, 0, 0, { maxOutputTokens: FAKE_MAX_OUTPUT_TOKENS }),
      embedding('fake-local-embedding', 'Local test embedding', { en: 'Fixed vectors, without leaving this machine', 'pt-BR': 'Vetores fixos, sem sair desta máquina' }, 0, 64),
    ],
  },
];

export function catalogProvider(id: string): CatalogProvider | undefined {
  return CATALOG.find((provider) => provider.id === id);
}

export function catalogModel(providerId: string, modelId: string): CatalogModel | undefined {
  return catalogProvider(providerId)?.models.find((model) => model.id === modelId);
}

export function isOffered(model: CatalogModel): boolean {
  return model.lifecycle.status === 'offered';
}

export function offeredModels(models: readonly CatalogModel[]): readonly CatalogModel[] {
  return models.filter(isOffered);
}

export function offeredChatModel(providerId: string, modelId: string): CatalogModel | undefined {
  const model = catalogModel(providerId, modelId);
  return model?.purpose === 'chat' && isOffered(model) ? model : undefined;
}

export function defaultChatModel(provider: CatalogProvider): CatalogModel | undefined {
  return provider.models.find((model) => model.purpose === 'chat' && isOffered(model));
}

export function generationProviderOptions(model: CatalogModel): SharedV4ProviderOptions | undefined {
  if (model.effort !== undefined) return { anthropic: { effort: model.effort } };
  if (model.thinkingLevel !== undefined) return { google: { thinkingConfig: { thinkingLevel: model.thinkingLevel } } };
  return undefined;
}

export function estimateInputTokens(characters: number): number {
  return Math.ceil(characters / 3);
}

const MICROS = 1_000_000;

export function costMicros(model: CatalogModel, usage: { readonly inputTokens: number; readonly outputTokens: number }): number {
  return Math.ceil((usage.inputTokens * model.inputMicrosPerMTok + usage.outputTokens * model.outputMicrosPerMTok) / MICROS);
}

export function estimateCostMicros(model: CatalogModel, inputCharacters: number): number {
  return costMicros(model, { inputTokens: estimateInputTokens(inputCharacters), outputTokens: model.maxOutputTokens });
}
