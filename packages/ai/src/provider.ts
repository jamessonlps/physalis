import { inspect } from 'node:util';
import { DEFAULT_LOCALE, type AiModelInfo, type AiProviderId, type AiProviderKind, type AiProviderUnavailable } from '@physalis/contracts';
import type { EmbeddingModelV4, LanguageModelV4 } from '@ai-sdk/provider';
import { offeredModels, type CatalogModel } from './catalog.ts';
import { AiCallError } from './errors.ts';

export interface ModelFactory {
  languageModel(modelId: string): LanguageModelV4;
  embeddingModel(modelId: string): EmbeddingModelV4;
}

export interface AiProviderEntry {
  readonly id: AiProviderId;
  readonly name: string;
  readonly kind: AiProviderKind;
  readonly unavailable: AiProviderUnavailable | null;
  readonly limitMicros: number;
  readonly models: readonly CatalogModel[];
  languageModel(modelId: string): Promise<LanguageModelV4>;
  embeddingModel(modelId: string): Promise<EmbeddingModelV4>;
  toJSON(): ProviderSummary;
}

export interface ProviderSummary {
  readonly id: AiProviderId;
  readonly name: string;
  readonly kind: AiProviderKind;
  readonly unavailable: AiProviderUnavailable | null;
  readonly models: readonly AiModelInfo[];
}

export type ProviderAvailability = { readonly build: () => Promise<ModelFactory> } | { readonly unavailable: AiProviderUnavailable };

export interface ProviderInit {
  readonly id: AiProviderId;
  readonly name: string;
  readonly kind: AiProviderKind;
  readonly models: readonly CatalogModel[];
  readonly limitMicros: number;
  readonly availability: ProviderAvailability;
}

export class RegisteredProvider implements AiProviderEntry {
  readonly id: AiProviderId;
  readonly name: string;
  readonly kind: AiProviderKind;
  readonly unavailable: AiProviderUnavailable | null;
  readonly limitMicros: number;
  readonly models: readonly CatalogModel[];
  readonly #build: (() => Promise<ModelFactory>) | undefined;
  #loaded: Promise<ModelFactory> | undefined;

  constructor(init: ProviderInit) {
    this.id = init.id;
    this.name = init.name;
    this.kind = init.kind;
    this.unavailable = 'unavailable' in init.availability ? init.availability.unavailable : null;
    this.limitMicros = init.limitMicros;
    this.models = offeredModels(init.models);
    this.#build = 'build' in init.availability ? init.availability.build : undefined;
  }

  #factory(): Promise<ModelFactory> {
    if (this.#build === undefined) return Promise.reject(new AiCallError('provider_unavailable'));
    this.#loaded ??= this.#build();
    return this.#loaded;
  }

  async languageModel(modelId: string): Promise<LanguageModelV4> {
    return (await this.#factory()).languageModel(modelId);
  }

  async embeddingModel(modelId: string): Promise<EmbeddingModelV4> {
    return (await this.#factory()).embeddingModel(modelId);
  }

  toJSON(): ProviderSummary {
    return {
      id: this.id,
      name: this.name,
      kind: this.kind,
      unavailable: this.unavailable,
      models: this.models.map(({ id, name, description, purpose }) => ({ id, name, description: description[DEFAULT_LOCALE], purpose })),
    };
  }

  [inspect.custom](): string {
    return `AiProvider(${this.id}, ${this.unavailable ?? 'available'})`;
  }
}
