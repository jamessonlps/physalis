import { inspect } from 'node:util';
import type { AiAppModelSlots, AiCredentialInfo, AiCredentialProvider, AiProviderId, AiProviderKind, AiStoredModel, AiWorkspaceConfig } from '@physalis/contracts';
import type * as AiSdk from 'ai';
import { z } from 'zod';
import { CATALOG, type CatalogProvider } from './catalog.ts';
import type { AiAppEnv, AiEnv } from './env.ts';
import { createFakeProvider } from './fake.ts';
import { RegisteredProvider, type AiProviderEntry, type ModelFactory } from './provider.ts';
import { appModelAvailable, appModelSlots, credentialInfo, defaultCloudModel, describeAiSettings, effectiveAiEnv, type AiSettingsDescription } from './settings.ts';
import { SDK_ENV_NAMES } from './sdk-env.ts';

export type SdkName = 'ai' | '@ai-sdk/anthropic' | '@ai-sdk/openai' | '@ai-sdk/google' | '@ai-sdk/openai-compatible';

export type LoadModule = (name: SdkName) => Promise<unknown>;

export function dropEmptySdkEnv(env: Record<string, string | undefined>): void {
  for (const name of SDK_ENV_NAMES) if (env[name] === '') Reflect.deleteProperty(env, name);
}

export const loadSdkModule: LoadModule = (name) => {
  dropEmptySdkEnv(process.env);
  switch (name) {
    case 'ai':
      return import('ai');
    case '@ai-sdk/anthropic':
      return import('@ai-sdk/anthropic');
    case '@ai-sdk/openai':
      return import('@ai-sdk/openai');
    case '@ai-sdk/google':
      return import('@ai-sdk/google');
    case '@ai-sdk/openai-compatible':
      return import('@ai-sdk/openai-compatible');
  }
};

export interface AiLimits {
  readonly maxInFlight: number;
  readonly maxSteps: number;
  readonly callTimeoutSeconds: number;
}

export interface AiRuntime {
  readonly mode: AiEnv['provider'];
  readonly limits: AiLimits;
  readonly appModels: AiAppEnv;
  readonly providers: readonly AiProviderEntry[];
  provider(id: string): AiProviderEntry | undefined;
  loadSdk(): Promise<typeof AiSdk>;
}

export interface AiRuntimeOptions {
  readonly env: AiEnv;
  readonly loadModule?: LoadModule;
  readonly fetch?: typeof fetch;
  readonly unreadable?: readonly AiProviderId[];
}

interface FactoryOptions {
  readonly apiKey?: string;
  readonly baseURL?: string;
  readonly name?: string;
  readonly fetch?: typeof fetch;
}

type ProviderFactory = (options: FactoryOptions) => ModelFactory;

const isFunction = (value: unknown): boolean => typeof value === 'function';

const ANTHROPIC_DEFAULT_BASE_URL = 'https://api.anthropic.com/v1';
const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';

function sdkRecipe(id: string, env: AiEnv): { readonly module: SdkName; readonly factory: string; readonly options: FactoryOptions } | undefined {
  switch (id) {
    case 'anthropic':
      return env.anthropicApiKey === undefined ? undefined : { module: '@ai-sdk/anthropic', factory: 'createAnthropic', options: { apiKey: env.anthropicApiKey, baseURL: env.anthropicBaseUrl ?? ANTHROPIC_DEFAULT_BASE_URL } };
    case 'openai':
      return env.openaiApiKey === undefined ? undefined : { module: '@ai-sdk/openai', factory: 'createOpenAI', options: { apiKey: env.openaiApiKey, baseURL: env.openaiBaseUrl ?? OPENAI_DEFAULT_BASE_URL } };
    case 'google':
      return env.googleApiKey === undefined ? undefined : { module: '@ai-sdk/google', factory: 'createGoogle', options: { apiKey: env.googleApiKey } };
    default:
      return env.ollamaBaseUrl === undefined
        ? undefined
        : { module: '@ai-sdk/openai-compatible', factory: 'createOpenAICompatible', options: { name: 'ollama', baseURL: `${env.ollamaBaseUrl.replace(/\/+$/, '')}/v1` } };
  }
}

function registerReal(catalog: CatalogProvider, env: AiEnv, load: LoadModule, fetchFn: typeof fetch | undefined, unreadable: readonly AiProviderId[]): AiProviderEntry {
  const blocked = unreadable.includes(catalog.id);
  const recipe = blocked ? undefined : sdkRecipe(catalog.id, env);
  const missing = catalog.id === 'ollama' ? 'missing_url' : 'missing_key';
  const unavailable = blocked ? 'unreadable_key' : missing;
  return new RegisteredProvider({
    ...catalog,
    limitMicros: env.limitMicros[catalog.id],
    availability:
      recipe === undefined
        ? { unavailable }
        : {
            build: async () => {
              const loaded = z.looseObject({}).parse(await load(recipe.module));
              const { create } = z.object({ create: z.custom<ProviderFactory>(isFunction) }).parse({ create: Reflect.get(loaded, recipe.factory) });
              return create(fetchFn === undefined ? recipe.options : { ...recipe.options, fetch: fetchFn });
            },
          },
  });
}

function registerFake(catalog: CatalogProvider, env: AiEnv): AiProviderEntry {
  const fake = createFakeProvider({ kind: catalog.kind });
  return new RegisteredProvider({ ...catalog, limitMicros: env.limitMicros[catalog.id], availability: { build: () => Promise.resolve(fake) } });
}

export function createAiRuntime(options: AiRuntimeOptions): AiRuntime {
  const { env } = options;
  const load = options.loadModule ?? loadSdkModule;
  const fakeMode = env.provider === 'fake';
  const providers = CATALOG.filter((catalog) => (catalog.id === 'fake' || catalog.id === 'fake_local') === fakeMode).map((catalog) =>
    fakeMode ? registerFake(catalog, env) : registerReal(catalog, env, load, options.fetch, options.unreadable ?? []),
  );
  const provider = (id: string) => providers.find((entry) => entry.id === id);
  const appModels: AiAppEnv = {
    cloud: env.app.cloud ?? (env.app.local === null ? defaultCloudModel(env.provider, (id) => provider(id)?.unavailable === null) : null),
    local: env.app.local,
  };
  return {
    mode: env.provider,
    appModels,
    limits: { maxInFlight: env.maxInFlight, maxSteps: env.maxSteps, callTimeoutSeconds: env.callTimeoutSeconds },
    providers,
    provider,
    loadSdk: async () => z.custom<typeof AiSdk>((value) => typeof value === 'object' && value !== null && 'generateText' in value).parse(await load('ai')),
  };
}

export interface AiRuntimeResolver {
  readonly base: AiRuntime;
  runtimeFor(config: AiWorkspaceConfig): AiRuntime;
  describe(config: AiWorkspaceConfig): AiSettingsDescription;
  credentialInfo(provider: AiCredentialProvider, setAt: string | null): AiCredentialInfo;
  appModelSlots(config: AiWorkspaceConfig): AiAppModelSlots;
  appModelAvailable(kind: AiProviderKind, ref: AiStoredModel): boolean;
  toJSON(): { readonly mode: AiEnv['provider'] };
}

export function createAiRuntimeResolver(options: AiRuntimeOptions): AiRuntimeResolver {
  const { env } = options;
  const base = createAiRuntime(options);
  const cache = new Map<string, { readonly revision: number; readonly runtime: AiRuntime }>();
  const summary = { mode: env.provider };
  const resolver: AiRuntimeResolver & { [inspect.custom](): string } = {
    base,
    runtimeFor: (config) => {
      if (config.revision === 0) return base;
      const cached = cache.get(config.workspaceId);
      if (cached?.revision === config.revision) return cached.runtime;
      const effective = effectiveAiEnv(env, config);
      const runtime = createAiRuntime({ ...options, env: effective.env, unreadable: effective.unreadable });
      cache.set(config.workspaceId, { revision: config.revision, runtime });
      return runtime;
    },
    describe: (config) => describeAiSettings(env, config),
    credentialInfo: (provider, setAt) => credentialInfo(env, provider, setAt === null ? undefined : { state: 'ok', setAt }),
    appModelSlots: (config) => appModelSlots(env, config),
    appModelAvailable: (kind, ref) => appModelAvailable(env, kind, ref),
    toJSON: () => summary,
    [inspect.custom]: () => `AiRuntimeResolver(${env.provider})`,
  };
  return resolver;
}
